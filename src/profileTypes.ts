// The profile page's data. Kept apart from the page itself so the store can hold it.
import type { Crop } from "./types";

export type WidgetType = "songs" | "lyrics" | "artist" | "genre" | "stat" | "months" | "clock" | "topSongs" | "topArtists" | "nowPlaying" | "note" | "image";

export interface Widget {
  id: string;
  type: WidgetType;
  /** Columns (1-4) and rows (1-2) it takes. */
  w: number;
  h: number;
  title?: string;
  trackIds?: string[];
  /** Lyric lines the user picked, or a note's text. */
  text?: string;
  /** Artist or genre name; which number a stat shows. */
  value?: string;
  image?: string;
  /** How the picture is framed. */
  crop?: Crop;
}

export interface Profile {
  version: 1;
  name: string;
  bio: string;
  avatar?: string;
  avatarCrop?: Crop;
  /** Motion around the picture. */
  avatarFx: "none" | "spin" | "glow" | "beat";
  banner?: string;
  bannerCrop?: Crop;
  /** Vertical framing of a banner that has no bannerCrop yet, 0-100. */
  bannerY: number;
  bg: { kind: "color" | "gradient" | "image"; color: string; color2: string; angle: number; image?: string };
  bgFx: "none" | "drift" | "breathe" | "pan";
  blur: number;
  dim: number;
  /** See-through widgets (glass), 0-100. */
  glass: number;
  accent: string;
  /** How widgets arrive when the page opens. */
  enter: "none" | "rise" | "pop" | "flip" | "deal";
  music?: { trackId: string; start: number };
  widgets: Widget[];
  /** When it was last edited (the newest edit wins between devices). 0: never touched. */
  at: number;
  /** Shared ids of pictures that came from another device, by address. */
  picIds?: Record<string, string>;
}

export function emptyProfile(): Profile {
  return {
    version: 1,
    at: 0,
    name: "",
    bio: "",
    avatarFx: "spin",
    bannerY: 50,
    bg: { kind: "gradient", color: "#5a1a14", color2: "#160a08", angle: 160 },
    bgFx: "drift",
    blur: 0,
    dim: 20,
    glass: 45,
    accent: "#e8302a",
    enter: "rise",
    widgets: [
      { id: "w1", type: "stat", w: 1, h: 1, value: "minutesYear" },
      { id: "w2", type: "stat", w: 1, h: 1, value: "streak" },
      { id: "w3", type: "nowPlaying", w: 2, h: 1 },
      { id: "w4", type: "songs", w: 2, h: 2, trackIds: [] },
      { id: "w5", type: "artist", w: 2, h: 1 },
      { id: "w6", type: "clock", w: 2, h: 1 },
    ],
  };
}
