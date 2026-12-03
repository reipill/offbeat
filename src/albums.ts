// Albums built from the library, full tracklists (iTunes Search API, free, no key),
// and artist genres for the Daily Mixes and recaps.
import { api } from "./api";
import { effectiveMeta, hueOf } from "./meta";
import { get } from "./store";
import type { Library, Track } from "./types";

export interface AlbumInfo {
  key: string;
  name: string;
  artist: string;
  cover?: string;
  year?: string;
  trackIds: string[];
}

export function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/\s*[([](feat|ft|with|remaster|deluxe|explicit|clean)[^)\]]*[)\]]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function albumKeyOf(t: Track): string | null {
  const m = effectiveMeta(t);
  if (!m.album) return null;
  return `${norm(m.albumArtist || m.artists[0] || "")}|${norm(m.album)}`;
}

let cacheLib: Library | null = null;
let cacheAlbums: Map<string, AlbumInfo> = new Map();

/** Albums the user has at least one downloaded song from. */
export function libraryAlbums(lib: Library = get().library): Map<string, AlbumInfo> {
  if (lib === cacheLib) return cacheAlbums;
  const map = new Map<string, AlbumInfo>();
  for (const t of Object.values(lib.tracks)) {
    if (t.status !== "downloaded" || !t.filePath) continue;
    const key = albumKeyOf(t);
    if (!key) continue;
    const m = effectiveMeta(t);
    let a = map.get(key);
    if (!a) {
      a = { key, name: m.album, artist: m.albumArtist || m.artists[0] || "Unknown artist", cover: m.coverUrl || undefined, year: m.year || undefined, trackIds: [] };
      map.set(key, a);
    }
    a.trackIds.push(t.id);
    if (!a.cover && m.coverUrl) a.cover = m.coverUrl;
  }
  for (const a of map.values()) {
    a.trackIds.sort((x, y) => (effectiveMeta(lib.tracks[x]).trackNumber ?? 999) - (effectiveMeta(lib.tracks[y]).trackNumber ?? 999));
  }
  cacheLib = lib;
  cacheAlbums = map;
  return map;
}

// ------------------------------------------------------------------ full tracklists

export interface CatalogTrack {
  catalogId: string;
  title: string;
  artist: string;
  trackNumber: number;
  discNumber: number;
  durationMs: number;
  cover?: string;
  year?: string;
  album: string;
  albumArtist: string;
}

function cacheKey(s: string) {
  return `k${hueOf(s)}_${s.length}_${hueOf(s.split("").reverse().join(""))}`;
}

const memo = new Map<string, Promise<CatalogTrack[] | null>>();

/** The album's full tracklist, or null if it couldn't be found. Cached on disk. */
export function albumTracklist(album: AlbumInfo): Promise<CatalogTrack[] | null> {
  let p = memo.get(album.key);
  if (!p) {
    p = loadTracklist(album).catch(() => null);
    memo.set(album.key, p);
  }
  return p;
}

async function loadTracklist(album: AlbumInfo): Promise<CatalogTrack[] | null> {
  const ck = cacheKey(album.key);
  const cached = await api.cacheRead("albums", ck).catch(() => null);
  if (cached) return JSON.parse(cached);
  const term = encodeURIComponent(`${album.artist} ${album.name}`);
  const r = await api.httpGet(`https://itunes.apple.com/search?term=${term}&entity=album&limit=10`);
  if (r.status !== 200) return null;
  const results: any[] = JSON.parse(r.body).results ?? [];
  const want = norm(album.name);
  const wantArtist = norm(album.artist);
  const pick =
    results.find((x) => norm(x.collectionName ?? "") === want && norm(x.artistName ?? "").includes(wantArtist)) ??
    results.find((x) => norm(x.collectionName ?? "") === want) ??
    results.find((x) => norm(x.collectionName ?? "").startsWith(want) && norm(x.artistName ?? "").includes(wantArtist));
  if (!pick) {
    await api.cacheWrite("albums", ck, "null").catch(() => {});
    return null;
  }
  const lr = await api.httpGet(`https://itunes.apple.com/lookup?id=${pick.collectionId}&entity=song`);
  if (lr.status !== 200) return null;
  const songs: any[] = (JSON.parse(lr.body).results ?? []).filter((x: any) => x.wrapperType === "track");
  const cover = typeof pick.artworkUrl100 === "string" ? pick.artworkUrl100.replace("100x100bb", "600x600bb") : undefined;
  const list: CatalogTrack[] = songs
    .map((s) => ({
      catalogId: String(s.trackId),
      title: s.trackName,
      artist: s.artistName,
      trackNumber: s.trackNumber ?? 0,
      discNumber: s.discNumber ?? 1,
      durationMs: s.trackTimeMillis ?? 0,
      cover,
      year: typeof s.releaseDate === "string" ? s.releaseDate.slice(0, 4) : undefined,
      album: pick.collectionName,
      albumArtist: pick.artistName,
    }))
    .sort((a, b) => a.discNumber - b.discNumber || a.trackNumber - b.trackNumber);
  await api.cacheWrite("albums", ck, JSON.stringify(list)).catch(() => {});
  return list;
}

// ------------------------------------------------------------------ genres

let genres: Record<string, string> = {};
let genresLoaded = false;
let genreListeners: (() => void)[] = [];

export function onGenres(fn: () => void) {
  genreListeners.push(fn);
  return () => {
    genreListeners = genreListeners.filter((f) => f !== fn);
  };
}

export async function loadGenres() {
  if (genresLoaded) return;
  genresLoaded = true;
  try {
    const raw = await api.loadJson("genres");
    if (raw) genres = JSON.parse(raw);
  } catch {
    /* ignore */
  }
}

export function genreOf(artist: string | undefined): string | undefined {
  if (!artist) return undefined;
  const g = genres[norm(artist)];
  return g && g !== "?" ? g : undefined;
}

let fetching = false;
/** Looks up genres for artists in the library, a few at a time in the background. */
export async function fillGenres(max = 40) {
  if (fetching) return;
  fetching = true;
  try {
    await loadGenres();
    const counts = new Map<string, { name: string; n: number }>();
    for (const t of Object.values(get().library.tracks)) {
      const a = effectiveMeta(t).artists[0];
      if (!a) continue;
      const k = norm(a);
      if (!k || genres[k]) continue;
      counts.set(k, { name: a, n: (counts.get(k)?.n ?? 0) + 1 });
    }
    const todo = [...counts.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, max);
    let changed = false;
    for (const [k, { name }] of todo) {
      try {
        const r = await api.httpGet(`https://itunes.apple.com/search?term=${encodeURIComponent(name)}&entity=musicArtist&limit=1`);
        if (r.status === 200) {
          const hit = (JSON.parse(r.body).results ?? [])[0];
          genres[k] = hit?.primaryGenreName ?? "?";
          changed = true;
        }
      } catch {
        /* try again next time */
      }
      await new Promise((res) => setTimeout(res, 400));
    }
    if (changed) {
      await api.saveJson("genres", JSON.stringify(genres)).catch(() => {});
      genreListeners.forEach((f) => f());
    }
  } finally {
    fetching = false;
  }
}

/** Forget everything looked up (after clearing caches in Settings). */
export function forgetLookups(which: "albums" | "genres") {
  if (which === "albums") memo.clear();
  else {
    genres = {};
    genreListeners.forEach((f) => f());
  }
}
