// Cobwebs and dust bunnies: playlists and albums nobody has played for a long time gather them.
// They're brushed off with the mouse on its own page, which starts the clock again. Everywhere else
// they're only shown.
import { useMemo } from "react";
import { wearTarget } from "./wear";
import { get, mutateLibrary, set, useStore } from "./store";

const DAY = 86400_000;
/** The first web shows up after this many days, and it's completely covered after the second. */
const FROM = 30;
const FULL = 150;

export interface Dusty {
  target: string | null;
  kind: "playlist" | "album";
  id: string;
  /** When it was made or saved, for ones never played. Without it they stay clean. */
  born?: string;
}

type Record = { d?: number; w?: { v: number; at: number } } | undefined;
/** 0 (clean) to 1 (completely covered), in steps. */
function levelOf(rec: Record, recent: { kind: string; id: string; at: string }[], kind: string, id: string, born?: string): number {
  if (rec?.w && rec.w.at > (rec.d ?? 0)) return rec.w.v;
  const played = recent.find((r) => r.kind === kind && r.id === id)?.at;
  const last = Math.max(rec?.d ?? 0, played ? Date.parse(played) : 0, born ? Date.parse(born) : 0);
  if (!last) return 0;
  const days = (Date.now() - last) / DAY;
  return days < FROM ? 0 : Math.max(0.15, Math.min(1, Math.round(((days - FROM) / (FULL - FROM)) * 20) / 20));
}

export function useDust(d: Dusty): number {
  const on = useStore((s) => s.settings.dust);
  const dev = useStore((s) => (d.target ? s.devDust[d.target] ?? s.devDust["*"] : undefined));
  const rec = useStore((s) => (d.target ? s.library.wear?.[d.target] : undefined));
  const recent = useStore((s) => s.stats.recent);
  return useMemo(() => (!on || !d.target ? 0 : dev ?? levelOf(rec, recent, d.kind, d.id, d.born)), [on, dev, rec, recent, d.target, d.kind, d.id, d.born]);
}

/** Something is about to be played from here. The cobwebs it already has stay until they're brushed off. */
export function keepDust(contextId: string | null) {
  const { library: lib, stats, settings } = get();
  const target = wearTarget(contextId, lib);
  if (!target || !contextId || !settings.dust) return;
  const album = contextId.startsWith("album:");
  const id = album ? contextId.slice(6) : contextId;
  const born = album ? lib.savedAlbums?.find((a) => a.key === id)?.savedAt : lib.playlists.find((p) => p.id === id)?.createdAt;
  const rec = lib.wear?.[target];
  const v = levelOf(rec, stats.recent, album ? "album" : "playlist", id, born);
  if (!v || (rec?.w && rec.w.at > (rec.d ?? 0))) return;
  mutateLibrary((l) => ({ ...l, wear: { ...l.wear, [target]: { ...(l.wear?.[target] ?? { n: {}, rep: {} }), w: { v, at: Date.now() } } } }));
}

/** All brushed off. */
export function dustOff(target: string) {
  const dev = get().devDust;
  if (dev[target] !== undefined || dev["*"] !== undefined) return set({ devDust: { ...dev, [target]: 0 } });
  mutateLibrary((lib) => ({ ...lib, wear: { ...lib.wear, [target]: { ...(lib.wear?.[target] ?? { n: {}, rep: {} }), d: Date.now(), w: undefined } } }));
}
