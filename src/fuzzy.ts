// Forgiving search: ignores case, accents, apostrophes and punctuation, and allows small typos
// ("dont stop beleiving" finds "Don't Stop Believin'"). Chinese and Japanese names can also be
// found by typing pinyin or romaji (see romaji.ts).
import { readingsOf } from "./romaji";

/** Lowercase, no accents, apostrophes dropped, other punctuation turned into spaces. */
export function searchText(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’‘`´]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Edit distance with swaps counted as one edit, stopping early past `max`. */
export function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const prev2 = new Array(b.length + 1).fill(0);
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    for (let j = 0; j <= b.length; j++) prev2[j] = prev[j];
    prev = cur;
  }
  return prev[b.length];
}

function allowed(len: number) {
  return len <= 3 ? 0 : len <= 5 ? 1 : 2;
}

/** How well one query word matches the words of a text: 3 exact/prefix, 2 inside a word, 1 typo, 0 none. */
function wordScore(q: string, words: string[], joined: string): number {
  let best = 0;
  for (const w of words) {
    if (w.startsWith(q)) return 3;
    if (w.includes(q)) best = Math.max(best, 2);
  }
  if (best) return best;
  // "dontstop" vs "don t stop": match against the text without spaces too.
  if (q.length >= 4 && joined.includes(q)) return 2;
  const max = allowed(q.length);
  if (!max) return 0;
  for (const w of words) {
    // Compare with the word, or with its start when the user is still typing.
    const target = w.length > q.length + max ? w.slice(0, q.length + 1) : w;
    if (distance(q, target, max) <= max) return 1;
  }
  return 0;
}

export interface Matcher {
  (text: string): number;
}

/**
 * Builds a scorer for a query. Returns 0 when some query word doesn't match at all,
 * otherwise a score (higher is better).
 */
export function matcher(query: string): Matcher | null {
  const qWords = searchText(query).split(" ").filter(Boolean);
  if (!qWords.length) return null;
  const qJoined = qWords.join(" ");
  return (text: string) => {
    const extra = readingsOf(text);
    const t = searchText(extra ? `${text} ${extra}` : text);
    const words = t.split(" ");
    const joined = words.join("");
    let total = 0;
    for (const q of qWords) {
      const s = wordScore(q, words, joined);
      if (!s) return 0;
      total += s;
    }
    if (t.startsWith(qJoined)) total += 4;
    else if (t.includes(qJoined)) total += 2;
    return total;
  };
}

/** True when the text matches the query (same rules as search). */
export function textMatches(text: string, query: string): boolean {
  const m = matcher(query);
  return !m || m(text) > 0;
}
