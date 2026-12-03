// Lyrics: fetched from configurable online sources, cached on disk, optionally saved as .lrc.
import { api, errText } from "./api";
import { effectiveMeta } from "./meta";
import { get, toast } from "./store";
import type { Lyrics, LyricsLine, LyricsSource, Track } from "./types";

const NOT_FOUND_RETRY_MS = 7 * 24 * 3600 * 1000;

export function cacheKey(id: string) {
  return id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120);
}

/** Parses LRC: "[mm:ss.xx] text", several timestamps per line allowed. */
export function parseLrc(text: string): LyricsLine[] | null {
  const lines: LyricsLine[] = [];
  const re = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;
  for (const raw of text.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(re)];
    if (!stamps.length) continue;
    const words = raw.replace(re, "").trim();
    for (const m of stamps) {
      const secs = Number(m[1]) * 60 + Number(m[2].replace(":", "."));
      if (Number.isFinite(secs)) lines.push({ time: secs, text: words });
    }
  }
  lines.sort((a, b) => a.time - b.time);
  return lines.length ? lines : null;
}

export function toLrc(l: Lyrics): string {
  if (!l.synced) return l.plain ?? "";
  return l.synced
    .map((x) => {
      const m = Math.floor(x.time / 60);
      const s = (x.time % 60).toFixed(2).padStart(5, "0");
      return `[${String(m).padStart(2, "0")}:${s}]${x.text}`;
    })
    .join("\n");
}

function fillUrl(tpl: string, t: Track): string {
  const m = effectiveMeta(t);
  const vals: Record<string, string> = {
    artist: m.artists[0] ?? "",
    artists: m.artists.join(", "),
    title: m.title,
    album: m.album,
    durationSec: String(Math.round((t.source.durationMs || 0) / 1000)),
  };
  return tpl.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(vals[k] ?? ""));
}

function fromText(text: string, source: string): Lyrics | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const synced = parseLrc(trimmed);
  return { synced, plain: synced ? synced.map((l) => l.text).join("\n") : trimmed, source };
}

function fromLrclib(obj: any, t: Track, source: string): Lyrics | null {
  let item = obj;
  if (Array.isArray(obj)) {
    // Search results: closest duration, preferring synced lyrics.
    const want = (t.source.durationMs || 0) / 1000;
    item = [...obj]
      .filter((o) => o && (o.syncedLyrics || o.plainLyrics || o.instrumental))
      .sort((a, b) => {
        const da = want ? Math.abs((a.duration ?? 0) - want) : 0;
        const db = want ? Math.abs((b.duration ?? 0) - want) : 0;
        return da - db || Number(!!b.syncedLyrics) - Number(!!a.syncedLyrics);
      })
      .find((o) => !want || !o.duration || Math.abs(o.duration - want) <= 8);
  }
  if (!item) return null;
  if (item.instrumental) return { synced: null, plain: null, instrumental: true, source };
  const synced = item.syncedLyrics ? parseLrc(item.syncedLyrics) : null;
  const plain = item.plainLyrics ?? (synced ? synced.map((l) => l.text).join("\n") : null);
  return synced || plain ? { synced, plain, source } : null;
}

function readField(obj: any, path: string | undefined): any {
  return (path ?? "lyrics").split(".").reduce((o, k) => (o == null ? o : o[k]), obj);
}

async function trySource(src: LyricsSource, t: Track): Promise<Lyrics | null> {
  const res = await api.httpGet(fillUrl(src.url, t));
  if (res.status === 404) return null;
  if (res.status >= 400) throw new Error(`${src.name}: HTTP ${res.status}`);
  if (src.format === "text") return fromText(res.body, src.name);
  const json = JSON.parse(res.body);
  if (src.format === "lrclib") return fromLrclib(json, t, src.name);
  const value = readField(json, src.field);
  return typeof value === "string" ? fromText(value, src.name) : null;
}

type Cached = { lyrics: Lyrics | null; at: number };
const memory = new Map<string, Lyrics | null>();
const inflight = new Map<string, Promise<Lyrics | null>>();

/** Cached lyrics if any, else asks each enabled source in order. */
export function getLyrics(t: Track, refresh = false): Promise<Lyrics | null> {
  if (!refresh && memory.has(t.id)) return Promise.resolve(memory.get(t.id)!);
  const running = inflight.get(t.id);
  if (running && !refresh) return running;
  const p = (async () => {
    const key = cacheKey(t.id);
    if (!refresh) {
      const raw = await api.cacheRead("lyrics", key).catch(() => null);
      if (raw) {
        const c: Cached = JSON.parse(raw);
        if (c.lyrics || Date.now() - c.at < NOT_FOUND_RETRY_MS) {
          memory.set(t.id, c.lyrics);
          return c.lyrics;
        }
      }
    }
    let found: Lyrics | null = null;
    const errors: string[] = [];
    for (const src of get().settings.lyricsSources.filter((s) => s.enabled)) {
      try {
        found = await trySource(src, t);
        if (found) break;
      } catch (e) {
        errors.push(errText(e));
      }
    }
    // Don't cache "not found" when every source errored (e.g. offline).
    const enabled = get().settings.lyricsSources.filter((s) => s.enabled).length;
    if (found || errors.length < enabled) {
      await api.cacheWrite("lyrics", key, JSON.stringify({ lyrics: found, at: Date.now() } satisfies Cached)).catch(() => {});
      memory.set(t.id, found);
    } else if (errors.length) {
      throw new Error(errors[0]);
    }
    return found;
  })();
  inflight.set(t.id, p);
  p.finally(() => inflight.delete(t.id));
  return p;
}

/** Writes song.lrc next to the audio file and embeds the lyrics in its tags. */
export async function saveLyricsFile(t: Track, quiet = false): Promise<boolean> {
  if (!t.filePath) return false;
  try {
    const l = await getLyrics(t);
    if (!l || l.instrumental || (!l.synced && !l.plain)) {
      if (!quiet) toast("No lyrics found for this song.");
      return false;
    }
    const text = toLrc(l);
    await api.writeSidecar(t.filePath, l.synced ? "lrc" : "txt", text, get().settings.musicDir);
    const m = effectiveMeta(t);
    await api.writeTags(t.filePath, {
      title: m.title,
      artists: m.artists,
      album: m.album || null,
      albumArtist: m.albumArtist || null,
      trackNumber: m.trackNumber,
      year: m.year || null,
      coverUrl: m.coverUrl || null,
      lyrics: l.plain ?? text,
    });
    if (!quiet) toast("Lyrics saved next to the song.");
    return true;
  } catch (e) {
    if (!quiet) toast(`Couldn't save lyrics: ${errText(e)}`, "error");
    return false;
  }
}

export async function clearLyricsCache() {
  memory.clear();
  await api.cacheClear("lyrics");
}
