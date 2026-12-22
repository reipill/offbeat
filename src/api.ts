// Thin typed wrappers around the Rust commands.
import { invoke } from "@tauri-apps/api/core";
import type { MatchCandidate } from "./types";

export interface AppPaths {
  dataDir: string;
  binDir: string;
  suggestedMusicDir: string;
  os: string;
}
export interface AuthStatus {
  connected: boolean;
  clientId?: string;
  redirectUri: string;
}
export interface ToolInfo {
  path?: string;
  version?: string;
  managed: boolean;
}
export interface ToolsStatus {
  ytDlp: ToolInfo;
  ffmpeg: ToolInfo;
  deno: ToolInfo;
}
export interface ScrapeResult {
  kind: "playlist" | "album" | "track";
  id: string;
  canonicalUrl: string;
  nextData: string;
}
export interface ImportedTrack {
  path: string;
  title: string;
  artists: string[];
  album?: string;
  albumArtist?: string;
  trackNumber?: number;
  year?: string;
  durationMs: number;
  coverPath?: string;
}
export interface DownloadResult {
  path: string;
  videoTitle?: string;
  album?: string;
  year?: string;
  thumbnail?: string;
}

export interface ZipSongMeta {
  title: string;
  artists: string[];
  album?: string | null;
  albumArtist?: string | null;
  trackNumber?: number | null;
  year?: string | null;
  durationMs?: number | null;
}

const opt = (s: string) => (s.trim() ? s.trim() : null);

export const api = {
  appPaths: () => invoke<AppPaths>("app_paths"),
  loadJson: (name: string) => invoke<string | null>("load_json", { name }),
  saveJson: (name: string, content: string) => invoke<void>("save_json", { name, content }),
  deleteTrackFile: (path: string, musicDir: string) =>
    invoke<boolean>("delete_track_file", { path, musicDir }),
  filesExist: (paths: string[]) => invoke<boolean[]>("files_exist", { paths }),

  scrapeSpotifyLink: (url: string) => invoke<ScrapeResult>("scrape_spotify_link", { url }),
  authStart: (clientId: string) => invoke<AuthStatus>("spotify_auth_start", { clientId }),
  authStatus: () => invoke<AuthStatus>("spotify_auth_status"),
  logout: () => invoke<void>("spotify_logout"),
  spotifyGet: <T = any>(url: string) => invoke<T>("spotify_api_get", { url }),

  searchMatches: (
    query: { search: string; title: string; artists: string[]; durationMs: number | null },
    ytDlp: string,
    limit?: number,
  ) => invoke<MatchCandidate[]>("search_matches", { query, ytDlp: opt(ytDlp), limit: limit ?? null }),
  downloadTrack: (req: {
    videoId: string;
    outDir: string;
    fileStem: string;
    format: string;
    quality: string;
    ytDlp: string;
    ffmpeg: string;
  }) =>
    invoke<DownloadResult>("download_track", {
      req: { ...req, ytDlp: opt(req.ytDlp), ffmpeg: opt(req.ffmpeg) },
    }),
  writeTags: (
    path: string,
    tags: {
      title: string;
      artists: string[];
      album: string | null;
      albumArtist: string | null;
      trackNumber: number | null;
      year: string | null;
      coverUrl: string | null;
      lyrics?: string | null;
      bpm?: number | null;
      genre?: string | null;
      style?: string | null;
    },
  ) => invoke<void>("write_tags", { path, tags: { lyrics: null, ...tags } }),
  importAudio: (paths: string[], musicDir: string) =>
    invoke<{ tracks: ImportedTrack[]; failed: string[] }>("import_audio", { paths, musicDir }),
  httpGet: (url: string) => invoke<{ status: number; body: string }>("http_get", { url }),
  cacheRead: (kind: string, key: string) => invoke<string | null>("cache_read", { kind, key }),
  cacheReadAll: (kind: string) => invoke<[string, string][]>("cache_read_all", { kind }),
  cacheWrite: (kind: string, key: string, content: string) => invoke<void>("cache_write", { kind, key, content }),
  cacheClear: (kind: string) => invoke<void>("cache_clear", { kind }),
  writeSidecar: (audioPath: string, extension: string, content: string, musicDir: string) =>
    invoke<string>("write_sidecar", { audioPath, extension, content, musicDir }),

  toolsStatus: (ytDlp: string, ffmpeg: string) =>
    invoke<ToolsStatus>("tools_status", { ytDlp: opt(ytDlp), ffmpeg: opt(ffmpeg) }),
  installYtDlp: () => invoke<string>("install_ytdlp"),
  updateYtDlp: (ytDlp: string) => invoke<string>("update_ytdlp", { ytDlp: opt(ytDlp) }),
  installTool: (tool: string) => invoke<string>("install_tool", { tool }),
  discordPresence: (
    clientId: string,
    presence: {
      details: string;
      state: string;
      largeImage: string | null;
      largeText: string | null;
      smallImage: string | null;
      smallText: string | null;
      start: number | null;
      end: number | null;
    } | null,
  ) => invoke<boolean>("discord_presence", { clientId, presence }),
  discordDisconnect: () => invoke<void>("discord_disconnect"),
  autoUpdateYtDlp: () => invoke<string | null>("auto_update_ytdlp"),

  cacheStats: () => invoke<{ kind: string; files: number; bytes: number }[]>("cache_stats"),
  cachePrune: (kind: string, days: number) => invoke<number>("cache_prune", { kind, days }),
  clearDataFile: (name: string) => invoke<void>("clear_data_file", { name }),
  dataFileSizes: () => invoke<[string, number][]>("data_file_sizes"),
  audioBitrates: (paths: string[]) => invoke<(number | null)[]>("audio_bitrates", { paths }),
  exportPlaylistZip: (req: {
    name: string;
    description: string;
    cover: string | null;
    songs: { path: string; meta: ZipSongMeta; sourceKbps: number | null }[];
    format: "original" | "mp3" | "m4a" | "opus";
    kbps: number | null;
    ffmpeg: string | null;
  }) => invoke<string>("export_playlist_zip", { req }),
  importPlaylistZip: (zipPath: string, musicDir: string) =>
    invoke<{ name: string; description: string; coverPath: string | null; songs: (ZipSongMeta & { path: string })[] }>("import_playlist_zip", { zipPath, musicDir }),
  imagePalette: (src: string) => invoke<string[]>("image_palette", { src }),
  imageColor: (src: string) => invoke<string>("image_color", { src }),
  /** Where songs are served for the player (Linux only, null elsewhere). */
  mediaBase: () => invoke<string | null>("media_base"),
  readAudioBytes: (path: string) => invoke<ArrayBuffer>("read_audio_bytes", { path }),
  /** Tempo, first beat, loudness and length, measured natively (fails for Opus). */
  analyzeAudio: (path: string) =>
    invoke<{ bpm: number | null; offset: number; loudness: number | null; durationMs: number }>("analyze_audio", { path }),
  writeBpm: (path: string, bpm: number) => invoke<void>("write_bpm", { path, bpm }),
  saveCover: (path: string) => invoke<string>("save_cover", { path }),
  listImages: (dir: string) => invoke<string[]>("list_images", { dir }),
  streamUrl: (videoId: string, ytDlp: string) => invoke<string>("stream_url", { videoId, ytDlp: opt(ytDlp) }),
  streamFetch: (videoId: string, ytDlp: string) => invoke<string>("stream_fetch", { videoId, ytDlp: opt(ytDlp) }),
  ytList: (url: string, ytDlp: string, limit?: number) =>
    invoke<MatchCandidate[]>("yt_list", { url, limit: limit ?? null, ytDlp: opt(ytDlp) }),
};

export function errText(e: unknown): string {
  if (e instanceof Error) return e.message;
  return typeof e === "string" ? e : JSON.stringify(e);
}
