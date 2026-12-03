// Audio analysis for local songs: tempo (BPM), beat phase, tempo changes over time
// (for ritardando / accelerando) and a loudness envelope for the record-player visualizer.
// Runs on the decoded file (read through Rust, decoded by the webview), cached on disk.
import { api } from "./api";
import type { Track } from "./types";

export interface Analysis {
  bpm: number | null;
  /** Time of the first beat, seconds. */
  offset: number;
  /** Loudness 0..1 at ENV_FPS frames per second. */
  env: Float32Array;
  /** Local tempo every few seconds. */
  tempo: { t: number; bpm: number }[];
  duration: number;
}

export const ENV_FPS = 50;
const SR = 22050;
const HOP = 256;
const OFPS = SR / HOP;

const memo = new Map<string, Promise<Analysis | null>>();
let bpms: Record<string, number> = {};
let bpmsLoaded = false;

function keyOf(t: Track) {
  return t.id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 110);
}

export async function loadBpms() {
  if (bpmsLoaded) return;
  bpmsLoaded = true;
  try {
    const raw = await api.loadJson("bpms");
    if (raw) bpms = JSON.parse(raw);
  } catch {
    /* ignore */
  }
}

export function knownBpm(id: string): number | undefined {
  return bpms[id];
}

let bpmSave: number | undefined;
function rememberBpm(id: string, bpm: number) {
  bpms[id] = bpm;
  window.clearTimeout(bpmSave);
  bpmSave = window.setTimeout(() => api.saveJson("bpms", JSON.stringify(bpms)).catch(() => {}), 1500);
}

export function analyze(t: Track): Promise<Analysis | null> {
  if (!t.filePath) return Promise.resolve(null);
  const k = `${t.id}|${t.filePath}`;
  let p = memo.get(k);
  if (!p) {
    p = run(t).catch((e) => {
      console.warn("analysis failed", e);
      return null;
    });
    memo.set(k, p);
  }
  return p;
}

function toB64(u8: Uint8Array) {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(b: string) {
  const s = atob(b);
  const u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return u8;
}

async function run(t: Track): Promise<Analysis | null> {
  const ck = keyOf(t);
  const cached = await api.cacheRead("analysis", ck).catch(() => null);
  if (cached) {
    const c = JSON.parse(cached);
    if (c.path === t.filePath) {
      const env = Float32Array.from(fromB64(c.env), (v) => v / 255);
      if (c.bpm) rememberBpm(t.id, c.bpm);
      return { bpm: c.bpm, offset: c.offset, tempo: c.tempo, env, duration: c.duration };
    }
  }
  const bytes = await api.readAudioBytes(t.filePath!);
  const ctx = new OfflineAudioContext(1, SR, SR);
  const buf = await ctx.decodeAudioData(bytes);
  const n = buf.length;
  const mono = new Float32Array(n);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < n; i++) mono[i] += d[i] / buf.numberOfChannels;
  }
  await idle();

  // Loudness envelope.
  const ehop = Math.round(SR / ENV_FPS);
  const envRaw = new Float32Array(Math.ceil(n / ehop));
  for (let f = 0; f < envRaw.length; f++) {
    let sum = 0;
    const end = Math.min(n, (f + 1) * ehop);
    for (let i = f * ehop; i < end; i++) sum += mono[i] * mono[i];
    envRaw[f] = Math.sqrt(sum / Math.max(1, end - f * ehop));
  }
  const sorted = Float32Array.from(envRaw).sort();
  const ref = sorted[Math.floor(sorted.length * 0.97)] || 1;
  const env = envRaw.map((v) => Math.min(1, v / ref));

  // Onset strength: full band plus a low band (kick drums), positive log-energy change.
  const frames = Math.floor((n - 512) / HOP);
  if (frames < OFPS * 8) return finish(t, ck, { bpm: null, offset: 0, tempo: [], env, duration: buf.duration });
  const low = new Float32Array(n);
  const a = Math.exp((-2 * Math.PI * 150) / SR);
  for (let i = 1; i < n; i++) low[i] = (1 - a) * mono[i] + a * low[i - 1];
  const onset = new Float32Array(frames);
  let pf = 0;
  let pl = 0;
  for (let f = 0; f < frames; f++) {
    let ef = 0;
    let el = 0;
    const s = f * HOP;
    for (let i = s; i < s + 512; i++) {
      ef += mono[i] * mono[i];
      el += low[i] * low[i];
    }
    const lf = Math.log(1e-7 + ef);
    const ll = Math.log(1e-7 + el);
    onset[f] = f ? Math.max(0, lf - pf) + 1.5 * Math.max(0, ll - pl) : 0;
    pf = lf;
    pl = ll;
  }
  await idle();
  // Remove the slowly varying part so autocorrelation sees beats, not loudness.
  const win = Math.round(OFPS * 0.4);
  const o = new Float32Array(frames);
  let acc = 0;
  for (let f = 0; f < frames; f++) {
    acc += onset[f];
    if (f >= win) acc -= onset[f - win];
    o[f] = Math.max(0, onset[f] - acc / Math.min(f + 1, win));
  }

  const global = bestTempo(o, 0, frames, 60, 200);
  if (!global) return finish(t, ck, { bpm: null, offset: 0, tempo: [], env, duration: buf.duration });
  const period = (OFPS * 60) / global;
  let bestOff = 0;
  let bestSum = -1;
  for (let off = 0; off < period; off += 0.5) {
    let sum = 0;
    for (let k = off; k < frames; k += period) sum += o[Math.round(k)] ?? 0;
    if (sum > bestSum) {
      bestSum = sum;
      bestOff = off;
    }
  }

  // Local tempo in 16 s windows every 4 s, near the global tempo.
  const tempo: { t: number; bpm: number }[] = [];
  const W = Math.round(OFPS * 16);
  for (let s = 0; s + W <= frames; s += Math.round(OFPS * 4)) {
    const b = bestTempo(o, s, s + W, global * 0.85, global * 1.15, true);
    if (b) tempo.push({ t: (s + W / 2) / OFPS, bpm: b });
  }
  for (let i = 1; i < tempo.length - 1; i++) {
    const trio = [tempo[i - 1].bpm, tempo[i].bpm, tempo[i + 1].bpm].sort((x, y) => x - y);
    tempo[i] = { ...tempo[i], bpm: trio[1] };
  }

  return finish(t, ck, { bpm: Math.round(global * 10) / 10, offset: bestOff / OFPS, tempo, env, duration: buf.duration });
}

async function finish(t: Track, ck: string, an: Analysis): Promise<Analysis> {
  if (an.bpm) rememberBpm(t.id, an.bpm);
  const env8 = Uint8Array.from(an.env, (v) => Math.round(v * 255));
  await api
    .cacheWrite("analysis", ck, JSON.stringify({ path: t.filePath, bpm: an.bpm, offset: an.offset, tempo: an.tempo, duration: an.duration, env: toB64(env8) }))
    .catch(() => {});
  return an;
}

/** Autocorrelation tempo estimate between frames [from, to), BPM in [lo, hi]. */
function bestTempo(o: Float32Array, from: number, to: number, lo: number, hi: number, flat = false): number | null {
  const maxLag = Math.ceil((OFPS * 60) / lo) * 2 + 2;
  const minLag = Math.floor((OFPS * 60) / (hi * 2)) - 1;
  const r = new Float32Array(maxLag + 1);
  for (let L = Math.max(1, minLag); L <= maxLag; L++) {
    let s = 0;
    for (let i = from; i + L < to; i++) s += o[i] * o[i + L];
    r[L] = s / Math.max(1, to - from - L);
  }
  const at = (lag: number) => {
    const i = Math.floor(lag);
    const f = lag - i;
    return (r[i] ?? 0) * (1 - f) + (r[i + 1] ?? 0) * f;
  };
  let best = 0;
  let bestScore = -Infinity;
  for (let bpm = lo; bpm <= hi; bpm += 0.25) {
    const lag = (OFPS * 60) / bpm;
    let score = at(lag) + 0.5 * at(lag * 2) + 0.25 * at(lag / 2);
    // Prefer common tempos (around 120) when two octaves score alike.
    if (!flat) score *= Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.9) ** 2);
    if (score > bestScore) {
      bestScore = score;
      best = bpm;
    }
  }
  return bestScore > 0 ? best : null;
}

function idle() {
  return new Promise((r) => setTimeout(r, 0));
}

/** Local tempo at time `sec`, from the tempo curve. */
export function tempoAt(an: Analysis, sec: number): number | null {
  if (!an.bpm) return null;
  if (!an.tempo.length) return an.bpm;
  let best = an.tempo[0];
  for (const p of an.tempo) if (Math.abs(p.t - sec) < Math.abs(best.t - sec)) best = p;
  return best.bpm;
}

export function envAt(an: Analysis, sec: number): number {
  const i = Math.floor(sec * ENV_FPS);
  return an.env[Math.min(an.env.length - 1, Math.max(0, i))] ?? 0;
}

/** Forget in-memory results after the cache is cleared. */
export function forgetAnalysis() {
  memo.clear();
  bpms = {};
}

/** Deletes per-song caches that haven't been used for a while. Runs at startup. */
export async function pruneSongCaches(days: number) {
  await api.cachePrune("analysis", days).catch(() => 0);
  await api.cachePrune("streams", 7).catch(() => 0);
  // Left over from the removed note transcriber.
  await api.cacheClear("notes").catch(() => {});
}
