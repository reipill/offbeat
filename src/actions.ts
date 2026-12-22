// App-level actions that tie together sources, sync, downloads and the UI.
import { prepareReadings } from "./romaji";
import { initZoom } from "./zoom";
import { api, errText } from "./api";
import { invoke } from "@tauri-apps/api/core";
import { cancelQueued, dequeue, enqueue, isBusy, pump, wanted, writeTagsFor } from "./downloads";
import { effectiveMeta, isSynced, plural, uid } from "./meta";
import { initPlayer, releaseTrack } from "./player";
import {
  fetchFromLink,
  fetchSource,
  fetchTrackFromLink,
  getMe,
  trackFromYoutube,
  type MyPlaylist,
} from "./sources";
import {
  ask,
  defaultSettings,
  get,
  mutateLibrary,
  navigate,
  patchTrack,
  set,
  toast,
  updateSettings,
} from "./store";
import { applySync, findOrphans, newTrack, planSync } from "./sync";
import type { Crop, FetchedPlaylist, Folder, Library, Meta, MatchCandidate, Playlist, Source, SourceTrack, Track } from "./types";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { fillGenres, loadGenres, type CatalogTrack } from "./albums";
import { fillMissingTempos, migrateTempoList, pruneSongCaches, queueTempo } from "./analysis";
import { checkRecapSeason, loadRecaps } from "./recap";
import { loadStats } from "./stats";
import { applyTheme } from "./theme";
import { loadFrozenMixes } from "./mixes";
import { initDiscord } from "./discord";
import { initUpdater } from "./updater";
import { devsync, flushProjection, initDevsync, mergeSameSongs } from "./devsync";
import { applyTexture, initCoverTheme } from "./coverTheme";

// ------------------------------------------------------------------ startup

import { initMini } from "./mini";
import { dropVideo, initMusicVideos } from "./musicVideo";
import { loadProfile } from "./profile";
import { addOldPlays, pruneWear } from "./wear";
import { fetchMissingLyrics } from "./lyricsSearch";
import { undoable } from "./undo";
import { initPlugins } from "./plugins";

let starting: Promise<void> | null = null;
/** Safe to call more than once (React StrictMode runs effects twice in dev). */
export function init(): Promise<void> {
  return (starting ??= doInit());
}

async function doInit() {
  const paths = await api.appPaths();
  const [settingsRaw, libraryRaw, auth] = await Promise.all([
    api.loadJson("settings"),
    api.loadJson("library"),
    api.authStatus(),
  ]);
  const saved = settingsRaw ? JSON.parse(settingsRaw) : {};
  delete saved.autoDownload; // replaced by per-playlist Download toggles
  delete saved.recordMode; // the record player always shows transcribed notes now
  delete saved.discordAppId; // Offbeat's own Discord app is always used now
  // The old default colors (black and orange) become the new default, Domo; custom colors are kept.
  const oldDefault = saved.theme && saved.theme.primary === "#000000" && saved.theme.secondary === "#ff7a1a" && saved.theme.accent === "#ffc857";
  if (oldDefault) delete saved.theme;
  const settings = { ...defaultSettings, ...saved, theme: { ...defaultSettings.theme, ...(saved.theme ?? {}) } };
  // Keep built-in lyrics sources current while preserving the user's on/off choices and custom ones.
  if (Array.isArray(saved.lyricsSources)) {
    const savedById = new Map<string, any>(saved.lyricsSources.map((s: any) => [s.id, s]));
    settings.lyricsSources = [
      ...saved.lyricsSources.filter((s: any) => !s.builtIn || defaultSettings.lyricsSources.some((d) => d.id === s.id)).map((s: any) => {
        const d = defaultSettings.lyricsSources.find((x) => x.id === s.id);
        return d ? { ...d, enabled: s.enabled } : s;
      }),
      ...defaultSettings.lyricsSources.filter((d) => !savedById.has(d.id)),
    ];
  }
  const library: Library = libraryRaw ? JSON.parse(libraryRaw) : { version: 1, tracks: {}, playlists: [] };
  // People who already used Offbeat before the walkthrough existed don't need it.
  if (saved.tutorialDone === undefined && Object.keys(library.tracks).length > 0) settings.tutorialDone = true;

  // Anything that was mid-download when the app closed goes back to pending,
  // and "downloaded" files that vanished from disk are marked missing.
  const downloaded = Object.values(library.tracks).filter((t) => t.filePath);
  const exists = await api.filesExist(downloaded.map((t) => t.filePath!));
  downloaded.forEach((t, i) => {
    if (!exists[i]) {
      t.filePath = undefined;
      t.status = "pending";
    }
  });
  for (const t of Object.values(library.tracks)) {
    if (["queued", "searching", "downloading", "tagging"].includes(t.status)) t.status = t.filePath ? "downloaded" : "pending";
    if (t.status === "downloaded" && !t.filePath) t.status = "pending";
  }

  ensureLiked(library);
  library.folders ??= [];
  applyTheme(settings.theme);
  applyTexture(settings.leatherTexture);
  await Promise.all([loadProfile(), loadStats(), loadRecaps(), loadGenres(), loadFrozenMixes()]);
  // FFmpeg is fetched at launch if it's missing. yt-dlp and Deno (for downloading) are a
  // one-click download in Settings.
  const tools = await api.toolsStatus(settings.ytDlpPath, settings.ffmpegPath).catch(() => null);
  const toolsMissing = tools && !tools.ffmpeg.path ? ["ffmpeg"] : [];
  const dlTools = tools ? { ytDlp: !!tools.ytDlp.path, deno: !!tools.deno.path } : null;
  set({ paths, settings, library, auth: { ...auth, displayName: undefined }, ready: true, toolsMissing, dlTools, tutorialOpen: !settings.tutorialDone });
  initDiscord();
  addOldPlays();
  initPlugins().catch((e) => console.warn("Plugins unavailable", e));
  window.setTimeout(() => void fetchMissingLyrics(), 20_000);
  initUpdater();
  initCoverTheme();
  initZoom();
  initMini().catch((e) => console.warn("Mini player unavailable", e));
  initMusicVideos().catch(() => {});
  window.setTimeout(pruneWear, 20_000);
  initDevsync().catch((e) => console.warn("Device sync unavailable", e));
  // Keep the app's own yt-dlp current (checks every few days, quietly).
  window.setTimeout(() => api.autoUpdateYtDlp().catch(() => null), 15_000);
  initPlayer();
  window.setTimeout(() => fillGenres().catch(() => {}), 4000);
  // Romaji/pinyin search: work out readings of Chinese and Japanese names in the background.
  window.setTimeout(() => {
    const lib = get().library;
    const names = new Set<string>();
    for (const t of Object.values(lib.tracks)) {
      const m = effectiveMeta(t);
      names.add(m.title).add(m.album);
      m.artists.forEach((a) => names.add(a));
    }
    lib.playlists.forEach((p) => names.add(p.name));
    prepareReadings(names);
  }, 6000);
  // Tempo data and streamed songs not played in a while are removed automatically.
  window.setTimeout(() => pruneSongCaches().catch(() => {}), 8000);
  // Tempos: move the old tempo list onto songs, then measure songs that don't have one yet.
  window.setTimeout(() => migrateTempoList().catch(() => {}).finally(fillMissingTempos), 12000);
  checkRecapSeason().catch(() => {});
  window.setInterval(() => checkRecapSeason().catch(() => {}), 30 * 60_000);
  if (auth.connected) refreshProfile();
  if (settings.musicDir) resumeDownloads();
}

/** Re-queue songs that should be downloaded (their playlist's Download toggle is on). */
export function resumeDownloads() {
  const lib = get().library;
  const pending = Object.values(lib.tracks)
    .filter((t) => (t.status === "pending" || t.status === "queued") && wanted(lib, t.id))
    .map((t) => t.id);
  enqueue(pending);
}

export function setMusicDir(dir: string) {
  updateSettings({ musicDir: dir });
  resumeDownloads();
  pump();
}

// ------------------------------------------------------------------ download tools

/** Re-checks whether yt-dlp and Deno are installed. */
export async function refreshDlTools() {
  const { settings } = get();
  const tools = await api.toolsStatus(settings.ytDlpPath, settings.ffmpegPath).catch(() => null);
  if (tools) set({ dlTools: { ytDlp: !!tools.ytDlp.path, deno: !!tools.deno.path } });
  return tools;
}

let toolEvents: Promise<() => void> | null = null;
/** One click: downloads yt-dlp and Deno (whichever are missing), then starts any waiting downloads. */
export async function installDownloadTools(reinstall = false) {
  if (get().toolInstall && !get().toolInstall?.error) return;
  toolEvents ??= import("@tauri-apps/api/event").then(({ listen }) =>
    listen<{ tool: string; received: number; total: number | null; stage: string; error?: string }>("tools-progress", (e) => {
      if (!get().toolInstall) return;
      const p = e.payload;
      if (p.tool === "ffmpeg") return;
      set((s) => ({ toolInstall: { tool: p.tool, received: p.received, total: p.total ?? s.toolInstall?.total ?? null, stage: p.stage, error: p.error } }));
    }),
  );
  await toolEvents;
  const have = get().dlTools;
  const todo = (["yt-dlp", "deno"] as const).filter((t) => reinstall || !have || (t === "yt-dlp" ? !have.ytDlp : !have.deno));
  try {
    for (const tool of todo) {
      set({ toolInstall: { tool, received: 0, total: null, stage: "downloading" } });
      await api.installTool(tool);
    }
    set({ toolInstall: null });
    await refreshDlTools();
    toast(todo.length ? "Download tools are ready" : "Download tools are already installed");
    resumeDownloads();
    pump();
  } catch (e) {
    set((s) => ({ toolInstall: { tool: s.toolInstall?.tool ?? "yt-dlp", received: 0, total: null, stage: "error", error: errText(e) } }));
    await refreshDlTools();
  }
}

// ------------------------------------------------------------------ Spotify account

export async function refreshProfile() {
  try {
    const me = await getMe();
    set((s) => ({ auth: { ...s.auth, displayName: me.displayName } }));
  } catch (e) {
    const msg = errText(e);
    if (/expired|Not connected/.test(msg)) set((s) => ({ auth: { ...s.auth, connected: false } }));
  }
}

export async function connectSpotify(clientId: string) {
  updateSettings({ spotifyClientId: clientId.trim() });
  const status = await api.authStart(clientId);
  set((s) => ({ auth: { ...s.auth, ...status } }));
  await refreshProfile();
  toast("Connected to Spotify");
}

export async function disconnectSpotify() {
  await api.logout();
  set((s) => ({ auth: { ...s.auth, connected: false, displayName: undefined } }));
}

// ------------------------------------------------------------------ playlists

export function findBySource(source: Source): Playlist | undefined {
  return get().library.playlists.find((p) => {
    const s = p.source;
    if (s.kind !== source.kind) return false;
    if (s.kind === "link" && source.kind === "link") return s.url === source.url;
    if (s.kind === "api" && source.kind === "api") return s.playlistId === source.playlistId;
    return false;
  });
}

/** Where a Spotify playlist picked in the Sync dialog comes from. */
export type SyncTarget = { kind: "link"; url: string } | { kind: "account"; playlist: MyPlaylist };

/**
 * Links a playlist to a Spotify playlist: from now on Sync keeps it in step with Spotify.
 * Songs already in it stay (as songs added by hand). With no playlistId a new playlist is made.
 */
export async function syncPlaylistWith(playlistId: string | undefined, target: SyncTarget) {
  let source: Source;
  let fetched: FetchedPlaylist;
  if (target.kind === "link") {
    const f = await fetchFromLink(target.url);
    source = { kind: "link", url: f.canonicalUrl, entity: f.kind as "playlist" | "album" };
    fetched = f;
  } else {
    const p = target.playlist;
    source = p.readable ? { kind: "api", playlistId: p.id, url: p.url } : { kind: "link", url: p.url, entity: "playlist" };
    fetched = p.readable ? await fetchSource(source) : await fetchFromLink(p.url);
    if (!p.readable) source = { kind: "link", url: (fetched as any).canonicalUrl ?? p.url, entity: "playlist" };
  }
  const existing = findBySource(source);
  if (existing && existing.id !== playlistId) throw new Error(`"${existing.name}" is already synced with that playlist.`);
  const id = playlistId ?? createLocalPlaylist(fetched.name);
  mutateLibrary((lib) => {
    const withSource = {
      ...lib,
      playlists: lib.playlists.map((p) =>
        p.id !== id
          ? p
          : {
              ...p,
              source,
              lastSynced: undefined,
              // What's already in the playlist stays when Spotify doesn't have it.
              entries: p.entries.map((e) => ({ ...e, manual: true })),
            },
      ),
    };
    const pl = withSource.playlists.find((p) => p.id === id)!;
    return applySync(withSource, planSync(pl, fetched, withSource.aliases));
  });
  const pl = get().library.playlists.find((p) => p.id === id);
  toast(`"${pl?.name ?? fetched.name}" is now synced with Spotify`);
  if (fetched.warning) toast(fetched.warning);
  if (pl?.download) enqueue(fetched.tracks.map((t) => t.id));
  navigate({ kind: "playlist", id });
}

/** Stops syncing: the playlist becomes a normal playlist and keeps all its songs. */
export function desyncPlaylist(id: string) {
  const pl = get().library.playlists.find((p) => p.id === id);
  if (!pl || !isSynced(pl)) return;
  mutateLibrary((lib) => ({
    ...lib,
    playlists: lib.playlists.map((p) =>
      p.id !== id
        ? p
        : {
            ...p,
            source: { kind: "local" },
            lastSynced: undefined,
            lastSyncWarning: undefined,
            entries: p.entries.map((e) => ({ ...e, manual: true, ignored: false })),
          },
    ),
  }));
  toast(`"${pl.name}" is no longer synced. Its songs stay.`);
}

export function createLocalPlaylist(name?: string, trackIds: string[] = [], folderId?: string): string {
  const count = get().library.playlists.filter((p) => p.source.kind === "local").length;
  const now = new Date().toISOString();
  const pl: Playlist = {
    id: uid(),
    name: name ?? `My Playlist #${count + 1}`,
    description: "",
    source: { kind: "local" },
    entries: trackIds.map((trackId) => ({ trackId, ignored: false, manual: true, addedAt: now })),
    createdAt: now,
    folderId,
    order: nextOrder(folderId),
  };
  mutateLibrary((lib) => ({ ...lib, playlists: [...lib.playlists, pl] }));
  navigate({ kind: "playlist", id: pl.id });
  return pl.id;
}

// ------------------------------------------------------------------ saved albums

export function isAlbumSaved(key: string): boolean {
  return !!get().library.savedAlbums?.some((a) => a.key === key);
}

export function toggleSaveAlbum(album: { key: string; name: string; artist: string; cover?: string }) {
  const saved = isAlbumSaved(album.key);
  mutateLibrary((lib) => ({
    ...lib,
    savedAlbums: saved
      ? (lib.savedAlbums ?? []).filter((a) => a.key !== album.key)
      : [...(lib.savedAlbums ?? []), { key: album.key, name: album.name, artist: album.artist, cover: album.cover, savedAt: new Date().toISOString() }],
  }));
  toast(saved ? "Removed from Your Library" : "Saved to Your Library");
}

/** Edits from the playlist's edit dialog. On synced playlists, edited fields stop syncing. */
export function updatePlaylist(
  id: string,
  patch: { name?: string; description?: string; coverUrl?: string | null; color?: string | null; banner?: string | null; coverCrop?: Crop | null; bannerCrop?: Crop | null; photoAlbum?: string | null },
) {
  mutateLibrary((lib) => ({
    ...lib,
    playlists: lib.playlists.map((p) => {
      if (p.id !== id) return p;
      const next = { ...p, custom: { ...(p.custom ?? {}) } };
      if (patch.name !== undefined && patch.name.trim() && patch.name.trim() !== p.name && p.source.kind !== "liked") {
        next.name = patch.name.trim();
        next.custom.name = true;
      }
      if (patch.description !== undefined && patch.description !== p.description) {
        next.description = patch.description;
        next.custom.description = true;
      }
      if (patch.coverUrl !== undefined) {
        next.coverUrl = patch.coverUrl ?? undefined;
        // Removing a custom cover lets the next sync bring Spotify's back.
        next.custom.cover = patch.coverUrl != null;
      }
      if (patch.color !== undefined) next.color = patch.color ?? undefined;
      if (patch.banner !== undefined) next.banner = patch.banner ?? undefined;
      if (patch.coverCrop !== undefined) next.coverCrop = patch.coverCrop ?? undefined;
      if (patch.bannerCrop !== undefined) next.bannerCrop = patch.bannerCrop ?? undefined;
      if (patch.photoAlbum !== undefined) next.photoAlbum = patch.photoAlbum ?? undefined;
      return next;
    }),
  }));
}

/** Remembers the color taken from a playlist's cover. */
export function setAutoColor(id: string, cover: string, color: string) {
  mutateLibrary((lib) => ({
    ...lib,
    playlists: lib.playlists.map((p) => (p.id === id ? { ...p, autoColor: { cover, color } } : p)),
  }));
}

export async function deletePlaylist(id: string) {
  const pl = get().library.playlists.find((p) => p.id === id);
  if (!pl || pl.source.kind === "liked") return;
  const choice = await ask({
    title: `Delete "${pl.name}"?`,
    body: "This removes the playlist from Offbeat.",
    buttons: [
      { label: "Cancel", value: "cancel", variant: "plain" },
      { label: "Delete", value: "delete", variant: "danger" },
    ],
  });
  if (choice !== "delete") return;
  const ids = pl.entries.map((e) => e.trackId);
  mutateLibrary((lib) => ({ ...lib, playlists: lib.playlists.filter((p) => p.id !== id) }));
  if (get().view.kind === "playlist") navigate({ kind: "home" });
  await handleOrphans(ids, `"${pl.name}" was deleted`);
}

/** Saves a playlist's cover picture (Spotify's or a custom one) to a file the user picks. */
export async function saveCoverImage(p: Playlist) {
  if (!p.coverUrl) return;
  const { save } = await import("@tauri-apps/plugin-dialog");
  const safe = p.name.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "_").trim() || "Cover";
  const target = await save({ title: "Save cover image", defaultPath: `${safe}.jpg`, filters: [{ name: "Images", extensions: ["jpg", "png", "webp", "gif"] }] });
  if (!target) return;
  try {
    const path = await invoke<string>("save_image_as", { src: p.coverUrl, target });
    toast(`Saved ${path.split(/[\\/]/).pop()}`);
  } catch (e) {
    toast(errText(e), "error");
  }
}

/** Device sync opt-out for one playlist (this device only). */
export function setDeviceSync(id: string, on: boolean) {
  mutateLibrary((lib) => ({ ...lib, playlists: lib.playlists.map((p) => (p.id === id ? { ...p, noDeviceSync: on ? undefined : true } : p)) }));
  toast(on ? "This playlist syncs to your devices again." : "This playlist stays on this device only. Copies already on other devices stay there.");
}

// ------------------------------------------------------------------ sync

export async function resync(id: string) {
  const pl = get().library.playlists.find((p) => p.id === id);
  if (!pl || !isSynced(pl) || get().syncing[id]) return;
  set((s) => ({ syncing: { ...s.syncing, [id]: true } }));
  try {
    const fetched = await fetchSource(pl.source);
    const plan = planSync(pl, fetched, get().library.aliases);
    if (plan.needsConfirm) {
      const choice = await ask({
        title: "Check this sync before applying",
        body: `${plan.added.length} songs to add, ${plan.removed.length} to remove. Ignored and hand-added songs (${plan.protectedCount}) stay either way.`,
        details: plan.reasons,
        buttons: [
          { label: "Cancel", value: "cancel", variant: "plain" },
          { label: "Apply sync", value: "apply", variant: "primary" },
        ],
      });
      if (choice !== "apply") return;
    }
    mutateLibrary((lib) => applySync(lib, plan));
    const parts = [];
    if (plan.added.length) parts.push(`${plan.added.length} added`);
    if (plan.removed.length) parts.push(`${plan.removed.length} removed`);
    toast(`Synced "${fetched.name}"${parts.length ? `: ${parts.join(", ")}` : ": no changes"}`);
    if (pl.download) enqueue(plan.added.map((t) => t.id));
    await handleOrphans(plan.removed, `They were removed from "${fetched.name}" on Spotify`);
    await mergeSameSongs();
  } catch (e) {
    toast(`Sync failed: ${errText(e)}`, "error");
  } finally {
    set((s) => ({ syncing: { ...s.syncing, [id]: false } }));
  }
}

export async function syncAll() {
  for (const p of get().library.playlists) if (isSynced(p)) await resync(p.id);
}

/** The Home "Sync" button: your other devices first, then Spotify, then the result goes back
 *  to the devices right away (instead of in the next 30-second window). */
export async function syncEverything() {
  const inGroup = !!get().sync?.inGroup;
  if (inGroup) devsync.syncNow().catch(() => {});
  await syncAll();
  if (inGroup) {
    await flushProjection();
    devsync.syncNow().catch(() => {});
  }
}

/**
 * Songs that just left a playlist and aren't in any other one.
 * Not-downloaded ones are dropped quietly; for downloaded ones, ask.
 */
export async function handleOrphans(candidateIds: string[], reason: string) {
  const lib = get().library;
  const orphans = findOrphans(lib, candidateIds);
  if (!orphans.length) return;
  const onDisk = orphans.filter((id) => lib.tracks[id]?.filePath);
  const notOnDisk = orphans.filter((id) => !lib.tracks[id]?.filePath && !isBusy(id));
  if (notOnDisk.length) removeTracks(notOnDisk, false);
  if (!onDisk.length) return;

  const names = onDisk.slice(0, 8).map((id) => {
    const m = effectiveMeta(lib.tracks[id]);
    return `${m.title} — ${m.artists.join(", ")}`;
  });
  if (onDisk.length > 8) names.push(`…and ${onDisk.length - 8} more`);
  const choice = await ask({
    title: `${onDisk.length} downloaded song${onDisk.length === 1 ? " isn't" : "s aren't"} in any playlist now`,
    body: `${reason}. Delete the music files, or keep them in All Songs?`,
    details: names,
    buttons: [
      { label: "Keep files", value: "keep", variant: "plain" },
      { label: "Delete files", value: "delete", variant: "danger" },
    ],
  });
  if (choice === "delete") removeTracks(onDisk, true);
}

/** Remove tracks from the library entirely (and optionally their files). */
export function removeTracks(ids: string[], deleteFiles: boolean) {
  const { library, settings } = get();
  for (const id of ids) {
    const t = library.tracks[id];
    releaseTrack(id);
    if (deleteFiles) dropVideo(t);
    if (deleteFiles && t?.filePath) {
      api.deleteTrackFile(t.filePath, settings.musicDir).catch((e) => toast(`Couldn't delete a file: ${errText(e)}`, "error"));
    }
  }
  const drop = new Set(ids);
  mutateLibrary((lib) => ({
    ...lib,
    tracks: Object.fromEntries(Object.entries(lib.tracks).filter(([id]) => !drop.has(id))),
    playlists: lib.playlists.map((p) => ({ ...p, entries: p.entries.filter((e) => !drop.has(e.trackId)) })),
  }));
}

export async function deleteSongsEverywhere(ids: string[]) {
  const choice = await ask({
    title: ids.length === 1 ? "Delete this song?" : `Delete ${ids.length} songs?`,
    body: "Removes them from every playlist and deletes the music files. Songs in synced playlists will come back on the next sync.",
    buttons: [
      { label: "Cancel", value: "cancel", variant: "plain" },
      { label: "Delete", value: "delete", variant: "danger" },
    ],
  });
  if (choice === "delete") removeTracks(ids, true);
}

// ------------------------------------------------------------------ liked songs

export const LIKED_ID = "liked";

/** Liked Songs is a built-in local playlist, always first in the library. */
function ensureLiked(lib: Library) {
  // Older libraries may have a Spotify-synced "liked" playlist; turn it into the local one.
  const idx = lib.playlists.findIndex((p) => p.source.kind === "liked" || p.id === LIKED_ID);
  const existing = idx >= 0 ? lib.playlists.splice(idx, 1)[0] : undefined;
  lib.playlists.unshift({
    id: LIKED_ID,
    name: "Liked Songs",
    description: "Songs you like. Syncs never remove these.",
    source: { kind: "liked" },
    entries: (existing?.entries ?? []).map((e) => ({ ...e, ignored: false, manual: true })),
    createdAt: existing?.createdAt ?? new Date().toISOString(),
  });
}

export function isLiked(lib: Library, trackId: string): boolean {
  return !!lib.playlists.find((p) => p.id === LIKED_ID)?.entries.some((e) => e.trackId === trackId);
}

export async function toggleLike(trackIds: string[]) {
  const lib = get().library;
  const allLiked = trackIds.every((id) => isLiked(lib, id));
  if (allLiked) {
    await removeFromPlaylist(LIKED_ID, trackIds, true);
  } else {
    addToPlaylist(LIKED_ID, trackIds.filter((id) => !isLiked(lib, id)), true);
  }
}

// ------------------------------------------------------------------ entries

export function toggleIgnore(playlistId: string, trackId: string) {
  mutateLibrary((lib) => ({
    ...lib,
    playlists: lib.playlists.map((p) =>
      p.id !== playlistId
        ? p
        : { ...p, entries: p.entries.map((e) => (e.trackId === trackId ? { ...e, ignored: !e.ignored } : e)) },
    ),
  }));
}

export function addToPlaylist(playlistId: string, trackIds: string[], quiet = false) {
  const pl = get().library.playlists.find((p) => p.id === playlistId);
  if (!pl) return;
  const have = new Set(pl.entries.map((e) => e.trackId));
  const now = new Date().toISOString();
  const fresh = trackIds.filter((id) => !have.has(id));
  if (!fresh.length) {
    if (!quiet) toast(`Already in "${pl.name}"`);
    return;
  }
  undoable(playlistId, `adding ${plural(fresh.length, "song")} to ${pl.name}`, () =>
    mutateLibrary((lib) => ({
      ...lib,
      playlists: lib.playlists.map((p) =>
        p.id !== playlistId
          ? p
          : {
              ...p,
              entries: [...p.entries, ...fresh.map((trackId) => ({ trackId, ignored: false, manual: true, addedAt: now }))],
            },
      ),
    })),
  );
  toast(`Added to ${pl.name}`);
  if (pl.download) enqueue(fresh);
}

/** Only entries sync won't bring back can be removed by hand. */
export function canRemoveEntry(pl: Playlist, trackId: string): boolean {
  if (!isSynced(pl)) return true;
  const e = pl.entries.find((x) => x.trackId === trackId);
  return !!e && (e.manual || e.ignored);
}

export async function removeFromPlaylist(playlistId: string, trackIds: string[], quiet = false) {
  const pl = get().library.playlists.find((p) => p.id === playlistId);
  if (!pl) return;
  const drop = new Set(trackIds.filter((id) => canRemoveEntry(pl, id)));
  if (!drop.size) return;
  undoable(playlistId, `removing ${plural(drop.size, "song")} from ${pl.name}`, () =>
    mutateLibrary((lib) => ({
      ...lib,
      playlists: lib.playlists.map((p) =>
        p.id !== playlistId ? p : { ...p, entries: p.entries.filter((e) => !drop.has(e.trackId)) },
      ),
    })),
  );
  if (quiet && playlistId === LIKED_ID) toast("Removed from Liked Songs");
  await handleOrphans([...drop], `They were removed from "${pl.name}"`);
}

/** Moves songs to just before another one in the playlist (null: to the end). Synced playlists keep Spotify's order. */
export function moveInPlaylist(playlistId: string, trackIds: string[], before: string | null) {
  const pl = get().library.playlists.find((p) => p.id === playlistId);
  if (!pl || isSynced(pl)) return;
  const moving = new Set(trackIds);
  // Dropped on one of the songs being moved: before the next one that stays.
  let at = before === null ? pl.entries.length : pl.entries.findIndex((e) => e.trackId === before);
  if (at < 0) return;
  while (at < pl.entries.length && moving.has(pl.entries[at].trackId)) at++;
  const stay = (e: { trackId: string }) => !moving.has(e.trackId);
  const entries = [...pl.entries.slice(0, at).filter(stay), ...pl.entries.filter((e) => moving.has(e.trackId)), ...pl.entries.slice(at).filter(stay)];
  if (entries.every((e, i) => e === pl.entries[i])) return;
  undoable(playlistId, `moving ${plural(moving.size, "song")} in ${pl.name}`, () =>
    mutateLibrary((lib) => ({ ...lib, playlists: lib.playlists.map((p) => (p.id === playlistId ? { ...p, entries } : p)) })),
  );
}

// ------------------------------------------------------------------ single songs

function upsertTrack(st: SourceTrack, match?: MatchCandidate) {
  if (get().library.tracks[st.id]) return;
  const t = newTrack(st);
  if (match) t.match = { videoId: match.videoId, title: match.title, channel: match.channel, manual: true };
  mutateLibrary((lib) => ({ ...lib, tracks: { ...lib.tracks, [t.id]: t } }));
}

export async function addSongFromSpotifyLink(url: string, playlistId?: string) {
  const st = await fetchTrackFromLink(url);
  upsertTrack(st);
  if (playlistId) addToPlaylist(playlistId, [st.id]);
  else toast(`Added "${st.title}" to All Songs`);
  enqueue([st.id]);
}

export function addSongFromYoutube(c: MatchCandidate, playlistId?: string) {
  const st = trackFromYoutube(c);
  upsertTrack(st, c);
  if (playlistId) addToPlaylist(playlistId, [st.id]);
  else toast(`Added "${st.title}" to All Songs`);
  enqueue([st.id]);
}

/** Downloads a song from an album's full tracklist (album view, greyed rows). */
export function addCatalogTrack(c: CatalogTrack): string {
  const id = `catalog:${c.catalogId}`;
  if (!get().library.tracks[id]) {
    const st: SourceTrack = {
      id,
      origin: "catalog",
      title: c.title,
      artists: [c.artist],
      album: c.album,
      albumArtist: c.albumArtist,
      durationMs: c.durationMs,
      coverUrl: c.cover,
      trackNumber: c.trackNumber,
      year: c.year,
    };
    mutateLibrary((lib) => ({ ...lib, tracks: { ...lib.tracks, [id]: newTrack(st) } }));
  }
  enqueue([id], get().library.tracks[id]?.status === "error");
  return id;
}

/** Saves a streamed song (Discover Weekly) to the library and downloads it. */
export function importStream(id: string, playlistId?: string) {
  const t = get().streams[id] ?? get().library.tracks[id];
  if (!t) return;
  if (!get().library.tracks[id]) {
    mutateLibrary((lib) => ({ ...lib, tracks: { ...lib.tracks, [id]: { ...t, status: "pending", addedAt: new Date().toISOString() } } }));
  }
  if (playlistId) addToPlaylist(playlistId, [id]);
  else toast(`Added "${t.source.title}" to All Songs`);
  enqueue([id]);
}

// ------------------------------------------------------------------ metadata & matching

export async function saveOverrides(trackId: string, overrides: Partial<Meta>) {
  patchTrack(trackId, { overrides });
  const t = get().library.tracks[trackId];
  if (t?.filePath && t.status === "downloaded") {
    try {
      await writeTagsFor(trackId);
    } catch (e) {
      toast(`Saved, but couldn't update the file's tags: ${errText(e)}`, "error");
    }
  }
}

export function chooseMatch(trackId: string, c: MatchCandidate) {
  patchTrack(trackId, { match: { videoId: c.videoId, title: c.title, channel: c.channel, manual: true } });
  enqueue([trackId], true);
}

export function redownload(trackIds: string[], rematch = false) {
  if (rematch) {
    for (const id of trackIds) {
      const t = get().library.tracks[id];
      if (t && !t.match?.manual) patchTrack(id, { match: undefined });
    }
  }
  enqueue(trackIds, true);
}

export function downloadMissing(trackIds: string[]) {
  const { tracks } = get().library;
  enqueue(trackIds.filter((id) => tracks[id] && ["pending", "error"].includes(tracks[id].status)));
}

export { cancelQueued };

// ------------------------------------------------------------------ downloads per playlist

/** Spotify-style Download toggle. Turning it off offers to delete the files. */
export async function setPlaylistDownload(id: string, on: boolean) {
  mutateLibrary((lib) => ({ ...lib, playlists: lib.playlists.map((p) => (p.id === id ? { ...p, download: on } : p)) }));
  const lib = get().library;
  const pl = lib.playlists.find((p) => p.id === id);
  if (!pl) return;
  const ids = pl.entries.map((e) => e.trackId);
  if (on) {
    enqueue(ids);
    return;
  }
  const unwanted = ids.filter((tid) => !wanted(lib, tid));
  dequeue(unwanted);
  const onDisk = unwanted.filter((tid) => lib.tracks[tid]?.filePath && lib.tracks[tid]?.source.origin !== "local");
  if (!onDisk.length) return;
  const choice = await ask({
    title: "Remove downloaded songs?",
    body: `${onDisk.length} song${onDisk.length === 1 ? " is" : "s are"} downloaded from "${pl.name}" and not needed by another downloaded playlist. Delete the files to free up space? You can download them again any time.`,
    buttons: [
      { label: "Keep files", value: "keep", variant: "plain" },
      { label: "Remove downloads", value: "remove", variant: "danger" },
    ],
  });
  if (choice === "remove") removeDownloads(onDisk);
}

/** Delete the audio files but keep the songs in their playlists (they show as not downloaded). */
export function removeDownloads(trackIds: string[]) {
  const { library, settings } = get();
  const ids = trackIds.filter((id) => library.tracks[id]?.filePath && library.tracks[id].source.origin !== "local");
  dequeue(trackIds);
  for (const id of ids) {
    releaseTrack(id);
    api.deleteTrackFile(library.tracks[id].filePath!, settings.musicDir).catch((e) => toast(`Couldn't delete a file: ${errText(e)}`, "error"));
    patchTrack(id, { filePath: undefined, status: "pending", error: undefined });
  }
  if (ids.length) toast(`Removed ${ids.length} download${ids.length === 1 ? "" : "s"}`);
}

export async function confirmRemoveDownloads(trackIds: string[]) {
  const lib = get().library;
  const ids = trackIds.filter((id) => lib.tracks[id]?.filePath && lib.tracks[id].source.origin !== "local");
  if (!ids.length) {
    toast("Nothing downloaded here.");
    return;
  }
  const choice = await ask({
    title: `Remove ${ids.length} download${ids.length === 1 ? "" : "s"}?`,
    body: "The files are deleted. The songs stay in your playlists and can be downloaded again.",
    buttons: [
      { label: "Cancel", value: "cancel", variant: "plain" },
      { label: "Remove", value: "remove", variant: "danger" },
    ],
  });
  if (choice === "remove") removeDownloads(ids);
}

// ------------------------------------------------------------------ folders & ordering

function orderOf(item: { order?: number }, fallbackIndex: number) {
  return item.order ?? fallbackIndex;
}

/** Sidebar items in a group (top level when folderId is undefined), sorted. */
export function groupItems(lib: Library, folderId: string | undefined) {
  const pls = lib.playlists
    .map((p, i) => ({ kind: "playlist" as const, id: p.id, order: orderOf(p, i), item: p }))
    .filter((x) => x.item.source.kind !== "liked" && (x.item.folderId ?? undefined) === folderId);
  const folders = (lib.folders ?? [])
    .filter((f) => (f.parentId ?? undefined) === folderId)
    .map((f) => ({ kind: "folder" as const, id: f.id, order: f.order, item: f }));
  return [...folders, ...pls].sort((a, b) => a.order - b.order);
}

function nextOrder(folderId: string | undefined): number {
  const items = groupItems(get().library, folderId);
  return items.length ? Math.max(...items.map((i) => i.order)) + 1 : 0;
}

/** Folder ids inside `id`, at any depth. */
export function folderDescendants(lib: Library, id: string): Set<string> {
  const out = new Set<string>();
  const walk = (pid: string) => {
    for (const f of lib.folders ?? []) if (f.parentId === pid && !out.has(f.id)) (out.add(f.id), walk(f.id));
  };
  walk(id);
  return out;
}

export function createFolder(name?: string, parentId?: string): string {
  const count = (get().library.folders ?? []).length;
  const f: Folder = { id: uid(), name: name ?? (count ? `New Folder ${count + 1}` : "New Folder"), order: nextOrder(parentId), parentId };
  mutateLibrary((lib) => ({ ...lib, folders: [...(lib.folders ?? []), f] }));
  return f.id;
}

export function renameFolder(id: string, name: string) {
  mutateLibrary((lib) => ({
    ...lib,
    folders: (lib.folders ?? []).map((f) => (f.id === id ? { ...f, name: name.trim() || f.name } : f)),
  }));
}

export function toggleFolder(id: string) {
  mutateLibrary((lib) => ({
    ...lib,
    folders: (lib.folders ?? []).map((f) => (f.id === id ? { ...f, collapsed: !f.collapsed } : f)),
  }));
}

export async function deleteFolder(id: string) {
  const f = get().library.folders?.find((x) => x.id === id);
  if (!f) return;
  const lib0 = get().library;
  const inside = lib0.playlists.filter((p) => p.folderId === id).length + (lib0.folders ?? []).filter((x) => x.parentId === id).length;
  if (inside) {
    const choice = await ask({
      title: `Delete folder "${f.name}"?`,
      body: `The ${inside} item${inside === 1 ? "" : "s"} inside will move up a level. Nothing is deleted.`,
      buttons: [
        { label: "Cancel", value: "cancel", variant: "plain" },
        { label: "Delete folder", value: "delete", variant: "danger" },
      ],
    });
    if (choice !== "delete") return;
  }
  // Everything inside moves up into this folder's parent.
  const up = f.parentId;
  const base = nextOrder(up);
  mutateLibrary((lib) => ({
    ...lib,
    folders: (lib.folders ?? []).filter((x) => x.id !== id).map((x, i) => (x.parentId === id ? { ...x, parentId: up, order: base + i } : x)),
    playlists: lib.playlists.map((p, i) => (p.folderId === id ? { ...p, folderId: up, order: base + 100 + i } : p)),
  }));
}

/**
 * Move a sidebar item. target = where it was dropped:
 *  - { into: folderId }          drop on a folder header (playlists or folders)
 *  - { before|after: itemId }    drop on a row; joins that row's group
 *  - { end: true }               drop on empty space: end of the top level
 */
export function moveItem(
  dragged: { kind: "playlist" | "folder"; id: string },
  target: { into: string } | { before: string } | { after: string } | { end: true },
) {
  const lib = get().library;
  let folderId: string | undefined;
  let order: number;
  if ("into" in target) {
    // A folder can't go inside itself or one of its own subfolders.
    if (dragged.kind === "folder" && (target.into === dragged.id || folderDescendants(lib, dragged.id).has(target.into))) return;
    folderId = target.into;
    order = nextOrder(folderId);
  } else if ("end" in target) {
    folderId = undefined;
    order = nextOrder(undefined);
  } else {
    const targetId = "before" in target ? target.before : target.after;
    if (targetId === dragged.id) return;
    const targetPl = lib.playlists.find((p) => p.id === targetId);
    const targetFolder = (lib.folders ?? []).find((f) => f.id === targetId);
    folderId = targetPl ? targetPl.folderId : targetFolder?.parentId;
    if (dragged.kind === "folder" && folderId && (folderId === dragged.id || folderDescendants(lib, dragged.id).has(folderId))) return;
    const group = groupItems(lib, folderId).filter((x) => x.id !== dragged.id);
    const idx = group.findIndex((x) => x.id === targetId);
    if (idx < 0) return;
    const at = "before" in target ? idx : idx + 1;
    const prev = group[at - 1]?.order;
    const next = group[at]?.order;
    order = prev === undefined && next === undefined ? 0 : prev === undefined ? next! - 1 : next === undefined ? prev + 1 : (prev + next) / 2;
  }
  mutateLibrary((l) =>
    dragged.kind === "folder"
      ? { ...l, folders: (l.folders ?? []).map((f) => (f.id === dragged.id ? { ...f, order, parentId: folderId } : f)) }
      : { ...l, playlists: l.playlists.map((p) => (p.id === dragged.id ? { ...p, folderId, order } : p)) },
  );
}

export function moveFolderToFolder(id: string, parentId: string | undefined) {
  if (parentId) moveItem({ kind: "folder", id }, { into: parentId });
  else moveItem({ kind: "folder", id }, { end: true });
}

export function movePlaylistToFolder(playlistId: string, folderId: string | undefined) {
  if (folderId) moveItem({ kind: "playlist", id: playlistId }, { into: folderId });
  else moveItem({ kind: "playlist", id: playlistId }, { end: true });
}

// ------------------------------------------------------------------ importing local files

const AUDIO_EXTENSIONS = ["mp3", "m4a", "aac", "flac", "ogg", "opus", "wav", "wma", "aiff", "aif"];

export async function importMusic(mode: "files" | "folder", playlistId?: string) {
  const { settings } = get();
  if (!settings.musicDir) {
    toast("Choose a music folder in Settings first.", "error");
    return;
  }
  const picked =
    mode === "files"
      ? await openDialog({ multiple: true, title: "Import music files", filters: [{ name: "Audio", extensions: AUDIO_EXTENSIONS }] })
      : await openDialog({ directory: true, multiple: false, title: "Import a folder of music" });
  const paths = picked == null ? [] : Array.isArray(picked) ? picked : [picked];
  if (!paths.length) return;
  toast(`Importing… files are copied into your music folder`);
  try {
    const res = await api.importAudio(paths, settings.musicDir);
    const now = new Date().toISOString();
    const known = new Map(Object.values(get().library.tracks).filter((t) => t.filePath).map((t) => [t.filePath!, t.id]));
    const ids: string[] = [];
    const fresh: Track[] = [];
    for (const it of res.tracks) {
      const existing = known.get(it.path);
      if (existing) {
        ids.push(existing);
        continue;
      }
      const id = `local:${uid()}`;
      ids.push(id);
      fresh.push({
        id,
        source: {
          id,
          origin: "local",
          title: it.title,
          artists: it.artists,
          album: it.album,
          albumArtist: it.albumArtist,
          trackNumber: it.trackNumber,
          year: it.year,
          durationMs: it.durationMs,
          coverUrl: it.coverPath ? `local:${it.coverPath}` : undefined,
        },
        fallback: {},
        overrides: {},
        status: "downloaded",
        filePath: it.path,
        addedAt: now,
      });
    }
    mutateLibrary((lib) => ({ ...lib, tracks: { ...lib.tracks, ...Object.fromEntries(fresh.map((t) => [t.id, t])) } }));
    if (playlistId) addToPlaylist(playlistId, ids, true);
    queueTempo(fresh.map((t) => t.id));
    toast(
      `Imported ${res.tracks.length} song${res.tracks.length === 1 ? "" : "s"}${playlistId ? "" : " into All Songs"}` +
        (res.failed.length ? `. ${res.failed.length} couldn't be read.` : ""),
      res.failed.length && !res.tracks.length ? "error" : "info",
    );
  } catch (e) {
    toast(`Import failed: ${errText(e)}`, "error");
  }
}

// ------------------------------------------------------------------ playlist zips

/** Opens a playlist .zip (exported from Offbeat) and adds it as a new playlist. */
export async function importPlaylistZip() {
  const { settings } = get();
  if (!settings.musicDir) {
    toast("Choose a music folder in Settings first.", "error");
    return;
  }
  const picked = await openDialog({ multiple: false, title: "Import a playlist", filters: [{ name: "Playlist zip", extensions: ["zip"] }] });
  if (!picked || Array.isArray(picked)) return;
  toast("Importing playlist…");
  try {
    const res = await api.importPlaylistZip(picked, settings.musicDir);
    const now = new Date().toISOString();
    const tracks: Track[] = res.songs.map((s) => {
      const id = `local:${uid()}`;
      return {
        id,
        source: {
          id,
          origin: "local",
          title: s.title,
          artists: s.artists?.length ? s.artists : ["Unknown artist"],
          album: s.album ?? undefined,
          albumArtist: s.albumArtist ?? undefined,
          trackNumber: s.trackNumber ?? undefined,
          year: s.year ?? undefined,
          durationMs: s.durationMs ?? 0,
          coverUrl: res.coverPath ? `local:${res.coverPath}` : undefined,
        },
        fallback: {},
        overrides: {},
        status: "downloaded",
        filePath: s.path,
        addedAt: now,
      };
    });
    mutateLibrary((lib) => ({ ...lib, tracks: { ...lib.tracks, ...Object.fromEntries(tracks.map((t) => [t.id, t])) } }));
    const id = createLocalPlaylist(res.name, tracks.map((t) => t.id));
    updatePlaylist(id, { description: res.description, coverUrl: res.coverPath ? `local:${res.coverPath}` : undefined });
    toast(`Imported "${res.name}" (${tracks.length} song${tracks.length === 1 ? "" : "s"})`);
  } catch (e) {
    toast(`Import failed: ${errText(e)}`, "error");
  }
}
