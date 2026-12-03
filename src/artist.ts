// "About the artist": bio + photo from TheAudioDB first, Wikipedia as a fallback.
// Artist names are often shared (Eve the Japanese singer vs Eve the rapper), so the song being
// played gives hints (Japanese/Korean/Chinese titles, the artist's genre) and a result that
// clearly belongs to someone else is skipped.
import { genreOf } from "./albums";
import { api } from "./api";

export interface ArtistInfo {
  name: string;
  description?: string;
  extract: string;
  image?: string;
  url: string;
  source: "TheAudioDB" | "Wikipedia";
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

function regionOf(name: string, hints: ArtistHints): Region {
  const genre = genreOf(name) ?? "";
  const text = `${name} ${hints.title ?? ""} ${hints.album ?? ""}`;
  if (CJK.test(text) || JP_GENRES.test(genre) || KR_GENRES.test(genre)) {
    return { kind: "asia", words: /\b(japan|japanese|tokyo|osaka|kanagawa|korea|korean|seoul|china|chinese|taiwan|vocaloid|utaite|anime|j-pop|k-pop)\b/i };
  }
  return { kind: "none", words: null };
}

// ------------------------------------------------------------------ TheAudioDB

async function fromAudioDb(name: string, region: Region): Promise<ArtistInfo | null> {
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
    return {
      name: a.strArtist,
      description: [a.strGenre, a.strCountry].filter(Boolean).join(" · ") || undefined,
      extract: bio.length > 1400 ? `${bio.slice(0, 1400).replace(/\s+\S*$/, "")}…` : bio,
      image: a.strArtistThumb || a.strArtistWideThumb || a.strArtistFanart || undefined,
      url: `https://www.theaudiodb.com/artist/${a.idArtist}`,
      source: "TheAudioDB",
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

export async function getArtistInfo(name: string, hints: ArtistHints = {}): Promise<ArtistInfo | null> {
  const region = regionOf(name, hints);
  const key = `${name.toLowerCase()}|${region.kind}`;
  if (memory.has(key)) return memory.get(key)!;
  const cacheKey = `v2_${region.kind}_${name.toLowerCase().replace(/[^a-z0-9_-]/g, "_").slice(0, 80)}_${[...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36)}`;
  const cached = await api.cacheRead("artist", cacheKey).catch(() => null);
  if (cached) {
    const v = JSON.parse(cached) as ArtistInfo | null;
    memory.set(key, v);
    return v;
  }
  let info: ArtistInfo | null = null;
  try {
    info = await fromAudioDb(name, region).catch(() => null);
    info ??= await fromWikipedia(name, region);
  } catch {
    return null; // offline: don't remember the miss
  }
  memory.set(key, info);
  await api.cacheWrite("artist", cacheKey, JSON.stringify(info)).catch(() => {});
  return info;
}
