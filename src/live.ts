// Reads the live audio for the visualizers. Levels are auto-scaled (a slowly falling peak),
// so the visuals look the same at any volume.
import { getAnalyser as mainAnalyser } from "./audiograph";
import { getScratchAnalyser } from "./scratch";
import { isManual } from "./spin";

/** While the record is being spun by hand, the sound (and so the visuals) comes from the scratch player. */
function getAnalyser(): AnalyserNode | null {
  return (isManual() && getScratchAnalyser()) || mainAnalyser();
}

/** Something is making sound: normal playback or a hand-spun record. */
export function liveActive(playing: boolean): boolean {
  return playing || isManual();
}

let freq: Uint8Array<ArrayBuffer> | null = null;
let wave: Float32Array<ArrayBuffer> | null = null;
let levelPeak = 0.05;
let bandPeak = 60;

/** Loudness right now, 0..1. */
export function liveLevel(): number {
  const an = getAnalyser();
  if (!an) return 0;
  if (!wave || wave.length !== an.fftSize) wave = new Float32Array(an.fftSize);
  an.getFloatTimeDomainData(wave);
  let sum = 0;
  for (let i = 0; i < wave.length; i++) sum += wave[i] * wave[i];
  const rms = Math.sqrt(sum / wave.length);
  levelPeak = Math.max(rms, levelPeak * 0.9995, 0.02);
  return Math.min(1, rms / levelPeak);
}

/**
 * `n` bars from low to high frequencies (log-spaced), each 0..1.
 * Higher bands get a small boost since music has less energy up there.
 */
export function liveBands(n: number, out?: Float32Array): Float32Array {
  const res = out && out.length === n ? out : new Float32Array(n);
  const an = getAnalyser();
  if (!an) {
    res.fill(0);
    return res;
  }
  if (!freq || freq.length !== an.frequencyBinCount) freq = new Uint8Array(an.frequencyBinCount);
  an.getByteFrequencyData(freq);
  const bins = freq.length;
  const lo = 2;
  const hi = Math.floor(bins * 0.72);
  let max = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.floor(lo * Math.pow(hi / lo, i / n));
    const b = Math.max(a + 1, Math.floor(lo * Math.pow(hi / lo, (i + 1) / n)));
    let s = 0;
    for (let k = a; k < b; k++) s += freq[k];
    const v = (s / (b - a)) * (1 + (i / n) * 0.6);
    res[i] = v;
    if (v > max) max = v;
  }
  bandPeak = Math.max(max, bandPeak * 0.998, 40);
  for (let i = 0; i < n; i++) res[i] = Math.min(1, res[i] / bandPeak);
  return res;
}
