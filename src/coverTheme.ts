// "Colors from the song cover": while a song is loaded, the app takes its colors from the
// cover. With nothing playing, the user's own colors come back.
import { effectiveMeta } from "./meta";
import { get, useStore } from "./store";
import { applyTheme, hexToRgb, hslHex, rgbToHsl } from "./theme";
import type { Theme } from "./types";
import { coverColor } from "./components/common";

/** A full colorway from one cover color: a dark tinted background, a vivid highlight. */
export function themeFromColor(hex: string, fallback: Theme): Theme {
  const [h, s] = rgbToHsl(...hexToRgb(hex));
  if (s < 0.12) {
    // Grey or black-and-white covers: neutral background, keep the user's highlight.
    return { primary: hslHex(h, 0.04, 0.08), secondary: fallback.secondary, accent: "#ffffff" };
  }
  return {
    primary: hslHex(h, Math.min(0.45, s * 0.7), 0.085),
    secondary: hslHex(h, Math.max(0.6, Math.min(0.9, s)), 0.56),
    accent: hslHex(h, 0.55, 0.88),
  };
}

let current: string | null = null; // cover the colors came from ("" = user's own)
let token = 0;

async function update() {
  const st = get();
  const own = st.settings.theme;
  const id = st.player.queue[st.player.index];
  const track = id ? st.library.tracks[id] ?? st.streams[id] : undefined;
  const cover = st.settings.coverTheme && track ? effectiveMeta(track).coverUrl || "" : "";
  if (cover === current) return;
  current = cover;
  const mine = ++token;
  if (!cover) {
    document.documentElement.classList.remove("cover-theme");
    applyTheme(own);
    return;
  }
  const color = await coverColor(cover);
  if (mine !== token) return; // a newer song took over
  document.documentElement.classList.add("cover-theme");
  applyTheme(color ? themeFromColor(color, own) : own);
}

export function initCoverTheme() {
  useStore.subscribe((s, prev) => {
    if (
      s.settings.coverTheme !== prev.settings.coverTheme ||
      s.settings.theme !== prev.settings.theme ||
      s.player.index !== prev.player.index ||
      s.player.queue !== prev.player.queue
    ) {
      if (s.settings.theme !== prev.settings.theme) current = null; // own colors changed
      update();
    }
  });
  update();
}

/** The leather binding look (on by default). */
export function applyTexture(on: boolean) {
  document.documentElement.classList.toggle("leather", on);
}
