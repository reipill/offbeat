// "About the artist": a short bio + photo from Wikipedia (Spotify's API no longer offers bios).
import { api } from "./api";

export interface ArtistInfo {
  name: string;
  description?: string;
  extract: string;
  image?: string;
  url: string;
}

const MUSIC_WORDS = /\b(band|singer|rapper|musician|dj|group|artist|producer|duo|trio|composer|songwriter|vocalist|idol|hip hop|rock|pop|orchestra|ensemble|record)\b/i;
const memory = new Map<string, ArtistInfo | null>();

async function summary(title: string): Promise<any | null> {
  const res = await api.httpGet(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}`);
  if (res.status !== 200) return null;
  return JSON.parse(res.body);
}

function looksLikeMusic(s: any): boolean {
  return s && s.type !== "disambiguation" && MUSIC_WORDS.test(`${s.description ?? ""} ${s.extract ?? ""}`.slice(0, 400));
}

export async function getArtistInfo(name: string): Promise<ArtistInfo | null> {
  const key = name.toLowerCase();
  if (memory.has(key)) return memory.get(key)!;
  const cacheKey = key.replace(/[^a-z0-9_-]/g, "_").slice(0, 100) || "unknown";
  const cached = await api.cacheRead("artist", cacheKey).catch(() => null);
  if (cached) {
    const v = JSON.parse(cached) as ArtistInfo | null;
    memory.set(key, v);
    return v;
  }
  let found: any = null;
  for (const title of [name, `${name} (band)`, `${name} (musician)`, `${name} (rapper)`, `${name} (singer)`, `${name} (group)`]) {
    try {
      const s = await summary(title);
      if (looksLikeMusic(s)) {
        found = s;
        break;
      }
    } catch {
      return null; // offline: don't cache
    }
  }
  const info: ArtistInfo | null = found
    ? {
        name: found.title,
        description: found.description,
        extract: found.extract,
        image: found.originalimage?.source ?? found.thumbnail?.source,
        url: found.content_urls?.desktop?.page ?? `https://en.wikipedia.org/wiki/${encodeURIComponent(found.title)}`,
      }
    : null;
  memory.set(key, info);
  await api.cacheWrite("artist", cacheKey, JSON.stringify(info)).catch(() => {});
  return info;
}
