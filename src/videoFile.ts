// Addresses for music video files. Light on imports: the mini player window uses it too.
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { IS_WEBKIT } from "./audiofile";

// The web views on macOS and Linux don't seek well in files served by the app, so there a video is
// read into memory and played from there (like songs). Only the latest one is kept.
let kept: { path: string; url: Promise<string> } | null = null;

export function videoUrl(path: string): Promise<string> {
  if (!IS_WEBKIT) return Promise.resolve(convertFileSrc(path));
  if (kept?.path === path) return kept.url;
  const old = kept;
  // Freed a little later, once the players using it have moved on.
  if (old) window.setTimeout(() => old.url.then((u) => URL.revokeObjectURL(u)).catch(() => {}), 4000);
  const url = invoke<ArrayBuffer>("video_bytes", { path }).then((b) => URL.createObjectURL(new Blob([b], { type: "video/mp4" })));
  kept = { path, url };
  url.catch(() => kept?.url === url && (kept = null));
  return url;
}
