// Audio playback: local files through Tauri's asset protocol, or streamed from YouTube
// (Discover Weekly songs that aren't in the library yet).
import { convertFileSrc } from "@tauri-apps/api/core";
import { api, errText } from "./api";
import { isSnoozed, snooze } from "./snooze";
import { smartOrder } from "./smartShuffle";
import { fileUrl, IS_LINUX, IS_WEBKIT, preloadFile, setInUse } from "./audiofile";
import { effectiveMeta, resolveImage } from "./meta";
import { soundMs, soundPath, usesVideoSound } from "./sound";
import { wearListen } from "./wear";
import { addListen, flushListen, recordContext, recordPlayed } from "./stats";
import { get, getTrack, patchTrack, set, toast, updateSettings, type PlayerState } from "./store";
import type { Track } from "./types";
import { alignBlend, cancelMix, prepareTail, startBackspin, startBlend, tailReady } from "./djmix";
import { applyEq, applyVolume, crackle, mixLevel, ensureGraph, graphReady, normalizeGainDb, rampElementGain, rampTapeFx, resumeGraph, setElementGain, setElementTrim } from "./audiograph";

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
function endFade(keepMix = false) {
  // A DJ mix still sounding (the outgoing song, played from its decoded end) stops too.
  if (!keepMix) cancelMix();
  if (!fading) return;
  window.clearTimeout(fading.timer);
  const el = fading.el;
  fading = null;
  el.pause();
  // Emptying a player that's wired into the Web Audio graph can stop the whole graph on WebKit:
  // the next song then halts a crossfade-length in, until it's paused and played again. There
  // the faded-out player just stays paused; it gets the next song's file when it's used again.
  if (!IS_WEBKIT) {
    el.removeAttribute("src");
    el.load();
  }
  setElementGain(el, 1);
  resumeGraph();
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
    p = api.streamFetch(videoId, get().settings.ytDlpPath).then((path) => (IS_LINUX ? fileUrl(path) : convertFileSrc(path)));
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
  if (t?.filePath) preloadFile(soundPath(t)!);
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
  /**
   * DJ mix: the outgoing song is played by the mixer (djmix.ts), so its player isn't faded here.
   * Called with the incoming player once it's playing.
   */
  mix?: (incoming: HTMLAudioElement) => void;
  /** Leave a DJ mix that's still sounding alone (the backspin the next song drops into). */
  keepMix?: boolean;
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
  jumped = null;
  addedCount = 0;
  addedAfter = index;
  lastTime = 0;
  fadeStart = null;
  if (fadeSec > 0 && graphReady()) {
    endFade(opts.keepMix);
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
      if (!opts.mix) rampElementGain(old, 1, 0, len);
      rampElementGain(incoming, 0, 1, len);
      if (opts.matchRate) rampTapeFx(old, 0.45, len);
      opts.mix?.(incoming);
    };
    // In case "playing" never comes (it always should), don't leave the new song silent.
    const mine = fadeStart;
    window.setTimeout(() => fadeStart === mine && mine(), 1500);
  } else {
    endFade(opts.keepMix);
    setElementGain(audio, 1);
  }
  applyVolume(audio, get().settings.volume);
  pausedAt = null;
  heardFrom = null;
  resumeId++;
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
  patch({ index, position: 0, duration: soundMs(t) / 1000 });
  recordContext(player.contextId, id);
  recordPlayed(id);
  updateMediaSession();
  if (t.filePath) {
    // Its music video can arrive while the file is being read, which changes what plays.
    srcPending = token;
    let path: string;
    let url: string;
    do {
      path = soundPath(getTrack(id) ?? t)!;
      url = await fileUrl(path);
      if (token !== loadToken) return;
    } while (soundPath(getTrack(id) ?? t) !== path);
    srcPending = -1;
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

/** The load that's still finding its file. */
let srcPending = -1;
/** A switch between a song's own sound and its video's that hasn't finished: where it was, and whether it was playing. */
let switching: { el: HTMLAudioElement; token: number; pos: number; play: boolean } | null = null;

/** A song's sound may come from another file now (its music video was added, hidden or removed): switch over without starting again. */
export async function soundChanged(id: string) {
  const t = getTrack(id);
  if (!t?.filePath || currentTrackId() !== id) return;
  const url = await fileUrl(soundPath(t)!);
  if (srcPending === loadToken) return; // still loading: it picks up the right file itself
  const el = audio;
  if (currentTrackId() !== id || !el.getAttribute("src") || el.getAttribute("src") === url) return;
  // Switched again before the last switch was done: that one knows where the song really was.
  const before = switching?.el === el && switching.token === loadToken ? switching : null;
  const was = before ? before.play : !el.paused || get().player.playing;
  const pos = before ? before.pos : heardNow() || lastTime;
  const token = ++loadToken;
  switching = { el, token, pos, play: was };
  endFade();
  pausedAt = null;
  heardFrom = null;
  resumeId++;
  lastTime = pos;
  patch({ duration: soundMs(t) / 1000 });
  el.addEventListener(
    "loadedmetadata",
    () => {
      if (token !== loadToken || el !== audio) return;
      switching = null;
      const to = Math.min(pos, Math.max(0, el.duration - 1));
      jumped = null;
      if (to > 0.3) (el.currentTime = to), noteJump(el, to);
      setElementGain(el, 1);
      if (was) el.play().catch(() => {});
    },
    { once: true },
  );
  el.src = url;
}

/** Play a list (playlist order), starting at `startId` (or the first track). */
export function playList(contextId: string, ids: string[], startId?: string) {
  const all = playable(ids);
  if (!all.length) {
    toast("Nothing downloaded to play yet.");
    return;
  }
  // Songs told "not now" sit this one out, unless they were picked or there's nothing else.
  const awake = all.filter((id) => id === startId || !isSnoozed(id));
  const list = awake.length ? awake : all;
  baseQueue = list;
  const { shuffle } = get().player;
  const picked = startId && list.includes(startId) ? startId : undefined;
  const mixed = shuffle ? mixUp(list.filter((id) => id !== picked), picked) : list;
  const queue = shuffle && picked ? [picked, ...mixed] : mixed;
  const start = picked ?? queue[0];
  const wasPlaying = get().player.playing;
  patch({ queue, contextId });
  change(queue.indexOf(start), wasPlaying);
}

/** The order for shuffle: plain or smarter. `after` is the song before these. */
function mixUp(ids: string[], after?: string): string[] {
  return get().player.smart ? smartOrder(ids, after) : shuffled(ids);
}

/** "Not now": skips the song if it's playing, and takes it out of what's coming up. */
export function notNow(ids: string[], ms: number | null) {
  snooze(ids, ms);
  const drop = new Set(ids);
  const current = currentTrackId();
  baseQueue = baseQueue.filter((id) => id === current || !drop.has(id));
  const { queue, index, playing } = get().player;
  patch({ queue: queue.filter((id, i) => i <= index || !drop.has(id)) });
  if (current && drop.has(current) && playing) next();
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
  // Nothing playing yet: the whole library, shuffled.
  if (!audio.src || !currentTrackId()) return playListShuffled("all", Object.keys(get().library.tracks));
  if (audio.paused) {
    setupGraph();
    resumeNow();
  } else {
    endFade();
    pauseNow();
  }
}

// ------------------------------------------------------------------ pausing on Linux
//
// Linux's player (GStreamer) keeps up to a second of sound queued up after a start or a seek. A
// plain pause lets that play out first, the player's position runs ahead of what's heard, and
// starting again can play the queue over the new sound or get stuck. So there: pausing mutes at
// once, and starting again goes back to where the listener was (which empties the queue), stays
// muted until the song is really moving, and reloads the song if it never does.

/** Where and when the song was last known to start sounding, to work out what's being heard. */
let heardFrom: { el: HTMLAudioElement; pos: number; at: number } | null = null;
/** Paused by pauseNow (muted): where to pick up again. */
let pausedAt: { el: HTMLAudioElement; pos: number } | null = null;
let resumeId = 0;
/** The resumeNow call in charge of the sound right now. */
let gating = -1;

/** The last jump: where it went, and when. */
let jumped: { el: HTMLAudioElement; to: number; at: number } | null = null;
const noteJump = (el: HTMLAudioElement, to: number) => (jumped = { el, to, at: performance.now() });
/**
 * Right after a jump, Linux's player can say it's at the end of the song, or that the song is over,
 * when it isn't. True when it can't really have got that far yet.
 */
function tooSoon(el: HTMLAudioElement, pos: number): boolean {
  if (!IS_LINUX || jumped?.el !== el) return false;
  const since = (performance.now() - jumped.at) / 1000;
  return since < 12 && pos > jumped.to + since * Math.max(1, el.playbackRate) + 2.5;
}

/** The position the listener is hearing (the player itself can be up to a second ahead). */
function heardPosition(el: HTMLAudioElement): number {
  const now = el.currentTime;
  if (!heardFrom || heardFrom.el !== el || el.playbackRate !== 1) return now;
  const guess = heardFrom.pos + (performance.now() - heardFrom.at) / 1000;
  return guess < now && guess > now - 1.6 ? guess : now;
}

/** Where the song is for the listener, for things that must match the sound (music videos). */
export const heardNow = () => (pausedAt?.el === audio && audio.paused ? pausedAt.pos : IS_LINUX ? heardPosition(audio) : audio.currentTime);

function pauseNow() {
  const el = audio;
  resumeId++;
  if (IS_LINUX && graphReady()) {
    // Paused again before the sound was back: still the same place.
    if (pausedAt?.el !== el) pausedAt = { el, pos: el.seeking ? el.currentTime : heardPosition(el) };
    rampElementGain(el, 1, 0, 0.05);
  }
  el.pause();
}

/**
 * The record is grabbed: the song goes quiet at once and the scratch sound takes over. Returns
 * where the listener was.
 */
export function pauseForHand(): number {
  if (!audio.paused) pauseNow();
  return pausedAt?.el === audio ? pausedAt.pos : audio.currentTime;
}

/**
 * Linux: the record is let go. Starts the song again at `sec`, muted until it's really playing,
 * then fades it in over `fade` seconds. False if something else took over meanwhile.
 */
export async function resumeFromHand(sec: number, fade: number, onSound: () => void): Promise<boolean> {
  scrubTo(sec);
  pausedAt = { el: audio, pos: audio.duration ? Math.min(sec, audio.duration - 0.05) : sec };
  return resumeNow(fade, onSound);
}

/** True once the song sounds again, false if it was paused or changed before that. */
async function resumeNow(fade = 0.06, onSound?: () => void): Promise<boolean> {
  const el = audio;
  const my = ++resumeId;
  gating = my;
  if (!IS_LINUX || !graphReady()) {
    el.play().catch(() => {});
    return true;
  }
  const stopped = () => my !== resumeId || el !== audio;
  const ended = el.ended;
  // Moved while paused (a click on the progress bar): that position wins.
  const from = ended ? 0 : pausedAt?.el === el ? pausedAt.pos : el.currentTime;
  const src = el.getAttribute("src");
  setElementGain(el, 0);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) {
      // It didn't start: load the song afresh at the same place.
      el.load();
      await new Promise<void>((done) => {
        el.addEventListener("loadedmetadata", () => done(), { once: true });
        window.setTimeout(done, 2500);
      });
      if (stopped()) return false;
    }
    lastTime = from;
    if (Math.abs(el.currentTime - from) > 0.01 || attempt === 0) el.currentTime = from;
    noteJump(el, from);
    el.play().catch(() => {});
    if (await moving(el, from, 900 + attempt * 1500, stopped)) {
      if (stopped()) return false;
      pausedAt = null;
      heardFrom = { el, pos: from, at: performance.now() };
      rampElementGain(el, 0, 1, fade);
      onSound?.();
      return true;
    }
    if (stopped() || el.getAttribute("src") !== src) return false;
  }
  setElementGain(el, 1);
  pausedAt = null;
  return true;
}

/** Resolves true once the song is really playing past `from`, false if it isn't within `ms`. */
function moving(el: HTMLAudioElement, from: number, ms: number, stopped: () => boolean): Promise<boolean> {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const id = window.setInterval(() => {
      const ok = !el.paused && !el.ended && !el.seeking && el.currentTime > from + 0.02 && !tooSoon(el, el.currentTime);
      if (!ok && !stopped() && performance.now() - t0 < ms) return;
      window.clearInterval(id);
      resolve(ok);
    }, 20);
  });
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
 * WebKit can't glide the speed smoothly. Linux's player (GStreamer) handles every speed change as a
 * jump to the current position: a ramp becomes dozens of jumps that stutter, and on a song that's
 * still loading it can land far into it. macOS re-renders the audio on each change, which sounds
 * choppy. There the DJ effects keep their fades and tape sound but leave the speed alone.
 */
const SMOOTH_SPEED = !IS_WEBKIT;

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
    if (target === "restart") (el.currentTime = 0), noteJump(el, 0), tapeIn(el, () => my === djToken);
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
      noteJump(el, 0);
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

/** Resolves once a seek has really landed (WebKit plays a moment of the old spot first). */
function landed(el: HTMLAudioElement, sec: number): Promise<void> {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const check = () => {
      const moved = !el.seeking && (!IS_WEBKIT || el.currentTime > sec + 0.02 || el.paused);
      if (moved || performance.now() - t0 > 1000) resolve();
      else requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  });
}

/** DJ style: jumping to another spot fades the tape out, then spins it back up at the new spot. */
async function djSeek(sec: number) {
  const my = ++djToken;
  const el = audio;
  const alive = () => my === djToken && el === audio;
  const jump = async () => {
    resetRate();
    setElementGain(el, 0);
    const gate = ++seekGate;
    el.currentTime = sec;
    noteJump(el, sec);
    lastTime = sec;
    if (IS_LINUX) watchSeekStall(el, sec, gate);
    await landed(el, sec);
    if (alive()) tapeIn(el, alive);
  };
  if (djBusy) {
    // Moved again mid-effect: just go, quickly.
    djBusy = false;
    return jump();
  }
  djBusy = true;
  try {
    endFade();
    await slowOut(el, my, 0.35);
    if (!alive()) return;
    await jump();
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

/** Asked when a song ends by itself; true means stop there (the sleep timer). */
let songEnd: (() => boolean) | null = null;
export function onSongEnd(fn: () => boolean) {
  songEnd = fn;
}

/** The sleep timer ran out: the record slows to a stop while the sound fades. */
export async function sleepStop(sec = 7) {
  if (toggleHook?.()) return; // spun by hand: letting go stops it
  const el = audio;
  if (el.paused) return;
  const my = ++djToken;
  djBusy = true; // no crossfade while slowing down
  endFade();
  const from = el.playbackRate || 1;
  if (SMOOTH_SPEED) (el as any).preservesPitch = false;
  rampElementGain(el, 1, 0, sec);
  const t0 = performance.now();
  // A timer, not animation frames: those stop while the window is hidden.
  await new Promise<void>((resolve) => {
    const id = window.setInterval(() => {
      const p = Math.min(1, (performance.now() - t0) / (sec * 1000));
      if (my !== djToken || el !== audio || el.paused || p >= 1) {
        window.clearInterval(id);
        return resolve();
      }
      if (SMOOTH_SPEED) el.playbackRate = Math.max(0.08, from * (1 - p * p * 0.92));
    }, 50);
  });
  if (my !== djToken || el !== audio) return; // skipped to another song meanwhile
  djBusy = false;
  if (IS_LINUX && graphReady()) {
    pausedAt = { el, pos: el.currentTime };
    el.pause(); // stays muted until play is pressed
  } else {
    el.pause();
    setElementGain(el, 1);
  }
  resetRate();
}

export function next(auto = false) {
  const { queue, index, repeat, playing } = get().player;
  if (!queue.length) return;
  if (auto && songEnd?.()) return;
  const dj = playing && djOn();
  if (auto && repeat === "one") {
    if (dj) return void djSwitch("restart", "skip");
    audio.currentTime = 0;
    noteJump(audio, 0);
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
    if (pausedAt?.el === audio) pausedAt.pos = 0;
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
  noteJump(el, sec);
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
  if (IS_LINUX) watchSeekStall(el, sec, my);
}

/**
 * Linux: GStreamer can stall after a seek: a moment of sound, then the song stops moving while
 * still "playing", until the song is started over. If the playhead hasn't moved on a couple of
 * seconds after the seek, reload the song at that spot.
 */
function watchSeekStall(el: HTMLAudioElement, sec: number, my: number) {
  let last = -1;
  let still = 0;
  const check = () => {
    if (my !== seekGate || el !== audio || !el.getAttribute("src")) return;
    if (el.paused || el.ended) return;
    const now = el.currentTime;
    still = Math.abs(now - last) < 0.01 ? still + 1 : 0;
    last = now;
    if (still < 3) return void window.setTimeout(check, 500);
    const at = now > sec ? now : sec;
    el.addEventListener("loadedmetadata", () => my === seekGate && ((el.currentTime = at), noteJump(el, at)), { once: true });
    el.load();
    el.play().catch(() => {});
  };
  window.setTimeout(check, 1000);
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
  if (Number.isFinite(sec) && !audio.paused && get().player.playing && djOn()) {
    lastTime = sec;
    patch({ position: sec });
    void djSeek(sec);
    return;
  }
  if (Number.isFinite(sec)) {
    endFade();
    if (pausedAt?.el === audio) pausedAt.pos = sec;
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
  if (pausedAt?.el === audio) pausedAt.pos = t;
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

/** Off, shuffle, smarter shuffle, off. */
export function toggleShuffle() {
  const { shuffle, smart, queue, index } = get().player;
  const current = queue[index];
  if (!shuffle || !smart) {
    patch({ shuffle: true, smart: shuffle });
    const rest = mixUp(queue.filter((id) => id !== current), current);
    patch({ queue: current ? [current, ...rest] : rest, index: current ? 0 : -1 });
  } else {
    const q = baseQueue.length ? baseQueue : queue;
    patch({ shuffle: false, smart: false, queue: q, index: current ? q.indexOf(current) : -1 });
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
  if (!st.crossfade || fading || !graphReady() || toggleHook || djBusy || get().sleep?.endOfTrack) return;
  const { queue, index, repeat, contextId } = get().player;
  if (repeat === "one") return;
  if (st.crossfadeSkipAlbums && contextId?.startsWith("album:")) return;
  if (audio.paused || audio.playbackRate !== 1) return;
  // Still getting going after a jump, or not where it says it is.
  if (pausedAt?.el === audio || tooSoon(audio, audio.currentTime)) return;
  const d = audio.duration;
  if (!Number.isFinite(d) || d < 20) return;
  const len = Math.min(Math.max(1, st.crossfadeSec), d / 4);
  const remaining = d - audio.currentTime;
  const cur = getTrack(queue[index]);
  const dj = st.crossfadeStyle === "dj" && djOn();
  // DJ mixes play the end of the song from a decoded copy: decode it well before it's needed.
  if (dj && cur?.filePath && remaining < len + 30) prepareTail(soundPath(cur)!);
  // A backspin needs up to two beats and a moment to play out.
  const spinNeed = (cur?.bpm ? 120 / cur.bpm : 1) + 0.6;
  if (remaining > (dj ? Math.max(len, spinNeed) : len) || remaining < 0.4) return;
  const nextIdx = index + 1 < queue.length ? index + 1 : repeat === "all" ? 0 : -1;
  if (nextIdx < 0 || nextIdx === index) return;
  const id = queue[nextIdx];
  const t = getTrack(id);
  if (!t || (!t.filePath && !streamReady.has(id))) return;
  if (dj) {
    // Tempos that fit: a beat-matched blend. Otherwise: scratches and a backspin into the next
    // song, right at the end.
    // A video's own sound is another edit: the song's beats don't line up with it.
    const edited = usesVideoSound(cur!) || usesVideoSound(t);
    const match = edited ? null : tempoMatch(cur?.bpm, t.bpm);
    if (cur?.filePath && tailReady(soundPath(cur)!)) {
      if (match && remaining <= len) return void mixBlend(nextIdx, remaining, match, cur, t);
      if (!match && remaining <= spinNeed) return void mixBackspin(nextIdx, cur);
      return;
    }
    // Not decoded (a streamed song, or it couldn't be): the older effects on the player itself.
    if (match && SMOOTH_SPEED && remaining <= len) return void load(nextIdx, remaining, { matchRate: match });
    if (remaining <= 1.0) djSwitch(nextIdx, "end");
    return;
  }
  load(nextIdx, remaining);
}

/** Beat-matched blend: the outgoing song eases to the incoming song's tempo, in step, and fades out. */
function mixBlend(nextIdx: number, remaining: number, match: number, cur: Track, next: Track) {
  const old = audio;
  const pos = old.currentTime;
  const level = mixLevel(old, get().settings.volume);
  const beatsA = { len: 60 / cur.bpm!, offset: cur.beatOffset ?? 0 };
  const beatsB = { len: 60 / next.bpm!, offset: next.beatOffset ?? 0 };
  let token = 0;
  load(nextIdx, remaining, {
    mix: (incoming) => alignBlend(() => (token === loadToken && audio === incoming ? incoming.currentTime : null), beatsB),
  });
  token = loadToken;
  const s = startBlend(soundPath(cur)!, pos, level, 1 / match, remaining, beatsA);
  if (s) setElementGain(old, 0, s.at);
  else rampElementGain(old, 1, 0, remaining); // couldn't start the mix: a plain fade
}

/** Scratches and a backspin on the outgoing song, and the next song drops in. */
function mixBackspin(nextIdx: number, cur: Track) {
  const old = audio;
  const vol = get().settings.volume;
  const beats = { len: cur.bpm ? 60 / cur.bpm : 0.5, offset: cur.beatOffset ?? 0 };
  const s = startBackspin(soundPath(cur)!, old.currentTime, mixLevel(old, vol), beats, vol);
  if (!s) return void djSwitch(nextIdx, "end");
  setElementGain(old, 0, s.at);
  const my = ++djToken;
  const at = get().player.index;
  djBusy = true;
  window.setTimeout(() => {
    if (my !== djToken) return;
    djBusy = false;
    // Paused or changed song meanwhile (that stops the mix): don't drop the next one in.
    if (audio !== old || get().player.index !== at || (old.paused && !old.ended)) return;
    load(nextIdx, 0, { keepMix: true });
  }, Math.max(0, (s.drop - s.now) * 1000));
}

export function initPlayer() {
  for (const el of els) {
    applyVolume(el, get().settings.volume);
    el.addEventListener("playing", () => {
      if (el !== audio) return;
      fadeStart?.();
      if (IS_LINUX && !pausedAt) heardFrom = { el, pos: Math.max(0, Math.min(el.currentTime, lastTime)), at: performance.now() };
    });
    el.addEventListener("play", () => {
      if (el !== audio) return;
      resumeGraph();
      // Started some other way (the record let go, another song) after a muted pause: sound back on.
      if (pausedAt && gating !== resumeId) {
        pausedAt = null;
        resumeId++;
        setElementGain(el, 1);
      }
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
        if (id) {
          const ms = (delta / Math.max(0.25, audio.playbackRate)) * 1000;
          addListen(id, ms);
          wearListen(id, ms);
        }
      }
      // A wrong position right after a jump isn't shown or acted on.
      if (tooSoon(audio, now)) return;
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
      if (t?.filePath && !usesVideoSound(t) && el.getAttribute("src") && Math.abs((t.fileDurationMs ?? 0) - audio.duration * 1000) > 500) {
        patchTrack(id!, { fileDurationMs: Math.round(audio.duration * 1000) });
      }
    });
    el.addEventListener("ended", () => {
      if (el !== audio || djBusy) return;
      const d = Number.isFinite(el.duration) ? el.duration : get().player.duration;
      if (tooSoon(el, d)) {
        // Not over at all: resumeNow tries again by itself; otherwise the song is loaded afresh at that spot.
        if (pausedAt?.el === el) return;
        const to = jumped!.to;
        const my = loadToken;
        console.warn("The song ended right after a jump; picking it up again at", to);
        el.addEventListener("loadedmetadata", () => {
          if (my !== loadToken || el !== audio) return;
          el.currentTime = to;
          noteJump(el, to);
        }, { once: true });
        el.load();
        el.play().catch(() => {});
        return;
      }
      next(true);
    });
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
          if (at > 0.5) el.addEventListener("loadedmetadata", () => my === loadToken && ((el.currentTime = at), noteJump(el, at)), { once: true });
          el.load();
          el.play().catch(() => {});
        }, 700);
        return;
      }
      // An expired stream URL: forget it so the next try asks yt-dlp again.
      const id = currentTrackId();
      const t = id ? getTrack(id) : undefined;
      if (t && usesVideoSound(t)) {
        // The video's sound is missing or broken: back to the song itself.
        patchTrack(t.id, { videoAudio: undefined });
        void soundChanged(t.id);
        return;
      }
      if (id) (streamCache.delete(id), streamReady.delete(id));
      toast("Couldn't play that song. The file may be missing or in a format the player can't read.", "error");
    });
  }
  // Watchdog: if the song is "playing" but has stopped moving (the audio graph got stopped, see
  // endFade), restart the graph, and if that's not enough, give the player a pause and play.
  // If the song still won't move after that, or it leapt ahead and froze there, it's loaded again
  // from the last place it really played.
  let lastPos = -1;
  let still = 0;
  let nudges = 0;
  let good = 0;
  let goodSrc = "";
  window.setInterval(() => {
    const el = audio;
    if (!get().player.playing || el.paused || el.seeking || djBusy || toggleHook || !el.getAttribute("src")) {
      still = 0;
      lastPos = -1;
      return;
    }
    resumeGraph();
    const now = el.currentTime;
    // On Linux songs come from this computer, so waiting for data (readyState below 3) is stuck too.
    still = Math.abs(now - lastPos) < 0.01 && (IS_LINUX || el.readyState >= 3) ? still + 1 : 0;
    const src = el.getAttribute("src")!;
    if (src !== goodSrc) {
      goodSrc = src;
      good = now;
      nudges = 0;
    }
    if (now > lastPos && now - lastPos < 3 * (el.playbackRate || 1)) {
      good = now;
      nudges = 0;
    }
    lastPos = now;
    if (still >= 3) {
      still = 0;
      if (IS_LINUX && ++nudges >= 2) {
        nudges = 0;
        const my = loadToken;
        el.addEventListener("loadedmetadata", () => my === loadToken && el === audio && ((el.currentTime = good), noteJump(el, good)), { once: true });
        lastTime = good;
        el.load();
        el.play().catch(() => {});
        return;
      }
      el.pause();
      el.play().catch(() => {});
    }
  }, 1000);
  if ("mediaSession" in navigator) {
    // Not a plain toggle: the system can ask for "play" while already playing (or "pause" twice),
    // and that must not do the opposite.
    navigator.mediaSession.setActionHandler("play", () => audio.paused && toggle());
    navigator.mediaSession.setActionHandler("pause", () => !audio.paused && toggle());
    navigator.mediaSession.setActionHandler("nexttrack", () => next());
    navigator.mediaSession.setActionHandler("previoustrack", () => prev());
  }
}
