// Reads the live audio for the visualizers. Levels are auto-scaled (a slowly falling peak),
// so the visuals look the same at any volume.
import { getAnalyser as mainAnalyser } from "./audiograph";
import { getScratchAnalyser } from "./scratch";
import { handTime } from "./spin";

/**
 * What can be heard: the player, plus the scratch sound while the record is in someone's hand and
 * while one fades into the other after it's let go.
 */
function heard(): AnalyserNode[] {
  const out: AnalyserNode[] = [];
  const main = mainAnalyser();
  const scratch = handTime() != null ? getScratchAnalyser() : null;
  if (main) out.push(main);
  if (scratch) out.push(scratch);
  return out;
}

/** Something is making sound: normal playback or a hand-spun record. */
export function liveActive(playing: boolean): boolean {
  return playing || handTime() != null;
}

let freq: Uint8Array<ArrayBuffer> | null = null;
let freq2: Uint8Array<ArrayBuffer> | null = null;
let wave: Float32Array<ArrayBuffer> | null = null;
let levelPeak = 0.05;
let bandPeak = 60;

/** Loudness right now, 0..1. */
export function liveLevel(): number {
  const ans = heard();
  if (!ans.length) return 0;
  let rms = 0;
  for (const an of ans) {
    if (!wave || wave.length !== an.fftSize) wave = new Float32Array(an.fftSize);
    an.getFloatTimeDomainData(wave);
    let sum = 0;
    for (let i = 0; i < wave.length; i++) sum += wave[i] * wave[i];
    rms = Math.max(rms, Math.sqrt(sum / wave.length));
  }
  levelPeak = Math.max(rms, levelPeak * 0.9995, 0.02);
  return Math.min(1, rms / levelPeak);
}

/**
 * `n` bars from low to high frequencies (log-spaced), each 0..1.
 * Higher bands get a small boost since music has less energy up there.
 */
export function liveBands(n: number, out?: Float32Array): Float32Array {
  const res = out && out.length === n ? out : new Float32Array(n);
  const [an, second] = heard();
  if (!an) {
    res.fill(0);
    return res;
  }
  if (!freq || freq.length !== an.frequencyBinCount) freq = new Uint8Array(an.frequencyBinCount);
  an.getByteFrequencyData(freq);
  if (second) {
    if (!freq2 || freq2.length !== freq.length) freq2 = new Uint8Array(freq.length);
    second.getByteFrequencyData(freq2);
    for (let i = 0; i < freq.length; i++) if (freq2[i] > freq[i]) freq[i] = freq2[i];
  }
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
