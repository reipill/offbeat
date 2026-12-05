// Song tempo (BPM), first beat and loudness. Found automatically after a song is downloaded or imported,
// and for older songs in the background; stored on the song itself (and in the file's tags),
// not in a cache. The math runs in a worker, so nothing stutters while a song is analysed.
import { api } from "./api";
import { fileBytes } from "./audiofile";
import { get, mutateLibrary, patchTrack } from "./store";
import { currentTrackId, refreshNormalize } from "./player";
import type { Track } from "./types";

export interface Analysis {
  bpm: number | null;
  /** Time of the first beat, seconds. */
  offset: number;
}

const SR = 22050;

export function knownBpm(id: string): number | undefined {
  return get().library.tracks[id]?.bpm || undefined;
}

export function knownAnalysis(t: Track | undefined): Analysis | null {
  if (!t) return null;
  if (t.bpm) return { bpm: t.bpm, offset: t.beatOffset ?? 0 };
  if (t.bpmNone) return { bpm: null, offset: 0 };
  return null;
}

const running = new Map<string, Promise<Analysis | null>>();

/** The song's tempo: from its metadata, or measured now (and saved to it). */
export function analyze(t: Track, force = false): Promise<Analysis | null> {
  if (!force) {
    const k = knownAnalysis(t);
    if (k) return Promise.resolve(k);
  }
  if (!t.filePath) return Promise.resolve(null);
  let p = running.get(t.id);
  if (!p) {
    p = measure(t)
      .catch((e) => {
        console.warn("tempo analysis failed", e);
        return null;
      })
      .finally(() => running.delete(t.id));
    running.set(t.id, p);
  }
  return p;
}

/** Measured natively (fast, off the interface); Opus and anything else it can't read go through the web view. */
async function measureRaw(path: string): Promise<WorkerResult & { durationMs: number }> {
  try {
    return await api.analyzeAudio(path);
  } catch {
    const bytes = await fileBytes(path);
    // Decoding (and resampling) happens inside the web view; the tempo math in a worker.
    const ctx = new OfflineAudioContext(1, SR, SR);
    const buf = await ctx.decodeAudioData(bytes);
    const channels = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c).slice());
    return { ...(await tempoInWorker(channels)), durationMs: buf.duration * 1000 };
  }
}

async function measure(t: Track): Promise<Analysis | null> {
  const res = await measureRaw(t.filePath!);
  const cur = get().library.tracks[t.id];
  if (cur && res.durationMs > 0 && Math.abs((cur.fileDurationMs ?? 0) - res.durationMs) > 500) patchTrack(t.id, { fileDurationMs: Math.round(res.durationMs) });
  if (cur && res.loudness != null) {
    patchTrack(t.id, { loudness: res.loudness });
    if (currentTrackId() === t.id) refreshNormalize();
  }
  if (cur && !cur.bpmManual) {
    patchTrack(t.id, res.bpm ? { bpm: res.bpm, beatOffset: Math.round(res.offset * 1000) / 1000, bpmNone: undefined } : { bpm: undefined, bpmNone: true });
    if (res.bpm && cur.filePath && Math.round(res.bpm) !== Math.round(cur.bpm ?? 0)) api.writeBpm(cur.filePath, Math.round(res.bpm)).catch(() => {});
  }
  return cur?.bpmManual ? { bpm: cur.bpm ?? null, offset: cur.beatOffset ?? 0 } : res;
}

let worker: Worker | null = null;
let jobId = 0;
type WorkerResult = { bpm: number | null; offset: number; loudness: number | null };
const jobs = new Map<number, (r: WorkerResult) => void>();
function tempoInWorker(channels: Float32Array[]): Promise<WorkerResult> {
  if (!worker) {
    worker = new Worker(new URL("./tempo.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<WorkerResult & { id: number }>) => {
      jobs.get(e.data.id)?.(e.data);
      jobs.delete(e.data.id);
    };
  }
  const id = ++jobId;
  return new Promise((resolve) => {
    jobs.set(id, resolve);
    worker!.postMessage({ id, channels, sr: SR }, channels.map((c) => c.buffer));
  });
}

// ------------------------------------------------------------------ background queue

const queue: string[] = [];
let busy = false;

/** Measure these songs' tempos in the background, one at a time. */
export function queueTempo(ids: string[], front = false) {
  for (const id of ids) {
    if (queue.includes(id)) continue;
    if (front) queue.unshift(id);
    else queue.push(id);
  }
  pumpTempo();
}

/** Songs measured at the same time (measuring runs natively, on its own threads). */
const PARALLEL = 3;

async function pumpTempo() {
  if (busy) return;
  busy = true;
  const lane = async () => {
    while (queue.length) {
      const id = queue.shift()!;
      const t = get().library.tracks[id];
      if (!t?.filePath || t.status !== "downloaded") continue;
      const asked = recheck.has(id);
      await analyze(t, asked || t.loudness === undefined || !t.fileDurationMs);
      recheck.delete(id);
      progress.done++;
      progressListeners.forEach((f) => f());
      // Automatic background checks leave a little room between songs; ones you asked for don't wait.
      if (!asked) await new Promise((r) => setTimeout(r, 150));
    }
  };
  try {
    await Promise.all(Array.from({ length: PARALLEL }, lane));
  } finally {
    busy = false;
  }
}

/** Songs without a tempo yet (older libraries): measured slowly in the background. */
export function fillMissingTempos() {
  const ids = Object.values(get().library.tracks)
    .filter((t) => t.filePath && t.status === "downloaded" && ((!t.bpm && !t.bpmNone) || t.loudness === undefined || !t.fileDurationMs))
    .map((t) => t.id);
  queueTempo(ids);
}

const recheck = new Set<string>();
const progress = { done: 0, total: 0 };
const progressListeners = new Set<() => void>();
export function onTempoProgress(fn: () => void) {
  progressListeners.add(fn);
  return () => progressListeners.delete(fn);
}
export function tempoProgress() {
  return { ...progress, active: busy || queue.length > 0 };
}

/** Measures these songs' tempo and loudness again (a BPM you typed is left alone). */
export function recheckTempos(ids: string[]) {
  ids.forEach((id) => recheck.add(id));
  progress.done = 0;
  progress.total = ids.length;
  queueTempo(ids, true);
  progressListeners.forEach((f) => f());
}

// ------------------------------------------------------------------ migration & cleanup

/** Older versions kept tempos in a separate list (bpms.json); move them onto the songs. */
export async function migrateTempoList() {
  const raw = await api.loadJson("bpms").catch(() => null);
  if (!raw) return;
  try {
    const list = JSON.parse(raw) as Record<string, number | { b: number; o?: number }>;
    mutateLibrary((lib) => {
      const tracks = { ...lib.tracks };
      for (const [id, e] of Object.entries(list)) {
        const t = tracks[id];
        if (!t || t.bpm) continue;
        const b = typeof e === "number" ? e : e.b;
        const o = typeof e === "number" ? undefined : e.o;
        if (b) tracks[id] = { ...t, bpm: b, beatOffset: o };
      }
      return { ...lib, tracks };
    });
  } catch {
    /* unreadable: just drop it */
  }
  await api.clearDataFile("bpms").catch(() => {});
}

/** Startup cleanup: old streamed previews and caches from earlier versions. */
export async function pruneSongCaches() {
  await api.cachePrune("streams", 7).catch(() => 0);
  await api.cacheClear("analysis").catch(() => {});
  await api.cacheClear("notes").catch(() => {});
}

/** Kept for the cache screen: there's no in-memory tempo cache to forget any more. */
export function forgetAnalysis() {}
