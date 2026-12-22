// The record's spin and hand control, kept outside the record view so a speed set by hand
// (e.g. a paused free-spin "nightcore/daycore mix") keeps playing after the view is closed.
//
// While a song is playing, a touched record eases back to normal speed one second after the
// last touch. While paused, it keeps spinning at whatever speed it was given until play is
// pressed, a hand rests on it for a second (record view), or another song starts.
import { getAudio, pauseForHand, resumeFromHand, scrubShown, scrubTo, setToggleHook, whenSeeked } from "./player";
import { prepareScratch, releaseScratch, Scratcher } from "./scratch";
import { get, getTrack, useStore } from "./store";
import { IS_LINUX, IS_MAC } from "./audiofile";
import { applyVolume, graphReady, mixLevel } from "./audiograph";

export const DEG_PER_SEC = 200; // 33 1/3 rpm

/**
 * On screen a playing record turns slower than a real one, so its splatter can be seen. In
 * someone's hand it follows the hand exactly, and slows down to this again after.
 */
const SHOWN = 0.28;
let gear = SHOWN;

/** Read by the record view every frame. `angle` is what's shown, `omega` the speed of the sound. */
export const spin = { angle: 0, omega: 0 };

interface Manual {
  target: number;
  wasPlaying: boolean;
  lastInput: number;
  scratcher: Scratcher | null;
  dragging: boolean;
  lastA: number;
  lastT: number;
  dragVel: number;
}

/** How long Linux's player takes to jump and start. */
const LINUX_LEAD = 0.15;

let manual: Manual | null = null;
/** Counts hand-offs back to the player, so an old one doesn't touch the volume after a new grab. */
let handoff = 0;
let viewOpen = false;
let raf = 0;
let last = 0;

export function isManual() {
  return !!manual;
}

/** Where the hand-spun record is in the song (smooth, every frame), or null when not spinning by hand. */
export function manualTime(): number | null {
  return manual ? manual.target : null;
}

/** Let go, and the scratch sound is still carrying the song until the player is heard again. */
let handing: { from: number; at: number; id: number } | null = null;

/** Where the song is while the record, or the scratch sound right after it, is what's heard. Otherwise null. */
export function handTime(): number | null {
  if (manual) return manual.target;
  return handing ? handing.from + (performance.now() - handing.at) / 1000 : null;
}

export function setRecordViewOpen(open: boolean) {
  viewOpen = open;
  if (!open && !manual) releaseScratch();
  ensureLoop();
}

function ensureLoop() {
  if (!raf && (viewOpen || manual)) {
    last = performance.now();
    raf = requestAnimationFrame(tick);
  }
}

function currentTrack() {
  const { queue, index } = get().player;
  return getTrack(queue[index]);
}

function tick(nowMs: number) {
  raf = 0;
  // Real time since the last frame. When the window is in the background (macOS pauses
  // animation frames then) the playhead must still move by the real time, or it falls behind
  // the scratch sound and jumps back. Only the speed easing uses the capped step.
  const realDt = Math.max(0, (nowMs - last) / 1000);
  const dt = Math.min(0.1, realDt);
  last = nowMs;
  const audio = getAudio();
  const m = manual;
  gear = m?.dragging ? 1 : gear + (SHOWN - gear) * Math.min(1, dt * 1.6);
  if (m) {
    const dur = audio.duration || 0;
    if (m.dragging) {
      if (nowMs - m.lastT > 60) m.dragVel *= Math.pow(0.0005, dt); // a hand holding still stops the record
      spin.omega = m.dragVel;
    } else {
      if (m.wasPlaying && nowMs - m.lastInput > 1000) {
        spin.omega += (DEG_PER_SEC - spin.omega) * Math.min(1, dt * 2.5);
        if (Math.abs(spin.omega - DEG_PER_SEC) < 3) spin.omega = DEG_PER_SEC;
      }
      spin.angle += spin.omega * realDt * gear;
      m.target = Math.max(0, Math.min(dur - 0.05, m.target + (spin.omega / DEG_PER_SEC) * realDt));
    }
    const settled = m.wasPlaying && !m.dragging && nowMs - m.lastInput > 1000 && spin.omega === DEG_PER_SEC;
    const heldStill = !m.wasPlaying && m.dragging && nowMs - m.lastT > 1000; // a hand resting on it resets it
    const atEnd = dur > 0 && m.target >= dur - 0.06 && spin.omega > 0;
    if (heldStill) {
      spin.omega = 0;
      exitManual("stop");
    } else if (settled) exitManual("resume");
    else if (atEnd) exitManual(m.wasPlaying ? "resume" : "stop");
    else {
      m.scratcher?.update(m.target, spin.omega / DEG_PER_SEC);
      // The player itself isn't moved every frame: on macOS each move is slow and they pile up,
      // so the song repeated a bit when it took over again. It's moved once, on release.
      scrubShown(m.target);
    }
  } else {
    const want = !audio.paused ? DEG_PER_SEC * audio.playbackRate : 0;
    spin.omega += (want - spin.omega) * Math.min(1, dt * 4);
    spin.angle += spin.omega * dt * gear;
  }
  if (viewOpen || manual) raf = requestAnimationFrame(tick);
}

function enterManual(): Manual | null {
  if (manual) return manual;
  const t = currentTrack();
  if (!t?.filePath) return null;
  const audio = getAudio();
  handoff++;
  handing = null;
  applyVolume(audio, get().settings.volume);
  const now = performance.now();
  const wasPlaying = !audio.paused;
  // Not a plain pause: on Linux that plays out up to a second of queued sound over the scratching.
  const at = pauseForHand();
  const m: Manual = { target: at, wasPlaying, lastInput: now, scratcher: null, dragging: false, lastA: 0, lastT: now, dragVel: spin.omega };
  manual = m;
  // Play/pause while the record is under hand control.
  setToggleHook(() => {
    const cur = manual;
    if (!cur) return false;
    if (cur.wasPlaying) {
      cur.wasPlaying = false; // pause: wind down and stop
      exitManual("stop");
    } else {
      spin.omega = DEG_PER_SEC;
      exitManual("resume");
    }
    return true;
  });
  prepareScratch(t).then((b) => {
    if (b && manual === m) m.scratcher = new Scratcher(b, get().settings.volume * mixLevel(audio, 1));
  });
  ensureLoop();
  return m;
}

/** resume: fade the regular player back in under the scratch sound. stop: stay paused. abandon: a new song started. */
function exitManual(how: "resume" | "stop" | "abandon") {
  const m = manual;
  if (!m) return;
  manual = null;
  setToggleHook(null);
  const audio = getAudio();
  if (how === "abandon") {
    handing = null;
    m.scratcher?.stop();
    return;
  }
  const my = ++handoff;
  handing = how === "resume" ? { from: m.target, at: performance.now(), id: my } : null;
  const handed = () => {
    if (handing?.id === my) handing = null;
  };
  // Whatever happens, the player is back in charge soon.
  window.setTimeout(handed, 4000);
  if (how === "resume" && IS_LINUX && graphReady()) {
    // The scratch sound carries on at normal speed while the player gets going, muted, a little
    // ahead. Then they cross over.
    const sc = m.scratcher;
    const lead = sc ? LINUX_LEAD : 0;
    sc?.cruise(m.target);
    let faded = false;
    const out = (sec: number) => {
      if (!faded) sc?.fadeOut(sec);
      faded = true;
    };
    void resumeFromHand(m.target + lead, 0.25, () => (out(0.25), handed())).then(() => (out(0.05), handed()));
  } else if (how === "resume" && m.scratcher) {
    // The scratch sound keeps playing at normal speed while the player gets to the same spot,
    // and the two only cross over once the player is really playing there (no repeated bit).
    const FADE = 450;
    const sc = m.scratcher;
    const lead = IS_MAC ? 0.12 : 0.02; // how long the player takes to get there and start
    sc.cruise(m.target);
    applyVolume(audio, 0);
    scrubTo(m.target + lead);
    let started = false;
    const begin = () => {
      if (started) return;
      started = true;
      audio.removeEventListener("playing", begin);
      sc.fadeOut(FADE / 1000);
      handed();
      if (my !== handoff) return;
      const start = performance.now();
      const ramp = () => {
        if (my !== handoff) return;
        const k = Math.min(1, (performance.now() - start) / FADE);
        applyVolume(audio, get().settings.volume * k);
        if (k < 1) requestAnimationFrame(ramp);
      };
      requestAnimationFrame(ramp);
    };
    audio.addEventListener("playing", begin);
    window.setTimeout(begin, 1200);
    whenSeeked().then(() => {
      if (my === handoff) audio.play().catch(() => {});
    });
  } else if (how === "resume") {
    scrubTo(m.target);
    applyVolume(audio, get().settings.volume);
    audio.play().catch(() => {});
    handed();
  } else {
    scrubTo(m.target);
    m.scratcher?.fadeOut(0.12);
  }
  if (!viewOpen) releaseScratch();
}

// ------------------------------------------------------------------ input from the record view

export function grab(angleDeg: number) {
  const m = enterManual();
  if (!m) return;
  const now = performance.now();
  m.dragging = true;
  m.lastA = angleDeg;
  m.lastT = now;
  m.lastInput = now;
  m.dragVel = 0; // grabbing the record stops it
}

export function drag(angleDeg: number) {
  const m = manual;
  if (!m?.dragging) return;
  let delta = angleDeg - m.lastA;
  if (delta > 180) delta -= 360;
  if (delta < -180) delta += 360;
  const now = performance.now();
  const dt = Math.max(1, now - m.lastT) / 1000;
  m.dragVel = m.dragVel * 0.55 + (delta / dt) * 0.45;
  m.lastA = angleDeg;
  m.lastT = now;
  m.lastInput = now;
  spin.angle += delta;
  const dur = getAudio().duration || 0;
  m.target = Math.max(0, Math.min(dur - 0.05, m.target + delta / DEG_PER_SEC));
}

export function release() {
  const m = manual;
  if (!m?.dragging) return;
  m.dragging = false;
  m.lastInput = performance.now();
  spin.omega = Math.max(-DEG_PER_SEC * 4, Math.min(DEG_PER_SEC * 4, m.dragVel)); // let go: it keeps its momentum
}

/** Scrolling nudges the speed a little: up speeds it up, down slows it or spins it back. */
export function nudge(deltaY: number) {
  const m = enterManual();
  if (!m) return;
  spin.omega = Math.max(-DEG_PER_SEC * 4, Math.min(DEG_PER_SEC * 4, spin.omega - deltaY * 0.3));
  m.lastInput = performance.now();
}

// A new song (or the queue stopping) ends hand control.
useStore.subscribe((s, prev) => {
  const a = s.player.queue[s.player.index];
  const b = prev.player.queue[prev.player.index];
  if (a !== b && manual) exitManual("abandon");
});
