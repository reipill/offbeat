// Counts the songs played from each playlist and album. The Cover Wear plugin wears covers down by
// it and Rare Pressings awards records for it, but it's always counted, so nothing is lost while
// they're off or not installed.
//
// Each device counts its own plays, and the total is the sum of the counts. Counts only go up, so
// syncing them between devices can't add the same play twice.
import { get, mutateLibrary } from "./store";
import { syncIdOf } from "./devsync";
import { plug } from "./plugins";
import type { Library, WearRecord } from "./types";

/** "p|<playlist's shared id>" or "a|<album key>": the same on every device. */
export function wearTarget(contextId: string | null, lib: Library = get().library): string | null {
  if (!contextId) return null;
  if (contextId.startsWith("album:")) return `a|${contextId.slice(6)}`;
  const p = lib.playlists.find((x) => x.id === contextId);
  return p ? `p|${syncIdOf(p)}` : null;
}

export const wearTotal = (r: WearRecord | undefined) => (r ? Object.values(r.n).reduce((a, b) => a + b, 0) : 0);

/** Every song ever played from it, on all devices (for the rare pressings). */
export const playsTotal = (r: WearRecord | undefined) => wearTotal(r) + Object.values(r?.o ?? {}).reduce((a, b) => a + b, 0);

// ------------------------------------------------------------------ counting listens

let heard = { key: "", ms: 0, counted: false };

/** Called with real listening time. A song counts once it has played for 30 s (or half of it). */
export function wearListen(trackId: string, ms: number) {
  const s = get();
  const key = `${s.player.contextId}|${trackId}`;
  if (heard.key !== key) heard = { key, ms: 0, counted: false };
  heard.ms += ms;
  const dur = (s.player.duration || 180) * 1000;
  if (!heard.counted && heard.ms >= Math.min(30_000, dur / 2)) {
    heard.counted = true;
    const target = wearTarget(s.player.contextId);
    if (target) addPlay(target, !!plug("cover-wear"));
  } else if (heard.counted && heard.ms >= dur * 0.98) {
    heard = { key, ms: 0, counted: false }; // on repeat: the next time round counts again
  }
}

/** The name this device counts under. Before device sync has an id, plays wait under "here". */
const myId = () => get().sync?.me || "here";

/**
 * Before wear was counted, each device only kept its own number of songs played from a playlist.
 * Those are added to the counts that sync, once, so pressings are the same everywhere.
 */
export function addOldPlays() {
  if (get().library.oldPlays) return;
  const lib = get().library;
  const wear = { ...lib.wear };
  for (const r of get().stats.recent) {
    if (r.kind !== "playlist" && r.kind !== "album") continue;
    const target = wearTarget(r.kind === "album" ? `album:${r.id}` : r.id, lib);
    if (!target) continue;
    const cur = wear[target] ?? { n: {}, rep: {} };
    const mine = (cur.n.here ?? 0) + (cur.n[myId()] ?? 0);
    const old = (r.total ?? r.count ?? 0) - mine;
    if (old > 0) wear[target] = { ...cur, o: { ...cur.o, here: (cur.o?.here ?? 0) + old } };
  }
  mutateLibrary((l) => ({ ...l, wear, oldPlays: true }));
}

/** Counts waiting under "here" move to this device's own name. */
export function claim(counts: Record<string, number> | undefined, me: string | undefined): Record<string, number> {
  const out = { ...counts };
  if (me && me !== "here" && out.here) {
    out[me] = (out[me] ?? 0) + out.here;
    delete out.here;
  }
  return out;
}

function addPlay(target: string, wears: boolean) {
  const me = myId();
  mutateLibrary((lib) => {
    const cur = lib.wear?.[target] ?? { n: {}, rep: {} };
    const n = claim(cur.n, me);
    const o = claim(cur.o, me);
    const to = wears ? n : o;
    to[me] = (to[me] ?? 0) + 1;
    return { ...lib, wear: { ...lib.wear, [target]: { ...cur, n, o, d: cur.w && cur.w.at > (cur.d ?? 0) ? cur.d : Date.now() } } };
  });
}

/** Forgets wear of playlists that no longer exist. */
export function pruneWear() {
  const lib = get().library;
  if (!lib.wear) return;
  const keep = new Set(lib.playlists.map((p) => `p|${syncIdOf(p)}`));
  const gone = Object.keys(lib.wear).filter((k) => k.startsWith("p|") && !keep.has(k));
  if (!gone.length) return;
  mutateLibrary((l) => ({ ...l, wear: Object.fromEntries(Object.entries(l.wear ?? {}).filter(([k]) => !gone.includes(k))) }));
}
