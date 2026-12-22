// The mini player window (see mini.ts).
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState } from "react";
import { VideoScreen } from "./VideoScreen";
import { MiniFace, type MiniState } from "./MiniFace";
import { StickerCanvas, type Placed } from "./StickerCanvas";

const isGif = (art: string) => /\.gif$/i.test(art);
const send = (cmd: string, value?: number) => emitTo("main", "mini://cmd", { cmd, value }).catch(() => {});

export default function MiniApp() {
  const [s, setS] = useState<MiniState | null>(null);
  const [, tick] = useState(0);
  const at = useRef<{ s: MiniState; when: number } | null>(null);
  // The song plays in the main window: its position here is worked out between updates.
  const clock = () => {
    const a = at.current!;
    return { t: a.s.position + (a.s.playing ? ((performance.now() - a.when) / 1000) * a.s.rate : 0), playing: a.s.playing, rate: a.s.rate, manual: false };
  };
  useEffect(() => {
    const stop: (() => void)[] = [];
    listen<MiniState>("mini://state", (e) => {
      const root = document.documentElement;
      root.style.cssText = e.payload.css;
      root.classList.toggle("leather", e.payload.leather);
      root.classList.toggle("light-theme", e.payload.light);
      at.current = { s: e.payload, when: performance.now() };
      setS(e.payload);
    }).then((u) => (stop.push(u), emitTo("main", "mini://hello").catch(() => {})));
    let moved: number | undefined;
    getCurrentWindow()
      .onMoved(() => {
        window.clearTimeout(moved);
        moved = window.setTimeout(() => send("moved"), 400);
      })
      .then((u) => stop.push(u));
    const id = window.setInterval(() => tick((n) => n + 1), 15_000);
    const key = (e: KeyboardEvent) => {
      if (e.code === "Space") (e.preventDefault(), send("toggle"));
      if (e.key === "Escape") send("close");
    };
    window.addEventListener("keydown", key);
    // Right click opens the system's own window menu (on KDE that's where "Keep above others" is).
    invoke("mini_window_menu").catch(() => {});
    const menu = (e: Event) => e.preventDefault();
    window.addEventListener("contextmenu", menu);
    return () => {
      stop.forEach((f) => f());
      window.clearInterval(id);
      window.removeEventListener("keydown", key);
      window.removeEventListener("contextmenu", menu);
    };
  }, []);
  if (!s) return <div className="mini" data-tauri-drag-region />;
  const mins = s.sleepAt ? Math.max(1, Math.ceil((s.sleepAt - Date.now()) / 60_000)) : 0;
  return (
    <MiniFace state={s} send={send} video={s.video ? <VideoScreen key={s.video} path={s.video} offset={s.videoOffset} clips={s.videoClips} clock={clock} height={270} ffmpeg={s.ffmpeg} /> : undefined} badge={s.sleepAt || s.sleepAtEnd ? <span className="mini-sleep">{s.sleepAt ? `Stops in ${mins} min` : "Stops after this"}</span> : null}>
      {s.stickers.length > 0 && (
        <div className="sticker-layer">
          <StickerCanvas stickers={s.stickers.filter((x): x is Placed => !!x.src && !isGif(x.art))} />
          {s.stickers.filter((x) => isGif(x.art)).map((x) => (
            <img key={x.id} className="sticker" src={x.src} alt="" draggable={false} style={{ left: `${x.x * 100}%`, top: `${x.y * 100}%`, width: x.size, ["--rot" as any]: `${x.rot}deg` }} />
          ))}
        </div>
      )}
    </MiniFace>
  );
}
