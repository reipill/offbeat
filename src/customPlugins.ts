// Plugins people make themselves: adding them, and the `offbeat` object they get. What it offers is
// described in src-tauri/src/plugin-template/README.md. Keep that up to date with this file.
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import * as React from "react";
import { createLocalPlaylist } from "./actions";
import { api, errText } from "./api";
import { ICONS } from "./icons";
import { effectiveMeta, resolveImage, trackDuration } from "./meta";
import { addToQueue, heardNow, next, playList, prev, seek, setVolume, toggle } from "./player";
import type { PluginInfo } from "./pluginApi";
import type { Ext, Page, Show } from "./plugins";
import { addExt, crashed, putInstalled, usePlugins } from "./plugins";
import { ask, get, getTrack, navigate, toast, useStore, type AppState, type MenuItem } from "./store";
import type { Track } from "./types";

/** The number a plugin says it was made for in its plugin.json ("offbeat"). */
export const CUSTOM_API = 1;

function songOf(t: Track) {
  const m = effectiveMeta(t);
  return { id: t.id, title: m.title, artists: [...m.artists], album: m.album, year: m.year, cover: resolveImage(m.coverUrl || undefined), seconds: trackDuration(t) / 1000, downloaded: t.status === "downloaded", file: t.filePath };
}
type Song = ReturnType<typeof songOf>;
const song = (id: string | undefined): Song | null => {
  const t = id ? getTrack(id) : undefined;
  return t ? songOf(t) : null;
};
const current = (s: AppState) => s.player.queue[s.player.index] as string | undefined;

type Events = { song: Song | null; playing: boolean; time: number; library: undefined };

/** Everything a plugin hands over goes through here: one mistake switches it off, not the app. */
const guarded =
  <A extends unknown[], R>(id: string, fn: (...a: A) => R) =>
  (...a: A): R | undefined => {
    try {
      const out = fn(...a);
      if (out instanceof Promise) out.catch((e) => crashed(id, e));
      return out;
    } catch (e) {
      crashed(id, e);
    }
  };

export async function makeOffbeat(info: PluginInfo, HOST: Record<string, Record<string, unknown>>) {
  const { id } = info;
  const undo = new Set<() => void>();
  /** Undone when asked to, or when the plugin is switched off. */
  const tracked = (off: () => void) => {
    const once = () => void (undo.delete(once) && off());
    undo.add(once);
    return once;
  };
  const add = <K extends keyof Ext>(kind: K, item: Ext[K][number]) => tracked(addExt(id, kind, item));
  const safe = <A extends unknown[], R>(fn: (...a: A) => R) => guarded(id, fn);
  const file = (name: string) => invoke<ArrayBuffer>("plugin_file", { id, name });

  const saved = `plugin-${id}`;
  let kept: Record<string, unknown> = {};
  try {
    kept = JSON.parse((await api.loadJson(saved)) ?? "{}") ?? {};
  } catch {
    /* starts empty */
  }
  let saving: number | undefined;
  const save = () => {
    window.clearTimeout(saving);
    saving = window.setTimeout(() => void api.saveJson(saved, JSON.stringify(kept)).catch((e) => console.warn(e)), 400);
  };

  let pages = 0;
  const offbeat = {
    version: CUSTOM_API,
    React,
    modules: HOST,
    icons: ICONS,
    on<E extends keyof Events>(event: E, fn: (value: Events[E]) => void) {
      const tell = safe(fn as (v: unknown) => void);
      const off = useStore.subscribe((s, was) => {
        if (event === "song" && current(s) !== current(was)) tell(song(current(s)));
        else if (event === "playing" && s.player.playing !== was.player.playing) tell(s.player.playing);
        else if (event === "time" && s.player.position !== was.player.position) tell(s.player.position);
        else if (event === "library" && (s.library.tracks !== was.library.tracks || s.library.playlists !== was.library.playlists)) tell(undefined);
      });
      return tracked(off);
    },
    player: {
      song: () => song(current(get())),
      playing: () => get().player.playing,
      time: () => heardNow() || 0,
      length: () => get().player.duration,
      queue: () => [...get().player.queue],
      play: (ids: string | string[]) => playList("search", [ids].flat()),
      toggle: () => void toggle(),
      next: () => void next(),
      previous: () => void prev(),
      seek: (seconds: number) => void seek(seconds),
      volume: (v: number) => void setVolume(Math.max(0, Math.min(1, v))),
      addToQueue: (ids: string | string[]) => void addToQueue([ids].flat()),
    },
    library: {
      songs: () => Object.values(get().library.tracks).map(songOf),
      song,
      playlists: () => get().library.playlists.map((p) => ({ id: p.id, name: p.name, cover: resolveImage(p.coverUrl), songs: p.entries.map((e) => e.trackId) })),
      createPlaylist: (name: string, ids: string[] = []) => createLocalPlaylist(name, ids.filter((x) => get().library.tracks[x])),
    },
    addPage(p: { title: string; icon?: string; show?: Show; component?: React.ComponentType }) {
      const page: Page = { key: String(pages++), title: String(p.title), icon: p.icon ?? "plugin", show: p.show, component: p.component };
      return add("pages", page);
    },
    openPage() {
      const page = usePlugins.getState().ext[id]?.pages[0];
      if (page) navigate({ kind: "plugin", id, page: page.key });
    },
    addPlayerButton: (b: { icon?: string; label: string; onClick: () => void }) => add("buttons", { icon: b.icon ?? "plugin", label: String(b.label), onClick: safe(b.onClick) }),
    addSongMenu: (fn: (songs: Song[]) => MenuItem | MenuItem[] | undefined | null) =>
      add("menus", (ids) => {
        const songs = ids.map(song).filter((x): x is Song => !!x);
        const tame = (i: MenuItem): MenuItem => ({ ...i, label: String(i.label ?? ""), icon: i.icon ?? "plugin", onClick: i.onClick && safe(i.onClick), submenu: i.submenu?.map(tame) });
        return songs.length ? [safe(fn)(songs) ?? []].flat().map(tame) : [];
      }),
    addSettings: (show: Show) => add("settings", show),
    toast: (text: unknown) => toast(String(text)),
    ask: async (q: { title: string; body?: string; yes?: string; no?: string }) =>
      (await ask({
        title: String(q.title),
        body: String(q.body ?? ""),
        buttons: [
          { label: q.no ?? "No", value: "cancel", variant: "plain" },
          { label: q.yes ?? "Yes", value: "ok", variant: "primary" },
        ],
      })) === "ok",
    storage: {
      get: <T,>(key: string, fallback?: T): T => (key in kept ? kept[key] : fallback) as T,
      set: (key: string, value: unknown) => {
        kept[key] = value;
        save();
      },
    },
    fetchText: async (url: string) => {
      const r = await api.httpGet(url);
      if (r.status >= 400) throw new Error(`${url} answered ${r.status}`);
      return r.body;
    },
    fetchJson: async (url: string) => JSON.parse(await offbeat.fetchText(url)),
    file,
    fileUrl: async (name: string) => {
      const type = { svg: "image/svg+xml", webp: "image/webp", png: "image/png", jpg: "image/jpeg", gif: "image/gif", mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", wav: "audio/wav" }[name.split(".").pop() ?? ""];
      const url = URL.createObjectURL(new Blob([await file(name)], { type }));
      tracked(() => URL.revokeObjectURL(url));
      return url;
    },
  };
  return { offbeat, undoAll: () => [...undo].reverse().forEach((f) => f()) };
}

// ------------------------------------------------------------------ adding them

/** Looks at a plugin, asks about it, and installs it. False: not added. */
async function addFrom(kind: "github" | "folder", at: string): Promise<boolean> {
  const info = JSON.parse(await invoke<string>("plugin_look", { kind, at })) as PluginInfo;
  const have = usePlugins.getState().installed[info.id];
  const same = have?.custom?.kind === kind && have.custom.at === at;
  const by = info.author ? ` by ${info.author}` : "";
  const ok = await ask({
    title: have ? `Replace ${have.name}?` : `Add ${info.name}?`,
    body:
      (have && !same ? `You already have a plugin with this name, from ${have.custom?.at}. This one replaces it. ` : "") +
      `${info.name}${by} isn't from the Offbeat store and nobody has checked it. A plugin can do everything Offbeat can: see your songs and files, use your connected Spotify account, and go online. Only add it if you trust who made it.`,
    details: [`Version ${info.version}`, `From ${at}`],
    buttons: [
      { label: "Cancel", value: "cancel", variant: "plain" },
      { label: have ? "Replace" : "Add it", value: "ok", variant: "primary" },
    ],
  });
  if (ok !== "ok") return false;
  await putInstalled(JSON.parse(await invoke<string>("plugin_add", { sha256: info.sha256 })) as PluginInfo, true);
  toast(`${info.name} was added`);
  return true;
}
export const addFromGithub = (link: string) => addFrom("github", link.trim());
export async function addFromFolder(): Promise<boolean> {
  const at = await open({ directory: true, multiple: false, title: "Choose the plugin's folder" });
  return typeof at === "string" && addFrom("folder", at);
}

/** Makes a starter plugin in a folder of the user's choice and adds it. It's Offbeat's own example, so no question. */
export async function startNew(name: string): Promise<string | null> {
  const folder = await open({ directory: true, multiple: false, title: "Where should the plugin's folder go?" });
  if (typeof folder !== "string") return null;
  const at = await invoke<string>("plugin_new", { folder, name });
  const info = JSON.parse(await invoke<string>("plugin_look", { kind: "folder", at })) as PluginInfo;
  if (usePlugins.getState().installed[info.id]) throw new Error(`The folder is there, but you already have a plugin called ${info.name}. Give the new one another id in its plugin.json.`);
  await putInstalled(JSON.parse(await invoke<string>("plugin_add", { sha256: info.sha256 })) as PluginInfo, true);
  return at;
}

/** Gets a custom plugin again from where it came from: "Reload" for folders, "Update" for GitHub. */
export async function refresh(p: PluginInfo) {
  const { kind, at } = p.custom!;
  try {
    const info = JSON.parse(await invoke<string>("plugin_look", { kind, at })) as PluginInfo;
    if (info.id !== p.id) throw new Error("its id in plugin.json changed. Add it again instead");
    if (kind === "github") {
      if (info.sha256 === p.sha256) return toast(`${p.name} is up to date`);
      // Someone else's code: said yes to before, but not to this version.
      const ok = await ask({
        title: `Update ${p.name}?`,
        body: "There's a newer version. Nobody has checked it, so only update if you still trust who made it.",
        details: [`${p.version} → ${info.version}`, `From ${at}`],
        buttons: [
          { label: "Not now", value: "cancel", variant: "plain" },
          { label: "Update", value: "ok", variant: "primary" },
        ],
      });
      if (ok !== "ok") return;
    }
    await putInstalled(JSON.parse(await invoke<string>("plugin_add", { sha256: info.sha256 })) as PluginInfo, false);
    toast(kind === "folder" ? `${info.name} was reloaded` : `${info.name} was updated`);
  } catch (e) {
    toast(`Couldn't ${kind === "folder" ? "reload" : "update"} ${p.name}: ${errText(e)}`, "error");
  }
}
