// Music for recap stories. Plays on its own player (the main queue is paused, then resumed when
// the recap closes) through an "old tape deck" chain: narrow band, warm saturation, wow and
// flutter, and a bed of hiss and vinyl-ish crackle. Songs change with a tape-stop / tape-start.
import { fileUrl, IS_WEBKIT } from "./audiofile";
import { get } from "./store";

export interface TapeStyle {
  lowCut: number;
  highCut: number;
  /** Saturation amount (1 = gentle). */
  drive: number;
  /** Pitch wobble depth in milliseconds of delay. */
  wow: number;
  flutter: number;
  /** Hiss and crackle level (0..1). */
  noise: number;
}

export const CASSETTE: TapeStyle = { lowCut: 110, highCut: 4300, drive: 1.8, wow: 1.6, flutter: 0.25, noise: 0.55 };

interface Chain {
  ctx: AudioContext;
  el: HTMLAudioElement;
  master: GainNode;
  /** The top end of the tape, closed for a moment while songs change on macOS and Linux. */
  lp: BiquadFilterNode;
  noiseGain: GainNode;
}

let chain: Chain | null = null;
let current: string | null = null;
let token = 0;

function makeNoise(ctx: AudioContext): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = sr * 4;
  const buf = ctx.createBuffer(2, len, sr);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let b0 = 0;
    let b1 = 0;
    for (let i = 0; i < len; i++) {
      // Soft hiss (gently filtered white noise).
      const w = Math.random() * 2 - 1;
      b0 = 0.97 * b0 + 0.03 * w;
      b1 = 0.6 * b1 + 0.4 * w;
      d[i] = (b1 - b0) * 0.05;
    }
    // Crackles: short clicks at random, a few per second, some louder pops.
    const clicks = Math.floor(4 * 7 + Math.random() * 10);
    for (let c = 0; c < clicks; c++) {
      const at = Math.floor(Math.random() * (len - 200));
      const amp = (Math.random() < 0.15 ? 0.55 : 0.18) * (Math.random() < 0.5 ? -1 : 1);
      const dur = 8 + Math.floor(Math.random() * 40);
      for (let k = 0; k < dur; k++) d[at + k] += amp * Math.exp(-k / (dur / 4)) * (Math.random() * 0.6 + 0.4);
    }
  }
  return buf;
}

function build(style: TapeStyle): Chain | null {
  try {
    const ctx = new AudioContext({ latencyHint: "playback" });
    const el = new Audio();
    el.crossOrigin = "anonymous";
    el.preload = "auto";
    (el as any).preservesPitch = false;
    const src = ctx.createMediaElementSource(el);

    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = style.lowCut;
    hp.Q.value = 0.8;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = style.highCut;
    lp.Q.value = 0.9;
    const mid = ctx.createBiquadFilter();
    mid.type = "peaking";
    mid.frequency.value = 1100;
    mid.gain.value = 3;
    mid.Q.value = 0.8;

    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * 2 - 1;
      curve[i] = Math.tanh(x * style.drive) / Math.tanh(style.drive);
    }
    shaper.curve = curve;
    shaper.oversample = "2x";

    // Wow (slow) and flutter (fast) pitch wobble from a modulated delay.
    const delay = ctx.createDelay(0.05);
    delay.delayTime.value = 0.012;
    const wow = ctx.createOscillator();
    wow.frequency.value = 0.55;
    const wowAmt = ctx.createGain();
    wowAmt.gain.value = style.wow / 1000;
    const flutter = ctx.createOscillator();
    flutter.frequency.value = 6.8;
    const flutterAmt = ctx.createGain();
    flutterAmt.gain.value = style.flutter / 1000;
    wow.connect(wowAmt).connect(delay.delayTime);
    flutter.connect(flutterAmt).connect(delay.delayTime);
    wow.start();
    flutter.start();

    const master = ctx.createGain();
    master.gain.value = 0;
    src.connect(hp).connect(mid).connect(shaper).connect(lp).connect(delay).connect(master);
    master.connect(ctx.destination);

    const noise = ctx.createBufferSource();
    noise.buffer = makeNoise(ctx);
    noise.loop = true;
    const noiseHp = ctx.createBiquadFilter();
    noiseHp.type = "highpass";
    noiseHp.frequency.value = 500;
    const noiseGain = ctx.createGain();
    noiseGain.gain.value = 0;
    noise.connect(noiseHp).connect(noiseGain).connect(ctx.destination);
    noise.start();
    return { ctx, el, master, lp, noiseGain };
  } catch {
    return null;
  }
}

const vol = () => get().settings.volume;

function rampTo(g: GainNode, v: number, sec: number) {
  const t = g.context.currentTime;
  g.gain.cancelScheduledValues(t);
  g.gain.setValueAtTime(g.gain.value, t);
  g.gain.linearRampToValueAtTime(v, t + sec);
}

/** Muffles the tape, or clears it up again. */
function rampTone(c: Chain, hz: number, sec: number) {
  const f = c.lp.frequency;
  const t = c.ctx.currentTime;
  const now = f.value;
  f.cancelScheduledValues(t);
  f.setValueAtTime(now, t);
  f.exponentialRampToValueAtTime(hz, t + sec);
}

/**
 * Slows the tape like a deck losing power, while fading out. WebKit (macOS, Linux) stutters when the
 * speed glides (see SMOOTH_SPEED in player.ts), so there the tape gets muffled instead.
 */
function tapeStop(c: Chain, sec: number) {
  rampTo(c.master, 0, sec);
  if (IS_WEBKIT) return rampTone(c, 450, sec);
  const start = performance.now();
  const from = c.el.playbackRate;
  const step = () => {
    const p = Math.min(1, (performance.now() - start) / (sec * 1000));
    c.el.playbackRate = Math.max(0.3, from * (1 - p * 0.6));
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** Brings the tape up to speed from slightly slow, like pressing play on an old deck (WebKit: from muffled to clear). */
function tapeStart(c: Chain, sec: number, style: TapeStyle) {
  rampTo(c.master, vol(), sec);
  rampTo(c.noiseGain, vol() * style.noise * 0.6, sec);
  if (IS_WEBKIT) return rampTone(c, style.highCut, sec);
  c.el.playbackRate = 0.82;
  const start = performance.now();
  const step = () => {
    const p = Math.min(1, (performance.now() - start) / (sec * 1000));
    c.el.playbackRate = 0.82 + 0.18 * (1 - Math.pow(1 - p, 3));
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** Plays a song for a story (or keeps playing if it's already the one). */
export async function playStorySong(trackId: string | undefined, style: TapeStyle = CASSETTE) {
  const t = trackId ? get().library.tracks[trackId] : undefined;
  if (!t?.filePath) {
    // No song for this slide: the previous slide's song must not carry on under it.
    silenceStory();
    return;
  }
  if (current === trackId) {
    // Same song as the last slide: keep it going (and pick it back up if it was stopped).
    if (chain && chain.el.paused) resumeStoryMusic(style);
    return;
  }
  chain ??= build(style);
  const c = chain;
  if (!c) return;
  if (c.ctx.state !== "running") c.ctx.resume().catch(() => {});
  const my = ++token;
  if (current) {
    tapeStop(c, 0.35);
    await new Promise((r) => setTimeout(r, 360));
    if (my !== token) return;
  }
  current = trackId!;
  const url = await fileUrl(t.filePath);
  if (my !== token) return;
  c.el.src = url;
  await new Promise<void>((resolve) => {
    const done = () => (c.el.removeEventListener("loadedmetadata", done), resolve());
    c.el.addEventListener("loadedmetadata", done);
    window.setTimeout(done, 1500);
  });
  if (my !== token) return;
  // Start somewhere in the middle, where the chorus usually is.
  if (Number.isFinite(c.el.duration) && c.el.duration > 60) c.el.currentTime = c.el.duration * 0.32;
  c.el.play().catch(() => {});
  tapeStart(c, 0.6, style);
}

/** Tape stops and the music goes quiet (a slide with no song of its own). */
function silenceStory() {
  if (!chain || !current) return;
  const c = chain;
  const my = ++token;
  current = null;
  tapeStop(c, 0.35);
  rampTo(c.noiseGain, vol() * 0.15, 0.35);
  window.setTimeout(() => my === token && c.el.pause(), 380);
}

export function pauseStoryMusic() {
  if (!chain || !current) return;
  const c = chain;
  tapeStop(c, 0.3);
  rampTo(c.noiseGain, 0, 0.3);
  const my = ++token;
  window.setTimeout(() => my === token && c.el.pause(), 320);
}

export function resumeStoryMusic(style: TapeStyle = CASSETTE) {
  if (!chain || !current) return;
  ++token;
  chain.el.play().catch(() => {});
  tapeStart(chain, 0.45, style);
}

export function stopStoryMusic() {
  token++;
  current = null;
  if (!chain) return;
  const c = chain;
  rampTo(c.master, 0, 0.4);
  rampTo(c.noiseGain, 0, 0.4);
  window.setTimeout(() => {
    if (current) return;
    c.el.pause();
    c.el.removeAttribute("src");
    c.el.load();
  }, 450);
}
