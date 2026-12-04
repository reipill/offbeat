// The same song under two ids. Spotify can give one recording several track ids (a single and
// the album, or a version for another country), so two devices syncing the same playlist can
// each have it under a different id. Those are treated as one song: everyone keeps the
// smallest id (so all devices pick the same one), and the other ids point to it.
import { effectiveMeta } from "./meta";
import type { Library, PlaylistEntry, Track } from "./types";

/** Title or artist in a form that matches across devices and scripts (Japanese included). */
export function normText(s: string): string {
  return s.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

const duration = (t: Track) => t.fileDurationMs ?? t.source.durationMs ?? 0;

/** True when two tracks are the same recording. */
export function sameSong(a: Track, b: Track): boolean {
  if (a.source.origin === "local" || b.source.origin === "local") return false;
  const ia = a.source.isrc;
  const ib = b.source.isrc;
  if (ia && ib) return ia.toUpperCase() === ib.toUpperCase();
  const ma = effectiveMeta(a);
  const mb = effectiveMeta(b);
  if (normText(ma.title) !== normText(mb.title)) return false;
  if (normText(ma.artists[0] ?? "") !== normText(mb.artists[0] ?? "")) return false;
  const da = duration(a);
  const db = duration(b);
  return !!da && !!db && Math.abs(da - db) <= 1500;
}

/** Groups of ids that are the same song (only groups with more than one id). */
export function duplicateGroups(lib: Library): string[][] {
  // Ids already merged into another (spare copies kept on disk) aren't grouped again.
  const tracks = Object.values(lib.tracks).filter((t) => t.source.origin !== "local" && !lib.aliases?.[t.id]);
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb);
  };
  for (const t of tracks) parent.set(t.id, t.id);
  // Bucket by ISRC and by title + artist so we don't compare every pair.
  const buckets = new Map<string, Track[]>();
  for (const t of tracks) {
    const m = effectiveMeta(t);
    const keys = [`n:${normText(m.title)}|${normText(m.artists[0] ?? "")}`];
    if (t.source.isrc) keys.push(`i:${t.source.isrc.toUpperCase()}`);
    for (const k of keys) {
      const list = buckets.get(k) ?? [];
      for (const o of list) if (sameSong(t, o)) union(t.id, o.id);
      list.push(t);
      buckets.set(k, list);
    }
  }
  const groups = new Map<string, string[]>();
  for (const t of tracks) {
    const r = find(t.id);
    groups.set(r, [...(groups.get(r) ?? []), t.id]);
  }
  return [...groups.values()].filter((g) => g.length > 1).map((g) => g.sort());
}

/** Follows aliases to the id this device uses for a song. */
export function canonicalId(lib: Library, id: string): string {
  let cur = id;
  for (let i = 0; i < 8 && lib.aliases?.[cur]; i++) cur = lib.aliases[cur];
  return cur;
}

/**
 * Merges duplicate songs into one id. Playlists keep one entry per song; a downloaded file
 * moves to the kept id if that one had none. Returns the updated library and the ids whose
 * own file is now a spare copy (to offer deleting).
 */
export function mergeDuplicates(lib: Library): { lib: Library; spare: string[] } {
  const groups = duplicateGroups(lib);
  if (!groups.length) return { lib, spare: [] };
  const tracks = { ...lib.tracks };
  const aliases = { ...(lib.aliases ?? {}) };
  const to = new Map<string, string>();
  const spare: string[] = [];
  for (const g of groups) {
    const keep = g[0];
    for (const other of g.slice(1)) {
      to.set(other, keep);
      aliases[other] = keep;
      const k = tracks[keep];
      const o = tracks[other];
      const kHas = !!k.filePath && k.status === "downloaded";
      const oHas = !!o.filePath && o.status === "downloaded";
      if (!kHas && oHas) {
        // The kept id takes over this device's file.
        tracks[keep] = { ...k, filePath: o.filePath, status: "downloaded", error: undefined, fileDurationMs: o.fileDurationMs, loudness: o.loudness, bpm: k.bpm ?? o.bpm, fromDevice: undefined };
        delete tracks[other];
      } else if (oHas) {
        spare.push(other); // two copies on disk: the other one is offered for deleting
      } else {
        delete tracks[other];
      }
    }
  }
  const playlists = lib.playlists.map((p) => {
    if (!p.entries.some((e) => to.has(e.trackId))) return p;
    const out: PlaylistEntry[] = [];
    const at = new Map<string, number>();
    for (const e of p.entries) {
      const id = to.get(e.trackId) ?? e.trackId;
      const i = at.get(id);
      if (i === undefined) {
        at.set(id, out.length);
        out.push(id === e.trackId ? e : { ...e, trackId: id, pos: undefined });
      } else {
        // Already there: keep one entry, keeping "ignored"/"added by hand" if either had it.
        out[i] = { ...out[i], ignored: out[i].ignored || e.ignored, manual: out[i].manual || e.manual };
      }
    }
    return { ...p, entries: out };
  });
  return { lib: { ...lib, tracks, playlists, aliases }, spare };
}
