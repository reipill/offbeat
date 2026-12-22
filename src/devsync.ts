// Device sync on the app side: turns the library into sync records (and back), sends
// listening to the other devices, and handles pairing, song transfers and their prompts.
//
// The Rust side decides what actually changed, when to talk to other devices and what to
// send; this file never touches the network.
import { claim } from "./wear";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { effectiveMeta, fileStem, uid } from "./meta";
import { ask, get, mutateLibrary, set, toast, useStore } from "./store";
import type { Folder, Library, Playlist, PlaylistEntry, Source, SourceTrack, Track, WearPart, WearRecord, YearStats } from "./types";
import { applySharedProfile, profilePictures, projectProfile } from "./profileSync";
import { cleanVideoEdit, editsFor, mergeVideoEdits, videoEditsOf } from "./videoEdits";
import { canonicalId, mergeDuplicates, normText, sameSong } from "./dupes";

// ------------------------------------------------------------------ types from Rust

export interface DeviceMember {
  id: string;
  name: string;
  me: boolean;
  lastSync: number | null;
  nearby: boolean;
}
export interface SyncConfig {
  deviceName: string;
  lanOnly: boolean;
  pauseOnMetered: boolean;
  monthlyCapMb: number | null;
  paused: boolean;
}
export interface SyncStatus {
  inGroup: boolean;
  me: string;
  deviceName: string;
  members: DeviceMember[];
  mode: "off" | "lan" | "internet";
  config: SyncConfig;
  metered: boolean;
  capReached: boolean;
  usage: { month: string; internetBytes: number; localBytes: number };
  pairingOpen: boolean;
  pairingUntil: number | null;
  syncing: boolean;
  lastError: string | null;
}
export interface Transfer {
  transfer: number;
  direction: "in" | "out";
  device: string;
  doneSongs: number;
  totalSongs: number;
  doneBytes: number;
  totalBytes: number;
  current: string | null;
  state: "waiting" | "sending" | "receiving" | "done" | "failed";
  error: string | null;
}
interface OfferSong {
  id: string;
  title: string;
  artists: string[];
  duration_ms: number;
  size: number;
  ext: string;
  /** Its music video, when the sender has one (and a version of Offbeat that sends them). */
  video?: { size: number; audio_size: number | null; ms: number | null; setup?: unknown } | null;
}

type Fields = Record<string, unknown>;
type Records = Record<string, Fields>;

export const devsync = {
  status: () => invoke<SyncStatus>("devsync_status"),
  setConfig: (patch: Partial<SyncConfig>) => invoke<void>("devsync_set_config", { patch }),
  openPairing: () => invoke<string>("devsync_open_pairing"),
  closePairing: () => invoke<void>("devsync_close_pairing"),
  scanning: (on: boolean) => invoke<void>("devsync_scanning", { on }),
  nearby: () => invoke<{ id: string; name: string }[]>("devsync_nearby"),
  requestPair: (target: string) => invoke<string>("devsync_request_pair", { target }),
  answerPair: (request: number, code: string | null) => invoke<void>("devsync_answer_pair", { request, code }),
  removeDevice: (id: string, hideHistory: boolean) => invoke<void>("devsync_remove_device", { id, hideHistory }),
  leave: () => invoke<void>("devsync_leave"),
  syncNow: () => invoke<void>("devsync_sync_now"),
  nearbyMembers: () => invoke<string[]>("devsync_nearby_members"),
  cancelTransfer: (transfer: number) => invoke<void>("devsync_cancel_transfer", { transfer }),
};

// ------------------------------------------------------------------ positions

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** A position key that sorts between `a` ("" = start) and `b` (null = end). */
export function between(a: string, b: string | null): string {
  let out = "";
  let hi = b;
  for (let i = 0; ; i++) {
    const da = i < a.length ? DIGITS.indexOf(a[i]) : 0;
    const db = hi !== null && i < hi.length ? DIGITS.indexOf(hi[i]) : DIGITS.length;
    if (db - da > 1) return out + DIGITS[(da + db) >> 1];
    out += DIGITS[da];
    if (db - da === 1) hi = null; // already below b: only a matters from here
  }
}

/** n evenly spread keys between a and b (keeps keys short for big playlists). */
function spread(a: string, b: string | null, n: number): string[] {
  if (n <= 0) return [];
  const mid = between(a, b);
  const left = (n - 1) >> 1;
  return [...spread(a, mid, left), mid, ...spread(mid, b, n - 1 - left)];
}

const validPos = (p: unknown): p is string => typeof p === "string" && /^[0-9A-Za-z]{1,200}$/.test(p) && !p.endsWith("0");

/**
 * Gives entries position keys that sort in their current order, changing as few as possible
 * (the longest run already in order keeps its keys). Returns null when nothing changed.
 */
export function assignPositions(entries: PlaylistEntry[]): PlaylistEntry[] | null {
  const n = entries.length;
  const pos = entries.map((e) => (validPos(e.pos) ? e.pos : null));
  // Longest strictly increasing run of existing keys (patience sorting).
  const tails: number[] = [];
  const prev = new Array<number>(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const p = pos[i];
    if (p === null) continue;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (pos[tails[m]]! < p) lo = m + 1;
      else hi = m;
    }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
  }
  const keep = new Set<number>();
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) keep.add(i);
  if (keep.size === n) return null;
  const out = entries.slice();
  let i = 0;
  while (i < n) {
    if (keep.has(i)) {
      i++;
      continue;
    }
    let j = i;
    while (j < n && !keep.has(j)) j++;
    const lo = i > 0 ? (out[i - 1].pos as string) : "";
    const hi = j < n ? (out[j].pos as string) : null;
    const keys = spread(lo, hi, j - i);
    for (let k = i; k < j; k++) out[k] = { ...out[k], pos: keys[k - i] };
    i = j;
  }
  return out;
}

// ------------------------------------------------------------------ library -> records

/** The id a playlist has on every device. Spotify-linked playlists use the Spotify id, so
 *  the same Spotify playlist added on two devices becomes one. */
export function syncIdOf(p: Playlist): string {
  const s = p.source;
  if (s.kind === "liked") return "liked";
  if (s.kind === "api") return `sp:${s.playlistId}`;
  if (s.kind === "link") {
    const m = s.url.match(/(playlist|album)\/([A-Za-z0-9]+)/);
    if (m) return `${m[1] === "album" ? "spa" : "sp"}:${m[2]}`;
  }
  return p.id;
}

const orNull = <T,>(v: T | undefined): T | null => (v === undefined ? null : v);
/** Saved albums are sent as "pl:album|<album key>" records. */
const ALBUM_PREFIX = "album|";
/** Wear of a playlist or album is sent as "pl:wear|<target>" records (see wear.ts). */
const WEAR_PREFIX = "wear|";
const WEAR_PARTS: WearPart[] = ["g", "t", "r", "b", "l"];
/** Field a device's own play count goes in (field names are short, so only the start of its id). */
const wearField = (device: string) => `n:${device.slice(0, 24)}`;
/** Longest record key other devices accept, in bytes. */
const MAX_KEY = 300;
const webOnly = (url: string | undefined) => (url && /^https?:\/\//.test(url) ? url : null);

function stripSource(src: SourceTrack): SourceTrack {
  return { ...src, coverUrl: webOnly(src.coverUrl) ?? undefined };
}

function playlistRecord(p: Playlist): Fields {
  const isLocal = p.source.kind === "local" || p.source.kind === "liked";
  const src: Source | null = p.source.kind === "link" || p.source.kind === "api" ? p.source : null;
  return {
    del: false,
    kind: p.source.kind,
    src,
    name: p.name,
    desc: p.description ?? "",
    // Spotify-linked playlists show Spotify's cover on each device unless the user set one.
    cover: isLocal || p.custom?.cover ? orNull(p.coverUrl) : null,
    coverCrop: orNull(p.coverCrop),
    banner: orNull(p.banner),
    bannerCrop: orNull(p.bannerCrop),
    color: orNull(p.color),
    folder: orNull(p.folderId),
    order: orNull(p.order),
    created: p.createdAt,
    custom: orNull(p.custom),
  };
}

function trackRecord(t: Track): Fields {
  const ov = { ...t.overrides };
  if (ov.coverUrl !== undefined && !webOnly(ov.coverUrl)) delete ov.coverUrl;
  return {
    src: stripSource(t.source),
    ov,
    rt: orNull(t.rating),
    lo: orNull(t.lyricsOffset),
    lp: orNull(t.lyricsPick),
    vl: orNull(t.vinyl),
    mt: t.match?.manual ? t.match : null,
    bpm: t.bpmManual && t.bpm ? t.bpm : null,
    fv: orNull(t.fileVer),
    rq: orNull(t.fileReq),
    // How its music videos are set up, one field for each (see videoEdits.ts).
    ...Object.fromEntries(Object.entries(videoEditsOf(t)).map(([k, e]) => [`v:${k}`, e])),
  };
}

/** The music video setups in a song's record. */
function videoEditsIn(f: Fields) {
  const out: NonNullable<Track["videoEdits"]> = {};
  for (const [name, v] of Object.entries(f)) {
    const e = /^v:\d{1,6}$/.test(name) ? cleanVideoEdit(v) : null;
    if (e) out[name.slice(2)] = e;
  }
  return out;
}

/** Records for everything that syncs, plus the playlists kept off sync. Also returns entry
 *  position keys that had to be (re)assigned, to store in the library. */
function project(lib: Library): { records: Records; skip: string[]; positions: Map<string, PlaylistEntry[]> } {
  const records: Records = {};
  const skip: string[] = [];
  const positions = new Map<string, PlaylistEntry[]>();
  const used = new Set<string>();
  for (const p of lib.playlists) {
    const sid = syncIdOf(p);
    if (p.noDeviceSync) {
      skip.push(sid);
      continue;
    }
    if (records[`pl:${sid}`]) continue; // the same Spotify playlist twice: first one wins
    records[`pl:${sid}`] = playlistRecord(p);
    const assigned = assignPositions(p.entries);
    if (assigned) positions.set(p.id, assigned);
    for (const e of assigned ?? p.entries) {
      if (!lib.tracks[e.trackId]) continue;
      records[`pe:${sid}|${e.trackId}`] = { del: false, pos: e.pos ?? null, ign: e.ignored, man: e.manual, at: e.addedAt };
      used.add(e.trackId);
    }
  }
  for (const id of used) records[`tr:${id}`] = trackRecord(lib.tracks[id]);
  for (const f of lib.folders ?? []) {
    records[`fd:${f.id}`] = { del: false, name: f.name, parent: orNull(f.parentId), order: f.order };
  }
  // Albums saved to Your Library. They travel as playlist records of kind "album", which older
  // versions of Offbeat skip (they don't know the kind), so mixed versions keep syncing.
  for (const a of lib.savedAlbums ?? []) {
    records[`pl:${ALBUM_PREFIX}${a.key}`] = { del: false, kind: "album", name: a.name, artist: a.artist, cover: orNull(webOnly(a.cover) ? a.cover : undefined), at: a.savedAt };
  }
  // How worn covers are. Each device writes only its own count. Like saved albums, these travel as
  // playlist records of a kind older versions skip.
  const me = get().sync?.me;
  const here = new Set(lib.playlists.filter((p) => !p.noDeviceSync).map((p) => `p|${syncIdOf(p)}`));
  for (const p of lib.playlists) if (p.noDeviceSync) skip.push(`${WEAR_PREFIX}p|${syncIdOf(p)}`);
  for (const [target, w] of Object.entries(lib.wear ?? {})) {
    if (target.startsWith("p|") && !here.has(target)) continue;
    const key = `pl:${WEAR_PREFIX}${target}`;
    if (new TextEncoder().encode(key).length > MAX_KEY) continue;
    const rec: Fields = { del: false, kind: "wear" };
    for (const [device, n] of Object.entries(w.n)) {
      const f = device === "here" ? (me ? wearField(me) : null) : wearField(device);
      if (f) rec[f] = ((rec[f] as number) ?? 0) + n;
    }
    for (const [device, n] of Object.entries(w.o ?? {})) {
      const f = device === "here" ? (me ? wearField(me) : null) : wearField(device);
      if (f) rec[`o${f.slice(1)}`] = ((rec[`o${f.slice(1)}`] as number) ?? 0) + n;
    }
    for (const part of WEAR_PARTS) if (w.rep[part]) rec[`r:${part}`] = w.rep[part];
    // When it was last played or dusted off, on any device.
    if (w.d) rec["r:d"] = w.d;
    records[key] = rec;
  }
  Object.assign(records, projectProfile());
  return { records, skip, positions };
}

/** Another device's wear added to this one's: the highest count seen from each device wins. */
function mergeWear(cur: WearRecord | undefined, f: Fields): WearRecord {
  const me = get().sync?.me;
  const o = claim(cur?.o, me);
  const out: WearRecord = { n: claim(cur?.n, me), o, rep: { ...cur?.rep }, d: cur?.d, w: cur?.w };
  for (const [name, v] of Object.entries(f)) {
    const n = num(v);
    if (n === undefined || n < 0) continue;
    if (name.startsWith("n:") || name.startsWith("o:")) {
      const to = name[0] === "n" ? out.n : o;
      const short = name.slice(2);
      const device = Object.keys(to).find((d) => d.startsWith(short)) ?? (me?.startsWith(short) ? me : short);
      to[device] = Math.max(to[device] ?? 0, n);
    } else if (name === "r:d") {
      out.d = Math.max(out.d ?? 0, n);
    } else if (name.startsWith("r:")) {
      const part = name.slice(2) as WearPart;
      if (WEAR_PARTS.includes(part)) out.rep[part] = Math.max(out.rep[part] ?? 0, n);
    }
  }
  return out;
}

// ------------------------------------------------------------------ records -> library

const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
/** Only the crop's own fields, with sane values (from another device). */
const cleanCrop = (c: { x: number; y: number; zoom: number; flipX?: unknown; flipY?: unknown }) => ({
  x: Math.min(100, Math.max(0, c.x)),
  y: Math.min(100, Math.max(0, c.y)),
  zoom: Math.min(4, Math.max(1, c.zoom)),
  ...(c.flipX === true ? { flipX: true } : {}),
  ...(c.flipY === true ? { flipY: true } : {}),
});
const isCrop = (v: unknown): v is { x: number; y: number; zoom: number } =>
  !!v && typeof v === "object" && ["x", "y", "zoom"].every((k) => typeof (v as any)[k] === "number");

/** Pictures: web URLs and the app's own synced pictures only. */
function picture(v: unknown): string | undefined {
  const s = str(v);
  if (!s) return undefined;
  if (/^https?:\/\//.test(s) || s.startsWith("local:")) return s;
  return undefined; // "blob:" = still on its way
}

function validSource(v: unknown): Source | null {
  if (!v || typeof v !== "object") return null;
  const s = v as any;
  if (s.kind === "api" && typeof s.playlistId === "string") return { kind: "api", playlistId: s.playlistId, url: str(s.url) };
  if (s.kind === "link" && typeof s.url === "string" && /^https:\/\/open\.spotify\.com\//.test(s.url))
    return { kind: "link", url: s.url, entity: s.entity === "album" ? "album" : "playlist" };
  return null;
}

function validTrackSource(v: unknown, id: string): SourceTrack | null {
  if (!v || typeof v !== "object") return null;
  const s = v as any;
  if (typeof s.title !== "string" || !Array.isArray(s.artists)) return null;
  return {
    id,
    origin: ["spotify", "youtube", "local", "catalog"].includes(s.origin) ? s.origin : "spotify",
    title: s.title.slice(0, 500),
    artists: s.artists.filter((a: unknown) => typeof a === "string").slice(0, 50),
    album: str(s.album),
    albumArtist: str(s.albumArtist),
    durationMs: num(s.durationMs) ?? 0,
    coverUrl: webOnly(s.coverUrl) ?? undefined,
    trackNumber: num(s.trackNumber),
    year: str(s.year),
    explicit: typeof s.explicit === "boolean" ? s.explicit : undefined,
    isrc: str(s.isrc),
  };
}


/** Applies changes from other devices to the library. */
async function applyRemote(recs: Records) {
  const lib0 = get().library;
  const removedTracks: string[] = [];
  const retag: string[] = [];
  const videoChanged: string[] = [];
  const keys = Object.keys(recs);
  if (!keys.length) return;

  const lib: Library = { ...lib0, tracks: { ...lib0.tracks }, playlists: lib0.playlists.map((p) => ({ ...p })), folders: [...(lib0.folders ?? [])] };
  const bySid = new Map<string, Playlist>();
  for (const p of lib.playlists) if (!bySid.has(syncIdOf(p))) bySid.set(syncIdOf(p), p);

  // Songs first (entries need them).
  for (const key of keys.filter((k) => k.startsWith("tr:"))) {
    const id = key.slice(3);
    const f = recs[key];
    const src = validTrackSource(f.src, id);
    if (!src) continue;
    const ov = f.ov && typeof f.ov === "object" ? (f.ov as Track["overrides"]) : {};
    // This library keeps the same song under another id: nothing to add.
    if (canonicalId(lib, id) !== id) continue;
    const cur = lib.tracks[id];
    if (!cur) {
      lib.tracks[id] = { id, source: src, fallback: {}, overrides: ov, status: "pending", addedAt: new Date().toISOString(), fromDevice: true, rating: num(f.rt), lyricsOffset: num(f.lo), lyricsPick: num(f.lp), vinyl: num(f.vl), fileVer: str(f.fv), fileReq: str(f.rq) };
      lib.tracks[id] = mergeVideoEdits(lib.tracks[id], videoEditsIn(f));
    } else {
      const next: Track = { ...cur, source: { ...cur.source, ...src, coverUrl: src.coverUrl ?? cur.source.coverUrl }, overrides: ov, rating: num(f.rt), lyricsOffset: num(f.lo), lyricsPick: num(f.lp) };
      if ("vl" in f) next.vinyl = num(f.vl);
      if ("fv" in f) next.fileVer = str(f.fv);
      if ("rq" in f) next.fileReq = str(f.rq);
      if (num(f.bpm)) Object.assign(next, { bpm: num(f.bpm), bpmManual: true });
      if (f.mt && typeof f.mt === "object" && typeof (f.mt as any).videoId === "string") next.match = f.mt as Track["match"];
      if (JSON.stringify(cur.overrides) !== JSON.stringify(ov) && cur.filePath) retag.push(id);
      lib.tracks[id] = mergeVideoEdits(next, videoEditsIn(f));
      if (lib.tracks[id] !== next && next.video) videoChanged.push(id);
    }
  }

  // Folders.
  for (const key of keys.filter((k) => k.startsWith("fd:"))) {
    const id = key.slice(3);
    const f = recs[key];
    const idx = lib.folders!.findIndex((x) => x.id === id);
    if (f.del === true) {
      if (idx >= 0) lib.folders!.splice(idx, 1);
      continue;
    }
    const folder: Folder = { id, name: str(f.name) ?? "Folder", parentId: str(f.parent), order: num(f.order) ?? 0, collapsed: idx >= 0 ? lib.folders![idx].collapsed : undefined };
    if (idx >= 0) lib.folders![idx] = folder;
    else lib.folders!.push(folder);
  }

  // Saved albums (see project()).
  for (const key of keys.filter((k) => k.startsWith(`pl:${ALBUM_PREFIX}`))) {
    const albumKey = key.slice(3 + ALBUM_PREFIX.length);
    const f = recs[key];
    const saved = (lib.savedAlbums ?? []).filter((a) => a.key !== albumKey);
    if (f.del !== true && str(f.kind) === "album") {
      saved.push({ key: albumKey, name: str(f.name) ?? "Album", artist: str(f.artist) ?? "", cover: picture(f.cover), savedAt: str(f.at) ?? new Date().toISOString() });
    }
    lib.savedAlbums = saved;
  }

  if (applySharedProfile(recs)) forceProjection();

  // Wear.
  for (const key of keys.filter((k) => k.startsWith(`pl:${WEAR_PREFIX}`))) {
    const target = key.slice(3 + WEAR_PREFIX.length);
    if (lib0.playlists.some((p) => p.noDeviceSync && `p|${syncIdOf(p)}` === target)) continue;
    lib.wear = { ...lib.wear, [target]: mergeWear(lib.wear?.[target], recs[key]) };
  }

  // Playlists.
  for (const key of keys.filter((k) => k.startsWith("pl:") && !k.startsWith(`pl:${ALBUM_PREFIX}`) && !k.startsWith(`pl:${WEAR_PREFIX}`) && !k.startsWith("pl:profile|"))) {
    const sid = key.slice(3);
    const f = recs[key];
    const existing = bySid.get(sid);
    if (existing?.noDeviceSync) continue;
    if (f.del === true) {
      if (existing && existing.source.kind !== "liked") {
        removedTracks.push(...existing.entries.map((e) => e.trackId));
        lib.playlists = lib.playlists.filter((p) => p !== existing);
        bySid.delete(sid);
      }
      continue;
    }
    const kind = str(f.kind);
    let p = existing;
    if (!p) {
      if (kind === "liked") continue; // every device has its own Liked Songs; entries merge below
      const source: Source | null = kind === "local" ? { kind: "local" } : validSource(f.src);
      if (!source) continue;
      p = { id: kind === "local" ? sid : uid(), name: "", description: "", source, entries: [], createdAt: str(f.created) ?? new Date().toISOString() };
      lib.playlists.push(p);
      bySid.set(sid, p);
    }
    if (p.source.kind !== "liked") {
      p.name = str(f.name) ?? p.name;
      p.description = str(f.desc) ?? p.description;
    }
    const isLocal = p.source.kind === "local" || p.source.kind === "liked";
    const cover = picture(f.cover);
    if (isLocal || (f.custom as any)?.cover) {
      if (cover) p.coverUrl = cover;
      else if (f.cover === null) p.coverUrl = undefined;
    }
    p.coverCrop = isCrop(f.coverCrop) ? cleanCrop(f.coverCrop) : undefined;
    const banner = picture(f.banner);
    if (banner) p.banner = banner;
    else if (f.banner === null) p.banner = undefined;
    p.bannerCrop = isCrop(f.bannerCrop) ? cleanCrop(f.bannerCrop) : undefined;
    p.color = str(f.color);
    p.folderId = str(f.folder);
    p.order = num(f.order);
    p.custom = f.custom && typeof f.custom === "object" ? (f.custom as Playlist["custom"]) : undefined;
  }

  // Songs in playlists.
  const touched = new Set<Playlist>();
  for (const key of keys.filter((k) => k.startsWith("pe:"))) {
    const bar = key.indexOf("|");
    if (bar < 0) continue;
    const sid = key.slice(3, bar);
    const f = recs[key];
    // A song this library keeps under another id goes in as that id. (Removals only ever
    // apply to the exact id, so another device dropping its copy doesn't remove ours.)
    const trackId = f.del === true ? key.slice(bar + 1) : canonicalId(lib, key.slice(bar + 1));
    const p = bySid.get(sid);
    if (!p || p.noDeviceSync) continue;
    if (!touched.has(p)) {
      p.entries = [...p.entries];
      touched.add(p);
    }
    const idx = p.entries.findIndex((e) => e.trackId === trackId);
    if (f.del === true) {
      if (idx >= 0) {
        p.entries.splice(idx, 1);
        removedTracks.push(trackId);
      }
      continue;
    }
    if (!lib.tracks[trackId]) continue;
    const entry: PlaylistEntry = {
      trackId,
      ignored: f.ign === true,
      manual: f.man === true || p.source.kind === "liked",
      addedAt: str(f.at) ?? new Date().toISOString(),
      pos: validPos(f.pos) ? f.pos : undefined,
    };
    if (idx >= 0) p.entries[idx] = entry;
    else p.entries.push(entry);
  }
  for (const p of touched) {
    // Entries sort by position key; any without one keep their place at the end.
    p.entries = p.entries
      .map((e, i) => ({ e, i }))
      .sort((a, b) => {
        const pa = a.e.pos;
        const pb = b.e.pos;
        if (pa && pb) return pa < pb ? -1 : pa > pb ? 1 : a.e.trackId < b.e.trackId ? -1 : 1;
        if (pa) return -1;
        if (pb) return 1;
        return a.i - b.i;
      })
      .map((x) => x.e);
  }

  mutateLibrary(() => lib);
  // Two devices may have the same song under different ids: keep one.
  await mergeSameSongs();

  if (videoChanged.length) {
    const { soundChanged } = await import("./player");
    videoChanged.forEach((id) => void soundChanged(id));
  }
  if (retag.length) {
    const { writeTagsFor } = await import("./downloads");
    for (const id of retag) writeTagsFor(id).catch(() => {});
  }
  if (removedTracks.length) {
    const { handleOrphans } = await import("./actions");
    await handleOrphans(removedTracks, "They were removed on another of your devices");
  }
  sendRequestedFiles();
  askAboutUpdatedFiles();
}

// ------------------------------------------------------------------ updated audio files
//
// When a device replaces a song's audio file (a re-download or a different match), the song's
// shared file version changes. Your other devices that have the old file are asked whether to
// request the new one; the device with it then sends it over the local network (like "Send songs
// to device"), and it replaces the old file.

/** A new file version made on this device (only while it syncs with other devices). */
export function newFileVersion(): string | undefined {
  const me = get().sync?.inGroup ? get().sync?.me : undefined;
  return me ? `${me}:${Date.now()}` : undefined;
}

const versionDevice = (v: string) => v.slice(0, v.lastIndexOf(":"));
const deviceName = (id: string) => get().sync?.members.find((m) => m.id === id)?.name ?? "another device";

/** Songs here whose file is older than the version another device has. */
function outdatedFiles(): Track[] {
  const me = get().sync?.me;
  if (!me) return [];
  return Object.values(get().library.tracks).filter((t) => {
    const v = t.fileVer;
    if (!v || !t.filePath || t.status !== "downloaded") return false;
    if (v === t.fileVerHere || v === t.fileVerSkipped || versionDevice(v) === me) return false;
    return !t.fileReq?.startsWith(`${me}>`) || !t.fileReq.endsWith(`@${v}`);
  });
}

let asking = false;
async function askAboutUpdatedFiles() {
  if (asking || !inGroup) return;
  const old = outdatedFiles();
  if (!old.length) return;
  asking = true;
  try {
    // One question per device that has new files.
    const byDevice = new Map<string, Track[]>();
    for (const t of old) {
      const d = versionDevice(t.fileVer!);
      byDevice.set(d, [...(byDevice.get(d) ?? []), t]);
    }
    const me = get().sync!.me;
    for (const [dev, tracks] of byDevice) {
      // Only asked while that device is on this network (asked again when it shows up here).
      if (!get().sync?.members.find((m) => m.id === dev)?.nearby) continue;
      const name = deviceName(dev);
      const titles = tracks.slice(0, 3).map((t) => `"${effectiveMeta(t).title}"`).join(", ");
      const more = tracks.length > 3 ? ` and ${tracks.length - 3} more` : "";
      const choice = await ask({
        title: tracks.length === 1 ? `New audio for a song on ${name}` : `New audio for ${tracks.length} songs on ${name}`,
        body: `${name} replaced the audio file of ${titles}${more}. Would you like to request an audio-file update for ${tracks.length === 1 ? "this song" : "these songs"}? ${tracks.length === 1 ? "It comes" : "They come"} over your local network and replace${tracks.length === 1 ? "s" : ""} the file${tracks.length === 1 ? "" : "s"} here.`,
        buttons: [
          { label: "Not now", value: "cancel", variant: "plain" },
          { label: "Request update", value: "ok", variant: "primary" },
        ],
      });
      const ids = new Set(tracks.map((t) => t.id));
      mutateLibrary((lib) => {
        const next = { ...lib.tracks };
        for (const id of ids) {
          const t = next[id];
          if (!t?.fileVer) continue;
          next[id] = choice === "ok" ? { ...t, fileReq: `${me}>${dev}@${t.fileVer}` } : { ...t, fileVerSkipped: t.fileVer };
        }
        return { ...lib, tracks: next };
      });
      if (choice === "ok") toast(`Asked ${name} for ${tracks.length === 1 ? "the new file" : `${tracks.length} new files`}.`);
    }
  } finally {
    asking = false;
  }
}

/** Requests already answered by this device (so each is sent once). */
const HANDLED_KEY = "offbeat-file-requests-sent";
function handledRequests(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(HANDLED_KEY) ?? "[]"));
  } catch {
    return new Set();
  }
}

/** Sends new files other devices asked this one for (when they're on the same network). */
let sending = false;
async function sendRequestedFiles() {
  const s = get().sync;
  if (sending || !inGroup || !s?.me) return;
  const handled = handledRequests();
  const byAsker = new Map<string, Track[]>();
  for (const t of Object.values(get().library.tracks)) {
    const m = t.fileReq?.match(/^(.+)>(.+)@(.+)$/);
    if (!m || m[2] !== s.me || handled.has(t.fileReq!)) continue;
    // Only the version this device has (a newer one would be asked for again).
    if (!t.filePath || t.status !== "downloaded" || t.fileVerHere !== m[3]) continue;
    byAsker.set(m[1], [...(byAsker.get(m[1]) ?? []), t]);
  }
  if (!byAsker.size) return;
  sending = true;
  try {
    for (const [asker, tracks] of byAsker) {
      if (!s.members.find((m) => m.id === asker)?.nearby) continue; // tried again when it's on this network
      await sendSongs(asker, tracks.map((t) => t.id));
      tracks.forEach((t) => handled.add(t.fileReq!));
    }
    localStorage.setItem(HANDLED_KEY, JSON.stringify([...handled].slice(-2000)));
  } finally {
    sending = false;
  }
}

/** This device asked for a new version of this song's file. */
function requestedHere(t: Track | undefined): boolean {
  const me = get().sync?.me;
  return !!(t && me && t.fileVer && t.fileReq?.startsWith(`${me}>`) && t.fileReq.endsWith(`@${t.fileVer}`));
}

/** Merges songs the library has under two ids (only while syncing between devices). */
export async function mergeSameSongs() {
  if (!inGroup) return;
  const { lib, spare } = mergeDuplicates(get().library);
  if (lib === get().library) return;
  mutateLibrary(() => lib);
  if (spare.length) {
    const { handleOrphans } = await import("./actions");
    await handleOrphans(spare, "Your other device has these songs under a different Spotify version, so each is now one song and these are spare copies");
  }
}

// ------------------------------------------------------------------ sending the library

let projectTimer: number | undefined;
let lastLibrary: Library | null = null;
let inGroup = false;

/** Sends library changes right away (instead of after the short wait). */
export async function flushProjection() {
  window.clearTimeout(projectTimer);
  await sendProjection();
}

/** Sends everything again even though the library itself didn't change (the profile did). */
function forceProjection() {
  lastLibrary = null;
  scheduleProjection();
}

function scheduleProjection() {
  window.clearTimeout(projectTimer);
  projectTimer = window.setTimeout(sendProjection, 1500);
}

async function sendProjection() {
  if (!inGroup) return;
  const lib = get().library;
  if (lib === lastLibrary) return;
  lastLibrary = lib;
  const { records, skip, positions } = project(lib);
  if (positions.size) {
    // Store the new position keys so they stay the same next time.
    mutateLibrary((l) => ({ ...l, playlists: l.playlists.map((p) => (positions.has(p.id) && p.entries.length === positions.get(p.id)!.length ? { ...p, entries: positions.get(p.id)! } : p)) }));
    lastLibrary = get().library;
  }
  try {
    await invoke<number>("devsync_projection", { records, skip });
  } catch (e) {
    console.warn("devsync projection failed", e);
  }
}

// ------------------------------------------------------------------ listening

export function recordPlay(trackId: string, ms: number, at: Date) {
  if (!inGroup) return;
  const t = get().library.tracks[trackId] ?? get().streams[trackId];
  const m = t ? effectiveMeta(t) : null;
  const day = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
  invoke("devsync_record_play", {
    track: trackId,
    ms: Math.round(ms),
    day,
    hour: at.getHours(),
    meta: m ? { title: m.title, artists: m.artists, album: m.album, albumArtist: m.albumArtist, cover: webOnly(m.coverUrl) ?? undefined } : null,
  }).catch(() => {});
}

export async function refreshRemoteStats() {
  try {
    const r = await invoke<{ years: Record<string, YearStats> }>("devsync_remote_stats");
    set({ remoteStats: r.years ?? {} });
  } catch {
    /* sync unavailable */
  }
}

/** This device's listening plus every other device's, per year. */
export function combinedYear(year: string): YearStats | undefined {
  const local = get().stats.years[year];
  const remote = get().remoteStats[year];
  if (!remote) return local;
  const out: YearStats = local
    ? structuredClone(local)
    : { tracks: {}, months: Array(12).fill(0), days: {}, hours: Array(24).fill(0), meta: {} };
  for (const [id, ms] of Object.entries(remote.tracks ?? {})) out.tracks[id] = (out.tracks[id] ?? 0) + ms;
  (remote.months ?? []).forEach((ms, i) => (out.months[i] = (out.months[i] ?? 0) + ms));
  (remote.hours ?? []).forEach((ms, i) => (out.hours[i] = (out.hours[i] ?? 0) + ms));
  for (const [d, ms] of Object.entries(remote.days ?? {})) out.days[d] = (out.days[d] ?? 0) + ms;
  for (const [id, m] of Object.entries(remote.meta ?? {})) if (!out.meta[id]) out.meta[id] = m;
  return out;
}

export function combinedYears(): string[] {
  return [...new Set([...Object.keys(get().stats.years), ...Object.keys(get().remoteStats)])];
}

/** Right after joining: this device's listening so far goes once, as a summary. */
async function sendBaseline() {
  const { flushListen } = await import("./stats");
  flushListen();
  await invoke("devsync_set_baseline", { years: get().stats.years }).catch((e) => toast(`Couldn't share listening history: ${e}`, "error"));
}

// ------------------------------------------------------------------ songs

/** Songs in a playlist that are downloaded here, for sending to another device. */
export function sendableSongs(p: Playlist) {
  return sendableTracks(p.entries.map((e) => e.trackId));
}

/** Of these songs, the ones downloaded on this device, ready to send. */
export function sendableTracks(ids: string[]) {
  const tracks = get().library.tracks;
  return [...new Set(ids)]
    .map((id) => tracks[id])
    .filter((t): t is Track => !!t?.filePath && t.status === "downloaded")
    .map((t) => {
      const m = effectiveMeta(t);
      return { id: t.id, path: t.filePath!, name: fileStem(t), title: m.title, artists: m.artists, durationMs: t.fileDurationMs ?? t.source.durationMs, video: t.video ? { path: t.video, audio: t.videoAudio ?? null, ms: t.videoMs ?? null, setup: t.videoMs ? videoEditsOf(t)[String(Math.round(t.videoMs / 1000))] ?? null : null } : null };
    });
}

export async function sendSongs(device: string, p: Playlist | string[]) {
  const songs = Array.isArray(p) ? sendableTracks(p) : sendableSongs(p);
  if (!songs.length) {
    toast(Array.isArray(p) ? "Those songs aren't downloaded on this device." : "None of this playlist's songs are downloaded on this device.");
    return;
  }
  try {
    await invoke<number>("devsync_send_songs", { device, songs });
  } catch (e) {
    toast(String(e), "error");
  }
}

/** An offered song as a track, to compare with the library. */
const asTrack = (s: OfferSong): Track => ({
  id: s.id,
  source: { id: s.id, origin: "spotify", title: s.title, artists: s.artists, durationMs: s.duration_ms },
  fallback: {},
  overrides: {},
  status: "pending",
  addedAt: "",
});

/** The track in this library an offered song belongs to (same id, or the same song). */
function localMatch(s: OfferSong): Track | undefined {
  const lib = get().library;
  const direct = lib.tracks[canonicalId(lib, s.id)];
  if (direct) return direct;
  const t = asTrack(s);
  const key = normText(s.title);
  return Object.values(lib.tracks).find((o) => normText(effectiveMeta(o).title) === key && sameSong(t, o));
}

/** Which offered songs this device doesn't have downloaded yet. */
function songsToReceive(songs: OfferSong[]): OfferSong[] {
  return songs.filter((s) => {
    const m = localMatch(s);
    return !(m?.filePath && m.status === "downloaded") || requestedHere(m);
  });
}

/** Offered songs whose music video this device doesn't have. */
const videosToReceive = (songs: OfferSong[]) => songs.filter((s) => s.video && !localMatch(s)?.video);
const videoBytes = (s: OfferSong) => (s.video?.size ?? 0) + (s.video?.audio_size ?? 0);

const mb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);

async function onOffer(o: { offer: number; from: string; songs: OfferSong[]; totalBytes: number }) {
  const want = songsToReceive(o.songs);
  const videos = videosToReceive(o.songs);
  const have = o.songs.filter((s) => !want.includes(s) && !videos.includes(s)).length;
  const musicDir = get().settings.musicDir;
  if (!want.length && !videos.length) {
    await invoke("devsync_answer_offer", { offer: o.offer, ids: [], videos: [], musicDir: musicDir || null }).catch(() => {});
    toast(`${o.from} offered ${o.songs.length} songs. You already have all of them.`);
    return;
  }
  if (!musicDir) {
    await invoke("devsync_answer_offer", { offer: o.offer, ids: null, videos: [], musicDir: null }).catch(() => {});
    toast(`${o.from} tried to send songs. Pick a music folder in Settings first.`, "error");
    return;
  }
  // Files this device asked for (updated audio) come in without asking again.
  if (want.length && want.every((s) => requestedHere(localMatch(s)))) {
    await invoke("devsync_answer_offer", { offer: o.offer, ids: want.map((s) => s.id), videos: videos.filter((s) => want.includes(s)).map((s) => s.id), musicDir }).catch((e) => toast(String(e), "error"));
    return;
  }
  const bytes = want.reduce((a, s) => a + s.size, 0) + videos.reduce((a, s) => a + videoBytes(s), 0);
  const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
  const coming = [want.length ? count(want.length, "song") : "", videos.length ? count(videos.length, "music video") : ""].filter(Boolean).join(" and ");
  const choice = await ask({
    title: `Receive ${want.length ? "songs" : "music videos"} from ${o.from}?`,
    body: `${coming} (${mb(bytes)}) will be saved to your music folder.${have ? ` ${have} ${have === 1 ? "is" : "are"} already on this device and will be skipped.` : ""}`,
    buttons: [
      { label: "Decline", value: "cancel", variant: "plain" },
      { label: `Receive ${want.length || videos.length}`, value: "ok", variant: "primary" },
    ],
  });
  await invoke("devsync_answer_offer", {
    offer: o.offer,
    ids: choice === "ok" ? want.map((s) => s.id) : null,
    videos: choice === "ok" ? videos.map((s) => s.id) : [],
    musicDir: choice === "ok" ? musicDir : null,
  }).catch((e) => toast(String(e), "error"));
}

function onFileReceived(r: { id: string; path: string; song: OfferSong }) {
  // The song as this library knows it (it may have a different id here).
  const match = localMatch(r.song);
  if (match) r = { ...r, id: match.id };
  // An updated file replaces the old one.
  const before = get().library.tracks[r.id];
  if (before?.filePath && before.filePath !== r.path) {
    import("./api").then(({ api }) => api.deleteTrackFile(before.filePath!, get().settings.musicDir).catch(() => {}));
    import("./audiofile").then((a) => a.dropFile(before.filePath!));
  }
  mutateLibrary((lib) => {
    const cur = lib.tracks[r.id];
    const track: Track = cur
      ? {
          ...cur,
          filePath: r.path,
          status: "downloaded",
          error: undefined,
          fromDevice: false,
          // The file that came is the current version (and a request for it is done).
          fileVerHere: cur.fileVer,
          fileReq: requestedHere(cur) ? undefined : cur.fileReq,
        }
      : {
          id: r.id,
          source: {
            id: r.id,
            origin: r.id.startsWith("yt:") ? "youtube" : r.id.startsWith("local:") ? "local" : "spotify",
            title: r.song.title,
            artists: r.song.artists,
            durationMs: r.song.duration_ms,
          },
          fallback: {},
          overrides: {},
          status: "downloaded",
          filePath: r.path,
          addedAt: new Date().toISOString(),
        };
    return { ...lib, tracks: { ...lib.tracks, [r.id]: track } };
  });
  import("./analysis").then((a) => a.queueTempo?.([r.id])).catch(() => {});
}

/** A song's music video came (after the song itself, when that was sent too). */
async function onVideoReceived(r: { video: string; audio: string | null; song: OfferSong }) {
  const { api } = await import("./api");
  const t = localMatch(r.song);
  if (!t || t.video) {
    // Deleted, or given another video, while this one was on its way.
    for (const f of [r.video, r.audio]) if (f) api.deleteTrackFile(f, get().settings.musicDir).catch(() => {});
    return;
  }
  const ms = r.song.video?.ms ?? undefined;
  const setup = cleanVideoEdit(r.song.video?.setup);
  const known = ms && setup ? mergeVideoEdits(t, { [String(Math.round(ms / 1000))]: setup }) : t;
  mutateLibrary((lib) => (lib.tracks[t.id] ? { ...lib, tracks: { ...lib.tracks, [t.id]: { ...lib.tracks[t.id], videoEdits: known.videoEdits, video: r.video, videoAudio: r.audio ?? undefined, videoMs: ms, ...editsFor(known, ms) } } } : lib));
  const { soundChanged } = await import("./player");
  void soundChanged(t.id);
}

// ------------------------------------------------------------------ startup

export async function refreshStatus() {
  try {
    const s = await devsync.status();
    const was = inGroup;
    inGroup = s.inGroup;
    set({ sync: s });
    if (inGroup && !was) {
      lastLibrary = null;
      scheduleProjection();
    }
  } catch {
    /* sync unavailable */
  }
}

let started = false;
export async function initDevsync() {
  if (started) return;
  started = true;
  await listen<SyncStatus>("devsync://status", (e) => {
    const was = inGroup;
    const nearBefore = get().sync?.members.filter((m) => m.nearby).length ?? 0;
    inGroup = e.payload.inGroup;
    set({ sync: e.payload });
    // A device that asked for new files came onto this network: send them now.
    // A device came onto this network: send new files it asked for, and ask about ones it has.
    if (e.payload.members.filter((m) => m.nearby).length > nearBefore) {
      sendRequestedFiles();
      askAboutUpdatedFiles();
    }
    if (inGroup && !was) {
      lastLibrary = null;
      scheduleProjection();
    }
  });
  await listen<Records>("devsync://library", (e) => {
    applyRemote(e.payload).catch((err) => console.warn("devsync apply failed", err));
  });
  await listen("devsync://stats", () => refreshRemoteStats());
  await listen<{ request: number; name: string }>("devsync://pair-request", (e) => set({ pairRequest: e.payload }));
  await listen<{ ok: boolean; name?: string; error?: string }>("devsync://pair-result", async (e) => {
    set({ pairRequest: null });
    window.dispatchEvent(new CustomEvent("offbeat-pair-result", { detail: e.payload }));
    if (e.payload.ok) {
      toast(`Paired with ${e.payload.name}. Your playlists will sync.`);
      await refreshStatus();
      await sendBaseline();
      lastLibrary = null;
      scheduleProjection();
    }
  });
  await listen<string>("devsync://left", async (e) => {
    if (e.payload === "removed") toast("This device was removed from your device group.");
    await refreshStatus();
    refreshRemoteStats();
  });
  await listen<{ offer: number; from: string; songs: OfferSong[]; totalBytes: number }>("devsync://offer", (e) => onOffer(e.payload));
  await listen<{ id: string; path: string; song: OfferSong }>("devsync://file-received", (e) => onFileReceived(e.payload));
  await listen<{ video: string; audio: string | null; song: OfferSong }>("devsync://video-received", (e) => void onVideoReceived(e.payload));
  await listen<Transfer>("devsync://transfer", (e) => {
    const t = e.payload;
    set((s) => ({ transfers: { ...s.transfers, [`${t.direction}${t.transfer}`]: t } }));
    if (t.state === "done" || t.state === "failed") {
      if (t.state === "failed" && t.error) toast(t.error, "error");
      if (t.state === "done" && t.totalSongs) toast(t.direction === "out" ? `Sent ${t.doneSongs} songs to ${t.device}` : `Received ${t.doneSongs} songs from ${t.device}`);
      window.setTimeout(() => set((s) => {
        const next = { ...s.transfers };
        delete next[`${t.direction}${t.transfer}`];
        return { transfers: next };
      }), 4000);
    }
  });

  await refreshStatus();
  if (inGroup) {
    // Catch up with anything that arrived while the app wasn't showing it.
    const view = await invoke<Records>("devsync_library").catch(() => ({}) as Records);
    await applyRemote(view);
    await mergeSameSongs();
    refreshRemoteStats();
  }
  // Library edits go to the other devices (the Rust side only sends what changed).
  useStore.subscribe((s, prev) => {
    if (s.library !== prev.library) scheduleProjection();
    if (s.profile !== prev.profile) forceProjection();
  });
  if (inGroup) scheduleProjection();
  // Synced pictures nothing uses any more are removed (a few seconds after startup).
  window.setTimeout(() => {
    const used = get().library.playlists.flatMap((p) => [p.coverUrl, p.banner]).concat(profilePictures()).filter((x): x is string => !!x);
    invoke("devsync_prune_pictures", { used }).catch(() => {});
  }, 20_000);
}

