// Sending playlists and songs to foobar2000 mobile on an iPhone, over its FTP server (see
// src-tauri/src/iphone.rs). This side decides what goes over: the downloaded songs of the chosen
// playlists (one copy of each), and one .m3u8 per playlist in Offbeat's folder layout.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { effectiveMeta, trackDuration } from "./meta";
import { get, updateSettings } from "./store";
import type { Folder, IphoneSettings, Playlist, Track } from "./types";

export interface IphoneProgress {
  stage: "connecting" | "checking" | "sending" | "playlists" | "cleaning" | "done";
  done: number;
  total: number;
  bytes: number;
  totalBytes: number;
  current: string;
}

export interface IphoneResult {
  sent: number;
  skipped: number;
  removed: number;
  playlists: number;
  failed: string[];
  bytes: number;
}

export const defaultIphone: IphoneSettings = { address: "", user: "", password: "", exclude: [] };

export function iphoneSettings(): IphoneSettings {
  return { ...defaultIphone, ...(get().settings.iphone ?? {}) };
}

export function setIphone(patch: Partial<IphoneSettings>) {
  updateSettings({ iphone: { ...iphoneSettings(), ...patch } });
}

/** A file or folder name the phone (and FTP) will take. */
function safeName(s: string, max = 110): string {
  const clean = s
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, "");
  return (clean || "Untitled").slice(0, max).trim();
}

function folderPath(folderId: string | undefined, folders: Folder[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let id = folderId;
  while (id && !seen.has(id)) {
    seen.add(id);
    const f = folders.find((x) => x.id === id);
    if (!f) break;
    out.unshift(safeName(f.name, 60));
    id = f.parentId;
  }
  return out;
}

const playable = (t: Track | undefined): t is Track => !!t && t.status === "downloaded" && !!t.filePath;

/** The playlists that go to the phone: all of them, minus the ones unticked. Liked Songs included. */
export function iphonePlaylists(): Playlist[] {
  const ex = new Set(iphoneSettings().exclude);
  return get().library.playlists.filter((p) => !ex.has(p.id));
}

export interface Plan {
  files: { local: string; remote: string }[];
  texts: { remote: string; content: string }[];
  songs: number;
  playlists: number;
}

export function buildPlan(): Plan {
  const { library } = get();
  const folders = library.folders ?? [];
  const lists = iphonePlaylists();

  // Songs: one file each, named "Artist - Title". Clashing names get a bit of the song's id.
  const songIds: string[] = [];
  const seen = new Set<string>();
  for (const p of lists)
    for (const e of p.entries) {
      const id = library.aliases?.[e.trackId] ?? e.trackId;
      if (!seen.has(id) && playable(library.tracks[id])) (seen.add(id), songIds.push(id));
    }
  songIds.sort();
  const remoteOf = new Map<string, string>();
  const taken = new Set<string>();
  for (const id of songIds) {
    const t = library.tracks[id];
    const m = effectiveMeta(t);
    const ext = (t.filePath!.split(".").pop() ?? "m4a").toLowerCase();
    let base = safeName(`${m.artists.join(", ") || "Unknown artist"} - ${m.title}`);
    if (taken.has(base.toLowerCase())) base = `${base} (${id.replace(/[^a-z0-9]/gi, "").slice(-6)})`;
    taken.add(base.toLowerCase());
    remoteOf.set(id, `Songs/${base}.${ext}`);
  }

  // Playlists: Playlists/<folders>/<name>.m3u8, in playlist order, with paths relative to it.
  const texts: Plan["texts"] = [];
  const usedPl = new Set<string>();
  for (const p of lists) {
    const dirs = ["Playlists", ...folderPath(p.folderId, folders)];
    let name = safeName(p.name);
    let path = `${dirs.join("/")}/${name}.m3u8`;
    for (let n = 2; usedPl.has(path.toLowerCase()); n++) path = `${dirs.join("/")}/${name} (${n}).m3u8`;
    usedPl.add(path.toLowerCase());
    const up = "../".repeat(dirs.length);
    const lines = ["#EXTM3U", `#PLAYLIST:${p.name.replace(/[\r\n]/g, " ")}`];
    for (const e of p.entries) {
      const id = library.aliases?.[e.trackId] ?? e.trackId;
      const remote = remoteOf.get(id);
      if (!remote) continue;
      const m = effectiveMeta(library.tracks[id]);
      lines.push(`#EXTINF:${Math.round(trackDuration(library.tracks[id]) / 1000) || -1},${`${m.artists.join(", ")} - ${m.title}`.replace(/[\r\n]/g, " ")}`);
      lines.push(up + remote);
    }
    texts.push({ remote: path, content: lines.join("\n") + "\n" });
  }
  return {
    files: songIds.map((id) => ({ local: library.tracks[id].filePath!, remote: remoteOf.get(id)! })),
    texts,
    songs: songIds.length,
    playlists: lists.length,
  };
}

function login() {
  const s = iphoneSettings();
  return { address: s.address, user: s.user, password: s.password };
}

export const iphone = {
  test: () => invoke<string>("iphone_test", { login: login() }),
  sync: (plan: Plan) => invoke<IphoneResult>("iphone_sync", { req: { login: login(), files: plan.files, texts: plan.texts } }),
  cancel: () => invoke<void>("iphone_cancel"),
  onProgress: (fn: (p: IphoneProgress) => void) => listen<IphoneProgress>("iphone://progress", (e) => fn(e.payload)),
};
