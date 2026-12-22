// Music videos: getting one for a song, taking it away again, and its timing.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { api, errText } from "./api";
import { effectiveMeta, trackDuration } from "./meta";
import { soundChanged } from "./player";
import { usesVideoSound, usualSound } from "./sound";
import { editVideo } from "./videoEdits";
import { ask, get, patchTrack, set, toast } from "./store";
import type { MatchCandidate, Track } from "./types";

const opt = (s: string) => (s.trim() ? s.trim() : null);
const stem = (t: Track) => {
  const m = effectiveMeta(t);
  return `${m.artists[0] ?? "Unknown"} - ${m.title}`;
};

export async function initMusicVideos() {
  await listen<{ track: string; stage: "downloading" | "converting" }>("video-stage", (e) => set((s) => (s.videoJobs[e.payload.track] ? { videoJobs: { ...s.videoJobs, [e.payload.track]: e.payload.stage } } : {})));
}

interface VideoFiles {
  path: string;
  audio: string | null;
  ms: number | null;
}

const NONE = { video: undefined, videoAudio: undefined, videoMs: undefined, videoOffset: undefined, videoClips: undefined, videoOff: undefined, videoSound: undefined };

async function run(t: Track, job: () => Promise<VideoFiles>) {
  if (get().videoJobs[t.id]) return;
  const title = effectiveMeta(t).title;
  set((s) => ({ videoJobs: { ...s.videoJobs, [t.id]: "downloading" } }));
  try {
    const { path, audio, ms } = await job();
    const cur = get().library.tracks[t.id];
    if (!cur) return void [path, audio].forEach((f) => f && api.deleteTrackFile(f, get().settings.musicDir).catch(() => {})); // the song was deleted meanwhile
    const old = [cur.video, cur.videoAudio];
    patchTrack(t.id, { ...NONE, video: path, videoAudio: audio ?? undefined, videoMs: ms ?? undefined });
    await soundChanged(t.id);
    old.forEach((f) => f && deleteFile(f));
    const now = get().library.tracks[t.id];
    const longer = (ms ?? 0) - trackDuration(now);
    if (now && usesVideoSound(now)) toast(`Music video ready for "${title}". It's a shorter version, so it plays with its own sound. Right-click the song to use the song's sound instead.`);
    else if (longer > 5000) {
      toast(`Music video ready for "${title}". It's longer than the song, so pick the parts to play.`);
      if (!get().dialog) set({ dialog: { kind: "videoClips", trackId: t.id } });
    } else toast(`Music video ready for "${title}"`);
  } catch (e) {
    toast(`Couldn't get the music video: ${errText(e)}`, "error");
  } finally {
    set((s) => {
      const videoJobs = { ...s.videoJobs };
      delete videoJobs[t.id];
      return { videoJobs };
    });
  }
}

export function downloadVideo(t: Track, videoId: string) {
  const s = get().settings;
  toast("Downloading the music video. It shows up when it's ready.");
  return run(t, () => invoke<VideoFiles>("video_download", { track: t.id, videoId, musicDir: s.musicDir, fileStem: stem(t), ytDlp: opt(s.ytDlpPath), ffmpeg: opt(s.ffmpegPath) }));
}

export async function importVideo(t: Track) {
  const path = await open({ multiple: false, title: "Choose a music video", filters: [{ name: "Videos", extensions: ["mp4", "mkv", "webm", "mov", "avi", "m4v"] }] });
  if (typeof path !== "string") return;
  const s = get().settings;
  toast("Getting the video ready. It shows up when it's done.");
  return run(t, () => invoke<VideoFiles>("video_import", { track: t.id, path, musicDir: s.musicDir, fileStem: stem(t), ffmpeg: opt(s.ffmpegPath) }));
}

function deleteFile(path: string) {
  api.deleteTrackFile(path, get().settings.musicDir).catch((e) => toast(`Couldn't delete the video file: ${errText(e)}`, "error"));
}
/** Deletes a song's video file without asking (the song itself is being deleted). */
export function dropVideo(t: Track | undefined) {
  if (t?.video) deleteFile(t.video);
  if (t?.videoAudio) deleteFile(t.videoAudio);
}

/** Shows or hides a song's video. Hidden, the song always plays its own file. */
export function watchVideo(t: Track, on: boolean) {
  patchTrack(t.id, editVideo(t, { videoOff: on ? undefined : true }));
  if (!on) set({ videoOpen: false });
  void soundChanged(t.id);
}

/** Plays the song's own sound with its video, or the video's. */
export function chooseVideoSound(t: Track, sound: "song" | "video") {
  patchTrack(t.id, editVideo(t, { videoSound: sound === usualSound(t) ? undefined : sound }));
  void soundChanged(t.id);
}

/** Length of a song's video in ms (videos added by older versions didn't keep it). */
export async function videoLength(t: Track): Promise<number | null> {
  if (t.videoMs || !t.video) return t.videoMs ?? null;
  const ms = await invoke<number | null>("video_length", { path: t.video, ffmpeg: opt(get().settings.ffmpegPath) }).catch(() => null);
  if (ms) patchTrack(t.id, { videoMs: ms });
  return ms;
}

export async function removeVideo(t: Track) {
  if (!t.video) return;
  const ok = await ask({
    title: "Remove the music video?",
    body: `This deletes the video file for "${effectiveMeta(t).title}". The song stays.`,
    buttons: [
      { label: "Cancel", value: "cancel", variant: "plain" },
      { label: "Remove video", value: "ok", variant: "danger" },
    ],
  });
  if (ok !== "ok") return;
  set({ videoOpen: false });
  patchTrack(t.id, NONE);
  void soundChanged(t.id);
  // Players let go of the file first (Windows won't delete one that's in use).
  window.setTimeout(() => dropVideo(t), 800);
}

/** Search results with real music videos first (the normal search prefers plain audio uploads). */
export async function findVideos(t: Track, search: string): Promise<MatchCandidate[]> {
  const m = effectiveMeta(t);
  const list = await api.searchMatches({ search, title: m.title, artists: m.artists, durationMs: null }, get().settings.ytDlpPath, 14);
  const rank = (c: MatchCandidate) => {
    const s = c.title.toLowerCase();
    let n = c.score * 0.2;
    if (/official\s+(music\s+)?video|music video|\bm\/?v\b/.test(s)) n += 60;
    if (/lyric|audio|visuali[sz]er|karaoke|cover|reaction|live|teaser|behind the/.test(s)) n -= 40;
    if (/- topic$/i.test(c.channel ?? "")) n -= 80;
    return n;
  };
  return [...list].sort((a, b) => rank(b) - rank(a));
}
