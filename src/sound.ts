// Which sound plays for a song, and which moment of its music video goes with it. Light on
// imports: the mini player window uses it too.
import type { Track } from "./types";

export interface VideoClip {
  from: number;
  to: number;
}

/** A video this much shorter than the song plays with its own sound (it's a different edit). */
const SHORTER_BY = 5000;

const songMs = (t: Track) => t.fileDurationMs || t.source.durationMs || 0;

/** The song has a music video, and the user wants to see it. */
export const showsVideo = (t: Track | null | undefined): t is Track & { video: string } => !!t?.video && !t.videoOff;
/** The video is a shorter edit of the song. */
const isShorter = (t: Track) => !!t.videoMs && songMs(t) - t.videoMs > SHORTER_BY;
/** Whose sound goes with the video when the user hasn't chosen. */
export const usualSound = (t: Track): "song" | "video" => (isShorter(t) ? "video" : "song");
/** The video's own sound plays instead of the song file: chosen by the user, or because it's a shorter edit. */
export const usesVideoSound = (t: Track) => showsVideo(t) && !!t.videoAudio && !!t.videoMs && (t.videoSound ?? usualSound(t)) === "video";
/** The file to play for a song. */
export const soundPath = (t: Track): string | undefined => (usesVideoSound(t) ? t.videoAudio : t.filePath);
export const soundMs = (t: Track) => (usesVideoSound(t) ? t.videoMs! : songMs(t));

/** What's needed to match the video to the song. Nothing to work out when the video's own sound plays. */
export function videoTiming(t: Track): { offset?: number; clips?: VideoClip[] } {
  if (usesVideoSound(t)) return {};
  // A shorter video under the whole song starts over when it ends.
  const clips = t.videoClips?.length ? t.videoClips : isShorter(t) ? [{ from: 0, to: t.videoMs! / 1000 - 0.1 }] : undefined;
  return { offset: t.videoOffset, clips };
}

/** The moment of the video for a moment of the song. Below 0 or past its end: no picture then. */
export function videoTime(at: number, offset = 0, clips?: VideoClip[]): number {
  let x = at + offset;
  if (!clips?.length || x < 0) return x;
  // Parts shorter than the song repeat.
  const whole = clips.reduce((a, c) => a + c.to - c.from, 0);
  if (!(whole > 0.05)) return Infinity;
  x %= whole;
  for (const c of clips) {
    if (x < c.to - c.from) return c.from + x;
    x -= c.to - c.from;
  }
  return clips[0].from;
}
