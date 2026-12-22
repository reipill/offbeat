// The mini player: a small always-on-top window with a spinning record. The music stays in the
// main window; the mini window only shows what it's told and sends button presses back.
import { emitTo, listen } from "@tauri-apps/api/event";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { availableMonitors, currentMonitor, getCurrentWindow, LogicalPosition } from "@tauri-apps/api/window";
import type { MiniState } from "./components/MiniFace";
import { effectiveMeta, resolveImage } from "./meta";
import { getAudio, heardNow, next, prev, seek, toggle } from "./player";
import { showsVideo, videoTiming } from "./sound";
import { get, getTrack, set, toast, useStore } from "./store";
import { builtInSticker } from "./stickerArt";

const W = 340;
const H = 132;
const POS_KEY = "offbeat-mini-position";

export function miniState(): MiniState {
  const s = get();
  const t = getTrack(s.player.queue[s.player.index]);
  const m = t ? effectiveMeta(t) : null;
  const root = document.documentElement;
  return {
    id: t?.id ?? null,
    title: m?.title ?? "",
    artists: m?.artists.join(", ") ?? "",
    cover: m?.coverUrl ? resolveImage(m.coverUrl) : undefined,
    video: showsVideo(t) ? t.video : undefined,
    ...(t ? { videoOffset: videoTiming(t).offset, videoClips: videoTiming(t).clips } : {}),
    ffmpeg: s.settings.ffmpegPath,
    rate: getAudio().playbackRate || 1,
    playing: s.player.playing,
    position: heardNow(),
    duration: s.player.duration,
    sleepAt: s.sleep?.at ?? null,
    sleepAtEnd: !!s.sleep?.endOfTrack,
    css: root.style.cssText,
    leather: root.classList.contains("leather"),
    light: root.classList.contains("light-theme"),
    stickers: s.settings.stickers.filter((x) => x.surface === "mini").map((x) => ({ ...x, src: builtInSticker(x.art) ?? resolveImage(x.art) })),
  };
}

let last = 0;
let later: number | undefined;
function push(now = false) {
  if (!get().miniOpen) return;
  window.clearTimeout(later);
  const wait = now ? 0 : Math.max(0, 900 - (Date.now() - last));
  later = window.setTimeout(() => {
    last = Date.now();
    emitTo("mini", "mini://state", miniState()).catch(() => {});
  }, wait);
}

/** Bottom right of the screen the app is on, or where the user last left it if that's still on a screen. */
async function startPosition(): Promise<{ x: number; y: number } | null> {
  try {
    const saved = JSON.parse(localStorage.getItem(POS_KEY) ?? "null");
    if (saved && typeof saved.x === "number") {
      const on = (await availableMonitors()).some((m) => {
        const p = m.position.toLogical(m.scaleFactor);
        const z = m.size.toLogical(m.scaleFactor);
        return saved.x >= p.x - 20 && saved.y >= p.y - 20 && saved.x + 80 <= p.x + z.width && saved.y + 60 <= p.y + z.height;
      });
      if (on) return saved;
    }
    const m = await currentMonitor();
    if (!m) return null;
    const p = m.position.toLogical(m.scaleFactor);
    const z = m.size.toLogical(m.scaleFactor);
    return { x: p.x + z.width - W - 24, y: p.y + z.height - H - 72 };
  } catch {
    return null;
  }
}

export async function toggleMini() {
  const open = await WebviewWindow.getByLabel("mini");
  if (open) return void open.close().catch(() => {});
  const at = await startPosition();
  const w = new WebviewWindow("mini", {
    url: "index.html",
    title: "Offbeat mini player",
    width: W,
    height: H,
    ...(at ?? { center: true }),
    alwaysOnTop: true,
    decorations: false,
    resizable: false,
    maximizable: false,
    skipTaskbar: true,
    focus: false,
    shadow: true,
  });
  w.once("tauri://created", () => set({ miniOpen: true }));
  w.once("tauri://error", (e) => toast(`Couldn't open the mini player: ${String(e.payload)}`, "error"));
  w.once("tauri://destroyed", () => set({ miniOpen: false }));
}

export async function initMini() {
  await listen("mini://hello", () => (set({ miniOpen: true }), push(true)));
  await listen<{ cmd: string; value?: number }>("mini://cmd", async (e) => {
    const { cmd, value } = e.payload;
    if (cmd === "toggle") toggle();
    else if (cmd === "next") next();
    else if (cmd === "prev") prev();
    else if (cmd === "seek" && typeof value === "number") seek(value);
    else if (cmd === "moved") {
      const m = await WebviewWindow.getByLabel("mini");
      const p = m ? (await m.outerPosition()).toLogical(await m.scaleFactor()) : null;
      if (p instanceof LogicalPosition) localStorage.setItem(POS_KEY, JSON.stringify({ x: p.x, y: p.y }));
    } else if (cmd === "close") (await WebviewWindow.getByLabel("mini"))?.close().catch(() => {});
    else if (cmd === "show") {
      const w = getCurrentWindow();
      await w.unminimize().catch(() => {});
      await w.show().catch(() => {});
      await w.setFocus().catch(() => {});
    }
  });
  useStore.subscribe((s, p) => {
    if (!s.miniOpen) return;
    const a = s.player;
    const b = p.player;
    if (a.playing !== b.playing || a.index !== b.index || a.queue !== b.queue || a.duration !== b.duration || s.library.tracks !== p.library.tracks || s.sleep !== p.sleep || s.settings !== p.settings) {
      push(true);
      // The colors can follow a moment later ("Colors from the song cover").
      window.setTimeout(() => push(true), 700);
    } else if (a.position !== b.position) push(Math.abs(a.position - b.position) > 2);
  });
}
