// "About the artist": bio + photo from TheAudioDB first, Wikipedia as a fallback.
// Artist names are often shared (Eve the Japanese singer vs Eve the rapper), so the song being
// played gives hints (Japanese/Korean/Chinese titles, the artist's genre) and a result that
// clearly belongs to someone else is skipped.
import { genreOf, norm, normKey, sameAlbumName } from "./albums";
import { api } from "./api";
import { effectiveMeta } from "./meta";
import { get } from "./store";

export interface ArtistInfo {
  name: string;
  description?: string;
  extract: string;
  image?: string;
  url: string;
  source: "TheAudioDB" | "Wikipedia";
  /** TheAudioDB's style for the artist (a narrower genre, e.g. "J-Rock"), written to song files. */
  style?: string;
}

export interface ArtistHints {
  title?: string;
  album?: string;
}

const MUSIC_WORDS = /\b(band|singer|rapper|musician|dj|group|artist|producer|duo|trio|composer|songwriter|vocalist|idol|hip hop|rock|pop|orchestra|ensemble|record|vocaloid|utaite)\b/i;
const memory = new Map<string, ArtistInfo | null>();

const CJK = /[぀-ヿ㐀-鿿가-힯]/;
const JP_GENRES = /\b(j-?pop|j-?rock|anime|vocaloid|japanese|j-?rap|city pop|visual kei|enka|kayokyoku)\b/i;
const KR_GENRES = /\b(k-?pop|korean)\b/i;

interface Region {
  /** "asia": signs the artist is Japanese/Korean/Chinese; "none": no sign either way. */
  kind: "asia" | "none";
  words: RegExp | null;
}

function regionOf(name: string, hints: ArtistHints, idGenre?: string): Region {
  const genre = idGenre ?? genreOf(name) ?? "";
  const text = `${name} ${hints.title ?? ""} ${hints.album ?? ""}`;
  if (CJK.test(text) || JP_GENRES.test(genre) || KR_GENRES.test(genre)) {
    return { kind: "asia", words: /\b(japan|japanese|tokyo|osaka|kanagawa|korea|korean|seoul|china|chinese|taiwan|vocaloid|utaite|anime|j-pop|k-pop)\b/i };
  }
  return { kind: "none", words: null };
}

// ------------------------------------------------------------------ who the artist is (iTunes)
//
// Several artists can share a name. The one meant is the one whose releases match the songs in
// the library by that name (their albums, or singles named after the songs). That also gives the
// artist's real genre (which tells "Eve" the Japanese singer from "Eve" the rapper) and their
// discography for the artist page.

export interface DiscAlbum {
  id: string;
  name: string;
  year?: string;
  cover?: string;
  tracks?: number;
  kind: "Album" | "Single" | "EP";
}

export interface ArtistIdentity {
  name: string;
  itunesId?: number;
  genre?: string;
  albums: DiscAlbum[];
}

/** What the library knows about an artist: album names and song titles (normalized). */
export function libraryOf(name: string) {
  const want = norm(name);
  const albums = new Set<string>();
  const titles = new Set<string>();
  /** The names as written (for romaji/pinyin matching against catalogs). */
  const albumNames = new Set<string>();
  const titleNames = new Set<string>();
  const ids: string[] = [];
  for (const t of Object.values(get().library.tracks)) {
    const m = effectiveMeta(t);
    if (![...m.artists, m.albumArtist].some((a) => a && norm(a) === want)) continue;
    ids.push(t.id);
    if (m.album) (albums.add(normKey(m.album)), albumNames.add(m.album));
    titles.add(normKey(m.title));
    titleNames.add(m.title);
  }
  return { albums, titles, albumNames, titleNames, ids };
}

const releaseName = (s: string) => s.replace(/\s+-\s+(single|ep)$/i, "");

function toAlbum(x: any): DiscAlbum {
  const raw = String(x.collectionName ?? "");
  const kind: DiscAlbum["kind"] = / - single$/i.test(raw) ? "Single" : / - ep$/i.test(raw) ? "EP" : x.trackCount && x.trackCount <= 3 ? "Single" : "Album";
  return {
    id: String(x.collectionId),
    name: releaseName(raw),
    year: typeof x.releaseDate === "string" ? x.releaseDate.slice(0, 4) : undefined,
    cover: typeof x.artworkUrl100 === "string" ? x.artworkUrl100.replace("100x100bb", "600x600bb") : undefined,
    tracks: x.trackCount,
    kind,
  };
}

const identities = new Map<string, Promise<ArtistIdentity>>();

/** The artist (as iTunes knows them) the library's songs by this name belong to. Cached. */
export function resolveArtist(name: string): Promise<ArtistIdentity> {
  const key = norm(name);
  let p = identities.get(key);
  if (!p) {
    p = loadIdentity(name).catch(() => ({ name, albums: [] }) as ArtistIdentity);
    identities.set(key, p);
  }
  return p;
}

const cacheName = (prefix: string, name: string) =>
  `${prefix}_${name.toLowerCase().replace(/[^a-z0-9_-]/g, "_").slice(0, 80)}_${[...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36)}`;

async function loadIdentity(name: string): Promise<ArtistIdentity> {
  const ck = cacheName("id2", name);
  const cached = await api.cacheRead("artist", ck).catch(() => null);
  if (cached) return JSON.parse(cached);
  const r = await api.httpGet(`https://itunes.apple.com/search?term=${encodeURIComponent(name)}&entity=musicArtist&limit=15`);
  if (r.status !== 200) throw new Error("offline");
  const want = norm(name);
  const candidates: any[] = (JSON.parse(r.body).results ?? []).filter((a: any) => norm(a.artistName ?? "") === want).slice(0, 5);
  const lib = libraryOf(name);
  let best: { a: any; albums: DiscAlbum[]; score: number } | null = null;
  for (const a of candidates) {
    const lr = await api.httpGet(`https://itunes.apple.com/lookup?id=${a.artistId}&entity=album&limit=200`);
    if (lr.status !== 200) continue;
    const albums = (JSON.parse(lr.body).results ?? []).filter((x: any) => x.wrapperType === "collection").map(toAlbum);
    // Matching releases: an album the library has, or a single named after one of its songs.
    let score = 0;
    for (const al of albums) {
      const n = normKey(al.name);
      if (lib.albums.has(n) || [...lib.albumNames].some((x) => sameAlbumName(x, al.name))) score += 3;
      else if (lib.titles.has(n) || [...lib.titleNames].some((x) => sameAlbumName(x, al.name))) score += 2;
    }
    if (!best || score > best.score) best = { a, albums, score };
    // Only one artist by this name, or a clear match: no need to look further.
    if (candidates.length === 1 || score >= 6) break;
  }
  const id: ArtistIdentity = best
    ? {
        name: best.a.artistName,
        itunesId: best.a.artistId,
        genre: best.a.primaryGenreName,
        albums: dedupeAlbums(best.albums),
      }
    : { name, albums: [] };
  await api.cacheWrite("artist", ck, JSON.stringify(id)).catch(() => {});
  return id;
}

/** iTunes lists clean and explicit versions, deluxe editions...: one of each name, newest first. */
function dedupeAlbums(list: DiscAlbum[]): DiscAlbum[] {
  const seen = new Map<string, DiscAlbum>();
  for (const a of list) {
    const k = `${a.kind}|${normKey(a.name)}`;
    const prev = seen.get(k);
    if (!prev || (a.tracks ?? 0) > (prev.tracks ?? 0)) seen.set(k, a);
  }
  return [...seen.values()].sort((a, b) => (b.year ?? "").localeCompare(a.year ?? ""));
}

// ------------------------------------------------------------------ TheAudioDB

/** True when this TheAudioDB artist's albums don't match the artist's known releases at all. */
async function otherPerson(idArtist: string, known: DiscAlbum[]): Promise<boolean> {
  if (!known.length) return false;
  const r = await api.httpGet(`https://www.theaudiodb.com/api/v1/json/123/album.php?i=${encodeURIComponent(idArtist)}`);
  if (r.status !== 200) return false;
  const theirs: any[] = JSON.parse(r.body)?.album ?? [];
  if (!theirs.length) return false; // nothing to compare: trust the other checks
  const mine = new Set(known.map((a) => normKey(a.name)));
  return !theirs.some((a) => mine.has(normKey(String(a.strAlbum ?? ""))));
}

async function fromAudioDb(name: string, region: Region, known: DiscAlbum[]): Promise<ArtistInfo | null> {
  const res = await api.httpGet(`https://www.theaudiodb.com/api/v1/json/123/search.php?s=${encodeURIComponent(name)}`);
  if (res.status !== 200) return null;
  const list: any[] = JSON.parse(res.body)?.artists ?? [];
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  for (const a of list) {
    const names = [a.strArtist, a.strArtistAlternate, a.strArtistStripped].filter(Boolean).flatMap((s: string) => s.split(/[,/]/)).map(norm);
    if (!names.includes(norm(name))) continue;
    const blob = `${a.strCountry ?? ""} ${a.strGenre ?? ""} ${a.strStyle ?? ""} ${(a.strBiography ?? "").slice(0, 400)}`;
    // The song looks Japanese/Korean but this artist clearly isn't: same name, different person.
    if (region.kind === "asia" && region.words && !region.words.test(blob)) continue;
    const bio = (a.strBiography || a.strBiographyJP || "").trim();
    if (!bio) continue;
    // Same name, different discography: someone else.
    if (await otherPerson(String(a.idArtist), known).catch(() => false)) continue;
    return {
      name: a.strArtist,
      description: [a.strGenre, a.strCountry].filter(Boolean).join(" · ") || undefined,
      extract: bio.length > 1400 ? `${bio.slice(0, 1400).replace(/\s+\S*$/, "")}…` : bio,
      image: a.strArtistThumb || a.strArtistWideThumb || a.strArtistFanart || undefined,
      url: `https://www.theaudiodb.com/artist/${a.idArtist}`,
      source: "TheAudioDB",
      style: typeof a.strStyle === "string" && a.strStyle.trim() ? a.strStyle.trim() : undefined,
    };
  }
  return null;
}

// ------------------------------------------------------------------ Wikipedia

async function summary(title: string): Promise<any | null> {
  const res = await api.httpGet(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}`);
  if (res.status !== 200) return null;
  return JSON.parse(res.body);
}

function fits(s: any, name: string, region: Region): boolean {
  if (!s || s.type === "disambiguation") return false;
  const text = `${s.description ?? ""} ${s.extract ?? ""}`.slice(0, 500);
  if (!MUSIC_WORDS.test(text)) return false;
  const t = String(s.title ?? "").toLowerCase();
  if (!t.startsWith(name.toLowerCase())) return false;
  if (region.kind === "asia" && region.words && !region.words.test(text)) return false;
  return true;
}

async function fromWikipedia(name: string, region: Region): Promise<ArtistInfo | null> {
  const titles =
    region.kind === "asia"
      ? [`${name} (Japanese musician)`, `${name} (singer)`, `${name} (musician)`, `${name} (Japanese band)`, `${name} (band)`, name]
      : [name, `${name} (band)`, `${name} (musician)`, `${name} (rapper)`, `${name} (singer)`, `${name} (group)`];
  let found: any = null;
  for (const title of titles) {
    const s = await summary(title);
    if (fits(s, name, region)) {
      found = s;
      break;
    }
  }
  if (!found) {
    // Search, with a hint about who it is.
    const q = `${name} ${region.kind === "asia" ? "Japanese musician" : "musician"}`;
    const r = await api.httpGet(`https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=6&srsearch=${encodeURIComponent(q)}`);
    if (r.status === 200) {
      for (const hit of JSON.parse(r.body)?.query?.search ?? []) {
        const s = await summary(hit.title);
        if (fits(s, name, region)) {
          found = s;
          break;
        }
      }
    }
  }
  if (!found) return null;
  return {
    name: found.title,
    description: found.description,
    extract: found.extract,
    image: found.originalimage?.source ?? found.thumbnail?.source,
    url: found.content_urls?.desktop?.page ?? `https://en.wikipedia.org/wiki/${encodeURIComponent(found.title)}`,
    source: "Wikipedia",
  };
}

// ------------------------------------------------------------------

/** Only plain https image links (they end up in CSS and <img>; no quotes or brackets). */
function safeImage(url: string | undefined): string | undefined {
  return url && /^https:\/\/[^\s"'()<>\\]+$/.test(url) ? url : undefined;
}

export async function getArtistInfo(name: string, hints: ArtistHints = {}): Promise<ArtistInfo | null> {
  // Who it is first (from their releases), so a namesake's bio isn't shown.
  const who = await resolveArtist(name).catch(() => null);
  const region = regionOf(name, hints, who?.genre);
  const key = `${name.toLowerCase()}|${region.kind}`;
  if (memory.has(key)) return memory.get(key)!;
  const cacheKey = cacheName(`v3_${region.kind}`, name);
  const cached = await api.cacheRead("artist", cacheKey).catch(() => null);
  if (cached) {
    const raw = JSON.parse(cached) as ArtistInfo | null;
    const v = raw ? { ...raw, image: safeImage(raw.image) } : null;
    memory.set(key, v);
    return v;
  }
  let info: ArtistInfo | null = null;
  try {
    info = await fromAudioDb(name, region, who?.albums ?? []).catch(() => null);
    info ??= await fromWikipedia(name, region);
  } catch {
    return null; // offline: don't remember the miss
  }
  if (info) info = { ...info, image: safeImage(info.image) };
  memory.set(key, info);
  await api.cacheWrite("artist", cacheKey, JSON.stringify(info)).catch(() => {});
  return info;
}
