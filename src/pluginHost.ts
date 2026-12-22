// The parts of Offbeat that plugins share instead of carrying their own copy: scripts/build-plugins.mjs
// points a plugin's imports of these here. A plugin that imports anything else from src won't build.
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import * as ReactDOM from "react-dom";
import * as tauriCore from "@tauri-apps/api/core";
import * as opener from "@tauri-apps/plugin-opener";
import * as albums from "./albums";
import * as apiModule from "./api";
import * as common from "./components/common";
import * as Select from "./components/Select";
import * as SettingsRow from "./components/SettingsRow";
import * as Stickers from "./components/Stickers";
import * as Vinyl from "./components/Vinyl";
import * as flip from "./flip";
import * as fuzzy from "./fuzzy";
import * as icons from "./icons";
import * as meta from "./meta";
import * as mixes from "./mixes";
import * as player from "./player";
import * as stickerArt from "./stickerArt";
import * as stickerBend from "./stickerBend";
import * as store from "./store";
import * as theme from "./theme";
import * as wear from "./wear";

export const HOST: Record<string, Record<string, unknown>> = {
  react: React,
  "react/jsx-runtime": jsx,
  "react-dom": ReactDOM,
  "@tauri-apps/api/core": tauriCore,
  "@tauri-apps/plugin-opener": opener,
  "src/albums": albums,
  "src/api": apiModule,
  "src/components/common": common,
  "src/components/Select": Select,
  "src/components/SettingsRow": SettingsRow,
  "src/components/Stickers": Stickers,
  "src/components/Vinyl": Vinyl,
  "src/flip": flip,
  "src/fuzzy": fuzzy,
  "src/icons": icons,
  "src/meta": meta,
  "src/mixes": mixes,
  "src/player": player,
  "src/stickerArt": stickerArt,
  "src/stickerBend": stickerBend,
  "src/store": store,
  "src/theme": theme,
  "src/wear": wear,
};
(globalThis as any).__offbeat = HOST;
