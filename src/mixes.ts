// Daily Mixes: six mixes of the user's own downloaded songs, grouped by genre or mood,
// reshuffled every day. Discover Weekly: new music streamed from YouTube Music radios
// seeded from the songs the user listens to most, refreshed every week.
import { genreOf, norm } from "./albums";
import { api, errText } from "./api";
import { knownBpm } from "./analysis";
import { effectiveMeta } from "./meta";
import { lifetimeTrackMs } from "./stats";
import { get, set } from "./store";
import { trackFromYoutube } from "./sources";
import type { Library, MatchCandidate, Track } from "./types";

// ------------------------------------------------------------------ seeded random

function seedOf(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
export function rng(seed: string) {
  let a = seedOf(seed);
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function seededShuffle<T>(arr: T[], seed: string): T[] {
  const r = rng(seed);
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function todayKey(d = new Date()) {
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export function weekKey(d = new Date()) {
  // ISO week: weeks start Monday.
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear();
  const w = Math.ceil(((t.getTime() - Date.UTC(y, 0, 1)) / 86400000 + 1) / 7);
  return `${y}-W${String(w).padStart(2, "0")}`;
}

// ------------------------------------------------------------------ daily mixes

export interface Mix {
  index: number;
  title: string;
  label: string;
  trackIds: string[];
  artists: string[];
  covers: string[];
}

let mixCache: { key: string; lib: Library; mixes: Mix[] } | null = null;

// Today's mixes are saved the first time they're made, so they stay the same all day even as
// genres and tempos get filled in. A new set is made at the start of the next day.
let frozen: { day: string; mixes: { label: string; trackIds: string[] }[] } | null = null;

export async function loadFrozenMixes() {
  try {
    const raw = await api.cacheRead("mixes", "today");
    if (raw) frozen = JSON.parse(raw);
  } catch {
    frozen = null;
  }
}

export function forgetFrozenMixes() {
  frozen = null;
  mixCache = null;
}

function fromFrozen(lib: Library, f: NonNullable<typeof frozen>): Mix[] {
  // Songs only leave a mix if they're gone from the library; a song being re-downloaded stays.
  return f.mixes
    .map((m, i) => {
      const ids = m.trackIds.filter((id) => lib.tracks[id]);
      return describe(lib, i, m.label, ids);
    })
    .filter((m) => m.trackIds.length > 0);
}

/** Songs are being downloaded or imported right now. */
function libraryBusy(lib: Library) {
  return Object.values(lib.tracks).some((t) => ["queued", "searching", "downloading", "tagging"].includes(t.status));
}

function describe(lib: Library, i: number, label: string, ids: string[]): Mix {
  const artistCount = new Map<string, number>();
  for (const id of ids) {
    const a = effectiveMeta(lib.tracks[id]).artists[0];
    if (a) artistCount.set(a, (artistCount.get(a) ?? 0) + 1);
  }
  const artists = [...artistCount.entries()].sort((a, b) => b[1] - a[1]).map(([a]) => a);
  const covers = [...new Set(ids.map((id) => effectiveMeta(lib.tracks[id]).coverUrl).filter(Boolean))].slice(0, 4);
  return { index: i, title: `Daily Mix ${String(i + 1).padStart(2, "0")}`, label, trackIds: ids, artists, covers };
}

function playableTracks(lib: Library): Track[] {
  return Object.values(lib.tracks).filter((t) => t.status === "downloaded" && !!t.filePath);
}

function moodOf(t: Track): string | null {
  const bpm = knownBpm(t.id);
  if (!bpm) return null;
  if (bpm >= 128) return "High energy";
  if (bpm >= 108) return "Upbeat";
  if (bpm < 88) return "Chill";
  return null;
}

function decadeOf(t: Track): string | null {
  const y = parseInt(effectiveMeta(t).year, 10);
  if (!y || y < 1950) return null;
  return `${Math.floor(y / 10) * 10}s`;
}

export function dailyMixes(lib: Library = get().library, _genreVersion = 0): Mix[] {
  const day = todayKey();
  if (mixCache && mixCache.key === day && mixCache.lib === lib) return mixCache.mixes;
  if (frozen?.day === day) {
    const mixes = fromFrozen(lib, frozen);
    mixCache = { key: day, lib, mixes };
    return mixes;
  }
  // Today's set is made once and then kept until tomorrow. While songs are still downloading,
  // keep showing yesterday's set (or none) instead of rebuilding with every finished song.
  if (libraryBusy(lib)) {
    const mixes = frozen ? fromFrozen(lib, frozen) : [];
    mixCache = { key: day, lib, mixes };
    return mixes;
  }
  const tracks = playableTracks(lib);
  if (tracks.length < 4) return [];

  // Candidate groups: genres first, then moods (from tempo), then decades.
  const groups = new Map<string, Track[]>();
  const add = (label: string | null | undefined, t: Track) => {
    if (!label) return;
    const g = groups.get(label) ?? [];
    g.push(t);
    groups.set(label, g);
  };
  for (const t of tracks) add(genreOf(effectiveMeta(t).artists[0]), t);
  const genreLabels = [...groups.keys()];
  for (const t of tracks) add(moodOf(t), t);
  for (const t of tracks) add(decadeOf(t), t);

  const minSize = Math.min(8, Math.max(3, Math.floor(tracks.length / 6)));
  const ranked = [...groups.entries()]
    .filter(([, g]) => g.length >= minSize)
    .sort((a, b) => {
      // Genres outrank moods and decades; within a kind, bigger groups first, with a daily wobble.
      const ka = genreLabels.includes(a[0]) ? 0 : 1;
      const kb = genreLabels.includes(b[0]) ? 0 : 1;
      if (ka !== kb) return ka - kb;
      const r = rng(day + a[0] + b[0]);
      return b[1].length - a[1].length + (r() - 0.5) * 6;
    });

  const chosen: { label: string; tracks: Track[] }[] = [];
  for (const [label, g] of ranked) {
    if (chosen.length >= 6) break;
    // Skip groups that are almost the same songs as one already chosen.
    const ids = new Set(g.map((t) => t.id));
    const dup = chosen.some((c) => c.tracks.filter((t) => ids.has(t.id)).length > 0.85 * Math.min(c.tracks.length, g.length));
    if (!dup) chosen.push({ label, tracks: g });
  }
  // Not enough distinct groups: fill with differently seeded slices of everything.
  let filler = 0;
  while (chosen.length < 6 && filler < 6) {
    const pool = seededShuffle(tracks, `${day}-fill-${filler}`);
    chosen.push({ label: filler === 0 ? "A bit of everything" : "Deep cuts", tracks: pool.slice(0, Math.min(50, Math.max(10, Math.floor(tracks.length / 2)))) });
    filler++;
  }

  const mixes = chosen.slice(0, 6).map((c, i): Mix => {
    const ordered = seededShuffle(c.tracks, `${day}-${c.label}-${i}`).slice(0, 50);
    return describe(lib, i, c.label, ordered.map((t) => t.id));
  });
  frozen = { day, mixes: mixes.map((m) => ({ label: m.label, trackIds: m.trackIds })) };
  api.cacheWrite("mixes", "today", JSON.stringify(frozen)).catch(() => {});
  mixCache = { key: day, lib, mixes };
  return mixes;
}

// ------------------------------------------------------------------ discover weekly

export interface DiscoverState {
  week: string;
  loading: boolean;
  error?: string;
  items: MatchCandidate[];
}

let discover: DiscoverState = { week: "", loading: false, items: [] };
let listeners: (() => void)[] = [];
export function getDiscover() {
  return discover;
}
export function onDiscover(fn: () => void) {
  listeners.push(fn);
  return () => {
    listeners = listeners.filter((f) => f !== fn);
  };
}
function setDiscover(d: DiscoverState) {
  discover = d;
  registerStreams(d.items);
  listeners.forEach((f) => f());
}

/** Discover songs become playable "streams" (not saved to the library). */
function registerStreams(items: MatchCandidate[]) {
  const s = get().streams;
  const add: Record<string, Track> = {};
  for (const c of items) {
    const st = trackFromYoutube(c);
    if (s[st.id]) continue;
    add[st.id] = { id: st.id, source: st, fallback: {}, overrides: {}, status: "pending", addedAt: new Date().toISOString(), match: { videoId: c.videoId, title: c.title, channel: c.channel, manual: true } };
  }
  if (Object.keys(add).length) set((st) => ({ streams: { ...st.streams, ...add } }));
}

function libraryFingerprints(lib: Library) {
  const vids = new Set<string>();
  const names = new Set<string>();
  for (const t of Object.values(lib.tracks)) {
    if (t.match?.videoId) vids.add(t.match.videoId);
    if (t.id.startsWith("yt:")) vids.add(t.id.slice(3));
    const m = effectiveMeta(t);
    names.add(norm(m.title));
  }
  return { vids, names };
}

/** Loads this week's Discover Weekly (cached), building it if needed. */
export async function loadDiscover(force = false) {
  const week = weekKey();
  if (!force && (discover.loading || (discover.week === week && discover.items.length))) return;
  setDiscover({ week, loading: true, items: discover.week === week ? discover.items : [] });
  try {
    if (!force) {
      const cached = await api.cacheRead("discover", week.replace("-", "_")).catch(() => null);
      if (cached) {
        const items: MatchCandidate[] = JSON.parse(cached);
        setDiscover({ week, loading: false, items: get().settings.filterAiDiscover ? items.filter((c) => !looksAiMade(c)) : items });
        return;
      }
    }
    const items = await buildDiscover();
    // A new week: last week's previews are deleted.
    await api.cacheClear("streams").catch(() => {});
    await api.cacheWrite("discover", week.replace("-", "_"), JSON.stringify(items)).catch(() => {});
    setDiscover({ week, loading: false, items });
  } catch (e) {
    setDiscover({ week, loading: false, items: [], error: errText(e) });
  }
}

/**
 * Best-effort guess that a song was made with AI, from its title and channel. Catches the
 * common labels ("AI cover", "Suno", "AI generated", channels named "... AI Music").
 */
function looksAiMade(c: MatchCandidate): boolean {
  const text = `${c.title} ${c.channel ?? ""}`;
  return (
    /\b(suno|udio|riffusion|boomy|mubert|soundraw|aiva)\b/i.test(text) ||
    /\bA\.?I\.?[\s-]*(generated|made|created|cover|covers|song|songs|music|version|remix|vocals?|voice|singer|band|artist|lofi|lo-fi)\b/i.test(text) ||
    /\b(made|generated|created|produced|written|sung)\s+(with|by|using)\s+(an\s+)?(AI|A\.I\.|artificial intelligence)\b/i.test(text) ||
    /\bartificial intelligence\b/i.test(text) ||
    /[([]\s*A\.?I\.?\s*[)\]]/.test(c.title) ||
    /\bAI\b/.test(c.channel ?? "")
  );
}

async function buildDiscover(): Promise<MatchCandidate[]> {
  const { library, settings } = get();
  const all = Object.values(library.tracks).filter((t) => t.status === "downloaded");
  if (!all.length) throw new Error("Add some music first. Discover Weekly is built from what you listen to.");
  const listened = lifetimeTrackMs();
  // Seeds: most-listened songs, with some randomness so each week differs.
  const r = rng(weekKey());
  const ranked = all
    .map((t) => ({ t, w: (listened[t.id] ?? 0) / 60000 + 1 + r() * 4 }))
    .sort((a, b) => b.w - a.w)
    .slice(0, 40);
  const seeds = seededShuffle(ranked, weekKey()).slice(0, 8).map((x) => x.t);
  const { vids, names } = libraryFingerprints(library);

  // Each seed gives a YouTube Music radio; a few are fetched at a time.
  const radioFor = async (seed: Track): Promise<MatchCandidate[]> => {
    let vid = seed.match?.videoId ?? (seed.id.startsWith("yt:") ? seed.id.slice(3) : undefined);
    const m = effectiveMeta(seed);
    if (!vid) {
      // Imported files have no YouTube id yet: find the song once.
      try {
        const res = await api.searchMatches({ search: `${m.artists.join(", ")} - ${m.title}`, title: m.title, artists: m.artists, durationMs: seed.source.durationMs || null }, settings.ytDlpPath, 3);
        vid = res[0]?.videoId;
      } catch {
        return [];
      }
    }
    if (!vid) return [];
    try {
      const radio = await api.ytList(`https://www.youtube.com/watch?v=${vid}&list=RDAMVM${vid}`, settings.ytDlpPath, 30);
      return radio.filter((c) => c.videoId !== vid);
    } catch {
      return [];
    }
  };
  const lists: MatchCandidate[][] = [];
  for (let i = 0; i < seeds.length; i += 4) {
    const batch = await Promise.all(seeds.slice(i, i + 4).map(radioFor));
    lists.push(...batch.filter((l) => l.length));
  }
  if (!lists.length) throw new Error("Couldn't reach YouTube Music. Check that yt-dlp is installed and up to date.");

  // Interleave the radios, skipping songs the user already has and non-song lengths.
  const out: MatchCandidate[] = [];
  const seen = new Set<string>();
  const artistCount = new Map<string, number>();
  for (let i = 0; out.length < 45 && lists.some((l) => l.length > i); i++) {
    for (const l of lists) {
      const c = l[i];
      if (!c || seen.has(c.videoId) || vids.has(c.videoId)) continue;
      seen.add(c.videoId);
      if (c.durationSec && (c.durationSec < 75 || c.durationSec > 600)) continue;
      const st = trackFromYoutube(c);
      if (names.has(norm(st.title))) continue;
      if (/\b(full album|playlist|mix 20|1 hour|hour loop|compilation)\b/i.test(c.title)) continue;
      if (settings.filterAiDiscover && looksAiMade(c)) continue;
      const a = norm(st.artists[0] ?? "");
      if ((artistCount.get(a) ?? 0) >= 3) continue;
      artistCount.set(a, (artistCount.get(a) ?? 0) + 1);
      out.push(c);
      if (out.length >= 45) break;
    }
  }
  return out;
}
