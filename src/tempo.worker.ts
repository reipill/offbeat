// Finds a song's tempo (BPM) and first beat from its decoded audio. Runs in a worker so the
// record player doesn't stutter while a song is analysed.
const HOP = 256;

interface Job {
  id: number;
  channels: Float32Array[];
  sr: number;
}

self.onmessage = (e: MessageEvent<Job>) => {
  const { id, channels, sr } = e.data;
  let result: { bpm: number | null; offset: number } = { bpm: null, offset: 0 };
  let loudness: number | null = null;
  try {
    loudness = loudnessOf(channels, sr);
  } catch {
    /* unknown */
  }
  try {
    result = tempo(channels, sr);
  } catch {
    /* no tempo */
  }
  (self as unknown as Worker).postMessage({ id, ...result, loudness });
};

function tempo(channels: Float32Array[], sr: number): { bpm: number | null; offset: number } {
  const OFPS = sr / HOP;
  const n = channels[0]?.length ?? 0;
  const mono = new Float32Array(n);
  for (const d of channels) for (let i = 0; i < n; i++) mono[i] += d[i] / channels.length;

  // Onset strength: full band plus a low band (kick drums), positive log-energy change.
  const frames = Math.floor((n - 512) / HOP);
  if (frames < OFPS * 8) return { bpm: null, offset: 0 };
  const low = new Float32Array(n);
  const a = Math.exp((-2 * Math.PI * 150) / sr);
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
  // Remove the slowly varying part so autocorrelation sees beats, not loudness.
  const win = Math.round(OFPS * 0.4);
  const o = new Float32Array(frames);
  let acc = 0;
  for (let f = 0; f < frames; f++) {
    acc += onset[f];
    if (f >= win) acc -= onset[f - win];
    o[f] = Math.max(0, onset[f] - acc / Math.min(f + 1, win));
  }

  const global = bestTempo(o, 0, frames, 60, 200, OFPS);
  if (!global) return { bpm: null, offset: 0 };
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
  return { bpm: Math.round(global * 10) / 10, offset: bestOff / OFPS };
}

/** Autocorrelation tempo estimate between frames [from, to), BPM in [lo, hi]. */
function bestTempo(o: Float32Array, from: number, to: number, lo: number, hi: number, OFPS: number): number | null {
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
    score *= Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.9) ** 2);
    if (score > bestScore) {
      bestScore = score;
      best = bpm;
    }
  }
  return bestScore > 0 ? best : null;
}

/**
 * How loud the song is, in dB: the average power of 400 ms blocks, ignoring silence and quiet
 * passages (the same gating idea as LUFS). Used to play every song at about the same level.
 */
function loudnessOf(channels: Float32Array[], sr: number): number | null {
  const n = channels[0]?.length ?? 0;
  const block = Math.round(sr * 0.4);
  const hop = Math.round(block / 4);
  const powers: number[] = [];
  for (let s = 0; s + block <= n; s += hop) {
    let sum = 0;
    for (const d of channels) for (let i = s; i < s + block; i++) sum += d[i] * d[i];
    powers.push(sum / (block * channels.length));
  }
  const abs = powers.filter((p) => p > 1e-7); // -70 dB
  if (!abs.length) return null;
  const mean = abs.reduce((a, b) => a + b, 0) / abs.length;
  const gated = abs.filter((p) => p > mean * 0.1); // within 10 dB of the average
  const m = gated.reduce((a, b) => a + b, 0) / Math.max(1, gated.length);
  return Math.round(10 * Math.log10(m) * 10) / 10;
}
