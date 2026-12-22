// How the user set up a song's music video (which parts play, whose sound, timing, hidden), in a form
// that syncs between devices. Kept per video, told apart by length: another device can have a
// different video for the same song, and its parts wouldn't fit this one.
import type { Track, VideoEdit } from "./types";

const key = (ms: number | undefined) => (ms ? String(Math.round(ms / 1000)) : null);
const live = (t: Track): Omit<VideoEdit, "at"> => ({
  ...(t.videoOffset ? { offset: t.videoOffset } : {}),
  ...(t.videoClips?.length ? { clips: t.videoClips } : {}),
  ...(t.videoOff ? { off: true } : {}),
  ...(t.videoSound ? { sound: t.videoSound } : {}),
});
const fields = (e: VideoEdit | undefined): Partial<Track> => ({ videoOffset: e?.offset, videoClips: e?.clips, videoOff: e?.off, videoSound: e?.sound });

/** The track's changes for a change to its video setup, remembered with when it was made. */
export function editVideo(t: Track, change: Partial<Pick<Track, "videoOffset" | "videoClips" | "videoOff" | "videoSound">>): Partial<Track> {
  const k = key(t.videoMs);
  const next = { ...t, ...change };
  return k ? { ...change, videoEdits: { ...t.videoEdits, [k]: { ...live(next), at: Date.now() } } } : change;
}

/** Everything known about this song's videos, for the other devices. */
export function videoEditsOf(t: Track): Record<string, VideoEdit> {
  const k = key(t.videoMs);
  // Set up by a version that didn't keep track of when.
  if (k && !t.videoEdits?.[k] && Object.keys(live(t)).length) return { ...t.videoEdits, [k]: { ...live(t), at: 1 } };
  return t.videoEdits ?? {};
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
/** A setup from another device, with only sane values. */
export function cleanVideoEdit(v: unknown): VideoEdit | null {
  if (!v || typeof v !== "object") return null;
  const e = v as Record<string, unknown>;
  const at = num(e.at);
  if (at === undefined) return null;
  const offset = num(e.offset);
  const clips = Array.isArray(e.clips)
    ? e.clips
        .slice(0, 100)
        .map((c) => ({ from: num(c?.from) ?? -1, to: num(c?.to) ?? -1 }))
        .filter((c) => c.from >= 0 && c.to > c.from + 0.05 && c.to < 86400)
    : [];
  return {
    at,
    ...(offset ? { offset: Math.max(-600, Math.min(600, offset)) } : {}),
    ...(clips.length ? { clips } : {}),
    ...(e.off === true ? { off: true } : {}),
    ...(e.sound === "song" || e.sound === "video" ? { sound: e.sound } : {}),
  };
}

/** The track with newer setups from another device merged in. The one for the video it has here is used right away. */
export function mergeVideoEdits(t: Track, from: Record<string, VideoEdit>): Track {
  const mine = videoEditsOf(t);
  const newer = Object.entries(from).filter(([k, e]) => e.at > (mine[k]?.at ?? 0));
  if (!newer.length) return t;
  const videoEdits = { ...mine, ...Object.fromEntries(newer) };
  const k = key(t.videoMs);
  return { ...t, videoEdits, ...(k && newer.some(([x]) => x === k) ? fields(videoEdits[k]) : {}) };
}

/** The setup to use for a video of this length that was just added. */
export const editsFor = (t: Track, ms: number | undefined): Partial<Track> => fields(t.videoEdits?.[key(ms) ?? ""]);
