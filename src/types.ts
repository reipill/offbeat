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
  /** Its music video (a file in the music folder). Goes along when the song is sent to another device. */
  video?: string;
  /** Seconds the video runs ahead of the song (for videos with an intro). */
  videoOffset?: number;
  /** The video's own sound (a file beside it) and length. */
  videoAudio?: string;
  videoMs?: number;
  /** The parts of the video that play, one after another, in seconds. Unset: from its start. */
  videoClips?: { from: number; to: number }[];
  /** Keep the video but don't show it. */
  videoOff?: boolean;
  /** Whose sound plays with the video. Unset: the song's, unless the video is a shorter edit. */
  videoSound?: "song" | "video";
  /** The setup of each video this song has had on any device, by its length (see videoEdits.ts). Synced. */
  videoEdits?: Record<string, VideoEdit>;
  /** Length of the actual audio file (may differ from the song info). */
  fileDurationMs?: number;
  /** Seconds to shift timed lyrics (positive = later), set per song. */
  lyricsOffset?: number;
  /** Lyrics the user picked for this song: their id on LRCLIB. Unset: found automatically. */
  lyricsPick?: number;
  /** The pressing its record is drawn as, when the user picked an earlier one: 0 for plain black, or a
   *  tier (see pressing.ts). Unset: the newest, which keeps changing. Synced. */
  vinyl?: number;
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

/** How a music video was set up, and when. */
export interface VideoEdit {
  offset?: number;
  clips?: { from: number; to: number }[];
  off?: boolean;
  sound?: "song" | "video";
  at: number;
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
  /** How worn each playlist and album is (see wear.ts). Synced between devices. */
  wear?: Record<string, WearRecord>;
  /** This device's plays from before wear was counted have been added to `wear` (once). */
  oldPlays?: boolean;
  /** Mixtapes made on this device (see mixtapes.ts). */
  mixtapes?: Mixtape[];
}

/** The parts of a cover that wear: grime, and the top, right, bottom and left edges. */
export type WearPart = "g" | "t" | "r" | "b" | "l";

export interface WearRecord {
  /** Songs played from it, counted separately by each device (so adding them up never counts twice). */
  n: Record<string, number>;
  /** The total when each part was last repaired. Wear is what was played since. */
  rep: Partial<Record<WearPart, number>>;
  /** Plays that don't wear the cover (from before wear was counted, or with it off), counted like `n`. */
  o?: Record<string, number>;
  /** When it was last played or brushed clean of cobwebs (see dust.ts). */
  d?: number;
  /** Cobwebs from before it was last played (0..1, and when): they stay until brushed off. Not synced. */
  w?: { v: number; at: number };
}

/** A sticker on a surface. Position is its middle, 0..1 across the surface. */
export interface StickerPlacement {
  id: string;
  /** A built-in sticker's name, or "local:<path>" for an imported picture. */
  art: string;
  surface: StickerSurface;
  x: number;
  y: number;
  /** Width in pixels (on a mixtape: in cassette units, 1000 across). */
  size: number;
  rot: number;
}
export type StickerSurface = "page" | "disc" | "bar" | "mini" | "tape";

/** One pen stroke on a mixtape's label: x, y, x, y… (0..1 across the writing area). */
export interface TapeStroke {
  c: string;
  w: number;
  p: number[];
}

export interface Mixtape {
  id: string;
  name: string;
  /** Minutes that fit on each side. */
  side: number;
  tracks: string[];
  shell: string;
  strokes: TapeStroke[];
  /** Typed on the label instead of (or along with) handwriting. */
  typed?: string;
  stickers: StickerPlacement[];
  createdAt: string;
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
  /**
   * Photo album videos. "beat": turn on the beat like photos, and pick up where they left off
   * next time round. "full": play to the end, turning on the last beat before it finishes.
   */
  photoVideoMode: "beat" | "full";
  /** The first-launch walkthrough was finished or skipped. */
  tutorialDone: boolean;
  /** The first-visit guide on the profile page was seen. */
  profileTourDone: boolean;
  /** Take the app's colors from the playing song's cover (own colors when nothing plays). */
  coverTheme: boolean;
  /** Leather binding texture on the background. */
  leatherTexture: boolean;
  /** Library and folder grids: show every playlist inside (at any depth) instead of the folders. */
  flattenFolders: boolean;
  /** Display size (zoom), 0.5 to 2. Ctrl +, Ctrl - and Ctrl 0 change it too. */
  uiScale: number;
  /** Installed plugins that are switched off (see plugins.ts). */
  pluginsOff?: string[];
  /** The question which features to get back as plugins was shown. */
  pluginsOffered?: boolean;
  /** The question about the Japanese dictionary was shown. */
  dictionaryOffered?: boolean;
  /** Playlists and albums nobody plays gather cobwebs (part of the Cover Wear plugin). */
  dust: boolean;
  /** Fetch lyrics of downloaded songs in the background, so songs can be found by a line from them. */
  lyricsSearch: boolean;
  /** Songs told "not now", and until when (see snooze.ts). */
  snoozed: Record<string, number>;
  /** Stickers on the record player, the player bar and the mini player. */
  stickers: StickerPlacement[];
  /** Pictures imported as stickers ("local:<path>"). */
  stickerImports: string[];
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
  | { kind: "mood"; ask?: boolean }
  | { kind: "mixtapes" }
  /** A page a custom plugin added. */
  | { kind: "plugin"; id: string; page: string }
  /** A row of the Home page, all of it. */
  | { kind: "shelf"; id: "made" | "enjoyed" | "jump" }
  | { kind: "mixtape"; id: string }
  | { kind: "profile" }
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
