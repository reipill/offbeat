// What the mini player looks like. Used by its own window and as the preview in the sticker tray.
// Keep the imports light: the mini window must not load the player, library or listening history.
import type { ReactNode } from "react";
import { Icon } from "../icons";
import type { StickerPlacement } from "../types";

export interface MiniState {
  id: string | null;
  title: string;
  artists: string;
  cover?: string;
  /** Music video file, and how far it runs ahead of the song. */
  video?: string;
  videoOffset?: number;
  videoClips?: { from: number; to: number }[];
  ffmpeg?: string;
  rate: number;
  playing: boolean;
  position: number;
  duration: number;
  sleepAt: number | null;
  sleepAtEnd: boolean;
  /** The app's colors right now (CSS variables). */
  css: string;
  leather: boolean;
  light: boolean;
  stickers: (StickerPlacement & { src?: string })[];
}

export function MiniFace({ state: s, send, preview, badge, video, children }: { video?: ReactNode; state: MiniState; send?: (cmd: string, value?: number) => void; preview?: boolean; badge?: ReactNode; children?: ReactNode }) {
  const pct = s.duration > 0 ? Math.min(100, (s.position / s.duration) * 100) : 0;
  const drag = preview ? {} : { "data-tauri-drag-region": true };
  const go = (cmd: string) => () => send?.(cmd);
  return (
    <div className={`mini ${s.playing ? "playing" : ""}`} {...drag}>
      {video ? <div className="mini-video" {...drag}>{video}</div> : <div className="mini-record" {...drag}>
        <div className="mini-disc" {...drag}>
          <div className="mini-label">{s.cover ? <img src={s.cover} alt="" draggable={false} /> : <Icon name="note" size={18} />}</div>
        </div>
        <svg className="mini-arm" viewBox="0 0 60 100" aria-hidden>
          <path d="M44 10 L40 62 L26 84" fill="none" stroke="var(--text)" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="44" cy="10" r="8" fill="var(--accent)" />
          <rect x="18" y="78" width="13" height="16" rx="3" fill="var(--text)" transform="rotate(30 25 86)" />
        </svg>
      </div>}
      <div className="mini-body" {...drag}>
        <div className="mini-text" {...drag}>
          <strong {...drag}>{s.id ? s.title : "Nothing playing"}</strong>
          <span {...drag}>{s.id ? s.artists : "Play something in Offbeat"}</span>
        </div>
        <div className="mini-controls" {...drag}>
          <button onClick={go("prev")} aria-label="Previous">
            <Icon name="prev" size={18} />
          </button>
          <button className="mini-play" onClick={go("toggle")} aria-label={s.playing ? "Pause" : "Play"}>
            <Icon name={s.playing ? "pause" : "play"} size={18} />
          </button>
          <button onClick={go("next")} aria-label="Next">
            <Icon name="next" size={18} />
          </button>
          {badge}
        </div>
        <div
          className="mini-progress"
          onPointerDown={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            send?.("seek", ((e.clientX - r.left) / r.width) * s.duration);
          }}
        >
          <i style={{ width: `${pct}%` }} />
        </div>
      </div>
      {!preview && (
        <div className="mini-corner">
          <button onClick={go("show")} title="Open Offbeat" aria-label="Open Offbeat">
            <Icon name="external" size={13} />
          </button>
          <button onClick={go("close")} title="Close mini player" aria-label="Close mini player">
            <Icon name="close" size={13} />
          </button>
        </div>
      )}
      {children}
    </div>
  );
}
