export type Source =
  | { kind: "local" }
  | { kind: "link"; url: string; entity: "playlist" | "album" }
  | { kind: "api"; playlistId: string; url?: string }
  /** The built-in Liked Songs collection (local, never synced). */
  | { kind: "liked" };

/** Metadata as it came from Spotify (or YouTube for songs added that way). */
export interface SourceTrack {
  /** Spotify track id, "yt:<videoId>" for YouTube songs, "local:<uuid>" for imported files. */
  id: string;
  /** "catalog": from the album tracklist lookup (iTunes), downloaded by searching YouTube. */
  origin: "spotify" | "youtube" | "local" | "catalog";
  title: string;
  artists: string[];
  album?: string;
  albumArtist?: string;
  durationMs: number;
  coverUrl?: string;
  trackNumber?: number;
  year?: string;
  explicit?: boolean;
  isrc?: string;
}

/** The editable metadata fields. */
export interface Meta {
  title: string;
  artists: string[];
  album: string;
  albumArtist: string;
  trackNumber: number | null;
  year: string;
  coverUrl: string;
}

export type TrackStatus =
  | "pending"
  | "queued"
  | "searching"
  | "downloading"
  | "tagging"
  | "downloaded"
  | "error";

export interface TrackMatch {
  videoId: string;
  title: string;
  channel?: string;
  /** True when the user picked it; automatic re-matching won't replace it. */
  manual: boolean;
}

export interface Track {
  id: string;
  source: SourceTrack;
  /** Filled from the YouTube match when Spotify didn't provide it (album, year, art). */
  fallback: Partial<Meta>;
  /** User edits. Syncs never touch these. */
  overrides: Partial<Meta>;
  status: TrackStatus;
  filePath?: string;
  match?: TrackMatch;
  error?: string;
  addedAt: string;
}

export interface PlaylistEntry {
  trackId: string;
  /** Sync leaves ignored entries completely alone. */
  ignored: boolean;
  /** Added by hand; sync keeps it even though it isn't on Spotify. */
  manual: boolean;
  addedAt: string;
}

export interface Playlist {
  id: string;
  name: string;
  description: string;
  coverUrl?: string;
  owner?: string;
  source: Source;
  entries: PlaylistEntry[];
  lastSynced?: string;
  lastSyncWarning?: string;
  createdAt: string;
  /** Like Spotify's download toggle: keep this playlist's songs downloaded. */
  download?: boolean;
  folderId?: string;
  /** Sidebar position (within its folder, or among top-level items). */
  order?: number;
  /** Header color the user picked. When set, cover changes don't change it. */
  color?: string;
  /** Color taken from the cover, remembered per cover URL. */
  autoColor?: { cover: string; color: string };
  /** Fields the user edited on a synced playlist; sync leaves them alone. */
  custom?: { name?: boolean; description?: boolean; cover?: boolean };
}

export interface Folder {
  id: string;
  name: string;
  collapsed?: boolean;
  order: number;
  /** The folder this one is inside (none = top level). */
  parentId?: string;
}

export interface Library {
  version: 1;
  tracks: Record<string, Track>;
  playlists: Playlist[];
  folders?: Folder[];
}

export type AudioFormat = "m4a" | "mp3" | "opus";
/** "best" keeps YouTube's best stream; a number is a target bitrate in kbps. */
export type AudioQuality = "best" | "256" | "192" | "160" | "128" | "96";

export interface Settings {
  musicDir: string;
  format: AudioFormat;
  quality: AudioQuality;
  /** Save lyrics as .lrc next to each downloaded song (and embed them). */
  saveLyrics: boolean;
  lyricsSources: LyricsSource[];
  artistInfo: boolean;
  rightPanel: "none" | "nowPlaying" | "queue";
  concurrency: number;
  ytDlpPath: string;
  ffmpegPath: string;
  spotifyClientId: string;
  volume: number;
  theme: Theme;
  /** Per-song caches (tempo data) not used for this many days are deleted. */
  cacheDays: number;
  /** Show what's playing on Discord (Rich Presence). */
  discordEnabled: boolean;
  /** Discord Application ID; empty uses the one built into the app, if any. */
  discordAppId: string;
}

export interface Theme {
  /** Base color: app background; panels are shaded from it. */
  primary: string;
  /** Main highlight: play buttons, active items, sliders, primary buttons. */
  secondary: string;
  /** Small touches: labels, focus rings, the now-playing marker. */
  accent: string;
}

export interface LyricsSource {
  id: string;
  name: string;
  enabled: boolean;
  /** URL with {artist} {title} {album} {durationSec} placeholders. */
  url: string;
  /** lrclib: LRCLIB-style JSON (object or array). text: the body is the lyrics (plain or LRC). json: read `field`. */
  format: "lrclib" | "text" | "json";
  field?: string;
  builtIn?: boolean;
}

export interface LyricsLine {
  time: number;
  text: string;
}

export interface Lyrics {
  synced: LyricsLine[] | null;
  plain: string | null;
  instrumental?: boolean;
  source: string;
}

export interface MatchCandidate {
  videoId: string;
  title: string;
  channel?: string;
  durationSec?: number;
  thumbnail?: string;
  score: number;
}

export interface FetchedPlaylist {
  name: string;
  description: string;
  coverUrl?: string;
  owner?: string;
  tracks: SourceTrack[];
  /** False when the source may have returned only part of the list. */
  complete: boolean;
  warning?: string;
}

export type View =
  | { kind: "home" }
  | { kind: "all" }
  | { kind: "playlist"; id: string }
  | { kind: "album"; key: string }
  | { kind: "library" }
  | { kind: "folder"; id: string }
  | { kind: "discover" }
  | { kind: "mix"; index: number }
  | { kind: "lyrics" }
  | { kind: "settings" };

// ------------------------------------------------------------------ listening stats

export interface TrackSnapshot {
  title: string;
  artists: string[];
  album: string;
  albumArtist: string;
  cover?: string;
}

export interface YearStats {
  /** Milliseconds listened per track id. */
  tracks: Record<string, number>;
  /** Milliseconds per month (0 = January). */
  months: number[];
  /** Milliseconds per day, "YYYY-MM-DD". */
  days: Record<string, number>;
  /** Hour of day (0-23) listening, for the "listening personality". */
  hours: number[];
  /** Track details at the time they were played, so recaps survive deleted songs. */
  meta: Record<string, TrackSnapshot>;
}

/** Something the user played from: a playlist, album, mix, Discover Weekly or one song. */
export interface RecentItem {
  kind: "playlist" | "album" | "mix" | "discover" | "track" | "all";
  id: string;
  at: string;
  count: number;
  /** Total plays ever started from it. */
  total?: number;
}

export interface Stats {
  version: 1;
  years: Record<string, YearStats>;
  recent: RecentItem[];
}

export interface RecapEntry {
  name: string;
  sub?: string;
  cover?: string;
  ms: number;
  trackId?: string;
}

export interface Recap {
  id: string;
  year: number;
  createdAt: string;
  /** Made with the developer setting; can be deleted freely. */
  dev?: boolean;
  totalMs: number;
  songCount: number;
  artistCount: number;
  daysListened: number;
  topTracks: RecapEntry[];
  topArtists: RecapEntry[];
  topAlbums: RecapEntry[];
  topGenres: { name: string; share: number }[];
  months: number[];
  topDay?: { date: string; ms: number };
  peakHour: number;
}
