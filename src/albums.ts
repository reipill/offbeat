// Albums built from the library, full tracklists (iTunes Search API, free, no key),
// and artist genres for the Daily Mixes and recaps.
import { api } from "./api";
import { romanVariants, whenRead } from "./romaji";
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

/** For comparing names: also ignores spacing ("T H E" is "The", "SAKURA SAKU" is "Sakura saku"). */
export function normKey(s: string): string {
  return norm(s).replace(/\s+/g, "");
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
    // Not found: forget it, so opening the album again tries again.
    p.then((l) => l || memo.delete(album.key));
  }
  return p;
}

/** Album names compared loosely: case, spacing, punctuation and edition tags ignored. */
export function sameAlbumName(a: string, b: string): boolean {
  const clean = (s: string) =>
    norm(
      s
        .replace(/\s+-\s+(single|ep)$/i, "")
        .replace(/[([][^)\]]*(edition|version|deluxe|remaster|bonus|expanded|anniversary|explicit|clean)[^)\]]*[)\]]/gi, ""),
    );
  const x = clean(a);
  const y = clean(b);
  if (!x || !y) return false;
  if (x.replace(/\s+/g, "") === y.replace(/\s+/g, "")) return true;
  // One name is the other plus extra words ("Bremen" / "Bremen 2021 mix"), not just a longer word.
  if (Math.min(x.length, y.length) >= 4 && (x.startsWith(`${y} `) || y.startsWith(`${x} `))) return true;
  // Japanese/Chinese names against romanized ones ("残響散歌" / "Zankyosanka"). Long vowels are
  // written differently from catalog to catalog (kyou, kyo, kyō), so they're folded together.
  const ra = romanVariants(a);
  const rb = romanVariants(b);
  if (!ra.length && !rb.length) return false;
  const loose = (s: string) => normKey(s).replace(/ou/g, "o").replace(/([aeiou])\1+/g, "$1");
  const va = [x, ...ra].map(loose);
  const vb = [y, ...rb].map(loose);
  return va.some((v) => v.length >= 2 && vb.includes(v));
}

async function loadTracklist(album: AlbumInfo): Promise<CatalogTrack[] | null> {
  const ck = cacheKey(`v2|${album.key}`);
  const cached = await api.cacheRead("albums", ck).catch(() => null);
  if (cached && cached !== "null") return JSON.parse(cached);
  const save = (list: CatalogTrack[]) => api.cacheWrite("albums", ck, JSON.stringify(list)).catch(() => {});

  // Japanese names are compared by their reading too: have it ready.
  await whenRead([album.name]);
  // 1. The artist's own discography (the same one the artist page shows): most reliable.
  try {
    const { resolveArtist } = await import("./artist");
    const who = await resolveArtist(album.artist);
    const hit = who.albums.find((d) => sameAlbumName(d.name, album.name));
    const found = hit ? await catalogAlbum(hit.id) : null;
    if (found?.list.length) {
      await save(found.list);
      return found.list;
    }
  } catch {
    /* fall back to searching */
  }

  // 2. Searching the catalog: by artist and album, then by the album name alone.
  const wantArtist = normKey(album.artist);
  for (const term of [`${album.artist} ${album.name}`, album.name]) {
    const r = await api.httpGet(`https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=album&limit=25`);
    if (r.status !== 200) return null; // offline: try again next time
    const results: any[] = JSON.parse(r.body).results ?? [];
    const byArtist = (x: any) => {
      const a = normKey(x.artistName ?? "");
      return !!wantArtist && (a.includes(wantArtist) || wantArtist.includes(a));
    };
    const pick =
      results.find((x) => sameAlbumName(x.collectionName ?? "", album.name) && byArtist(x)) ??
      (term === album.name ? undefined : results.find((x) => sameAlbumName(x.collectionName ?? "", album.name)));
    if (!pick) continue;
    const found = await catalogAlbum(String(pick.collectionId));
    if (found?.list.length) {
      await save(found.list);
      return found.list;
    }
  }
  // Not found. Not remembered, so it's tried again next time the album is opened.
  return null;
}

/** An album from the online catalog (iTunes) that may have nothing downloaded: its details and tracklist. */
export interface CatalogAlbum {
  info: AlbumInfo;
  list: CatalogTrack[];
}

const catalogMemo = new Map<string, Promise<CatalogAlbum | null>>();
export function catalogAlbum(collectionId: string): Promise<CatalogAlbum | null> {
  let p = catalogMemo.get(collectionId);
  if (!p) {
    p = (async () => {
      const ck = cacheKey(`itunes:${collectionId}`);
      const cached = await api.cacheRead("albums", ck).catch(() => null);
      if (cached) return JSON.parse(cached) as CatalogAlbum;
      const r = await api.httpGet(`https://itunes.apple.com/lookup?id=${encodeURIComponent(collectionId)}&entity=song`);
      if (r.status !== 200) return null;
      const res: any[] = JSON.parse(r.body).results ?? [];
      const col = res.find((x) => x.wrapperType === "collection");
      if (!col) return null;
      const cover = typeof col.artworkUrl100 === "string" ? col.artworkUrl100.replace("100x100bb", "600x600bb") : undefined;
      const name = String(col.collectionName ?? "").replace(/\s+-\s+(single|ep)$/i, "");
      const list: CatalogTrack[] = res
        .filter((x) => x.wrapperType === "track")
        .map((s) => ({
          catalogId: String(s.trackId),
          title: s.trackName,
          artist: s.artistName,
          trackNumber: s.trackNumber ?? 0,
          discNumber: s.discNumber ?? 1,
          durationMs: s.trackTimeMillis ?? 0,
          cover,
          year: typeof s.releaseDate === "string" ? s.releaseDate.slice(0, 4) : undefined,
          album: name,
          albumArtist: col.artistName,
        }))
        .sort((a, b) => a.discNumber - b.discNumber || a.trackNumber - b.trackNumber);
      const out: CatalogAlbum = {
        info: { key: `itunes:${collectionId}`, name, artist: col.artistName, cover, year: typeof col.releaseDate === "string" ? col.releaseDate.slice(0, 4) : undefined, trackIds: [] },
        list,
      };
      await api.cacheWrite("albums", ck, JSON.stringify(out)).catch(() => {});
      return out;
    })().catch(() => null);
    catalogMemo.set(collectionId, p);
  }
  return p;
}

/** The library's album with this name by this artist (ignoring spacing and case), if any. */
export function libraryAlbumNamed(name: string, artist: string, lib: Library = get().library): AlbumInfo | undefined {
  const a = normKey(artist);
  for (const al of libraryAlbums(lib).values()) if (normKey(al.artist) === a && sameAlbumName(al.name, name)) return al;
  return undefined;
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
    // Older lists took the first artist with the name, which was sometimes someone else
    // (Eve the singer got Eve the rapper's genre): those are looked up again.
    if (genres.__v !== "2") genres = { __v: "2" };
  } catch {
    /* ignore */
  }
}

/** A song's genre: the one in its details, else its artist's. */
export function genreOfSong(m: { genre?: string; artists: string[]; albumArtist?: string }): string | undefined {
  return m.genre?.trim() || genreOf(m.artists[0]) || genreOf(m.albumArtist);
}

export function genreOf(artist: string | undefined): string | undefined {
  if (!artist) return undefined;
  const g = genres[norm(artist)];
  return g && g !== "?" ? g : undefined;
}

/** Artist styles (TheAudioDB's "style", e.g. "J-Rock"), like genres: by normalized artist name. */
let styles: Record<string, string> = {};
let stylesLoaded = false;
async function loadStyles() {
  if (stylesLoaded) return;
  stylesLoaded = true;
  try {
    const raw = await api.loadJson("styles");
    if (raw) styles = JSON.parse(raw);
  } catch {
    /* ignore */
  }
}

export function styleOf(artist: string | undefined): string | undefined {
  if (!artist) return undefined;
  const s = styles[norm(artist)];
  return s && s !== "?" ? s : undefined;
}

/** A song's style: the one in its details, else its artist's. */
export function styleOfSong(m: { style?: string; artists: string[]; albumArtist?: string }): string | undefined {
  return m.style?.trim() || styleOf(m.artists[0]) || styleOf(m.albumArtist);
}

let running: Promise<void> | null = null;
/**
 * Looks up genres and styles for artists in the library (all of them, or `only`), a few at a time.
 * If a lookup is already running, waits for it and then does whatever is still missing.
 */
export async function fillGenres(max = 40, only?: string[], onProgress?: (done: number, total: number) => void): Promise<void> {
  while (running) await running.catch(() => {});
  running = (async () => {
    await Promise.all([loadGenres(), loadStyles()]);
    const counts = new Map<string, { name: string; n: number }>();
    const names = only ?? Object.values(get().library.tracks).map((t) => effectiveMeta(t).artists[0]);
    for (const a of names) {
      if (!a) continue;
      const k = norm(a);
      if (!k || (genres[k] && styles[k] !== undefined)) continue;
      counts.set(k, { name: a, n: (counts.get(k)?.n ?? 0) + 1 });
    }
    const todo = [...counts.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, max);
    let changed = false;
    let done = 0;
    onProgress?.(0, todo.length);
    for (const [k, { name }] of todo) {
      try {
        // The artist the library's songs belong to (not just the first with that name).
        const { resolveArtist, getArtistInfo } = await import("./artist");
        if (!genres[k]) {
          const who = await resolveArtist(name);
          if (who.itunesId || who.albums.length) {
            genres[k] = who.genre ?? "?";
            changed = true;
          }
        }
        if (styles[k] === undefined) {
          const info = await getArtistInfo(name);
          styles[k] = info?.style || "?";
          changed = true;
        }
      } catch {
        /* try again next time */
      }
      onProgress?.(++done, todo.length);
      await new Promise((res) => setTimeout(res, 300));
    }
    if (changed) {
      await api.saveJson("genres", JSON.stringify(genres)).catch(() => {});
      await api.saveJson("styles", JSON.stringify(styles)).catch(() => {});
      genreListeners.forEach((f) => f());
    }
  })();
  try {
    await running;
  } finally {
    running = null;
  }
}

/** Forget everything looked up (after clearing caches in Settings). */
export function forgetLookups(which: "albums" | "genres") {
  if (which === "albums") memo.clear();
  else {
    genres = {};
    styles = {};
    genreListeners.forEach((f) => f());
  }
}
