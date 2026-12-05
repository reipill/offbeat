// Display size: zooms the whole app (like a browser's zoom). Ctrl/Cmd + "+", "-" and "0" change it
// anywhere in the app; Settings > Appearance has a slider. Saved with the settings.
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { get, updateSettings } from "./store";

export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 2;
export const ZOOM_STEP = 0.1;

const clamp = (z: number) => Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)) * 10) / 10;

export function applyZoom(z: number) {
  getCurrentWebview()
    .setZoom(clamp(z))
    .catch((e) => console.warn("Couldn't change the display size", e));
}

export function setZoom(z: number) {
  const v = clamp(z);
  applyZoom(v);
  updateSettings({ uiScale: v });
}

export function initZoom() {
  const z = get().settings.uiScale ?? 1;
  if (z !== 1) applyZoom(z);
  window.addEventListener(
    "keydown",
    (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const cur = get().settings.uiScale ?? 1;
      // "+" is Shift+"=" on most keyboards; the number pad has its own keys.
      if (e.key === "=" || e.key === "+" || e.code === "NumpadAdd") setZoom(cur + ZOOM_STEP);
      else if (e.key === "-" || e.key === "_" || e.code === "NumpadSubtract") setZoom(cur - ZOOM_STEP);
      else if (e.key === "0" || e.code === "Numpad0") setZoom(1);
      else return;
      e.preventDefault();
    },
    true,
  );
  // Ctrl + scroll (and pinching on a Mac trackpad, which arrives the same way). Small trackpad
  // steps add up, so one notch of a mouse wheel is one step.
  let wheel = 0;
  window.addEventListener(
    "wheel",
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      wheel += e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
      if (Math.abs(wheel) < 50) return;
      const cur = get().settings.uiScale ?? 1;
      setZoom(cur + (wheel < 0 ? ZOOM_STEP : -ZOOM_STEP));
      wheel = 0;
    },
    { passive: false, capture: true },
  );
}
