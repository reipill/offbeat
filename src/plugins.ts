// Plugins: getting them from GitHub, switching them on and off, and handing what they offer to the
// rest of the app. Downloading and checking happens in src-tauri/src/plugins.rs.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import type { ComponentType } from "react";
import { api, errText } from "./api";
import { PLUGIN_API, type PluginEntry, type PluginId, type PluginInfo, type Plugs } from "./pluginApi";
import { get, set as setApp, toast, updateSettings, type MenuItem } from "./store";

/** Fills an element. What it returns runs when the element goes away. */
export type Show = (el: HTMLElement) => (() => void) | void;
export interface Page {
  key: string;
  title: string;
  icon: string;
  show?: Show;
  component?: ComponentType;
}
/** What a custom plugin added to the app. */
export interface Ext {
  pages: Page[];
  buttons: { icon: string; label: string; onClick: () => void }[];
  menus: ((ids: string[]) => MenuItem[])[];
  settings: Show[];
}
interface Live {
  /** Nothing for custom ones: those are in `ext`. */
  plug: Partial<Plugs[PluginId]>;
  sha256: string;
  stop: () => void;
}
interface PluginState {
  /** What the store offers. Null until it was read. */
  store: PluginInfo[] | null;
  storeError: string | null;
  /** On this computer, switched on or not. */
  installed: Record<string, PluginInfo>;
  /** Running right now. */
  live: Record<string, Live>;
  ext: Record<string, Ext>;
  /** Being downloaded: 0..1. */
  busy: Record<string, number>;
}
export const usePlugins = create<PluginState>(() => ({ store: null, storeError: null, installed: {}, live: {}, ext: {}, busy: {} }));
const patch = (f: (s: PluginState) => Partial<PluginState>) => usePlugins.setState(f);
const without = <T,>(o: Record<string, T>, id: string) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== id));

/** What a plugin offers, or undefined while it's off or not installed. */
export const plug = <K extends PluginId>(id: K) => usePlugins.getState().live[id]?.plug as Plugs[K] | undefined;
export const usePlug = <K extends PluginId>(id: K) => usePlugins((s) => s.live[id]?.plug as Plugs[K] | undefined);
export const isOff = (id: string) => (get().settings.pluginsOff ?? []).includes(id);

// ------------------------------------------------------------------ running them

async function run(info: PluginInfo) {
  const { id } = info;
  if (usePlugins.getState().live[id]?.sha256 === info.sha256) return;
  const { HOST } = await import("./pluginHost");
  if (info.custom) return runCustom(info, HOST);
  if (info.api !== PLUGIN_API) throw new Error("it was made for another version of Offbeat");
  for (const [mod, names] of Object.entries(info.needs)) {
    for (const n of names) if (!HOST[mod] || !(n in HOST[mod])) throw new Error("it needs another version of Offbeat");
  }
  const file = (name: string) => invoke<ArrayBuffer>("plugin_file", { id, name });
  const { entry, css } = await load<PluginEntry>(id);
  const made = entry({ file });
  // Switched off or removed while it was loading.
  if (isOff(id) || !usePlugins.getState().installed[id]) return;
  stop(id);
  const style = addStyle(id, css);
  const end = made.start?.();
  patch((s) => ({ live: { ...s.live, [id]: { plug: made, sha256: info.sha256, stop: () => (end?.(), style.remove()) } } }));
}

async function load<T>(id: string): Promise<{ entry: T; css: string }> {
  const file = (name: string) => invoke<ArrayBuffer>("plugin_file", { id, name });
  const url = URL.createObjectURL(new Blob([await file("plugin.js"), `\n//# sourceURL=${id}/plugin.js`], { type: "text/javascript" }));
  try {
    const entry = (await import(/* @vite-ignore */ url)).default as T;
    return { entry, css: new TextDecoder().decode(await file("style.css").catch(() => new ArrayBuffer(0))) };
  } finally {
    URL.revokeObjectURL(url);
  }
}
function addStyle(id: string, css: string) {
  const style = document.createElement("style");
  style.dataset.plugin = id;
  style.textContent = css;
  document.head.append(style);
  return style;
}

/** Custom plugins being started. Saved, so one that freezes the app is known the next time. */
const STARTING = "plugins-starting";
const starting = new Set<string>();
const saveStarting = () => api.saveJson(STARTING, JSON.stringify([...starting])).catch(() => {});

async function runCustom(info: PluginInfo, HOST: Record<string, Record<string, unknown>>) {
  const { id } = info;
  const { makeOffbeat, CUSTOM_API } = await import("./customPlugins");
  if (info.api > CUSTOM_API) throw new Error("it needs a newer version of Offbeat");
  starting.add(id);
  await saveStarting();
  const { offbeat, undoAll } = await makeOffbeat(info, HOST);
  try {
    const { entry, css } = await load<(o: unknown) => unknown>(id);
    if (typeof entry !== "function") throw new Error("its plugin.js has no default function");
    if (isOff(id) || !usePlugins.getState().installed[id]) return;
    stop(id);
    const style = addStyle(id, css);
    let end: unknown;
    const over = () => {
      try {
        if (typeof end === "function") end();
      } catch (e) {
        console.warn(`Plugin ${id} didn't stop cleanly`, e);
      }
      undoAll();
      style.remove();
    };
    try {
      end = await entry(offbeat);
    } catch (e) {
      over();
      throw e;
    }
    patch((s) => ({ live: { ...s.live, [id]: { plug: {}, sha256: info.sha256, stop: over } } }));
    if (isOff(id)) stop(id); // switched off while it was starting
  } finally {
    window.setTimeout(() => (starting.delete(id), void saveStarting()), 3000);
  }
}

/** Adds something of a custom plugin to the app. Gives back what takes it away again. */
export function addExt<K extends keyof Ext>(id: string, kind: K, item: Ext[K][number]): () => void {
  const change = (f: (list: unknown[]) => unknown[]) =>
    patch((s) => {
      const cur = s.ext[id] ?? { pages: [], buttons: [], menus: [], settings: [] };
      return { ext: { ...s.ext, [id]: { ...cur, [kind]: f(cur[kind]) } } };
    });
  change((l) => [...l, item]);
  return () => change((l) => l.filter((x) => x !== item));
}
/** What custom plugins add to the menu of these songs. */
export const pluginSongMenu = (ids: string[]): MenuItem[] => Object.values(usePlugins.getState().ext).flatMap((e) => e.menus.flatMap((f) => f(ids)));

/** A plugin was put in place. `on`: switch it on, otherwise it stays as it was. */
export async function putInstalled(info: PluginInfo, on: boolean) {
  patch((s) => ({ installed: { ...s.installed, [info.id]: info } }));
  if (on) return setPluginOn(info.id, true);
  if (!isOff(info.id)) await run(info).catch((e) => (stop(info.id), toast(`Couldn't start ${info.name}: ${errText(e)}`, "error")));
}

function stop(id: string) {
  const live = usePlugins.getState().live[id];
  if (!live) return;
  patch((s) => ({ live: without(s.live, id) }));
  // Its styles go once nothing of it is on screen anymore.
  window.setTimeout(live.stop, 60);
}

/** Something in a plugin broke while it was on screen: it's switched off so the app keeps going. */
export function crashed(id: string, e: unknown) {
  console.error(`Plugin ${id} crashed`, e);
  const name = usePlugins.getState().installed[id]?.name ?? id;
  setPluginOn(id, false);
  toast(`${name} stopped working and was switched off`, "error");
}

export async function setPluginOn(id: string, on: boolean) {
  const off = new Set(get().settings.pluginsOff ?? []);
  if (on) off.delete(id);
  else off.add(id);
  updateSettings({ pluginsOff: [...off] });
  const info = usePlugins.getState().installed[id];
  if (!on) return stop(id);
  if (info) await run(info).catch((e) => toast(`Couldn't start ${info.name}: ${errText(e)}`, "error"));
}

// ------------------------------------------------------------------ the store

let reading: Promise<PluginInfo[]> | null = null;
export function readStore(): Promise<PluginInfo[]> {
  reading ??= invoke<string>("plugins_store", { api: PLUGIN_API })
    .then((text) => {
      const store = (JSON.parse(text) as { plugins: PluginInfo[] }).plugins;
      patch(() => ({ store, storeError: null }));
      return store;
    })
    .catch((e) => {
      patch(() => ({ storeError: errText(e) }));
      throw e;
    })
    .finally(() => (reading = null));
  return reading;
}

/** Downloads a plugin and switches it on. `quiet`: an update, which keeps it on or off as it was. */
export async function installPlugin(id: string, quiet = false) {
  if (id in usePlugins.getState().busy) return;
  patch((s) => ({ busy: { ...s.busy, [id]: 0 } }));
  try {
    const info = JSON.parse(await invoke<string>("plugin_install", { id })) as PluginInfo;
    patch((s) => ({ installed: { ...s.installed, [id]: info } }));
    if (!quiet) return await setPluginOn(id, true);
    // An update waits for the next start when the old one is running, so nothing is pulled away
    // from under the user. While developing it's swapped right away.
    if (!isOff(id) && (import.meta.env.DEV || !usePlugins.getState().live[id])) await run(info);
  } catch (e) {
    if (quiet) console.warn(`Couldn't update ${id}`, e);
    else toast(`Couldn't get this plugin: ${errText(e)}`, "error");
  } finally {
    patch((s) => ({ busy: without(s.busy, id) }));
  }
}

export async function removePlugin(id: string) {
  stop(id);
  patch((s) => ({ installed: without(s.installed, id) }));
  await invoke("plugin_remove", { id }).catch((e) => toast(errText(e), "error"));
}

/** Newer versions of what's installed, downloaded in the background. */
async function update() {
  const store = await readStore();
  for (const p of store) {
    const have = usePlugins.getState().installed[p.id];
    if (have && have.sha256 !== p.sha256) await installPlugin(p.id, true);
  }
}

let started = false;
export async function initPlugins() {
  if (started) return;
  started = true;
  listen<{ id: string; done: number; total: number }>("plugin-progress", (e) =>
    patch((s) => (e.payload.id in s.busy ? { busy: { ...s.busy, [e.payload.id]: e.payload.done / Math.max(1, e.payload.total) } } : {})),
  );
  const have = (await invoke<string[]>("plugins_installed")).map((t) => JSON.parse(t) as PluginInfo);
  patch(() => ({ installed: Object.fromEntries(have.map((p) => [p.id, p])) }));
  // Closing or reloading in the first seconds isn't freezing.
  window.addEventListener("pagehide", () => starting.size && (starting.clear(), void saveStarting()));
  const stuck: string[] = JSON.parse((await api.loadJson(STARTING).catch(() => null)) ?? "[]");
  for (const p of have.filter((p) => stuck.includes(p.id) && !isOff(p.id))) {
    setPluginOn(p.id, false);
    toast(`${p.name} was switched off because Offbeat didn't start properly with it`, "error");
  }
  await Promise.all(have.filter((p) => !isOff(p.id)).map((p) => run(p).catch((e) => console.warn(`Plugin ${p.id} not started: ${errText(e)}`))));
  window.setTimeout(() => {
    update()
      .then(offer)
      .catch((e) => console.warn("Plugin store unavailable:", errText(e)));
  }, 3000);
}

/** People who had these features before they became plugins are asked once which to get back. */
function offer() {
  const s = get();
  if (s.settings.pluginsOffered || s.tutorialOpen) return;
  updateSettings({ pluginsOffered: true });
  if (!Object.keys(s.library.tracks).length || Object.keys(usePlugins.getState().installed).length || s.dialog) return;
  setApp({ dialog: { kind: "plugins" } });
}
