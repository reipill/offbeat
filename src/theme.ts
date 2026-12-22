// Color helpers and the user's colorway (primary / secondary / accent) applied as CSS variables.
import type { Theme } from "./types";

export function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h.padEnd(6, "0").slice(0, 6);
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  h = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

export function hslHex(h: number, s: number, l: number) {
  return rgbToHex(...hslToRgb(h, s, l));
}

export function isHex(s: string) {
  return /^#?[0-9a-f]{6}$/i.test(s.trim()) || /^#?[0-9a-f]{3}$/i.test(s.trim());
}

export function normalizeHex(s: string) {
  return rgbToHex(...hexToRgb(s.trim()));
}

/** Relative luminance (0 dark, 1 light). */
export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Mix two colors; t = 0 gives a, 1 gives b. */
export function mix(a: string, b: string, t: number): string {
  const x = hexToRgb(a);
  const y = hexToRgb(b);
  return rgbToHex(x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t);
}

/** A header color from any color: same hue, kept dark enough for white text. */
export function headerShade(hex: string): string {
  const [h, s, l] = rgbToHsl(...hexToRgb(hex));
  return hslHex(h, Math.min(0.75, s), Math.min(0.42, Math.max(0.2, l * 0.8)));
}

export function applyTheme(t: Theme) {
  const root = document.documentElement.style;
  const primary = isHex(t.primary) ? normalizeHex(t.primary) : "#1a0f0a";
  const secondary = isHex(t.secondary) ? normalizeHex(t.secondary) : "#e8302a";
  const accent = isHex(t.accent) ? normalizeHex(t.accent) : "#ffffff";
  const light = luminance(primary) > 0.45;
  // Panels step away from the base: lighter on dark themes, darker on light ones.
  const toward = light ? "#000000" : "#ffffff";
  const step = (n: number) => mix(primary, toward, n);
  root.setProperty("--bg", primary);
  root.setProperty("--panel", step(0.07));
  root.setProperty("--panel-2", step(0.094));
  root.setProperty("--hover", step(0.122));
  root.setProperty("--active", step(0.165));
  root.setProperty("--elevated", step(0.157));
  root.setProperty("--line", step(0.165));
  root.setProperty("--text", light ? "#111111" : "#ffffff");
  root.setProperty("--muted", light ? "#4a4a4a" : "#b3b3b3");
  root.setProperty("--dim", light ? "#777777" : "#7a7a7a");
  root.setProperty("--accent", secondary);
  root.setProperty("--accent-hover", mix(secondary, "#ffffff", 0.15));
  root.setProperty("--on-accent", luminance(secondary) > 0.35 ? "#000000" : "#ffffff");
  root.setProperty("--highlight", accent);
  root.setProperty("--on-highlight", luminance(accent) > 0.35 ? "#000000" : "#ffffff");
  root.setProperty("color-scheme", light ? "light" : "dark");
  // Hover and divider tints: white on dark themes, black on light ones.
  root.setProperty("--ink", light ? "0,0,0" : "255,255,255");
  document.documentElement.classList.toggle("light-theme", light);
}

/** Black or white, whichever reads better on a color. */
export const inkOn = (hex: string) => (luminance(hex) > 0.4 ? "#000" : "#fff");
