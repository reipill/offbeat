// Yearly Recaps (like Spotify Wrapped). Built from listening stats on Dec 31 and kept forever.
import { genreOfSong, loadGenres, norm } from "./albums";
import { api } from "./api";
import { uid } from "./meta";
import { get, set } from "./store";
import type { Recap, RecapEntry } from "./types";
import { combinedYear } from "./devsync";

/**
 * The design new recaps are made with. Recaps remember their design, so changing this only
 * affects recaps made from now on. Recaps from before designs were recorded use the fallback.
 */
export const CURRENT_RECAP_DESIGN = "leather-1";
export const RECAP_DESIGN_FALLBACK = "leather-1";

interface RecapFile {
  recaps: Recap[];
  /** Years whose "your recap is ready" popup was already shown. */
  announced: number[];
}

let announced: number[] = [];

export async function loadRecaps() {
  try {
    const raw = await api.loadJson("recaps");
    if (raw) {
      const f = JSON.parse(raw) as RecapFile;
      announced = f.announced ?? [];
      set({ recaps: f.recaps ?? [] });
    }
  } catch {
    /* ignore */
  }
}

function saveRecaps() {
  const f: RecapFile = { recaps: get().recaps, announced };
  api.saveJson("recaps", JSON.stringify(f)).catch(() => {});
}

export async function buildRecap(year: number, dev = false): Promise<Recap> {
  await loadGenres();
  // Listening from all your devices adds up.
  const y = combinedYear(String(year));
  const tracks = y ? Object.entries(y.tracks) : [];
  const meta = y?.meta ?? {};
  const totalMs = tracks.reduce((a, [, ms]) => a + ms, 0);

  const topTracks: RecapEntry[] = tracks
    .filter(([id]) => meta[id])
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([id, ms]) => ({ name: meta[id].title, sub: meta[id].artists.join(", "), cover: meta[id].cover, ms, trackId: id }));

  const artistMs = new Map<string, { name: string; ms: number; cover?: string; best: number }>();
  const albumMs = new Map<string, { name: string; sub: string; ms: number; cover?: string }>();
  const genreMs = new Map<string, number>();
  for (const [id, ms] of tracks) {
    const m = meta[id];
    if (!m) continue;
    const a = m.artists[0];
    if (a) {
      const k = norm(a);
      const cur = artistMs.get(k) ?? { name: a, ms: 0, cover: m.cover, best: 0 };
      cur.ms += ms;
      if (ms > cur.best && m.cover) {
        cur.best = ms;
        cur.cover = m.cover;
      }
      artistMs.set(k, cur);
      const g = genreOfSong(m);
      if (g) genreMs.set(g, (genreMs.get(g) ?? 0) + ms);
    }
    if (m.album) {
      const k = `${norm(m.albumArtist || a || "")}|${norm(m.album)}`;
      const cur = albumMs.get(k) ?? { name: m.album, sub: m.albumArtist || a || "", ms: 0, cover: m.cover };
      cur.ms += ms;
      albumMs.set(k, cur);
    }
  }
  const topArtists = [...artistMs.values()].sort((a, b) => b.ms - a.ms).slice(0, 5).map((a) => ({ name: a.name, cover: a.cover, ms: a.ms }));
  const topAlbums = [...albumMs.values()].sort((a, b) => b.ms - a.ms).slice(0, 5);
  const genreTotal = [...genreMs.values()].reduce((a, b) => a + b, 0) || 1;
  const topGenres = [...genreMs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, ms]) => ({ name, share: ms / genreTotal }));
  const days = Object.entries(y?.days ?? {});
  const topDay = days.sort((a, b) => b[1] - a[1])[0];
  const hours = y?.hours ?? Array(24).fill(0);
  const peakHour = hours.indexOf(Math.max(...hours));

  return {
    id: uid(),
    year,
    createdAt: new Date().toISOString(),
    design: CURRENT_RECAP_DESIGN,
    dev: dev || undefined,
    totalMs,
    songCount: tracks.length,
    artistCount: artistMs.size,
    daysListened: days.filter(([, ms]) => ms > 60000).length,
    topTracks,
    topArtists,
    topAlbums,
    topGenres,
    months: y?.months ?? Array(12).fill(0),
    topDay: topDay ? { date: topDay[0], ms: topDay[1] } : undefined,
    peakHour: peakHour < 0 ? 20 : peakHour,
  };
}

/** The recap year that is "out" right now: from Dec 31 through Jan 4 (shown on Home's banner). */
export function recapSeason(d = new Date()): number | null {
  if (d.getMonth() === 11 && d.getDate() === 31) return d.getFullYear();
  if (d.getMonth() === 0 && d.getDate() <= 4) return d.getFullYear() - 1;
  return null;
}

export function officialRecap(year: number): Recap | undefined {
  return get().recaps.find((r) => r.year === year && !r.dev);
}

/** Called on startup and every so often: makes the recap on Dec 31 and announces it once. */
export async function checkRecapSeason() {
  const year = recapSeason();
  if (year == null) return;
  if (!officialRecap(year)) {
    const y = combinedYear(String(year));
    if (!y || !Object.keys(y.tracks).length) return;
    const r = await buildRecap(year);
    set((s) => ({ recaps: [...s.recaps, r] }));
    saveRecaps();
  }
  if (!announced.includes(year) && !get().dialog) {
    announced.push(year);
    saveRecaps();
    set({ dialog: { kind: "recapReady", year } });
  }
}

/** Developer setting: make a recap of this year so far (not available in release builds). */
export async function makeDevRecap() {
  const r = await buildRecap(new Date().getFullYear(), true);
  set((s) => ({ recaps: [...s.recaps, r], recapOpen: r }));
  saveRecaps();
}

export function deleteRecap(id: string) {
  const r = get().recaps.find((x) => x.id === id);
  if (!r?.dev) return;
  set((s) => ({ recaps: s.recaps.filter((x) => x.id !== id) }));
  saveRecaps();
}

export function showRecapPopupNow() {
  const year = new Date().getFullYear();
  set({ dialog: { kind: "recapReady", year } });
}
