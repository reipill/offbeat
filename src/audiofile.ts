// Song files for the players. On macOS the webview's audio player streams files from Tauri's asset
// protocol slowly: every seek is a new request, so skipping around waits and replays a moment of old
// audio. There the current and next songs are read into memory once and played from blob URLs
// instead, which seek instantly. Windows plays the asset URL directly. Linux plays songs over a
// local connection (media.rs): from a blob URL its WebKit reads only the first 2 MB or so up front,
// and could fail to get the rest, so songs broke off about a minute in.
import { convertFileSrc } from "@tauri-apps/api/core";
import { api } from "./api";

export const IS_MAC = /Mac/i.test(navigator.platform || navigator.userAgent);
export const IS_LINUX = !IS_MAC && /Linux/i.test(navigator.platform || navigator.userAgent);
/** WebKit (macOS, Linux): wait for a seek to really land before fading the sound back in. */
export const IS_WEBKIT = IS_MAC || IS_LINUX;
/** Play songs from memory rather than streaming the file (macOS, see above). */
let inMemory = IS_MAC;
/** Linux: the local address songs play from. If that isn't there, they play from memory. */
let served: Promise<string | null> | null = null;
function servedBase(): Promise<string | null> {
  return (served ??= (IS_LINUX ? api.mediaBase() : Promise.resolve(null))
    .catch(() => null)
    .then((base) => {
      if (IS_LINUX && !base) inMemory = true;
      return base;
    }));
}

interface Entry {
  url: string;
  blob: Blob;
  used: number;
}

const cache = new Map<string, Entry>();
const pending = new Map<string, Promise<Entry>>();
/** Songs kept in memory: the playing one, the one fading out, and the next one. */
const KEEP = 4;

function mimeOf(path: string) {
  const ext = path.split(".").pop()?.toLowerCase();
  return ext === "mp3" ? "audio/mpeg" : ext === "opus" || ext === "ogg" ? "audio/ogg" : ext === "flac" ? "audio/flac" : ext === "wav" ? "audio/wav" : "audio/mp4";
}

function load(path: string): Promise<Entry> {
  const hit = cache.get(path);
  if (hit) {
    hit.used = performance.now();
    return Promise.resolve(hit);
  }
  let p = pending.get(path);
  if (!p) {
    p = api
      .readAudioBytes(path)
      .then((bytes) => {
        const blob = new Blob([bytes], { type: mimeOf(path) });
        const e: Entry = { url: URL.createObjectURL(blob), blob, used: performance.now() };
        cache.set(path, e);
        trim();
        return e;
      })
      .finally(() => pending.delete(path));
    pending.set(path, p);
  }
  return p;
}

/** URLs still set on a player are never freed, even if they're the oldest. */
let inUse: () => string[] = () => [];
export function setInUse(fn: () => string[]) {
  inUse = fn;
}

function trim() {
  if (cache.size <= KEEP) return;
  const busy = new Set(inUse());
  const old = [...cache.entries()].filter(([, e]) => !busy.has(e.url)).sort((a, b) => a[1].used - b[1].used);
  for (const [path, e] of old) {
    if (cache.size <= KEEP) break;
    URL.revokeObjectURL(e.url);
    cache.delete(path);
  }
}

/** What to put in a player's src for this file. */
export async function fileUrl(path: string): Promise<string> {
  const base = await servedBase();
  if (base) return `${base}?p=${encodeURIComponent(path)}`;
  if (!inMemory) return convertFileSrc(path);
  try {
    return (await load(path)).url;
  } catch {
    return convertFileSrc(path);
  }
}

/** Starts reading a song into memory ahead of time (if they play from memory), so it starts without a wait. */
export function preloadFile(path: string) {
  if (inMemory) load(path).catch(() => {});
}

/** The file's bytes (a fresh copy each time, since decoding consumes it). Reuses the in-memory copy if there is one. */
export function fileBytes(path: string): Promise<ArrayBuffer> {
  const hit = cache.get(path);
  if (hit) return hit.blob.arrayBuffer();
  return api.readAudioBytes(path);
}

/** Forget a file (it's being deleted or replaced). */
export function dropFile(path: string) {
  const e = cache.get(path);
  if (e) URL.revokeObjectURL(e.url);
  cache.delete(path);
}
