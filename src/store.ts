import { useShallow } from "zustand/react/shallow";
import { create } from "zustand";
import { api, type AppPaths } from "./api";
import { emptyProfile, type Profile } from "./profileTypes";
import type { WearPart, Crop, Library, Recap, Settings, Stats, Track, View, YearStats } from "./types";
import type { SyncStatus, Transfer } from "./devsync";
import type { MoodMix } from "./mood";

export interface PromptButton {
  label: string;
  value: string;
  variant?: "primary" | "danger" | "plain";
}
export interface Prompt {
  title: string;
  body: string;
  details?: string[];
  buttons: PromptButton[];
  resolve: (value: string) => void;
}
export interface MenuItem {
  label: string;
  icon?: string;
  onClick?: () => void;
  disabled?: boolean;
  hint?: string;
  danger?: boolean;
  submenu?: MenuItem[];
  separator?: boolean;
}
export interface Toast {
  id: number;
  text: string;
  kind: "info" | "error";
}
export type Dialog =
  | null
  | { kind: "syncPlaylist"; playlistId?: string }
  | { kind: "addSong"; playlistId?: string }
  | { kind: "edit"; trackId: string }
  | { kind: "match"; trackId: string }
  | { kind: "lyrics"; trackId: string }
  | { kind: "plugins" }
  | { kind: "pressing"; song?: string; target?: string; name: string }
  | { kind: "video"; trackId: string }
  | { kind: "videoClips"; trackId: string }
  | { kind: "editPlaylist"; playlistId: string }
  | { kind: "exportPlaylist"; playlistId: string }
  | { kind: "exportAlbum"; albumKey: string }
  | { kind: "recapReady"; year: number }
  | { kind: "pairDevice" }
  | { kind: "multiEdit"; trackIds: string[] };

export interface PlayerState {
  queue: string[];
  index: number;
  contextId: string | null;
  playing: boolean;
  position: number;
  duration: number;
  shuffle: boolean;
  /** With shuffle on: smarter shuffle (see smartShuffle.ts). */
  smart: boolean;
  repeat: "off" | "all" | "one";
}

export interface RepairJob {
  target: string;
  name: string;
  cover?: string;
  crop?: Crop;
  seed: string;
  liked?: boolean;
}

export interface AppState {
  ready: boolean;
  paths: AppPaths | null;
  library: Library;
  settings: Settings;
  auth: { connected: boolean; clientId?: string; displayName?: string; redirectUri: string };
  view: View;
  history: View[];
  syncing: Record<string, boolean>;
  dialog: Dialog;
  prompt: Prompt | null;
  menu: { x: number; y: number; items: MenuItem[] } | null;
  toasts: Toast[];
  player: PlayerState;
  /** Songs that can be played without being in the library (streamed from YouTube). Not saved. */
  streams: Record<string, Track>;
  /** The record player page (full-window). */
  recordOpen: boolean;
  /** Stickers are being placed on the player. */
  stickerMode: boolean;
  /** The sleep timer: stop at this time, or when the song ends. */
  sleep: { at: number | null; endOfTrack: boolean } | null;
  /** The music video fills the screen. */
  videoOpen: boolean;
  /** Music videos being downloaded or converted, by song. */
  videoJobs: Record<string, "downloading" | "converting">;
  /** The mini player window is open. */
  miniOpen: boolean;
  /** The cover being repaired. */
  repair: RepairJob | null;
  /** Wear set by hand while testing (dev builds). Not saved. */
  devWear: Record<string, Partial<Record<WearPart, number>>>;
  /** Cobwebs set by hand while testing (dev builds). Not saved. */
  devDust: Record<string, number>;
  /** Plays set by hand while testing (dev builds): "s|<song>", a wear target, or "s|*" and "l|*" for all. Not saved. */
  devPress: Record<string, number>;
  /** The user's profile page. */
  profile: Profile;
  /** The mix made from "How are you feeling?". Not saved. */
  mood: MoodMix | null;
  stats: Stats;
  recaps: Recap[];
  /** Recap being shown as stories. */
  recapOpen: Recap | null;
  /** Tools still to download on first launch (null until checked). */
  toolsMissing: string[] | null;
  /** yt-dlp and Deno (needed to download and stream songs) are installed. Null until checked. */
  dlTools: { ytDlp: boolean; deno: boolean } | null;
  /** The one-click download of yt-dlp + Deno in progress. */
  toolInstall: { tool: string; received: number; total: number | null; stage: string; error?: string } | null;
  /** A song to scroll to and highlight on the page being opened. */
  focus: { id: string; at: number } | null;
  /** The photo album view is open for this playlist. */
  photoAlbumOpen: string | null;
  /** The first-launch walkthrough is showing. */
  tutorialOpen: boolean;
  /** A newer release is available (progress: null until installing, then 0..1). */
  /** Device sync status (null until loaded). */
  sync: SyncStatus | null;
  /** Other devices' listening per year (for recaps and stats). */
  remoteStats: Record<string, YearStats>;
  /** Song transfers between devices in progress. */
  transfers: Record<string, Transfer>;
  /** "Update metadata" running in the background (shown with the transfers). */
  metaJob: MetaJob | null;
  /** Another device asked to pair with this one. */
  pairRequest: { request: number; name: string } | null;
  update: {
    version: string;
    notes: string;
    progress: number | null;
    dismissed: boolean;
    /** Being handled by auto-update (downloading quietly). */
    auto?: boolean;
    /** Downloaded and waiting for a quiet moment to install. */
    ready?: boolean;
  } | null;
}

export const defaultSettings: Settings = {
  musicDir: "",
  format: "m4a",
  quality: "best",
  saveLyrics: false,
  lyricsSources: [
    {
      id: "lrclib",
      name: "LRCLIB",
      enabled: true,
      builtIn: true,
      format: "lrclib",
      url: "https://lrclib.net/api/get?artist_name={artist}&track_name={title}&album_name={album}&duration={durationSec}",
    },
    {
      id: "lrclib-search",
      name: "LRCLIB search",
      enabled: true,
      builtIn: true,
      format: "lrclib",
      url: "https://lrclib.net/api/search?artist_name={artist}&track_name={title}",
    },
    {
      id: "lyrics-ovh",
      name: "lyrics.ovh (plain text)",
      enabled: false,
      builtIn: true,
      format: "json",
      field: "lyrics",
      url: "https://api.lyrics.ovh/v1/{artist}/{title}",
    },
  ],
  artistInfo: true,
  rightPanel: "nowPlaying",
  concurrency: 2,
  ytDlpPath: "",
  ffmpegPath: "",
  spotifyClientId: "",
  volume: 0.8,
  theme: { primary: "#1a0f0a", secondary: "#e8302a", accent: "#ffffff" },
  cacheDays: 60,
  discordEnabled: true,
  crossfade: true,
  crossfadeStyle: "dj",
  crossfadeSec: 6,
  crossfadeSkipAlbums: true,
  eqEnabled: false,
  eqPreset: "flat",
  eqBands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  eqPreamp: 0,
  normalize: true,
  filterAiDiscover: true,
  autoUpdate: true,
  photoShuffle: false,
  photoFlipBeats: 8,
  photoVideoMode: "beat",
  tutorialDone: false,
  profileTourDone: false,
  coverTheme: false,
  leatherTexture: true,
  dust: true,
  lyricsSearch: true,
  snoozed: {},
  stickers: [],
  stickerImports: [],
  flattenFolders: false,
  uiScale: 1,
};

export const useStore = create<AppState>(() => ({
  ready: false,
  paths: null,
  library: { version: 1, tracks: {}, playlists: [] },
  settings: defaultSettings,
  auth: { connected: false, redirectUri: "http://127.0.0.1:43821/callback" },
  view: { kind: "home" },
  history: [],
  syncing: {},
  dialog: null,
  prompt: null,
  menu: null,
  toasts: [],
  player: { queue: [], index: -1, contextId: null, playing: false, position: 0, duration: 0, shuffle: false, smart: false, repeat: "off" },
  streams: {},
  recordOpen: false,
  stickerMode: false,
  sleep: null,
  videoOpen: false,
  videoJobs: {},
  miniOpen: false,
  repair: null,
  devWear: {},
  devDust: {},
  devPress: {},
  profile: emptyProfile(),
  mood: null,
  stats: { version: 1, years: {}, recent: [] },
  recaps: [],
  recapOpen: null,
  toolsMissing: null,
  dlTools: null,
  toolInstall: null,
  focus: null,
  tutorialOpen: false,
  photoAlbumOpen: null,
  update: null,
  sync: null,
  remoteStats: {},
  transfers: {},
  metaJob: null,
  pairRequest: null,
}));

export interface MetaJob {
  /** lookup: genres and styles online; files: writing details; tempos: measuring again; done. */
  stage: "lookup" | "files" | "tempos" | "done";
  done: number;
  total: number;
  failed: number;
}

/** A song from the library, or a streamable one (Discover Weekly). */
export function getTrack(id: string | undefined): Track | undefined {
  if (!id) return undefined;
  const s = get();
  return s.library.tracks[id] ?? s.streams[id];
}

export function useTrack(id: string | undefined): Track | undefined {
  return useStore((s) => (id ? s.library.tracks[id] ?? s.streams[id] : undefined));
}

export function useCurrentTrack(): Track | undefined {
  return useStore((s) => {
    const id = s.player.queue[s.player.index];
    return id ? s.library.tracks[id] ?? s.streams[id] : undefined;
  });
}

/** The player without its position, which changes several times a second and would redraw everything that reads it. */
export function usePlayer(): Omit<PlayerState, "position"> {
  return useStore(
    useShallow((s) => {
      const { position: _, ...rest } = s.player;
      return rest;
    }),
  );
}

export const get = useStore.getState;
export const set = useStore.setState;

// ------------------------------------------------------------------ persistence

let saveTimer: number | undefined;
function scheduleLibrarySave() {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    api.saveJson("library", JSON.stringify(get().library)).catch((e) => toast(`Couldn't save library: ${e}`, "error"));
  }, 400);
}

export function mutateLibrary(fn: (lib: Library) => Library) {
  set((s) => ({ library: fn(s.library) }));
  scheduleLibrarySave();
}

export function patchTrack(id: string, patch: Partial<Track>) {
  if (!get().library.tracks[id]) return;
  mutateLibrary((lib) => ({ ...lib, tracks: { ...lib.tracks, [id]: { ...lib.tracks[id], ...patch } } }));
}

export function updateSettings(patch: Partial<Settings>) {
  set((s) => ({ settings: { ...s.settings, ...patch } }));
  api.saveJson("settings", JSON.stringify(get().settings)).catch((e) => toast(`Couldn't save settings: ${e}`, "error"));
}

/** For things that change many times a second (sliders, the wheel): shown at once, saved when it settles. */
let settingsTimer: number | undefined;
export function updateSettingsSoon(patch: Partial<Settings>) {
  set((s) => ({ settings: { ...s.settings, ...patch } }));
  window.clearTimeout(settingsTimer);
  settingsTimer = window.setTimeout(() => updateSettings({}), 350);
}

// ------------------------------------------------------------------ UI helpers

let toastId = 0;
export function toast(text: string, kind: "info" | "error" = "info") {
  const id = ++toastId;
  set((s) => ({ toasts: [...s.toasts, { id, text, kind }] }));
  window.setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === "error" ? 7000 : 3500);
}

export function ask(p: Omit<Prompt, "resolve">): Promise<string> {
  return new Promise((resolve) => {
    set({
      prompt: {
        ...p,
        resolve: (v) => {
          set({ prompt: null });
          resolve(v);
        },
      },
    });
  });
}

export function navigate(view: View) {
  set((s) => (JSON.stringify(s.view) === JSON.stringify(view) ? { recordOpen: false, photoAlbumOpen: null } : { view, recordOpen: false, photoAlbumOpen: null, history: [...s.history.slice(-30), s.view] }));
}

export function goBack() {
  set((s) => {
    const history = [...s.history];
    const prev = history.pop();
    return prev ? { view: prev, history } : {};
  });
}

export function openMenu(e: { clientX: number; clientY: number }, items: MenuItem[]) {
  set({ menu: { x: e.clientX, y: e.clientY, items } });
}
