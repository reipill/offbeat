// Discord Rich Presence: keeps the user's Discord status in step with what's playing.
import { api } from "./api";
import { effectiveMeta } from "./meta";
import { get, getTrack, useStore } from "./store";

/**
 * Put your Discord Application ID here to turn Rich Presence on for everyone who uses your build
 * (create one free at https://discord.com/developers/applications; the app's name is what shows
 * after "Listening to"). An ID entered in Settings overrides this.
 */
export const DEFAULT_DISCORD_APP_ID = "";

export function discordAppId(): string {
  return (get().settings.discordAppId || DEFAULT_DISCORD_APP_ID).trim();
}

let lastKey = "";
let lastSent = 0;
let timer: number | undefined;
let expectedStart = 0;

function presenceKey() {
  const s = get();
  const id = s.player.queue[s.player.index];
  return `${s.settings.discordEnabled}|${discordAppId()}|${id ?? ""}|${s.player.playing}`;
}

async function send() {
  const s = get();
  const appId = discordAppId();
  if (!appId) return;
  if (!s.settings.discordEnabled) {
    api.discordDisconnect().catch(() => {});
    return;
  }
  const t = getTrack(s.player.queue[s.player.index]);
  if (!t) {
    await api.discordPresence(appId, null).catch(() => false);
    return;
  }
  const m = effectiveMeta(t);
  const cover = m.coverUrl && /^https?:\/\//.test(m.coverUrl) ? m.coverUrl : "offbeat";
  const durationMs = (s.player.duration || t.source.durationMs / 1000) * 1000;
  const now = Date.now();
  const start = now - s.player.position * 1000;
  expectedStart = start;
  lastSent = now;
  await api
    .discordPresence(appId, {
      details: m.title,
      state: s.player.playing ? m.artists.join(", ") : `Paused · ${m.artists.join(", ")}`,
      largeImage: cover,
      largeText: m.album || m.title,
      smallImage: s.player.playing ? "play" : "pause",
      smallText: s.player.playing ? "Playing" : "Paused",
      start: s.player.playing && durationMs > 0 ? Math.round(start) : null,
      end: s.player.playing && durationMs > 0 ? Math.round(start + durationMs) : null,
    })
    .catch(() => false);
}

/** Discord limits how often the status can change, so updates are coalesced. */
function schedule(delay = 600) {
  window.clearTimeout(timer);
  const wait = Math.max(delay, 2000 - (Date.now() - lastSent));
  timer = window.setTimeout(send, wait);
}

export function initDiscord() {
  useStore.subscribe((s) => {
    const key = presenceKey();
    if (key !== lastKey) {
      lastKey = key;
      schedule();
      return;
    }
    // A seek (or scratch) moves the progress bar: resend when it drifts more than a few seconds.
    if (s.player.playing && expectedStart && Math.abs(Date.now() - s.player.position * 1000 - expectedStart) > 3000) {
      expectedStart = Date.now() - s.player.position * 1000;
      schedule(1000);
    }
  });
  schedule(1500);
}

/** Re-sends right away (after changing settings). */
export function refreshDiscord() {
  lastKey = "";
  schedule(0);
}
