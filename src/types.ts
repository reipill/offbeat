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
  /** Genre written into the file (foobar2000 and other players sort by it). Empty: the artist's genre. */
  genre?: string;
  /** Style (a narrower genre; foobar2000 has a "Style" view). Empty: the artist's style. */
  style?: string;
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
  /** The user's rating, 1 to 5 stars (unset = not rated). */
  rating?: number;
  /** Tempo, found automatically after download or import (also written to the file's tags). */
  bpm?: number;
  /** Time of the first beat in seconds (for beat-matched transitions and the record player). */
  beatOffset?: number;
  /** The user typed the BPM; re-checking tempos leaves it alone. */
  bpmManual?: boolean;
  /** Tempo analysis ran but found no steady beat. */
  bpmNone?: boolean;
  /** Length of the actual audio file (may differ from the song info). */
  fileDurationMs?: number;
  /** Seconds to shift timed lyrics (positive = later), set per song. */
  lyricsOffset?: number;
  /** Measured loudness in dB (for Normalize volume). */
  loudness?: number;
  /** Came from another of your devices: never downloaded automatically, only on click. */
  fromDevice?: boolean;
  /** Which version of the audio file is current (shared between your devices): "<device>:<time>",
   *  set by the device that replaced the file. */
  fileVer?: string;
  /** The version of the file this device has (not synced). */
  fileVerHere?: string;
  /** A newer version this device was asked about and said "not now" to (not synced). */
  fileVerSkipped?: string;
  /** This device asked another for the new file: "<asker>><source>@<version>" (synced). */
  fileReq?: string;
}

export interface PlaylistEntry {
  trackId: string;
  /** Sync leaves ignored entries completely alone. */
  ignored: boolean;
  /** Added by hand; sync keeps it even though it isn't on Spotify. */
  manual: boolean;
  addedAt: string;
  /** Position key shared between devices (sorts as text). */
  pos?: string;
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
  /** Hero banner image shown behind the header instead of the background color. */
  banner?: string;
  /** How the user framed the cover and banner images (pan and zoom). */
  coverCrop?: Crop;
  bannerCrop?: Crop;
  /** A folder of pictures shown in the photo album view while this playlist plays. */
  photoAlbum?: string;
  /** Kept off device sync on this device. */
  noDeviceSync?: boolean;
}

/** Framing for an image: the focus point (0-100 %, both axes) and zoom (1 = fill). */
export interface Crop {
  x: number;
  y: number;
  zoom: number;
  /** Mirrored left to right. */
  flipX?: boolean;
  /** Flipped upside down. */
  flipY?: boolean;
}

export interface Folder {
  id: string;
  name: string;
  collapsed?: boolean;
  order: number;
  /** The folder this one is inside (none = top level). */
  parentId?: string;
}

/** An album the user saved to Your Library. */
export interface SavedAlbum {
  key: string;
  name: string;
  artist: string;
  cover?: string;
  savedAt: string;
}

export interface Library {
  version: 1;
  tracks: Record<string, Track>;
  playlists: Playlist[];
  folders?: Folder[];
  savedAlbums?: SavedAlbum[];
  /** Other ids of a song this library keeps under one id (see dupes.ts). */
  aliases?: Record<string, string>;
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
  /** Blend the end of one song into the next. */
  crossfade: boolean;
  /** Crossfade length in seconds. */
  crossfadeSec: number;
  /**
   * "dj": songs change like a DJ set: beat-matched blends when tempos fit, otherwise a quick
   * tape slowdown/speedup; skips get a scratch. "smooth": a plain volume crossfade.
   */
  crossfadeStyle: "dj" | "smooth";
  /** No crossfade while playing an album (albums often flow into the next track on purpose). */
  crossfadeSkipAlbums: boolean;
  eqEnabled: boolean;
  /** Preset id, or "custom" once the user moves a band. */
  eqPreset: string;
  /** Gain in dB for each band in EQ_FREQS. */
  eqBands: number[];
  /** Overall gain in dB applied before the bands. */
  eqPreamp: number;
  /** Play every song at about the same loudness. */
  normalize: boolean;
  /** Try to keep AI-made songs out of Discover Weekly. */
  filterAiDiscover: boolean;
  /** Download new versions in the background and install them when the music is paused. */
  autoUpdate: boolean;
  /** Photo album view: random order. */
  photoShuffle: boolean;
  /** Photo album view: turn the page every this many beats. */
  photoFlipBeats: number;
  /** The first-launch walkthrough was finished or skipped. */
  tutorialDone: boolean;
  /** Take the app's colors from the playing song's cover (own colors when nothing plays). */
  coverTheme: boolean;
  /** Leather binding texture on the background. */
  leatherTexture: boolean;
  /** Library and folder grids: show every playlist inside (at any depth) instead of the folders. */
  flattenFolders: boolean;
  /** Display size (zoom), 0.5 to 2. Ctrl +, Ctrl - and Ctrl 0 change it too. */
  uiScale: number;
  /** Sending to foobar2000 mobile on an iPhone. */
  iphone?: IphoneSettings;
}

export interface IphoneSettings {
  /** What foobar2000's FTP server page shows, like "192.168.1.20:2121". */
  address: string;
  /** Blank = foobar2000's default ("anonymous", no password). */
  user: string;
  password: string;
  /** Playlists left off the phone (everything else goes). */
  exclude: string[];
  lastSync?: string;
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
  | { kind: "recent" }
  | { kind: "artist"; name: string }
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
  /** The song's own genre, if it has one (else the artist's is used). */
  genre?: string;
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
  /** The last songs played, newest first (each song once). */
  played?: { id: string; at: string }[];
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
  /** The look the recap was made with (see components/recap/). Stays the same after app updates. */
  design?: string;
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
