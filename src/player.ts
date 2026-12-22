// Audio playback: local files through Tauri's asset protocol, or streamed from YouTube
// (Discover Weekly songs that aren't in the library yet).
import { convertFileSrc } from "@tauri-apps/api/core";
import { api, errText } from "./api";
import { fileUrl, IS_LINUX, IS_WEBKIT, preloadFile, setInUse } from "./audiofile";
import { effectiveMeta, resolveImage, trackDuration } from "./meta";
import { addListen, flushListen, recordContext, recordPlayed } from "./stats";
import { get, getTrack, patchTrack, set, toast, updateSettings, type PlayerState } from "./store";
import { applyEq, applyVolume, crackle, ensureGraph, graphReady, normalizeGainDb, rampElementGain, rampTapeFx, resumeGraph, setElementGain, setElementTrim } from "./audiograph";

// Two players: the current one, and the one the next song fades in on (crossfade).
const els = [new Audio(), new Audio()];
for (const el of els) {
  el.preload = "auto";
  // Needed for the Web Audio graph (EQ, visualizer); Tauri's asset protocol sends CORS headers.
  el.crossOrigin = "anonymous";
}
let audio = els[0];
const otherEl = () => (audio === els[0] ? els[1] : els[0]);
setInUse(() => els.map((el) => el.getAttribute("src") ?? ""));

/**
 * A tiny silent sound. The webview only lets a player start on its own (no click) once it has
 * played something after a click, so the second player (used for crossfades) is started once with
 * this on the first click. Without it, macOS silently refuses to start the next song's fade-in.
 */
function silentWav(): string {
  const n = 800;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const w = (o: number, str: string) => [...str].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF");
  v.setUint32(4, 36 + n * 2, true);
  w(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true);
  v.setUint32(28, 16000, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  w(36, "data");
  v.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
}

let unlocked = false;
let unlocking = false;
function unlockOther() {
  if (unlocked || unlocking) return;
  const el = otherEl();
  if (el.getAttribute("src")) return;
  unlocking = true;
  const url = silentWav();
  el.src = url;
  el.play()
    .then(() => (unlocked = true))
    .catch(() => {}) // not after a click: try again next time
    .finally(() => {
      unlocking = false;
      if (el === audio) return;
      el.pause();
      el.removeAttribute("src");
      el.load();
      URL.revokeObjectURL(url);
    });
}

export function getAudio() {
  return audio;
}

function setupGraph() {
  unlockOther();
  if (graphReady()) return resumeGraph();
  if (ensureGraph(els)) {
    applyEq(get().settings);
    // Linux moves volume into the graph once it exists.
    for (const el of els) applyVolume(el, get().settings.volume);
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
  if (t?.filePath) preloadFile(t.filePath);
}

let loadToken = 0;
let lastTime = 0;
/** The load that already had its one quiet retry after a playback error. */
let retriedLoad = -1;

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
  fadeStart = null;
  if (fadeSec > 0 && graphReady()) {
    endFade();
    const old = audio;
    audio = otherEl();
    const incoming = audio;
    // The fade starts when the new song is actually audible, not when it's asked to play: on macOS
    // a song can take a moment to start, and a fade timed from the request was over before then.
    const asked = performance.now();
    fading = { el: old, timer: window.setTimeout(endFade, fadeSec * 1000 + 2500) };
    setElementGain(incoming, 0);
    fadeStart = () => {
      fadeStart = null;
      if (!fading || fading.el !== old || audio !== incoming) return;
      const len = Math.max(0.3, fadeSec - (performance.now() - asked) / 1000);
      window.clearTimeout(fading.timer);
      fading.timer = window.setTimeout(endFade, len * 1000 + 150);
      rampElementGain(old, 1, 0, len);
      rampElementGain(incoming, 0, 1, len);
      if (opts.matchRate) rampTapeFx(old, 0.45, len);
    };
    // In case "playing" never comes (it always should), don't leave the new song silent.
    const mine = fadeStart;
    window.setTimeout(() => fadeStart === mine && mine(), 1500);
  } else {
    endFade();
    setElementGain(audio, 1);
  }
  applyVolume(audio, get().settings.volume);
  resetRate();
  rampTapeFx(audio, 0, 0.02);
  setElementTrim(audio, normalizeGainDb(t.loudness, get().settings.normalize));
  const el = audio;
  if (opts.matchRate) {
    el.playbackRate = opts.matchRate;
    // Back to normal speed once the old song has faded out.
    window.setTimeout(() => token === loadToken && el === audio && rateRamp(el, opts.matchRate!, 1, 3, () => token === loadToken), fadeSec * 1000);
  }
  if (opts.tapeIn) {
    // Spins up once the song is really playing (it can take a moment to start on macOS).
    setElementGain(el, 0);
    fadeStart = () => {
      fadeStart = null;
      if (token === loadToken && el === audio) tapeIn(el, () => token === loadToken);
    };
    const mine = fadeStart;
    window.setTimeout(() => fadeStart === mine && mine(), 1500);
  }
  patch({ index, position: 0, duration: trackDuration(t) / 1000 });
  recordContext(player.contextId, id);
  recordPlayed(id);
  updateMediaSession();
  if (t.filePath) {
    const url = await fileUrl(t.filePath);
    if (token !== loadToken) return;
    audio.src = url;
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

/** Play a list on shuffle (turns shuffle on, starting from a random song). */
export function playListShuffled(contextId: string, ids: string[]) {
  patch({ shuffle: true });
  playList(contextId, ids);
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

/**
 * Linux's player (GStreamer) handles every speed change as a jump to the current position: a smooth
 * speed ramp becomes dozens of jumps that stutter, and on a song that's still loading it can land
 * far into it. There the DJ effects keep their fades and tape sound but leave the speed alone.
 */
const SMOOTH_SPEED = !IS_LINUX;

/** Changes a player's speed smoothly (pitch follows, like a tape or a record). */
function rateRamp(el: HTMLAudioElement, from: number, to: number, sec: number, alive: () => boolean, keepPitch = true): Promise<void> {
  if (!SMOOTH_SPEED) return new Promise((resolve) => window.setTimeout(resolve, sec * 1000));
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
  rateRamp(el, 0.62, 1, 0.55, alive, false).then(() => SMOOTH_SPEED && alive() && ((el as any).preservesPitch = true));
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
  if (!a || !b || !SMOOTH_SPEED) return null;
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
    gatedSeek(audio, 0);
    lastTime = 0;
    return;
  }
  if (dj) djSwitch(index - 1, "skip");
  else load(index - 1);
}

/** Set by load() during a crossfade: starts the fade once the new song is playing. */
let fadeStart: (() => void) | null = null;

/**
 * Moves the playhead with the sound muted until the player has actually arrived. macOS's player
 * otherwise plays a moment of audio from before the jump (the "re-play" before a skip).
 */
let seekGate = 0;
function gatedSeek(el: HTMLAudioElement, sec: number) {
  const my = ++seekGate;
  const gate = graphReady() && !el.paused;
  if (gate) setElementGain(el, 0);
  el.currentTime = sec;
  if (!gate) return;
  let done = false;
  const open = () => {
    if (done) return;
    done = true;
    el.removeEventListener("seeked", onSeeked);
    if (my === seekGate) rampElementGain(el, 0, 1, 0.06);
  };
  // After "seeked", wait for the playhead to really move on (WebKit still flushes old audio first).
  const onSeeked = () => {
    if (!IS_WEBKIT) return open();
    const from = el.currentTime;
    const t0 = performance.now();
    const check = () => {
      if (done) return;
      if (el.currentTime > from + 0.02 || el.paused || performance.now() - t0 > 250) open();
      else requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  };
  el.addEventListener("seeked", onSeeked);
  window.setTimeout(open, 1500);
}

/** Resolves when the player has finished moving to where it was asked to (or after `ms`). */
export function whenSeeked(ms = 1000): Promise<void> {
  const el = audio;
  if (!el.seeking) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      el.removeEventListener("seeked", done);
      resolve();
    };
    el.addEventListener("seeked", done);
    window.setTimeout(done, ms);
  });
}

export function seek(sec: number) {
  if (Number.isFinite(sec)) {
    endFade();
    gatedSeek(audio, sec);
    lastTime = sec;
    patch({ position: sec });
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
  gatedSeek(audio, t);
  lastTime = t;
  patch({ position: t });
}

/** While the record is spun by hand: only the shown position moves (the player catches up on release). */
export function scrubShown(sec: number) {
  if (!Number.isFinite(sec)) return;
  lastTime = sec;
  patch({ position: sec });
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
  for (const el of els) applyVolume(el, volume);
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
    applyVolume(el, get().settings.volume);
    el.addEventListener("playing", () => {
      if (el === audio) fadeStart?.();
    });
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
      console.warn("Playback error", el.error?.code, el.error?.message);
      // A song can fail to load for a moment and then play fine (on Linux, e.g. while the audio
      // system is still starting up). Quietly try once more before telling anyone.
      if (retriedLoad !== loadToken) {
        retriedLoad = loadToken;
        const my = loadToken;
        const at = lastTime;
        window.setTimeout(() => {
          if (my !== loadToken || el !== audio || !el.getAttribute("src")) return;
          if (at > 0.5) el.addEventListener("loadedmetadata", () => my === loadToken && (el.currentTime = at), { once: true });
          el.load();
          el.play().catch(() => {});
        }, 700);
        return;
      }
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
