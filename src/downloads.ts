// Download queue: match on YouTube -> download with yt-dlp -> write tags.
import { api, errText, type DownloadResult } from "./api";
import { effectiveMeta, fileStem } from "./meta";
import { get, patchTrack } from "./store";
import { saveLyricsFile } from "./lyrics";
import type { Library, TrackMatch } from "./types";
import { queueTempo } from "./analysis";

const MAX_ATTEMPTS = 3;

const queue: string[] = [];
const inFlight = new Set<string>();
let active = 0;

export function isBusy(id: string) {
  return inFlight.has(id) || queue.includes(id);
}

/** True when the song is in a playlist whose Download toggle is on. */
export function wanted(lib: Library, id: string): boolean {
  // Songs that came from another device only download when you click.
  if (lib.tracks[id]?.fromDevice) return false;
  return lib.playlists.some((p) => p.download && p.entries.some((e) => e.trackId === id));
}

export function queueSize() {
  return queue.length + inFlight.size;
}

/** Queue tracks for download. `force` re-downloads ones already on disk. */
export function enqueue(ids: string[], force = false) {
  const { library } = get();
  for (const id of ids) {
    const t = library.tracks[id];
    if (!t || isBusy(id) || t.source.origin === "local") continue;
    if (!force && t.status === "downloaded") continue;
    queue.push(id);
    patchTrack(id, { status: "queued", error: undefined, fromDevice: undefined });
  }
  pump();
}

export function pump() {
  const { settings, dlTools } = get();
  if (!settings.musicDir) return;
  // Without yt-dlp nothing can download: songs wait in the queue until it's installed.
  if (dlTools && !dlTools.ytDlp) return;
  while (active < Math.max(1, settings.concurrency) && queue.length) {
    const id = queue.shift()!;
    active++;
    inFlight.add(id);
    run(id).finally(() => {
      active--;
      inFlight.delete(id);
      pump();
    });
  }
}

/** Stop everything that hasn't started yet (running downloads finish). */
export function cancelQueued() {
  for (const id of queue.splice(0)) patchTrack(id, { status: "pending" });
}

/** Drop specific songs from the queue. */
export function dequeue(ids: string[]) {
  const drop = new Set(ids);
  for (let i = queue.length - 1; i >= 0; i--) {
    if (drop.has(queue[i])) {
      patchTrack(queue[i], { status: "pending" });
      queue.splice(i, 1);
    }
  }
}

/** A new download is a new file: its tempo is measured again unless the user typed one. */
function keepManualBpm(id: string) {
  const t = get().library.tracks[id];
  return t?.bpmManual ? { bpm: t.bpm, beatOffset: t.beatOffset } : {};
}

export async function writeTagsFor(id: string) {
  const t = get().library.tracks[id];
  if (!t?.filePath) return;
  const m = effectiveMeta(t);
  await api.writeTags(t.filePath, {
    title: m.title,
    artists: m.artists,
    album: m.album || null,
    albumArtist: m.albumArtist || null,
    trackNumber: m.trackNumber,
    year: m.year || null,
    coverUrl: m.coverUrl || null,
    bpm: t.bpm ? Math.round(t.bpm) : null,
  });
}

async function run(id: string) {
  const { settings } = get();
  const t = get().library.tracks[id];
  if (!t) return;
  const meta = effectiveMeta(t);
  try {
    // A manual pick is used as-is. Otherwise try the best few results in order:
    // some videos show up in search but can't be downloaded (region lock, age gate,
    // Premium-only, bot check).
    let candidates: TrackMatch[];
    if (t.match?.manual) {
      candidates = [t.match];
    } else {
      patchTrack(id, { status: "searching" });
      const results = await api.searchMatches(
        {
          search: `${meta.artists.join(", ")} - ${meta.title}`,
          title: meta.title,
          artists: meta.artists,
          durationMs: t.source.durationMs || null,
        },
        settings.ytDlpPath,
      );
      if (!results.length) throw new Error("No YouTube results for this song.");
      candidates = results
        .slice(0, MAX_ATTEMPTS)
        .map((r) => ({ videoId: r.videoId, title: r.title, channel: r.channel, manual: false }));
    }

    let res: DownloadResult | null = null;
    const errors: string[] = [];
    for (const match of candidates) {
      if (!get().library.tracks[id]) return; // removed meanwhile
      patchTrack(id, { status: "downloading", match });
      try {
        res = await api.downloadTrack({
          videoId: match.videoId,
          outDir: settings.musicDir,
          fileStem: fileStem(t),
          format: settings.format,
          quality: settings.quality,
          ytDlp: settings.ytDlpPath,
          ffmpeg: settings.ffmpegPath,
        });
        break;
      } catch (e) {
        errors.push(`${match.title}: ${errText(e)}`);
      }
    }
    if (!res) {
      throw new Error(
        candidates.length > 1
          ? `Tried ${candidates.length} matches, none downloaded. ${errors.join(" | ")}`
          : errors[0],
      );
    }
    const current = get().library.tracks[id];
    if (!current) {
      await api.deleteTrackFile(res.path, settings.musicDir).catch(() => {});
      return;
    }
    if (current.filePath && current.filePath !== res.path) {
      await api.deleteTrackFile(current.filePath, settings.musicDir).catch(() => {});
    }
    patchTrack(id, {
      status: "tagging",
      filePath: res.path,
      fallback: {
        ...current.fallback,
        album: current.fallback.album ?? res.album,
        year: current.fallback.year ?? res.year,
        coverUrl: current.fallback.coverUrl ?? res.thumbnail,
      },
    });
    try {
      await writeTagsFor(id);
      patchTrack(id, { status: "downloaded", error: undefined, bpm: undefined, beatOffset: undefined, bpmNone: undefined, loudness: undefined, fileDurationMs: undefined, ...keepManualBpm(id) });
      queueTempo([id]);
      if (get().settings.saveLyrics) {
        const done = get().library.tracks[id];
        if (done) saveLyricsFile(done, true);
      }
    } catch (e) {
      // The audio is fine; only the tags failed. Keep it playable.
      patchTrack(id, { status: "downloaded", error: `Couldn't write tags: ${errText(e)}` });
      queueTempo([id]);
    }
  } catch (e) {
    patchTrack(id, { status: "error", error: errText(e) });
  }
}
