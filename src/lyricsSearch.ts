// Finding songs by a line from their lyrics. Works from the lyrics saved on this computer; the
// ones still missing are fetched slowly in the background (Settings > Lyrics).
import { api } from "./api";
import { searchText } from "./fuzzy";
import { cacheKey, getLyrics, onLyrics } from "./lyrics";
import { get } from "./store";
import type { Lyrics } from "./types";

interface Words {
  lines: string[];
  /** All lines as plain words, with a space before each. */
  text: string;
  /** Where each line starts in `text`. */
  starts: number[];
}
const index = new Map<string, Words>();
/** Songs already looked up, with or without a result. */
const known = new Set<string>();

function add(id: string, l: Lyrics | null) {
  known.add(id);
  index.delete(id);
  const lines = (l?.synced?.map((x) => x.text) ?? l?.plain?.split(/\r?\n/) ?? []).map((x) => x.trim()).filter(Boolean);
  if (!lines.length) return;
  const starts: number[] = [];
  let text = "";
  for (const line of lines) {
    starts.push(text.length);
    const words = searchText(line).trim();
    if (words) text += ` ${words}`;
  }
  index.set(id, { lines, text, starts });
}
onLyrics((id, l) => (id === null ? (index.clear(), known.clear()) : add(id, l)));

let loading: Promise<void> | null = null;
/** Reads the saved lyrics into memory (once). */
export function loadLyricsIndex(): Promise<void> {
  return (loading ??= (async () => {
    const ids = new Map(Object.keys(get().library.tracks).map((id) => [cacheKey(id), id]));
    const files = await api.cacheReadAll("lyrics").catch(() => [] as [string, string][]);
    for (let i = 0; i < files.length; i++) {
      const id = ids.get(files[i][0]);
      if (!id || known.has(id)) continue;
      try {
        const c = JSON.parse(files[i][1]) as { lyrics: Lyrics | null; at: number };
        if (c.lyrics || Date.now() - c.at < 7 * 86400_000) add(id, c.lyrics);
      } catch {
        /* a broken file: fetched again */
      }
      if (i % 60 === 59) await new Promise((r) => window.setTimeout(r));
    }
  })());
}

/** The line of this song's lyrics with these words in it (as typed), or null. */
export function lyricLine(id: string, query: string): string | null {
  const w = index.get(id);
  const q = searchText(query).trim();
  if (!w || !enough(q)) return null;
  const at = w.text.indexOf(` ${q}`);
  if (at < 0) return null;
  let i = w.starts.length - 1;
  while (i > 0 && w.starts[i] > at) i--;
  const end = at + 1 + q.length;
  // The words can run on into the next line.
  const next = w.starts[i + 1];
  return next !== undefined && end > next + 1 ? `${w.lines[i]} / ${w.lines[i + 1]}` : w.lines[i];
}
/** One short word is in nearly every song. */
const enough = (q: string) => q.length >= 5 || (q.includes(" ") && q.length >= 4) || /[^\x00-\u024f]{2}/.test(q);

export function searchLyrics(query: string, skip: Set<string>, limit: number): { id: string; line: string }[] {
  if (!enough(searchText(query).trim())) return [];
  const out: { id: string; line: string }[] = [];
  const tracks = get().library.tracks;
  for (const id of index.keys()) {
    if (skip.has(id) || !tracks[id]?.filePath) continue;
    const line = lyricLine(id, query);
    if (line) out.push({ id, line });
    if (out.length >= limit) break;
  }
  return out;
}

let running = false;
/** Fetches lyrics for downloaded songs that don't have any yet, one at a time and without hurry. */
export async function fetchMissingLyrics() {
  if (running) return;
  running = true;
  await loadLyricsIndex();
  let failed = 0;
  for (;;) {
    const t = get().settings.lyricsSearch ? Object.values(get().library.tracks).find((x) => x.filePath && !known.has(x.id)) : undefined;
    if (!t) {
      await new Promise((r) => window.setTimeout(r, 60_000));
      continue;
    }
    try {
      add(t.id, await getLyrics(t));
      failed = 0;
    } catch {
      failed++;
      if (failed >= 3) {
        // Offline, most likely.
        await new Promise((r) => window.setTimeout(r, 10 * 60_000));
        failed = 0;
      } else known.add(t.id);
    }
    await new Promise((r) => window.setTimeout(r, 1500));
  }
}
