// Romanized search for Chinese and Japanese names: typing pinyin finds Chinese characters
// ("xiangni" finds 想你), and typing romaji finds kana and kanji ("omoide" finds 思い出).
// The matching text gets its readings added, so the regular forgiving search handles the rest.
import { installPlugin, plug, usePlugins } from "./plugins";
import { ask, get, updateSettings } from "./store";
import { pinyin } from "pinyin-pro";
import { toRomaji } from "wanakana";

const HAN = /[㐀-䶿一-鿿豈-﫿]/;
const KANA = /[぀-ヿㇰ-ㇿｦ-ﾟ]/;

export function hasCjk(s: string) {
  return HAN.test(s) || KANA.test(s);
}

const cache = new Map<string, string>();
/** Japanese readings from the Japanese Dictionary plugin, by text. */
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
  if (!todo.length || !plug("japanese-dictionary")) return Promise.resolve();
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

// ------------------------------------------------------------------ Japanese readings (plugin)

/** Names waiting to be read. Without the Japanese Dictionary plugin they wait until it's there. */
let pending = new Set<string>();
let timer = 0;

function want(text: string) {
  if (asked.has(text)) return;
  asked.add(text);
  pending.add(text);
  window.clearTimeout(timer);
  timer = window.setTimeout(flush, 50);
}

function flush() {
  const dictionary = plug("japanese-dictionary");
  if (!dictionary) return suggest();
  if (!pending.size) return;
  const texts = [...pending];
  pending = new Set();
  dictionary
    .read(texts)
    .then((out) => {
      if (plug("japanese-dictionary") !== dictionary) return; // switched off meanwhile
      texts.forEach((t, i) => japanese.set(t, out[i] ?? ""));
      listeners.forEach((f) => f());
    })
    .catch((e) => {
      console.warn("Japanese readings unavailable:", e);
      texts.forEach((t) => japanese.set(t, ""));
    });
}

// Switched on: read what's waiting. Switched off: forget the readings, and wait for it again.
usePlugins.subscribe((s, before) => {
  const [now, was] = [s.live["japanese-dictionary"], before.live["japanese-dictionary"]];
  if (now === was) return;
  if (!now) {
    pending = new Set(asked);
    japanese.clear();
    cache.clear();
    listeners.forEach((f) => f());
  } else flush();
});

/** Asks once whether to get the dictionary, when there are Japanese names (kana shows they are). */
function suggest() {
  const s = get();
  const { installed, store } = usePlugins.getState();
  const info = store?.find((p) => p.id === "japanese-dictionary");
  // Not while something else is open, and not before the question about all the plugins.
  if (!info || installed[info.id] || s.settings.dictionaryOffered || !s.settings.pluginsOffered || s.dialog || s.prompt || s.tutorialOpen) return;
  if (![...pending].some((t) => KANA.test(t))) return;
  updateSettings({ dictionaryOffered: true });
  ask({
    title: "Search Japanese songs in romaji?",
    body: `You have songs with Japanese names. The Japanese Dictionary plugin (${Math.round(info.size / 1e6)} MB) finds them when you type how they sound. You can also get it later in Settings > Plugins.`,
    buttons: [
      { label: "Not now", value: "cancel", variant: "plain" },
      { label: "Get it", value: "ok", variant: "primary" },
    ],
  }).then((a) => void (a === "ok" && installPlugin("japanese-dictionary")));
}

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
