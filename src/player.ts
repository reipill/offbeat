// Audio playback: local files through Tauri's asset protocol, or streamed from YouTube
// (Discover Weekly songs that aren't in the library yet).
import { convertFileSrc } from "@tauri-apps/api/core";
import { api, errText } from "./api";
import { effectiveMeta, resolveImage } from "./meta";
import { addListen, flushListen, recordContext } from "./stats";
import { get, getTrack, set, toast, updateSettings, type PlayerState } from "./store";

const audio = new Audio();
audio.preload = "auto";

export function getAudio() {
  return audio;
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
function streamSrc(id: string): Promise<string> {
  let p = streamCache.get(id);
  if (!p) {
    const videoId = id.startsWith("yt:") ? id.slice(3) : getTrack(id)?.match?.videoId;
    if (!videoId) return Promise.reject(new Error("This song has no YouTube match to stream."));
    p = api.streamFetch(videoId, get().settings.ytDlpPath).then((path) => convertFileSrc(path));
    p.catch(() => streamCache.delete(id));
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

async function load(index: number) {
  const { player } = get();
  const id = player.queue[index];
  const t = getTrack(id);
  if (!t) {
    stop();
    return;
  }
  flushListen();
  const token = ++loadToken;
  addedCount = 0;
  addedAfter = index;
  lastTime = 0;
  resetRate();
  patch({ index, position: 0, duration: t.source.durationMs / 1000 });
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
  patch({ queue, contextId });
  load(queue.indexOf(start));
}

/** Play one song on its own (from the search bar). */
export function playSingle(id: string, contextId = "search") {
  playList(contextId, [id], id);
}

/** Play a specific position in the current queue. */
export function jumpTo(index: number) {
  if (index >= 0 && index < get().player.queue.length) load(index);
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
  if (audio.paused) audio.play().catch(() => {});
  else audio.pause();
}

export function next(auto = false) {
  const { queue, index, repeat } = get().player;
  if (!queue.length) return;
  if (auto && repeat === "one") {
    audio.currentTime = 0;
    audio.play().catch(() => {});
    return;
  }
  if (index + 1 < queue.length) load(index + 1);
  else if (repeat === "all") load(0);
  else if (auto) stop();
}

export function prev() {
  const { index } = get().player;
  if (audio.currentTime > 3 || index <= 0) {
    audio.currentTime = 0;
    return;
  }
  load(index - 1);
}

export function seek(sec: number) {
  if (Number.isFinite(sec)) {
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
export function setVolume(v: number) {
  audio.volume = Math.min(1, Math.max(0, v));
  const volume = audio.volume;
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

export function initPlayer() {
  audio.volume = get().settings.volume;
  audio.addEventListener("play", () => patch({ playing: true }));
  audio.addEventListener("pause", () => {
    patch({ playing: false });
    flushListen();
  });
  audio.addEventListener("timeupdate", () => {
    const now = audio.currentTime;
    // Count real listening only: small forward steps while playing (not seeks or scratches).
    const delta = now - lastTime;
    if (!audio.paused && delta > 0 && delta < 1.5 * Math.max(1, audio.playbackRate)) {
      const id = currentTrackId();
      if (id) addListen(id, (delta / Math.max(0.25, audio.playbackRate)) * 1000);
    }
    lastTime = now;
    patch({ position: now });
  });
  audio.addEventListener("durationchange", () => {
    if (Number.isFinite(audio.duration)) patch({ duration: audio.duration });
  });
  audio.addEventListener("ended", () => next(true));
  audio.addEventListener("error", () => {
    if (!audio.getAttribute("src")) return;
    // An expired stream URL: forget it so the next try asks yt-dlp again.
    const id = currentTrackId();
    if (id) streamCache.delete(id);
    toast("Couldn't play that song. The file may be missing or in a format the player can't read.", "error");
  });
  if ("mediaSession" in navigator) {
    navigator.mediaSession.setActionHandler("play", () => toggle());
    navigator.mediaSession.setActionHandler("pause", () => toggle());
    navigator.mediaSession.setActionHandler("nexttrack", () => next());
    navigator.mediaSession.setActionHandler("previoustrack", () => prev());
  }
}
