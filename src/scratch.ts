// Scratch sound for the record player. The HTML audio player can't play backwards, so while the
// record is being dragged the sound comes from a decoded copy of the song (and a reversed copy),
// played through Web Audio at the speed and direction of the hand.
import { soundPath } from "./sound";
import { fileBytes } from "./audiofile";
import type { Track } from "./types";

const SR = 44100;

interface Buffers {
  key: string;
  fwd: AudioBuffer;
  rev: AudioBuffer;
}

let ctx: AudioContext | null = null;
let buffers: Buffers | null = null;
let loading: { key: string; p: Promise<Buffers | null> } | null = null;

let analyser: AnalyserNode | null = null;
function audioCtx() {
  ctx ??= new AudioContext({ sampleRate: SR });
  return ctx;
}

/** Scratch sound goes through this (to the speakers), so the visualizers move while scratching. */
function scratchOut(c: AudioContext): AudioNode {
  if (!analyser) {
    analyser = c.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.72;
    analyser.connect(c.destination);
  }
  return analyser;
}

export function getScratchAnalyser(): AnalyserNode | null {
  return analyser;
}

/** Decodes the song for scratching (mono, 44.1 kHz, forward and reversed). Kept for one song at a time. */
export function prepareScratch(t: Track): Promise<Buffers | null> {
  if (!t.filePath) return Promise.resolve(null);
  const key = `${t.id}|${soundPath(t)}`;
  if (buffers?.key === key) return Promise.resolve(buffers);
  if (loading?.key === key) return loading.p;
  const p = (async () => {
    // Reuses the copy the player already has in memory (macOS) instead of reading the file again.
    const bytes = await fileBytes(soundPath(t)!);
    const off = new OfflineAudioContext(1, SR, SR);
    const dec = await off.decodeAudioData(bytes);
    const n = dec.length;
    const fwd = new AudioBuffer({ length: n, numberOfChannels: 1, sampleRate: dec.sampleRate });
    const rev = new AudioBuffer({ length: n, numberOfChannels: 1, sampleRate: dec.sampleRate });
    // Done in slices with breaks in between, so the record keeps spinning smoothly. The breaks use
    // a message (not setTimeout), which macOS doesn't stretch out the way it does short timers.
    const CHUNK = 524288;
    const f = fwd.getChannelData(0);
    f.set(dec.getChannelData(0));
    for (let c = 1; c < dec.numberOfChannels; c++) {
      const d = dec.getChannelData(c);
      for (let s = 0; s < n; s += CHUNK) {
        const e = Math.min(n, s + CHUNK);
        for (let i = s; i < e; i++) f[i] += d[i];
        await breathe();
      }
    }
    if (dec.numberOfChannels > 1) {
      const k = 1 / dec.numberOfChannels;
      for (let s = 0; s < n; s += CHUNK) {
        const e = Math.min(n, s + CHUNK);
        for (let i = s; i < e; i++) f[i] *= k;
        await breathe();
      }
    }
    const r = rev.getChannelData(0);
    for (let s = 0; s < n; s += CHUNK) {
      const e = Math.min(n, s + CHUNK);
      for (let i = s; i < e; i++) r[i] = f[n - 1 - i];
      await breathe();
    }
    buffers = { key, fwd, rev };
    return buffers;
  })().catch(() => null);
  loading = { key, p };
  return p;
}

const yielder = new MessageChannel();
const waiting: (() => void)[] = [];
yielder.port1.onmessage = () => waiting.shift()?.();
function breathe(): Promise<void> {
  return new Promise((res) => {
    waiting.push(res);
    yielder.port2.postMessage(0);
  });
}

export function releaseScratch() {
  buffers = null;
  loading = null;
}

/** One scratch gesture. Call update() every frame with the playhead target and hand speed. */
export class Scratcher {
  private src: AudioBufferSourceNode | null = null;
  private gain: GainNode;
  private dir = 0;
  private pos = 0;
  private lastT = 0;

  constructor(private b: Buffers, volume: number) {
    const c = audioCtx();
    if (c.state === "suspended") c.resume().catch(() => {});
    this.gain = c.createGain();
    this.gain.gain.value = 0;
    this.gain.connect(scratchOut(c));
    this.volume = volume;
    this.lastT = c.currentTime;
  }

  private volume: number;

  private start(dir: number, at: number) {
    const c = audioCtx();
    this.stopSource();
    const dur = this.b.fwd.duration;
    const s = c.createBufferSource();
    s.buffer = dir > 0 ? this.b.fwd : this.b.rev;
    s.connect(this.gain);
    const offset = dir > 0 ? at : dur - at;
    s.start(0, Math.min(Math.max(0, offset), Math.max(0, dur - 0.01)));
    this.src = s;
    this.dir = dir;
    this.pos = at;
  }

  private stopSource() {
    try {
      this.src?.stop();
    } catch {
      /* already stopped */
    }
    this.src?.disconnect();
    this.src = null;
  }

  /** target: where the playhead should be (seconds); rate: hand speed in song-seconds per second (negative = backwards). */
  update(target: number, rate: number) {
    const c = audioCtx();
    const now = c.currentTime;
    const dt = Math.max(0, now - this.lastT);
    this.lastT = now;
    const speed = Math.min(4, Math.abs(rate));
    const dir = rate > 0.02 ? 1 : rate < -0.02 ? -1 : 0;
    if (this.src && this.dir) this.pos += this.dir * this.src.playbackRate.value * dt;

    if (dir === 0) {
      // Held still: silence, like a stopped record.
      this.gain.gain.setTargetAtTime(0, now, 0.01);
      if (this.src) this.src.playbackRate.setTargetAtTime(0.0001, now, 0.02);
      this.pos = target;
      return;
    }
    if (!this.src || dir !== this.dir || Math.abs(this.pos - target) > 0.12) this.start(dir, target);
    this.src!.playbackRate.setTargetAtTime(Math.max(0.05, speed), now, 0.015);
    this.gain.gain.setTargetAtTime(this.volume * Math.min(1, 0.35 + speed * 0.65), now, 0.01);
  }

  /** Keeps playing forward at normal speed from `at` (while the regular player gets ready). */
  cruise(at: number) {
    const c = audioCtx();
    const now = c.currentTime;
    if (!this.src || this.dir !== 1 || Math.abs(this.pos - at) > 0.12) this.start(1, at);
    this.src!.playbackRate.setTargetAtTime(1, now, 0.02);
    this.gain.gain.setTargetAtTime(this.volume, now, 0.02);
  }

  /** Fades out at normal speed, so the regular player can fade in underneath. */
  fadeOut(seconds: number) {
    const c = audioCtx();
    const now = c.currentTime;
    if (this.src) this.src.playbackRate.setTargetAtTime(1, now, 0.02);
    this.gain.gain.cancelScheduledValues(now);
    this.gain.gain.setValueAtTime(this.gain.gain.value, now);
    this.gain.gain.linearRampToValueAtTime(0, now + seconds);
    const src = this.src;
    const g = this.gain;
    this.src = null;
    window.setTimeout(() => {
      try {
        src?.stop();
      } catch {
        /* already stopped */
      }
      src?.disconnect();
      g.disconnect();
    }, seconds * 1000 + 80);
  }

  stop() {
    const c = audioCtx();
    this.gain.gain.setTargetAtTime(0, c.currentTime, 0.01);
    const src = this.src;
    const g = this.gain;
    this.src = null;
    window.setTimeout(() => {
      try {
        src?.stop();
      } catch {
        /* already stopped */
      }
      src?.disconnect();
      g.disconnect();
    }, 80);
  }
}
