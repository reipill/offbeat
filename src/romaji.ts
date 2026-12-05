// Romanized search for Chinese and Japanese names: typing pinyin finds Chinese characters
// ("xiangni" finds 想你), and typing romaji finds kana and kanji ("omoide" finds 思い出).
// The matching text gets its readings added, so the regular forgiving search handles the rest.
import { pinyin } from "pinyin-pro";
import { toRomaji } from "wanakana";

const HAN = /[㐀-䶿一-鿿豈-﫿]/;
const KANA = /[぀-ヿㇰ-ㇿｦ-ﾟ]/;

export function hasCjk(s: string) {
  return HAN.test(s) || KANA.test(s);
}

const cache = new Map<string, string>();
/** Japanese readings from the worker, by text. */
const japanese = new Map<string, string>();
const asked = new Set<string>();

/** Readings to add to a name for searching ("" when it has no Chinese or Japanese characters). */
export function readingsOf(text: string): string {
  if (!hasCjk(text)) return "";
  const jp = japanese.get(text);
  const key = jp === undefined ? text : `${text}\u0000`;
  let r = cache.get(key);
  if (r === undefined) {
    const parts: string[] = [];
    // Kana to romaji (kanji are left alone here).
    const kanaOut = KANA.test(text) ? toRomaji(text) : text;
    if (kanaOut !== text) parts.push(kanaOut);
    // Chinese characters to pinyin, as separate syllables and run together.
    if (HAN.test(text)) {
      const syl = pinyin(kanaOut, { toneType: "none", type: "array", nonZh: "consecutive", v: true }).filter((x) => x.trim());
      parts.push(syl.join(" "), syl.join(""));
      if (jp === undefined) want(text);
    }
    if (jp) parts.push(jp, jp.replace(/\s+/g, ""));
    r = parts.join(" ");
    cache.set(key, r);
    if (cache.size > 20000) cache.clear();
  }
  return r;
}

/**
 * Romanized forms of a name with Chinese or Japanese characters (romaji, pinyin and, once worked
 * out, the Japanese reading), for matching against catalogs that list it romanized.
 */
export function romanVariants(text: string): string[] {
  if (!hasCjk(text)) return [];
  const out: string[] = [];
  const kanaOut = KANA.test(text) ? toRomaji(text) : text;
  if (HAN.test(text)) {
    out.push(pinyin(kanaOut, { toneType: "none", type: "array", nonZh: "consecutive", v: true }).join(" "));
    if (!japanese.has(text)) want(text);
  } else {
    out.push(kanaOut);
  }
  const jp = japanese.get(text);
  if (jp) out.push(jp);
  return out;
}

/** Waits (up to `ms`) until the Japanese readings of these names are worked out. */
export function whenRead(texts: string[], ms = 4000): Promise<void> {
  const todo = texts.filter((t) => HAN.test(t) && !japanese.has(t));
  if (!todo.length || failed) return Promise.resolve();
  prepareReadings(todo);
  return new Promise((resolve) => {
    const done = () => {
      off();
      window.clearTimeout(timeout);
      resolve();
    };
    const off = onReadings(() => todo.every((t) => japanese.has(t)) && done());
    const timeout = window.setTimeout(done, ms);
  });
}

// ------------------------------------------------------------------ Japanese readings (worker)

let worker: Worker | null = null;
let failed = false;
let pending: string[] = [];
let timer = 0;
let jobId = 0;

function want(text: string) {
  if (failed || asked.has(text)) return;
  asked.add(text);
  pending.push(text);
  window.clearTimeout(timer);
  timer = window.setTimeout(flush, 50);
}

function flush() {
  if (!pending.length) return;
  const texts = pending;
  pending = [];
  try {
    if (!worker) {
      worker = new Worker(new URL("./reading.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (e: MessageEvent<{ id: number; texts?: string[]; out?: string[]; error?: string }>) => {
        const job = jobs.get(e.data.id);
        jobs.delete(e.data.id);
        if (!job) return;
        if (e.data.error) {
          console.warn("Japanese readings unavailable:", e.data.error);
          failed = true;
          return;
        }
        job.forEach((t, i) => japanese.set(t, e.data.out?.[i] ?? ""));
        listeners.forEach((f) => f());
      };
    }
    const id = ++jobId;
    jobs.set(id, texts);
    worker.postMessage({ id, texts });
  } catch {
    failed = true;
  }
}
const jobs = new Map<number, string[]>();

const listeners = new Set<() => void>();
/** Called when more Japanese readings are ready (search results can update). */
export function onReadings(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Works out readings for these names ahead of time (in the background), so search is instant. */
export function prepareReadings(texts: Iterable<string>) {
  for (const t of texts) if (t && HAN.test(t)) want(t);
}
