// Wear: playlist and album covers age as you listen. Every song played from one rubs a little
// off its edges and adds a little grime (up to a limit). Covers can be repaired (RepairView).
//
// Each device counts its own plays, and the wear is the sum of the counts minus the total at the
// last repair. Counts only go up, so syncing them between devices can't add the same play twice.
import { get, mutateLibrary, set } from "./store";
import { syncIdOf } from "./devsync";
import { rng } from "./mixes";
import type { Library, WearPart, WearRecord } from "./types";

/** Songs played (since the last repair) until fully worn. */
const EDGE_FULL = 220;
const GRIME_FULL = 140;
export const EDGES: WearPart[] = ["t", "r", "b", "l"];
export const PARTS: WearPart[] = ["g", ...EDGES];
export type WearLevels = Record<WearPart, number>;
export const NO_WEAR: WearLevels = { g: 0, t: 0, r: 0, b: 0, l: 0 };

/** "p|<playlist's shared id>" or "a|<album key>": the same on every device. */
export function wearTarget(contextId: string | null, lib: Library = get().library): string | null {
  if (!contextId) return null;
  if (contextId.startsWith("album:")) return `a|${contextId.slice(6)}`;
  const p = lib.playlists.find((x) => x.id === contextId);
  return p ? `p|${syncIdOf(p)}` : null;
}

export const wearTotal = (r: WearRecord | undefined) => (r ? Object.values(r.n).reduce((a, b) => a + b, 0) : 0);

/** How worn each part is, 0 (new) to 1. Edges wear at slightly different speeds. */
export function wearLevels(target: string, rec: WearRecord | undefined, dev?: Partial<WearLevels>): WearLevels {
  const out = { ...NO_WEAR };
  const total = wearTotal(rec);
  const r = rng(`wear${target}`);
  for (const p of PARTS) {
    const speed = p === "g" ? 1 : 0.75 + r() * 0.5;
    const since = Math.max(0, total - (rec?.rep[p] ?? 0));
    out[p] = dev?.[p] ?? Math.min(1, (since * speed) / (p === "g" ? GRIME_FULL : EDGE_FULL));
  }
  return out;
}

/** In-memory wear set by hand in Settings > Developer (dev builds only). "*" is every cover. */
export function devLevels(target: string, dev: Record<string, Partial<WearLevels>>): Partial<WearLevels> | undefined {
  return dev[target] ?? dev["*"];
}

export function levelsNow(target: string): WearLevels {
  const s = get();
  return wearLevels(target, s.library.wear?.[target], devLevels(target, s.devWear));
}
export const isWorn = (l: WearLevels) => PARTS.some((p) => l[p] > 0.02);

// ------------------------------------------------------------------ counting listens

let heard = { key: "", ms: 0, counted: false };

/** Called with real listening time. A song counts once it has played for 30 s (or half of it). */
export function wearListen(trackId: string, ms: number) {
  const s = get();
  if (!s.settings.wear) return;
  const key = `${s.player.contextId}|${trackId}`;
  if (heard.key !== key) heard = { key, ms: 0, counted: false };
  heard.ms += ms;
  const dur = (s.player.duration || 180) * 1000;
  if (!heard.counted && heard.ms >= Math.min(30_000, dur / 2)) {
    heard.counted = true;
    const target = wearTarget(s.player.contextId);
    if (target) addWear(target, 1);
  } else if (heard.counted && heard.ms >= dur * 0.98) {
    heard = { key, ms: 0, counted: false }; // on repeat: the next time round counts again
  }
}

/** The name this device counts under. Before device sync has an id, plays wait under "here". */
const myId = () => get().sync?.me || "here";

function addWear(target: string, plays: number) {
  const me = myId();
  mutateLibrary((lib) => {
    const cur = lib.wear?.[target] ?? { n: {}, rep: {} };
    const n = { ...cur.n };
    if (me !== "here" && n.here) {
      n[me] = (n[me] ?? 0) + n.here;
      delete n.here;
    }
    n[me] = (n[me] ?? 0) + plays;
    return { ...lib, wear: { ...lib.wear, [target]: { ...cur, n, d: cur.w && cur.w.at > (cur.d ?? 0) ? cur.d : Date.now() } } };
  });
}

// ------------------------------------------------------------------ repairing

export function repairParts(target: string, parts: WearPart[]) {
  const dev = devLevels(target, get().devWear);
  if (dev) set((s) => ({ devWear: { ...s.devWear, [target]: { ...dev, ...Object.fromEntries(parts.map((p) => [p, 0])) } } }));
  const cur = get().library.wear?.[target];
  if (!cur) return;
  const total = wearTotal(cur);
  mutateLibrary((lib) => ({
    ...lib,
    wear: { ...lib.wear, [target]: { ...cur, rep: { ...cur.rep, ...Object.fromEntries(parts.map((p) => [p, total])) } } },
  }));
}

/** Every cover good as new. The play counts stay (rare pressings go by them); the wear is marked repaired. */
export function clearAllWear() {
  set({ devWear: {} });
  mutateLibrary((lib) => ({
    ...lib,
    wear: Object.fromEntries(Object.entries(lib.wear ?? {}).map(([k, r]) => [k, { ...r, rep: Object.fromEntries(PARTS.map((p) => [p, wearTotal(r)])) }])),
  }));
}

/** Forgets wear of playlists that no longer exist. */
export function pruneWear() {
  const lib = get().library;
  if (!lib.wear) return;
  const keep = new Set(lib.playlists.map((p) => `p|${syncIdOf(p)}`));
  const gone = Object.keys(lib.wear).filter((k) => k.startsWith("p|") && !keep.has(k));
  if (!gone.length) return;
  mutateLibrary((l) => ({ ...l, wear: Object.fromEntries(Object.entries(l.wear ?? {}).filter(([k]) => !gone.includes(k))) }));
}

// ------------------------------------------------------------------ the look

const N = 256;
/** Tileable cloudy noise, 0..1, made once. */
function noiseTile(seed: string, octaves: number[]): Float32Array {
  const out = new Float32Array(N * N);
  const r = rng(seed);
  let amp = 1;
  let sum = 0;
  for (const cells of octaves) {
    const g = Float32Array.from({ length: cells * cells }, () => r());
    for (let y = 0; y < N; y++) {
      const fy = (y / N) * cells;
      const y0 = Math.floor(fy);
      const ty = fy - y0;
      const sy = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < N; x++) {
        const fx = (x / N) * cells;
        const x0 = Math.floor(fx);
        const tx = fx - x0;
        const sx = tx * tx * (3 - 2 * tx);
        const a = g[y0 * cells + x0];
        const b = g[y0 * cells + ((x0 + 1) % cells)];
        const c = g[((y0 + 1) % cells) * cells + x0];
        const d = g[((y0 + 1) % cells) * cells + ((x0 + 1) % cells)];
        out[y * N + x] += amp * (a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy);
      }
    }
    sum += amp;
    amp *= 0.55;
  }
  for (let i = 0; i < out.length; i++) out[i] /= sum;
  return out;
}
let tiles: { soft: Float32Array; rough: Float32Array; fine: Float32Array } | null = null;
const getTiles = () => (tiles ??= { soft: noiseTile("soft", [4, 8, 16]), rough: noiseTile("rough", [16, 32, 64]), fine: noiseTile("fine", [64, 128, 256]) });

/**
 * Paints the wear for these levels: bare paper showing along the rubbed edges and corners, a worn
 * ring where the record presses through, and a whitish grime over the picture.
 */
export function paintWear(target: string, lv: WearLevels, what: "all" | "grime" | "edges" = "all"): HTMLCanvasElement {
  const { soft, rough, fine } = getTiles();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = N;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(N, N);
  const px = img.data;
  const r = rng(`look${target}`);
  const ox = Math.floor(r() * N);
  const oy = Math.floor(r() * N);
  const at = (t: Float32Array, x: number, y: number) => t[((y + oy) & 255) * N + ((x + ox) & 255)];
  const depth = (l: number) => (l <= 0 ? 0 : 2 + 15 * Math.pow(l, 0.8));
  const ring = ((lv.t + lv.r + lv.b + lv.l) / 4 - 0.35) / 0.65;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const i = (y * N + x) * 4;
      let a = 0;
      let c0 = 236, c1 = 234, c2 = 226;
      if (what !== "edges" && lv.g > 0) {
        const cloud = at(soft, x, y);
        const smear = at(rough, x, (y * 3) & 255);
        a = lv.g * 0.6 * Math.min(1, Math.max(0, 0.18 + cloud * 0.95 + (smear - 0.5) * 0.5));
      }
      if (what !== "grime") {
        // How far into the picture each edge is rubbed here; two edges add up in the corners.
        let e = 0;
        const rub = (d: number, l: number, along: number, other: number) => {
          if (l <= 0) return;
          const corner = Math.exp(-Math.min(along, N - 1 - along) / 16) * other * 16;
          const n = 0.25 + 1.5 * at(soft, along, d * 2 + 40) * at(rough, along, d);
          const reach = depth(l) * n + corner * (0.5 + at(rough, x, y));
          if (d < reach) e = Math.max(e, Math.min(1, (reach - d) / 2.2) * (0.72 + 0.28 * at(fine, x, y)));
          else if (d < reach * 2.4 && at(fine, x, y) > 0.66 - l * 0.08) e = Math.max(e, 0.75 * (1 - (d - reach) / (reach * 1.4)));
        };
        const nearX = x < N / 2 ? lv.l : lv.r;
        const nearY = y < N / 2 ? lv.t : lv.b;
        rub(y, lv.t, x, Math.min(lv.t, nearX));
        rub(N - 1 - y, lv.b, x, Math.min(lv.b, nearX));
        rub(x, lv.l, y, Math.min(lv.l, nearY));
        rub(N - 1 - x, lv.r, y, Math.min(lv.r, nearY));
        if (ring > 0) {
          const d = Math.abs(Math.hypot(x - 128, y - 128) - 108);
          if (d < 3.5) e = Math.max(e, ring * 0.55 * (1 - d / 3.5) * (at(rough, x, y) > 0.44 ? 1 : 0.15));
        }
        if (e > 0) {
          const f = at(fine, x, y) * 34 - 17;
          const keep = a * (1 - e);
          const sum = e + keep;
          c0 = (c0 * keep + (226 + f) * e) / sum;
          c1 = (c1 * keep + (212 + f) * e) / sum;
          c2 = (c2 * keep + (186 + f) * e) / sum;
          a = sum;
        }
      }
      px[i] = c0;
      px[i + 1] = c1;
      px[i + 2] = c2;
      px[i + 3] = Math.min(255, a * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

// Pictures of the wear, made a few at a time so opening Home doesn't stutter.
const cache = new Map<string, string>();
const waiting: { key: string; run: () => void }[] = [];
let busy = false;
function pump() {
  const job = waiting.shift();
  if (!job) return void (busy = false);
  busy = true;
  job.run();
  window.setTimeout(pump, 0);
}
const step = (v: number) => (v > 0.004 ? Math.max(1, Math.round(v * 24)) : 0);

/** A picture of this wear (from the cache, or via `done` a moment later). Null: nothing to show. */
export function wearImage(target: string, lv: WearLevels, done: (url: string) => void): string | null {
  const q = PARTS.map((p) => step(lv[p]));
  if (!q.some(Boolean)) return null;
  const key = `${target}#${q.join(",")}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const run = () => {
    let url = cache.get(key);
    if (!url) {
      const rounded = Object.fromEntries(PARTS.map((p, i) => [p, q[i] / 24])) as WearLevels;
      url = paintWear(target, rounded).toDataURL("image/png");
      if (cache.size > 300) cache.delete(cache.keys().next().value!);
      cache.set(key, url);
    }
    done(url);
  };
  waiting.push({ key, run });
  if (!busy) {
    busy = true;
    window.setTimeout(pump, 0);
  }
  return "";
}
