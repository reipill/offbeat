// DJ mixes for automatic song changes. The outgoing song's last stretch is decoded and played
// through Web Audio, where speed changes are smooth on every system (the <audio> player's own speed
// control stutters on WebKit, i.e. macOS and Linux). That allows beat-matched blends, scratches and
// backspins. The incoming song plays normally in the regular player.
import { fileBytes } from "./audiofile";
import { crackle, mixInput } from "./audiograph";

/** How much of the end of a song is decoded (seconds): the longest crossfade plus some lead. */
const TAIL = 45;

interface Tail {
  key: string;
  fwd: AudioBuffer;
  rev: AudioBuffer;
  /** Song time of the tail's first sample. */
  from: number;
  len: number;
}

let tail: Tail | null = null;
let loading: string | null = null;

/** The end of this song is decoded and ready to mix from. */
export function tailReady(path: string): boolean {
  return tail?.key === path;
}

/** Decodes the end of a song in the background (call a while before it ends). */
export function prepareTail(path: string) {
  if (tail?.key === path || loading === path) return;
  const m = mixInput();
  if (!m) return;
  loading = path;
  (async () => {
    const bytes = await fileBytes(path);
    const dec = await m.ctx.decodeAudioData(bytes);
    const sr = dec.sampleRate;
    const start = Math.max(0, dec.length - Math.round(TAIL * sr));
    const n = dec.length - start;
    const channels = Math.min(2, dec.numberOfChannels);
    const fwd = new AudioBuffer({ length: n, numberOfChannels: channels, sampleRate: sr });
    const rev = new AudioBuffer({ length: n, numberOfChannels: channels, sampleRate: sr });
    for (let c = 0; c < channels; c++) {
      const d = dec.getChannelData(c).subarray(start);
      fwd.copyToChannel(d, c);
      const r = rev.getChannelData(c);
      for (let i = 0; i < n; i++) r[i] = d[n - 1 - i];
    }
    if (loading === path) tail = { key: path, fwd, rev, from: start / sr, len: n / sr };
  })()
    .catch(() => {})
    .finally(() => {
      if (loading === path) loading = null;
    });
}

/** One stretch of movement: position `pos0` at time `t0`, speed easing from r0 to r1 until t1. */
interface Seg {
  t0: number;
  pos0: number;
  r0: number;
  t1: number;
  r1: number;
  dir: 1 | -1;
}

/** The outgoing song, played from its decoded end. Times are AudioContext times. */
class Deck {
  private src: AudioBufferSourceNode | null = null;
  private segs: Seg[] = [];
  readonly out: GainNode;
  readonly ctx: AudioContext;

  constructor(
    private t: Tail,
    level: number,
  ) {
    const m = mixInput()!;
    this.ctx = m.ctx;
    this.out = this.ctx.createGain();
    this.out.gain.value = level;
    this.out.connect(m.input);
  }

  private seg(at: number): Seg {
    let s = this.segs[0];
    for (const x of this.segs) if (x.t0 <= at) s = x;
    return s;
  }

  rateAt(at: number): number {
    const s = this.seg(at);
    if (at >= s.t1 || s.t1 <= s.t0) return s.r1;
    return s.r0 + ((s.r1 - s.r0) * (at - s.t0)) / (s.t1 - s.t0);
  }

  /** Song position (seconds) at a context time. */
  pos(at: number): number {
    const s = this.seg(at);
    const span = Math.max(0, s.t1 - s.t0);
    const dt = Math.max(0, at - s.t0);
    let moved: number;
    if (dt <= span && span > 0) moved = s.r0 * dt + ((s.r1 - s.r0) * dt * dt) / (2 * span);
    else moved = (s.r0 + s.r1) * 0.5 * span + s.r1 * (dt - span);
    return s.pos0 + s.dir * moved;
  }

  /** Plays from `songPos` at `at`, forward (1) or backward (-1), at `rate`. */
  play(dir: 1 | -1, songPos: number, at: number, rate: number) {
    const old = this.src;
    if (old) {
      try {
        old.stop(at);
      } catch {
        /* already stopped */
      }
    }
    const s = this.ctx.createBufferSource();
    s.buffer = dir > 0 ? this.t.fwd : this.t.rev;
    s.connect(this.out);
    const inTail = songPos - this.t.from;
    const offset = dir > 0 ? inTail : this.t.len - inTail;
    s.playbackRate.setValueAtTime(Math.max(0.0001, rate), at);
    s.start(at, Math.min(Math.max(0, offset), Math.max(0, this.t.len - 0.01)));
    this.src = s;
    this.segs.push({ t0: at, pos0: songPos, r0: rate, t1: at, r1: rate, dir });
  }

  /** Eases the speed to `to` over `sec`, starting at `at`. */
  ramp(to: number, at: number, sec: number) {
    if (!this.src) return;
    const s = this.seg(at);
    const from = this.rateAt(at);
    const p = this.src.playbackRate;
    p.cancelScheduledValues(at);
    p.setValueAtTime(Math.max(0.0001, from), at);
    p.linearRampToValueAtTime(Math.max(0.0001, to), at + Math.max(0.01, sec));
    this.segs.push({ t0: at, pos0: this.pos(at), r0: from, t1: at + Math.max(0.01, sec), r1: to, dir: s.dir });
  }

  /** Equal-power fade of the level to 0 over `sec`, from `at`. */
  fadeOut(at: number, sec: number) {
    const g = this.out.gain;
    const from = g.value;
    const steps = 32;
    const curve = new Float32Array(steps);
    for (let i = 0; i < steps; i++) curve[i] = from * Math.cos(((i / (steps - 1)) * Math.PI) / 2);
    g.cancelScheduledValues(at);
    g.setValueAtTime(from, at);
    try {
      g.setValueCurveAtTime(curve, at, Math.max(0.05, sec));
    } catch {
      g.linearRampToValueAtTime(0, at + Math.max(0.05, sec));
    }
  }

  stopAt(at: number) {
    const src = this.src;
    try {
      src?.stop(at);
    } catch {
      /* already stopped */
    }
    const ms = Math.max(0, (at - this.ctx.currentTime) * 1000) + 120;
    window.setTimeout(() => {
      src?.disconnect();
      this.out.disconnect();
    }, ms);
  }

  /** Stops right away with a tiny fade (skipped, paused, or another song chosen). */
  cancel() {
    const now = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(now);
    this.out.gain.setValueAtTime(this.out.gain.value, now);
    this.out.gain.linearRampToValueAtTime(0, now + 0.05);
    this.stopAt(now + 0.06);
  }
}

let deck: Deck | null = null;
/** Ends when the deck finishes on its own. */
let deckDone = 0;

/** Stops any mix that's still sounding. */
export function cancelMix() {
  window.clearTimeout(deckDone);
  blend = null;
  deck?.cancel();
  deck = null;
}

function begin(path: string, level: number): Deck | null {
  cancelMix();
  if (!tail || tail.key !== path || !mixInput()) return null;
  deck = new Deck(tail, level);
  return deck;
}

function finishAt(d: Deck, at: number) {
  d.stopAt(at);
  window.clearTimeout(deckDone);
  deckDone = window.setTimeout(() => deck === d && (deck = null), Math.max(0, (at - d.ctx.currentTime) * 1000) + 200);
}

/** A song's beat grid: seconds per beat, and the song time of a beat. */
export interface Beats {
  len: number;
  offset: number;
}

export interface Started {
  /** Context time the deck takes over (mute the regular player from then). */
  at: number;
  /** Context time now, for converting. */
  now: number;
}

/** The blend in progress: the speed it settles at, when it gets there, and its beat grid. */
let blend: { deck: Deck; rate: number; settled: number; beats: Beats } | null = null;

/**
 * Beat-matched blend: the outgoing song carries on from `pos`, eases to `rate` (the incoming
 * song's tempo) over two beats and fades out over `sec`.
 */
export function startBlend(path: string, pos: number, level: number, rate: number, sec: number, beats: Beats): Started | null {
  const d = begin(path, level);
  if (!d) return null;
  const now = d.ctx.currentTime;
  const at = now + 0.03;
  d.play(1, pos + 0.03, at, 1);
  d.ramp(rate, at, beats.len * 2);
  d.fadeOut(at, sec);
  finishAt(d, at + sec + 0.1);
  blend = { deck: d, rate, settled: at + beats.len * 2, beats };
  return { at, now };
}

/**
 * Lines the outgoing song's beat up with the incoming one, once the outgoing song has settled at
 * its new speed. `incomingTime` reads the incoming player's position (null if it's gone).
 */
export function alignBlend(incomingTime: () => number | null, beatsB: Beats) {
  const b = blend;
  if (!b || deck !== b.deck) return;
  const d = b.deck;
  const wait = Math.max(0, b.settled - d.ctx.currentTime) + 0.05;
  window.setTimeout(() => {
    if (deck !== d || blend !== b) return;
    const tB = incomingTime();
    if (tB == null) return;
    const now = d.ctx.currentTime;
    const rate = d.rateAt(now);
    // How far into its current beat each song is (real seconds).
    const pA = (d.pos(now) - b.beats.offset) / b.beats.len;
    const intoA = ((pA - Math.floor(pA)) * b.beats.len) / rate;
    const pB = (tB - beatsB.offset) / beatsB.len;
    const intoB = (pB - Math.floor(pB)) * beatsB.len;
    // Compare on the finer grid (one song may count half or double the other's tempo).
    const G = Math.min(b.beats.len / rate, beatsB.len);
    let e = (((intoB - intoA) % G) + G) % G;
    if (e > G / 2) e -= G;
    if (Math.abs(e) < 0.004) return;
    // The incoming beat is e seconds ahead: run the outgoing song a touch faster (or slower)
    // for a moment to catch up, at most 5% off its speed.
    const at = now + 0.02;
    const delta = e * rate;
    const T = Math.max(0.6, Math.abs(delta) / (0.05 * rate));
    d.ramp(rate + delta / T, at, 0.08);
    d.ramp(rate, at + T, 0.08);
  }, wait * 1000);
}

/**
 * Scratch and backspin: from the next beat, a few quick scratches, then the record is spun back
 * and slows to a stop. Returns when (context time) the next song should drop in.
 */
export function startBackspin(path: string, pos: number, level: number, beats: Beats, volume: number): (Started & { drop: number }) | null {
  const d = begin(path, level);
  if (!d) return null;
  const now = d.ctx.currentTime;
  const at = now + 0.03;
  const p0 = pos + 0.03;
  d.play(1, p0, at, 1);
  // The next beat (at least a moment away).
  const bl = Math.min(1, Math.max(0.3, beats.len));
  const k = Math.ceil((p0 + 0.08 - beats.offset) / bl);
  const tb = at + (beats.offset + k * bl - p0);
  // Scratches on the beat: back, forward, back, forward (a sixteenth note each).
  const q = bl / 4;
  const moves: [1 | -1, number][] = [
    [-1, 1.5],
    [1, 1.5],
    [-1, 1.5],
    [1, 1],
  ];
  moves.forEach(([dir, rate], i) => {
    const t = tb + i * q;
    d.play(dir, d.pos(t), t, rate);
  });
  // Backspin on the following beat: fast backwards, slowing to a stop.
  const ts = tb + bl;
  const spin = 0.9;
  d.play(-1, d.pos(ts), ts, 3);
  d.ramp(0.05, ts, spin);
  d.fadeOut(ts + spin * 0.25, spin * 0.75);
  const delay = Math.max(0, ts - d.ctx.currentTime);
  window.setTimeout(() => crackle(spin, 0.2 * volume), delay * 1000);
  finishAt(d, ts + spin + 0.05);
  return { at, now, drop: ts + spin * 0.45 };
}
