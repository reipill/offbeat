// The Web Audio graph every song plays through:
//   <audio> A ─ gain A ─┐
//                       ├─ preamp ─ 10-band EQ ─ analyser ─ speakers
//   <audio> B ─ gain B ─┘
// Two players so one song can fade into the next (crossfade). The analyser feeds the live
// visualizers (progress bar, record player). Built on the first play, since browsers only
// let audio start after a click.
import type { Settings } from "./types";
import { IS_LINUX, IS_MAC } from "./audiofile";

export const EQ_FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const EQ_LABELS = ["32", "64", "125", "250", "500", "1K", "2K", "4K", "8K", "16K"];
export const EQ_RANGE = 12;

export interface EqPreset {
  id: string;
  name: string;
  bands: number[];
  preamp?: number;
}

export const EQ_PRESETS: EqPreset[] = [
  { id: "flat", name: "Flat", bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { id: "bass", name: "Bass Boost", bands: [6, 5.5, 4.5, 3, 1, 0, 0, 0, 0, 0], preamp: -3 },
  { id: "bassCut", name: "Bass Reducer", bands: [-6, -5, -4, -2.5, -1, 0, 0, 0, 0, 0] },
  { id: "treble", name: "Treble Boost", bands: [0, 0, 0, 0, 0, 1, 2.5, 4, 5, 6], preamp: -3 },
  { id: "trebleCut", name: "Treble Reducer", bands: [0, 0, 0, 0, 0, -1, -2.5, -4, -5, -6] },
  { id: "vocal", name: "Vocal", bands: [-2, -2, -1, 1, 3.5, 4, 3, 1.5, 0, -1], preamp: -2 },
  { id: "rock", name: "Rock", bands: [4.5, 3.5, 2, 0.5, -1, -1, 0.5, 2.5, 3.5, 4], preamp: -3 },
  { id: "pop", name: "Pop", bands: [-1, 0, 1.5, 3, 4, 3, 1.5, 0, -0.5, -1], preamp: -2 },
  { id: "hiphop", name: "Hip-Hop", bands: [5, 4.5, 2, 3, -1, -1, 1, -0.5, 1.5, 2.5], preamp: -3 },
  { id: "electronic", name: "Electronic", bands: [4.5, 4, 1.5, 0, -2, 1.5, 1, 1.5, 4, 4.5], preamp: -3 },
  { id: "jazz", name: "Jazz", bands: [3, 2, 1, 2, -1.5, -1.5, 0, 1.5, 3, 3.5], preamp: -2 },
  { id: "classical", name: "Classical", bands: [4, 3, 2.5, 2, -1, -1, 0, 2, 3, 3.5], preamp: -2 },
  { id: "acoustic", name: "Acoustic", bands: [4, 3.5, 3, 1, 2, 1.5, 3, 3.5, 3, 2], preamp: -3 },
  { id: "rnb", name: "R&B", bands: [2.5, 6.5, 5.5, 1.5, -2, -1.5, 2, 2.5, 3, 3.5], preamp: -4 },
  { id: "loudness", name: "Loudness", bands: [5.5, 4, 0, 0, -1.5, 0, -1, -4, 4.5, 1], preamp: -3 },
  { id: "lateNight", name: "Late Night", bands: [3, 2.5, 1.5, 0.5, 0, 0, 0.5, 1, 0.5, -1], preamp: -2 },
  { id: "smallSpeakers", name: "Small Speakers", bands: [-6, -4, 2, 4, 3, 2, 1.5, 1, 0.5, 0], preamp: -2 },
  { id: "headphones", name: "Headphones", bands: [3, 2, 0.5, -0.5, -1, 0, 1.5, 3, 2, 1], preamp: -2 },
];

/** Per-player "worn tape" effect used during DJ transitions: dry/wet mix of a muffled, saturated copy. */
interface Fx {
  dry: GainNode;
  wet: GainNode;
  lp: BiquadFilterNode;
}

interface Graph {
  ctx: AudioContext;
  preamp: GainNode;
  filters: BiquadFilterNode[];
  analyser: AnalyserNode;
  gains: Map<HTMLMediaElement, GainNode>;
  fx: Map<HTMLMediaElement, Fx>;
  trims: Map<HTMLMediaElement, GainNode>;
  limiter: DynamicsCompressorNode;
  /** Overall volume (used on Linux instead of the players' own volume). */
  master: GainNode;
  noise: AudioBuffer;
}

function saturation(drive: number) {
  const curve = new Float32Array(1024);
  for (let i = 0; i < curve.length; i++) {
    const x = (i / (curve.length - 1)) * 2 - 1;
    curve[i] = Math.tanh(x * drive) / Math.tanh(drive);
  }
  return curve;
}

function crackleBuffer(ctx: AudioContext): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * 2);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let b = 0;
  for (let i = 0; i < len; i++) {
    b = 0.6 * b + 0.4 * (Math.random() * 2 - 1);
    d[i] = b * 0.04;
  }
  for (let c = 0; c < 30; c++) {
    const at = Math.floor(Math.random() * (len - 100));
    const amp = (Math.random() < 0.2 ? 0.5 : 0.16) * (Math.random() < 0.5 ? -1 : 1);
    const dur = 6 + Math.floor(Math.random() * 30);
    for (let k = 0; k < dur; k++) d[at + k] += amp * Math.exp(-k / (dur / 4));
  }
  return buf;
}

let graph: Graph | null = null;
let failed = false;

function makeFilters(ctx: BaseAudioContext): BiquadFilterNode[] {
  return EQ_FREQS.map((f, i) => {
    const b = ctx.createBiquadFilter();
    b.type = i === 0 ? "lowshelf" : i === EQ_FREQS.length - 1 ? "highshelf" : "peaking";
    b.frequency.value = f;
    b.Q.value = 1.35;
    b.gain.value = 0;
    return b;
  });
}

/** Builds the graph for these players (once). Returns false if Web Audio isn't available. */
export function ensureGraph(els: HTMLMediaElement[]): boolean {
  if (graph) return true;
  if (failed) return false;
  try {
    // macOS keeps a lot of audio queued with "playback", which is heard again after a seek.
    const ctx = new AudioContext({ latencyHint: IS_MAC ? "interactive" : "playback" });
    const preamp = ctx.createGain();
    const filters = makeFilters(ctx);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.72;
    let node: AudioNode = preamp;
    for (const f of filters) {
      node.connect(f);
      node = f;
    }
    // A gentle safety limiter, so songs turned up by Normalize never clip.
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -1.5;
    limiter.knee.value = 2;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.15;
    node.connect(analyser);
    analyser.connect(limiter);
    const master = ctx.createGain();
    limiter.connect(master);
    master.connect(ctx.destination);
    const gains = new Map<HTMLMediaElement, GainNode>();
    const fx = new Map<HTMLMediaElement, Fx>();
    const trims = new Map<HTMLMediaElement, GainNode>();
    for (const el of els) {
      const src0 = ctx.createMediaElementSource(el);
      const src = ctx.createGain(); // Normalize volume: per-song level trim
      src0.connect(src);
      trims.set(el, src);
      const g = ctx.createGain();
      const dry = ctx.createGain();
      const wet = ctx.createGain();
      wet.gain.value = 0;
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 140;
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 3600;
      lp.Q.value = 1.1;
      const sh = ctx.createWaveShaper();
      sh.curve = saturation(2.4);
      src.connect(dry).connect(g);
      src.connect(hp).connect(sh).connect(lp).connect(wet).connect(g);
      g.connect(preamp);
      gains.set(el, g);
      fx.set(el, { dry, wet, lp });
    }
    graph = { ctx, preamp, filters, analyser, gains, fx, trims, limiter, master, noise: crackleBuffer(ctx) };
    return true;
  } catch (e) {
    console.warn("Web Audio unavailable; EQ, crossfade and the live visualizer are off", e);
    failed = true;
    return false;
  }
}

/**
 * Sets a player's volume. On Linux a player's own volume goes through GStreamer's audio output,
 * which applies it late and reports it back, so a dragged slider lags and jumps. There the player
 * stays at full volume and the graph's master gain (instant) does it instead, once the graph exists.
 */
export function applyVolume(el: HTMLMediaElement, v: number) {
  if (IS_LINUX && graph) {
    if (el.volume !== 1) el.volume = 1;
    graph.master.gain.setTargetAtTime(v, graph.ctx.currentTime, 0.015);
  } else {
    el.volume = v;
  }
}

export function graphReady() {
  return !!graph;
}

/** Browsers suspend audio contexts until a click; call before playing. */
export function resumeGraph() {
  if (graph && graph.ctx.state !== "running") graph.ctx.resume().catch(() => {});
}

/** Sets a player's level, now or at a context time `at`. */
export function setElementGain(el: HTMLMediaElement, v: number, at?: number) {
  const g = graph?.gains.get(el);
  if (!g) return;
  const t = Math.max(graph!.ctx.currentTime, at ?? 0);
  g.gain.cancelScheduledValues(t);
  g.gain.setValueAtTime(v, t);
}

/** For DJ mixes played from a decoded copy: the graph's context and where to plug in (before the EQ). */
export function mixInput(): { ctx: AudioContext; input: AudioNode } | null {
  return graph ? { ctx: graph.ctx, input: graph.preamp } : null;
}

/**
 * The level a decoded copy of this player's song should play at to sound the same: its Normalize
 * trim, times the volume (which on Linux the graph applies itself, after this point).
 */
export function mixLevel(el: HTMLMediaElement, volume: number): number {
  const trim = graph?.trims.get(el)?.gain.value ?? 1;
  return trim * (IS_LINUX ? 1 : volume);
}

/** Smoothly moves a player's level (equal-power curve, so the crossfade doesn't dip). */
export function rampElementGain(el: HTMLMediaElement, from: number, to: number, sec: number) {
  const g = graph?.gains.get(el);
  if (!g) return;
  const now = graph!.ctx.currentTime;
  const steps = 32;
  const curve = new Float32Array(steps);
  for (let i = 0; i < steps; i++) {
    const p = i / (steps - 1);
    const fadeIn = to > from;
    const x = fadeIn ? p : 1 - p;
    const v = Math.sin((x * Math.PI) / 2);
    curve[i] = from + (to - from) * (fadeIn ? v : 1 - v);
  }
  g.gain.cancelScheduledValues(now);
  g.gain.setValueAtTime(from, now);
  try {
    g.gain.setValueCurveAtTime(curve, now, Math.max(0.05, sec));
  } catch {
    g.gain.linearRampToValueAtTime(to, now + Math.max(0.05, sec));
  }
}

/** Normalize volume: the level the song should play at (dB), so all songs sound about as loud. */
export const NORMALIZE_TARGET = -15;
export function normalizeGainDb(loudness: number | undefined, on: boolean): number {
  if (!on || loudness == null) return 0;
  return Math.max(-12, Math.min(6, NORMALIZE_TARGET - loudness));
}

/** Sets a player's level trim (dB), smoothly. */
export function setElementTrim(el: HTMLMediaElement, db: number) {
  const g = graph?.trims.get(el);
  if (!g) return;
  g.gain.setTargetAtTime(Math.pow(10, db / 20), graph!.ctx.currentTime, 0.05);
}

/** Blends a player toward the worn-tape sound (0 = clean, 1 = fully worn) over `sec`. */
export function rampTapeFx(el: HTMLMediaElement, amount: number, sec: number) {
  const f = graph?.fx.get(el);
  if (!f) return;
  const t = graph!.ctx.currentTime;
  const a = Math.max(0, Math.min(1, amount));
  for (const [node, v] of [
    [f.dry.gain, 1 - a * 0.85],
    [f.wet.gain, a * 1.1],
    [f.lp.frequency, 3600 - a * 2200],
  ] as const) {
    node.cancelScheduledValues(t);
    node.setValueAtTime(node.value, t);
    node.linearRampToValueAtTime(v, t + Math.max(0.02, sec));
  }
}

/** A short burst of tape hiss and crackle (for DJ transitions). */
export function crackle(sec: number, level: number) {
  if (!graph) return;
  const { ctx } = graph;
  const src = ctx.createBufferSource();
  src.buffer = graph.noise;
  src.loop = true;
  const hp = ctx.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = 600;
  const g = ctx.createGain();
  const t = ctx.currentTime;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(level, t + Math.min(0.08, sec / 3));
  g.gain.setValueAtTime(level, t + sec * 0.7);
  g.gain.linearRampToValueAtTime(0, t + sec);
  src.connect(hp).connect(g).connect(graph.preamp);
  src.start(t, Math.random() * 1.5);
  src.stop(t + sec + 0.05);
}

export function getAnalyser(): AnalyserNode | null {
  return graph?.analyser ?? null;
}

function eqValues(s: Pick<Settings, "eqEnabled" | "eqBands" | "eqPreamp">) {
  const on = s.eqEnabled;
  return {
    bands: EQ_FREQS.map((_, i) => (on ? Math.max(-EQ_RANGE, Math.min(EQ_RANGE, s.eqBands[i] ?? 0)) : 0)),
    preamp: on ? Math.max(-EQ_RANGE, Math.min(EQ_RANGE, s.eqPreamp ?? 0)) : 0,
  };
}

/** Applies the EQ settings (smoothly, so moving a slider doesn't click). */
export function applyEq(s: Pick<Settings, "eqEnabled" | "eqBands" | "eqPreamp">) {
  if (!graph) return;
  const { bands, preamp } = eqValues(s);
  const t = graph.ctx.currentTime;
  graph.filters.forEach((f, i) => f.gain.setTargetAtTime(bands[i], t, 0.03));
  graph.preamp.gain.setTargetAtTime(Math.pow(10, preamp / 20), t, 0.03);
}

/** The EQ's combined frequency response in dB at the given frequencies (for the curve drawing). */
let offline: { ctx: OfflineAudioContext; filters: BiquadFilterNode[] } | null = null;
export function eqResponse(s: Pick<Settings, "eqEnabled" | "eqBands" | "eqPreamp">, freqs: Float32Array): Float32Array {
  const out = new Float32Array(freqs.length);
  try {
    offline ??= (() => {
      const ctx = new OfflineAudioContext(1, 128, 44100);
      return { ctx, filters: makeFilters(ctx) };
    })();
    const { bands, preamp } = eqValues({ ...s, eqEnabled: true });
    const mag = new Float32Array(freqs.length);
    const phase = new Float32Array(freqs.length);
    offline.filters.forEach((f, i) => {
      f.gain.value = bands[i];
      f.getFrequencyResponse(freqs as Float32Array<ArrayBuffer>, mag, phase);
      for (let k = 0; k < freqs.length; k++) out[k] += 20 * Math.log10(Math.max(1e-6, mag[k]));
    });
    for (let k = 0; k < freqs.length; k++) out[k] += preamp;
  } catch {
    /* no Web Audio: flat line */
  }
  return out;
}
