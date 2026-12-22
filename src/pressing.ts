// Rare pressings: songs and playlists (albums too) earn a rarer record the more they're played, and
// a song's own record slowly takes the colors of its cover (drawn by components/Pressing.tsx).
//
// Plays of a song are its listening time divided by its length, over every device and year, so
// skips hardly count. For playlists it's the number of songs played from them.
import { effectiveMeta, trackDuration } from "./meta";
import { getTrack, toast, useStore, type AppState } from "./store";
import { wearTotal } from "./wear";

export const TIERS = ["Coal", "Copper", "Iron", "Silver", "Gold", "Rose gold", "Sapphire", "Diamond", "Emerald", "Ruby", "Platinum"];
export const SONG_PLAYS = [5, 15, 30, 50, 80, 120, 175, 250, 350, 500, 750];
export const LIST_PLAYS = [25, 75, 150, 300, 500, 800, 1200, 1800, 2600, 3700, 5000];

/** 0: none yet, 1: coal, … 11: platinum. */
const tierOf = (plays: number, steps: number[]) => steps.filter((n) => plays >= n).length;

/** Listening per song, all years and devices together. Added up again only when it changed. */
let sum: { years: unknown; remote: unknown; ms: Map<string, number> } | null = null;
function listened(s: AppState): Map<string, number> {
  if (sum && sum.years === s.stats.years && sum.remote === s.remoteStats) return sum.ms;
  const ms = new Map<string, number>();
  for (const y of [...Object.values(s.stats.years), ...Object.values(s.remoteStats)]) for (const [id, n] of Object.entries(y?.tracks ?? {})) ms.set(id, (ms.get(id) ?? 0) + n);
  sum = { years: s.stats.years, remote: s.remoteStats, ms };
  return ms;
}

function songPlays(s: AppState, id: string): number {
  const dev = s.devPress[`s|${id}`] ?? s.devPress["s|*"];
  if (dev !== undefined) return dev;
  const t = s.library.tracks[id] ?? s.streams[id];
  const long = t ? trackDuration(t) : 0;
  return long > 0 ? (listened(s).get(id) ?? 0) / long : 0;
}

/** `target` as in wear.ts; kind and id as in "recently played", whose count covers plays from before wear was counted. */
function listPlays(s: AppState, target: string | null, kind: "playlist" | "album", id: string): number {
  if (!target) return 0;
  const dev = s.devPress[target] ?? s.devPress["l|*"];
  if (dev !== undefined) return dev;
  const r = s.stats.recent.find((x) => x.kind === kind && x.id === id);
  return Math.max(wearTotal(s.library.wear?.[target]), r?.total ?? r?.count ?? 0);
}

export const useSongTier = (id: string | undefined) => useStore((s) => (id ? tierOf(songPlays(s, id), SONG_PLAYS) : 0));
export const useListTier = (target: string | null, kind: "playlist" | "album", id: string) => useStore((s) => tierOf(listPlays(s, target, kind, id), LIST_PLAYS));
/** In half plays, so the record isn't redrawn all the time. */
export const useSongPlays = (id: string | undefined) => useStore((s) => (id ? Math.floor(songPlays(s, id) * 2) / 2 : 0));

/** Says so when the playing song reaches a rarer pressing. */
export function initPressings() {
  let id: string | undefined;
  let tier = 0;
  useStore.subscribe((s, prev) => {
    const now = s.player.queue[s.player.index];
    if (now === id && s.stats.years === prev.stats.years) return;
    const t = now ? tierOf(songPlays(s, now), SONG_PLAYS) : 0;
    const up = now === id && t > tier && !Object.keys(s.devPress).length;
    id = now;
    tier = t;
    const track = getTrack(now);
    if (up && track) window.setTimeout(() => toast(`${effectiveMeta(track).title} is now a ${TIERS[t - 1].toLowerCase()} pressing`));
  });
}
