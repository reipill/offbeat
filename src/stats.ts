// Listening stats: minutes per song per year, plus what was played recently.
// Saved to stats.json in the app data folder.
import { api } from "./api";
import { effectiveMeta } from "./meta";
import { plug } from "./plugins";
import { get, getTrack, set } from "./store";
import type { RecentItem, Stats, YearStats } from "./types";
import { combinedYears, combinedYear, recordPlay } from "./devsync";

const emptyYear = (): YearStats => ({ tracks: {}, months: Array(12).fill(0), days: {}, hours: Array(24).fill(0), meta: {} });

export async function loadStats() {
  try {
    const raw = await api.loadJson("stats");
    if (raw) {
      const s = JSON.parse(raw) as Stats;
      set({ stats: { version: 1, years: s.years ?? {}, recent: s.recent ?? [], played: s.played ?? [] } });
    }
  } catch {
    /* start fresh */
  }
}

let saveTimer: number | undefined;
function save() {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    api.saveJson("stats", JSON.stringify(get().stats)).catch(() => {});
  }, 2000);
}

function dayKey(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Listening time is buffered and written every few seconds instead of on every timeupdate.
let pending: { id: string; ms: number } | null = null;

export function addListen(trackId: string, ms: number) {
  if (!trackId || ms <= 0) return;
  if (pending && pending.id !== trackId) flushListen();
  pending = pending ? { id: trackId, ms: pending.ms + ms } : { id: trackId, ms };
  if (pending.ms >= 5000) flushListen();
}

export function flushListen() {
  if (!pending) return;
  const { id, ms } = pending;
  pending = null;
  const t = getTrack(id);
  const now = new Date();
  const year = String(now.getFullYear());
  set((s) => {
    const y: YearStats = s.stats.years[year] ? structuredClone(s.stats.years[year]) : emptyYear();
    y.tracks[id] = (y.tracks[id] ?? 0) + ms;
    y.months[now.getMonth()] += ms;
    const dk = dayKey(now);
    y.days[dk] = (y.days[dk] ?? 0) + ms;
    y.hours[now.getHours()] += ms;
    if (t) {
      const m = effectiveMeta(t);
      y.meta[id] = { title: m.title, artists: m.artists, album: m.album, albumArtist: m.albumArtist, cover: m.coverUrl || undefined, genre: m.genre || undefined };
    }
    return { stats: { ...s.stats, years: { ...s.stats.years, [year]: y } } };
  });
  save();
  // Other devices add this to their recap (when this device is in a sync group).
  recordPlay(id, ms, now);
}

/** Turns a player context id into a "recently played" item. */
export function contextToRecent(contextId: string | null, trackId: string): Pick<RecentItem, "kind" | "id"> | null {
  if (!contextId) return null;
  if (contextId === "mood" || contextId === "profile" || contextId.startsWith("tape:")) return { kind: "track", id: trackId };
  if (contextId === "search" || contextId === "queue" || contextId === "recap" || contextId === "recent" || contextId.startsWith("artist:")) return { kind: "track", id: trackId };
  if (contextId === "all") return { kind: "all", id: "all" };
  if (contextId === "discover") return { kind: "discover", id: "discover" };
  if (contextId.startsWith("album:")) return { kind: "album", id: contextId.slice(6) };
  if (contextId.startsWith("mix:")) return { kind: "mix", id: contextId.slice(4) };
  return { kind: "playlist", id: contextId };
}

/** How many songs "Recently played" keeps. */
export const PLAYED_KEEP = 40;

/** Puts a song at the top of "Recently played". */
export function recordPlayed(trackId: string) {
  if (!trackId) return;
  const at = new Date().toISOString();
  set((s) => {
    const rest = (s.stats.played ?? []).filter((p) => p.id !== trackId);
    return { stats: { ...s.stats, played: [{ id: trackId, at }, ...rest].slice(0, PLAYED_KEEP) } };
  });
  save();
}

export function recordContext(contextId: string | null, trackId: string) {
  const item = contextToRecent(contextId, trackId);
  if (!item) return;
  plug("cover-wear")?.keepDust(contextId);
  const at = new Date().toISOString();
  set((s) => {
    const prev = s.stats.recent.find((r) => r.kind === item.kind && r.id === item.id);
    const rest = s.stats.recent.filter((r) => r !== prev);
    const next: RecentItem = { ...item, at, count: (prev?.count ?? 0) + 1, total: (prev?.total ?? prev?.count ?? 0) + 1 };
    return { stats: { ...s.stats, recent: [next, ...rest].slice(0, 200) } };
  });
  save();
}

/** Total listening per track across all years (for Discover Weekly seeds and "songs you enjoy"). */
export function lifetimeTrackMs(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const year of combinedYears()) {
    for (const [id, ms] of Object.entries(combinedYear(year)?.tracks ?? {})) out[id] = (out[id] ?? 0) + ms;
  }
  return out;
}

window.addEventListener("beforeunload", () => {
  // Closed before the history was loaded: saving now would replace it with nothing.
  if (!get().ready) return;
  flushListen();
  api.saveJson("stats", JSON.stringify(get().stats)).catch(() => {});
});
