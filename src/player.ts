// Audio playback: local files through Tauri's asset protocol, or streamed from YouTube
// (Discover Weekly songs that aren't in the library yet).
import { convertFileSrc } from "@tauri-apps/api/core";
import { api, errText } from "./api";
import { effectiveMeta, resolveImage, trackDuration } from "./meta";
import { addListen, flushListen, recordContext } from "./stats";
import { get, getTrack, patchTrack, set, toast, updateSettings, type PlayerState } from "./store";
import { applyEq, crackle, ensureGraph, graphReady, normalizeGainDb, rampElementGain, rampTapeFx, resumeGraph, setElementGain, setElementTrim } from "./audiograph";

// Two players: the current one, and the one the next song fades in on (crossfade).
const els = [new Audio(), new Audio()];
for (const el of els) {
  el.preload = "auto";
  // Needed for the Web Audio graph (EQ, visualizer); Tauri's asset protocol sends CORS headers.
  el.crossOrigin = "anonymous";
}
let audio = els[0];
const otherEl = () => (audio === els[0] ? els[1] : els[0]);

export function getAudio() {
  return audio;
}

function setupGraph() {
  if (graphReady()) return resumeGraph();
  if (ensureGraph(els)) {
    applyEq(get().settings);
    resumeGraph();
  }
}

// The song fading out during a crossfade.
let fading: { el: HTMLAudioElement; timer: number } | null = null;
function endFade() {
  if (!fading) return;
  window.clearTimeout(fading.timer);
  const el = fading.el;
  fading = null;
  el.pause();
  el.removeAttribute("src");
  el.load();
  setElementGain(el, 1);
}

function patch(p: Partial<PlayerState>) {
  set((s) => ({ player: { ...s.player, ...p } }));
}

function shuffled<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

let baseQueue: string[] = [];

function canPlay(id: string): boolean {
  const s = get();
  const t = s.library.tracks[id];
  if (t) return (t.status === "downloaded" && !!t.filePath) || (!!s.streams[id] && !t.filePath);
  return !!s.streams[id];
}

function playable(ids: string[]): string[] {
  return ids.filter(canPlay);
}

// Streamed songs are fetched into a short-lived cache file and played from there
// (YouTube's direct stream URLs often fail in the webview's audio player).
const streamCache = new Map<string, Promise<string>>();
const streamReady = new Set<string>();
function streamSrc(id: string): Promise<string> {
  let p = streamCache.get(id);
  if (!p) {
    const videoId = id.startsWith("yt:") ? id.slice(3) : getTrack(id)?.match?.videoId;
    if (!videoId) return Promise.reject(new Error("This song has no YouTube match to stream."));
    p = api.streamFetch(videoId, get().settings.ytDlpPath).then((path) => convertFileSrc(path));
    p.then(() => streamReady.add(id)).catch(() => (streamCache.delete(id), streamReady.delete(id)));
    streamCache.set(id, p);
  }
  return p;
}

/** Fetch the next streamed song ahead of time so it starts without a wait. */
function prefetchNext(index: number) {
  const next = get().player.queue[index + 1];
  const t = getTrack(next);
  if (next && t && !t.filePath) streamSrc(next).catch(() => {});
}

let loadToken = 0;
let lastTime = 0;

/** Loads a queue position. With fadeSec, the song fades in on the other player while the current one fades out. */
interface LoadOpts {
  /** DJ style: the new song spins up from slow, with a worn-tape sound that clears. */
  tapeIn?: boolean;
  /** DJ style: play the incoming song at this speed so its beat matches, then ease to normal. */
  matchRate?: number;
}

async function load(index: number, fadeSec = 0, opts: LoadOpts = {}) {
  const { player } = get();
  const id = player.queue[index];
  const t = getTrack(id);
  if (!t) {
    stop();
    return;
  }
  flushListen();
  setupGraph();
  const token = ++loadToken;
  addedCount = 0;
  addedAfter = index;
  lastTime = 0;
  if (fadeSec > 0 && graphReady()) {
    endFade();
    const old = audio;
    audio = otherEl();
    fading = { el: old, timer: window.setTimeout(endFade, fadeSec * 1000 + 150) };
    rampElementGain(old, 1, 0, fadeSec);
    setElementGain(audio, 0);
    rampElementGain(audio, 0, 1, fadeSec);
    if (opts.matchRate) rampTapeFx(old, 0.45, fadeSec);
  } else {
    endFade();
    setElementGain(audio, 1);
  }
  audio.volume = get().settings.volume;
  resetRate();
  rampTapeFx(audio, 0, 0.02);
  setElementTrim(audio, normalizeGainDb(t.loudness, get().settings.normalize));
  const el = audio;
  if (opts.matchRate) {
    el.playbackRate = opts.matchRate;
    // Back to normal speed once the old song has faded out.
    window.setTimeout(() => token === loadToken && el === audio && rateRamp(el, opts.matchRate!, 1, 3, () => token === loadToken), fadeSec * 1000);
  }
  if (opts.tapeIn) tapeIn(el, () => token === loadToken);
  patch({ index, position: 0, duration: trackDuration(t) / 1000 });
  recordContext(player.contextId, id);
  updateMediaSession();
  if (t.filePath) {
    audio.src = convertFileSrc(t.filePath);
  } else {
    patch({ playing: false });
    try {
      const url = await streamSrc(id);
      if (token !== loadToken) return;
      audio.src = url;
    } catch (e) {
      if (token !== loadToken) return;
      toast(`Couldn't stream that song: ${errText(e)}`, "error");
      return;
    }
  }
  // Load errors are reported once by the audio "error" event below.
  audio.play().catch(() => {});
  prefetchNext(index);
}

/** Play a list (playlist order), starting at `startId` (or the first track). */
export function playList(contextId: string, ids: string[], startId?: string) {
  const list = playable(ids);
  if (!list.length) {
    toast("Nothing downloaded to play yet.");
    return;
  }
  baseQueue = list;
  const start = startId && list.includes(startId) ? startId : get().player.shuffle ? shuffled(list)[0] : list[0];
  const queue = get().player.shuffle ? [start, ...shuffled(list.filter((id) => id !== start))] : list;
  const wasPlaying = get().player.playing;
  patch({ queue, contextId });
  change(queue.indexOf(start), wasPlaying);
}

/** Picking another song while one plays gets the same tape slowdown as skipping (DJ style). */
function change(index: number, wasPlaying = get().player.playing) {
  if (wasPlaying && djOn()) djSwitch(index, "skip");
  else load(index);
}

/** Play one song on its own (from the search bar). */
export function playSingle(id: string, contextId = "search") {
  playList(contextId, [id], id);
}

/** Play a specific position in the current queue. */
export function jumpTo(index: number) {
  if (index >= 0 && index < get().player.queue.length) change(index);
}

/** Spotify's "Add to queue": plays right after the current song (in the order added). */
let addedCount = 0;
let addedAfter = -1;
export function addToQueue(ids: string[]) {
  const list = playable(ids);
  if (!list.length) {
    toast("Only downloaded songs can be queued.");
    return;
  }
  const { queue, index } = get().player;
  if (index < 0) {
    playList("queue", list);
    return;
  }
  if (addedAfter !== index) {
    addedAfter = index;
    addedCount = 0;
  }
  const at = index + 1 + addedCount;
  const q = [...queue.slice(0, at), ...list, ...queue.slice(at)];
  addedCount += list.length;
  baseQueue = [...baseQueue, ...list.filter((id) => !baseQueue.includes(id))];
  patch({ queue: q });
  toast(list.length === 1 ? "Added to queue" : `Added ${list.length} songs to queue`);
}

export function currentTrackId(): string | undefined {
  const { queue, index } = get().player;
  return queue[index];
}

/** The record player can take over play/pause while the record is being spun by hand. */
let toggleHook: (() => boolean) | null = null;
export function setToggleHook(fn: (() => boolean) | null) {
  toggleHook = fn;
}

export function toggle() {
  if (toggleHook?.()) return;
  if (!audio.src) return;
  if (audio.paused) {
    setupGraph();
    audio.play().catch(() => {});
  } else {
    endFade();
    audio.pause();
  }
}

// ------------------------------------------------------------------ DJ transitions

let djToken = 0;
let djBusy = false;

/** DJ-style changes are on (and allowed for what's playing). */
function djOn() {
  const st = get().settings;
  if (!st.crossfade || st.crossfadeStyle !== "dj" || !graphReady()) return false;
  if (st.crossfadeSkipAlbums && get().player.contextId?.startsWith("album:")) return false;
  return true;
}

/** Changes a player's speed smoothly (pitch follows, like a tape or a record). */
function rateRamp(el: HTMLAudioElement, from: number, to: number, sec: number, alive: () => boolean, keepPitch = true): Promise<void> {
  return new Promise((resolve) => {
    (el as any).preservesPitch = keepPitch;
    const start = performance.now();
    const step = () => {
      if (!alive()) return resolve();
      const p = Math.min(1, (performance.now() - start) / (sec * 1000));
      const e = 1 - Math.pow(1 - p, 3);
      el.playbackRate = from + (to - from) * e;
      if (p < 1) requestAnimationFrame(step);
      else resolve();
    };
    requestAnimationFrame(step);
  });
}

function tapeIn(el: HTMLAudioElement, alive: () => boolean) {
  setElementGain(el, 0);
  rampElementGain(el, 0, 1, 0.3);
  rampTapeFx(el, 0.8, 0.01);
  window.setTimeout(() => alive() && rampTapeFx(el, 0, 0.7), 60);
  rateRamp(el, 0.62, 1, 0.55, alive, false).then(() => alive() && ((el as any).preservesPitch = true));
}

/** The tape slowing to a stop, getting muffled and crackly. */
async function slowOut(el: HTMLAudioElement, my: number, sec: number) {
  rampTapeFx(el, 1, sec * 0.75);
  rampElementGain(el, 1, 0, sec);
  crackle(sec + 0.3, 0.25 * get().settings.volume);
  await rateRamp(el, el.playbackRate || 1, 0.3, sec, () => my === djToken, false);
}

/** Moves to another song (or restarts this one): the tape slows down and distorts into the next song. */
async function djSwitch(target: number | "restart", kind: "skip" | "end") {
  const my = ++djToken;
  const el = audio;
  if (djBusy) {
    // Pressed again mid-effect: just go, quickly.
    djBusy = false;
    if (target === "restart") (el.currentTime = 0), tapeIn(el, () => my === djToken);
    else load(target, 0, { tapeIn: true });
    return;
  }
  djBusy = true;
  try {
    endFade();
    if (!el.paused && el.getAttribute("src")) {
      // Skips are snappier than the end-of-song slowdown.
      await slowOut(el, my, kind === "skip" ? 0.5 : 0.8);
      if (my !== djToken) return;
    }
    if (target === "restart") {
      resetRate();
      el.currentTime = 0;
      lastTime = 0;
      el.play().catch(() => {});
      tapeIn(el, () => my === djToken);
    } else {
      await load(target, 0, { tapeIn: true });
    }
  } finally {
    if (my === djToken) djBusy = false;
  }
}

/** How much to speed up or slow down song B so its beat matches song A, if they're close enough. */
function tempoMatch(a?: number, b?: number): number | null {
  if (!a || !b) return null;
  let r = a / b;
  while (r > 1.42) r /= 2;
  while (r < 0.71) r *= 2;
  return Math.abs(r - 1) <= 0.08 ? r : null;
}

export function next(auto = false) {
  const { queue, index, repeat, playing } = get().player;
  if (!queue.length) return;
  const dj = playing && djOn();
  if (auto && repeat === "one") {
    if (dj) return void djSwitch("restart", "skip");
    audio.currentTime = 0;
    audio.play().catch(() => {});
    return;
  }
  const target = index + 1 < queue.length ? index + 1 : repeat === "all" ? 0 : -1;
  if (target < 0) {
    if (auto) stop();
    return;
  }
  if (dj && !auto) djSwitch(target, "skip");
  else load(target);
}

export function prev() {
  const { index, playing } = get().player;
  const dj = playing && djOn();
  if (audio.currentTime > 3 || index <= 0) {
    if (dj) return void djSwitch("restart", "skip");
    audio.currentTime = 0;
    return;
  }
  if (dj) djSwitch(index - 1, "skip");
  else load(index - 1);
}

export function seek(sec: number) {
  if (Number.isFinite(sec)) {
    endFade();
    audio.currentTime = sec;
    lastTime = sec;
  }
}

// ------------------------------------------------------------------ record scratching

/** Playback speed for the record player (vinyl-style: pitch follows speed). */
export function setRate(rate: number) {
  const r = Math.min(4, Math.max(0.25, rate));
  (audio as any).preservesPitch = false;
  audio.playbackRate = r;
}

export function resetRate() {
  audio.playbackRate = 1;
  (audio as any).preservesPitch = true;
}

/** Moves the playhead without counting it as listening time. */
export function scrubTo(sec: number) {
  if (!Number.isFinite(sec)) return;
  const d = audio.duration || get().player.duration;
  const t = Math.min(Math.max(0, sec), Math.max(0, d - 0.05));
  audio.currentTime = t;
  lastTime = t;
  patch({ position: t });
}

// ------------------------------------------------------------------

let volumeSave: number | undefined;
/** Re-applies Normalize volume to the playing song (after the setting changes or loudness is measured). */
export function refreshNormalize() {
  const t = getTrack(currentTrackId());
  setElementTrim(audio, normalizeGainDb(t?.loudness, get().settings.normalize));
}

export function setVolume(v: number) {
  const volume = Math.min(1, Math.max(0, v));
  for (const el of els) el.volume = volume;
  set((s) => ({ settings: { ...s.settings, volume } }));
  window.clearTimeout(volumeSave);
  volumeSave = window.setTimeout(() => updateSettings({ volume }), 300);
}

export function toggleShuffle() {
  const { shuffle, queue, index } = get().player;
  const current = queue[index];
  if (!shuffle) {
    const rest = shuffled(queue.filter((id) => id !== current));
    const q = current ? [current, ...rest] : rest;
    patch({ shuffle: true, queue: q, index: current ? 0 : -1 });
  } else {
    const q = baseQueue.length ? baseQueue : queue;
    patch({ shuffle: false, queue: q, index: current ? q.indexOf(current) : -1 });
  }
}

export function cycleRepeat() {
  const order = ["off", "all", "one"] as const;
  const r = get().player.repeat;
  patch({ repeat: order[(order.indexOf(r) + 1) % 3] });
}

export function stop() {
  flushListen();
  endFade();
  loadToken++;
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  resetRate();
  patch({ playing: false, index: -1, position: 0 });
}

/** Stop if the given track is playing (e.g. its file is being deleted). */
export function releaseTrack(id: string) {
  if (currentTrackId() === id) stop();
  baseQueue = baseQueue.filter((x) => x !== id);
  const { queue, index } = get().player;
  const cur = queue[index];
  const q = queue.filter((x) => x !== id);
  patch({ queue: q, index: cur ? q.indexOf(cur) : -1 });
}

function updateMediaSession() {
  const t = getTrack(currentTrackId());
  if (!t || !("mediaSession" in navigator)) return;
  const m = effectiveMeta(t);
  navigator.mediaSession.metadata = new MediaMetadata({
    title: m.title,
    artist: m.artists.join(", "),
    album: m.album,
    artwork: m.coverUrl ? [{ src: resolveImage(m.coverUrl)! }] : [],
  });
}

/** Starts the next song on the other player a few seconds before this one ends. */
function maybeCrossfade() {
  const st = get().settings;
  if (!st.crossfade || fading || !graphReady() || toggleHook || djBusy) return;
  const { queue, index, repeat, contextId } = get().player;
  if (repeat === "one") return;
  if (st.crossfadeSkipAlbums && contextId?.startsWith("album:")) return;
  if (audio.paused || audio.playbackRate !== 1) return;
  const d = audio.duration;
  if (!Number.isFinite(d) || d < 20) return;
  const len = Math.min(Math.max(1, st.crossfadeSec), d / 4);
  const remaining = d - audio.currentTime;
  if (remaining > len || remaining < 0.4) return;
  const nextIdx = index + 1 < queue.length ? index + 1 : repeat === "all" ? 0 : -1;
  if (nextIdx < 0 || nextIdx === index) return;
  const id = queue[nextIdx];
  const t = getTrack(id);
  if (!t || (!t.filePath && !streamReady.has(id))) return;
  if (st.crossfadeStyle === "dj" && djOn()) {
    // Tempos that fit: a beat-matched blend. Otherwise: the tape slows to a stop and the next
    // song spins up, right at the end.
    const match = tempoMatch(getTrack(queue[index])?.bpm, t.bpm);
    if (match) return void load(nextIdx, remaining, { matchRate: match });
    if (remaining <= 1.0) djSwitch(nextIdx, "end");
    return;
  }
  load(nextIdx, remaining);
}

export function initPlayer() {
  for (const el of els) {
    el.volume = get().settings.volume;
    el.addEventListener("play", () => {
      if (el !== audio) return;
      resumeGraph();
      patch({ playing: true });
    });
    el.addEventListener("pause", () => {
      if (el !== audio) return;
      patch({ playing: false });
      flushListen();
    });
    el.addEventListener("timeupdate", () => {
      if (el !== audio) return;
      const now = audio.currentTime;
      // Count real listening only: small forward steps while playing (not seeks or scratches).
      const delta = now - lastTime;
      if (!audio.paused && delta > 0 && delta < 1.5 * Math.max(1, audio.playbackRate)) {
        const id = currentTrackId();
        if (id) addListen(id, (delta / Math.max(0.25, audio.playbackRate)) * 1000);
      }
      lastTime = now;
      patch({ position: now });
      maybeCrossfade();
    });
    el.addEventListener("durationchange", () => {
      if (el !== audio || !Number.isFinite(audio.duration)) return;
      patch({ duration: audio.duration });
      // Remember the real length of the file, so lists show it.
      const id = currentTrackId();
      const t = id ? get().library.tracks[id] : undefined;
      if (t?.filePath && el.getAttribute("src") && Math.abs((t.fileDurationMs ?? 0) - audio.duration * 1000) > 500) {
        patchTrack(id!, { fileDurationMs: Math.round(audio.duration * 1000) });
      }
    });
    el.addEventListener("ended", () => el === audio && !djBusy && next(true));
    el.addEventListener("error", () => {
      if (el !== audio || !el.getAttribute("src")) return;
      // An expired stream URL: forget it so the next try asks yt-dlp again.
      const id = currentTrackId();
      if (id) (streamCache.delete(id), streamReady.delete(id));
      toast("Couldn't play that song. The file may be missing or in a format the player can't read.", "error");
    });
  }
  if ("mediaSession" in navigator) {
    navigator.mediaSession.setActionHandler("play", () => toggle());
    navigator.mediaSession.setActionHandler("pause", () => toggle());
    navigator.mediaSession.setActionHandler("nexttrack", () => next());
    navigator.mediaSession.setActionHandler("previoustrack", () => prev());
  }
}
