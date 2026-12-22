// What plugins and Offbeat agree on. Plugins live in /plugins, are published on GitHub on their own
// and downloaded from Settings > Plugins (see plugins/README.md).
import type { ComponentType } from "react";
import type { RepairJob } from "./store";

/**
 * Goes up when something plugins use changes in a way that breaks them. Every number has its own
 * store list on GitHub, so older versions of Offbeat keep getting the plugins that work with them.
 */
export const PLUGIN_API = 1;

interface Common {
  /** Runs when the plugin is switched on. What it returns runs when it's switched off. */
  start?: () => (() => void) | void;
  /** Settings of its own, shown on its page in the store. */
  Options?: ComponentType;
  /** Shown in Settings > Developer in dev mode. */
  Dev?: ComponentType;
}

export interface Dusty {
  target: string | null;
  kind: "playlist" | "album";
  id: string;
  /** When it was made or saved, for ones never played. Without it they stay clean. */
  born?: string;
}

/** What each plugin gives the app. */
export interface Plugs {
  "japanese-dictionary": Common & {
    /** Each text in romaji. */
    read: (texts: string[]) => Promise<string[]>;
  };
  mixtapes: Common & {
    MixtapesView: ComponentType;
    MixtapeView: ComponentType<{ id: string }>;
    createMixtape: (name?: string, trackIds?: string[]) => string;
  };
  "cover-wear": Common & {
    WearLayer: ComponentType<{ target: string | null; radius?: number }>;
    RepairButton: ComponentType<{ job: Omit<RepairJob, "target"> & { target: string | null } }>;
    RepairView: ComponentType;
    DustLayer: ComponentType<Dusty & { radius?: number; brush?: boolean }>;
    DustPage: ComponentType<Dusty>;
    keepDust: (contextId: string | null) => void;
  };
  "rare-pressings": Common & {
    SongBadge: ComponentType<{ id: string; size?: number; from?: number }>;
    ListBadge: ComponentType<{ target: string | null; name: string; size?: number }>;
    PressingDialog: ComponentType<{ song?: string; target?: string; name: string; onClose: () => void }>;
    PressedVinyl: ComponentType<{ id: string | undefined; cover: string | undefined; size: number }>;
    LookButton: ComponentType<{ id: string }>;
    prepareVinyl: (id: string, cover: string | undefined) => void;
  };
}
export type PluginId = keyof Plugs;

/** What a plugin's file exports. `file` reads another file that came with it. */
export type PluginEntry<K extends PluginId = PluginId> = (ctx: { file: (name: string) => Promise<ArrayBuffer> }) => Plugs[K];

/** plugin.json, plus what the build adds. */
export interface PluginInfo {
  id: string;
  name: string;
  /** One line, shown on the card. */
  tagline: string;
  /** The rest, shown when the card is opened. Paragraphs are separated by a blank line. */
  about: string;
  version: string;
  api: number;
  /** Download size in bytes. */
  size: number;
  sha256: string;
  /** The picture on the card, as a data: address. */
  thumb: string;
  /** Only plugins people added themselves: where it came from. */
  custom?: { kind: "github" | "folder"; at: string };
  author?: string;
  /** What it uses from the app, by module. */
  needs: Record<string, string[]>;
}
