import { ArtistLinks } from "./ArtistView";
import { useEffect, useRef, useState } from "react";
import { Icon } from "../icons";
import { liveActive, liveBands } from "../live";
import { effectiveMeta, formatDuration } from "../meta";
import { cycleRepeat, next, prev, seek, setVolume, toggle, toggleShuffle } from "../player";
import { goBack, navigate, set, updateSettings, useCurrentTrack, useStore } from "../store";
import { goToPlaying, nowPlayingDragProps } from "../nav";
import { Cover, IconButton } from "./common";

/**
 * The song progress bar as a row of tiny bars: the played part is a live visualizer
 * dancing to the music, the rest is a thin dim line. Click or drag to seek.
 */
function VizProgress({ value, max, playing, onCommit }: { value: number; max: number; playing: boolean; onCommit: (v: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const state = useRef({ pct: 0, playing: false, hover: false });
  const shown = drag ?? value;
  state.current.pct = max > 0 ? Math.min(1, shown / max) : 0;
  state.current.playing = playing;

  useEffect(() => {
    const c = canvas.current!;
    const ctx = c.getContext("2d")!;
    let raf = 0;
    let heights = new Float32Array(0);
    let bands: Float32Array = new Float32Array(0);
    const frame = () => {
      const dpr = window.devicePixelRatio || 1;
      const W = c.clientWidth;
      const H = c.clientHeight;
      if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
        c.width = Math.round(W * dpr);
        c.height = Math.round(H * dpr);
      }
      const css = getComputedStyle(document.documentElement);
      const fg = state.current.hover ? css.getPropertyValue("--accent").trim() || "#fff" : css.getPropertyValue("--text").trim() || "#fff";
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const step = 3;
      const bw = 2;
      const n = Math.max(1, Math.floor(W / step));
      if (heights.length !== n) heights = new Float32Array(n);
      const filled = Math.round(state.current.pct * n);
      // Each played bar follows one band (the bands repeat across the bar, mirrored, so it reads as one shape).
      const live = liveActive(state.current.playing);
      if (live) bands = liveBands(24, bands);
      const rest = 0.18;
      for (let i = 0; i < n; i++) {
        let target = rest;
        if (live && i < filled) {
          const k = i % 48;
          const b = bands[k < 24 ? k : 47 - k] ?? 0;
          target = Math.max(rest, b);
        }
        heights[i] += (target - heights[i]) * (target > heights[i] ? 0.55 : 0.18);
        const h = Math.max(2, heights[i] * H);
        ctx.fillStyle = i < filled ? fg : "rgba(127,127,127,0.38)";
        const y = (H - h) / 2;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(i * step, y, bw, h, 1);
        else ctx.rect(i * step, y, bw, h);
        ctx.fill();
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  const valueAt = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * max;
  };
  return (
    <div
      className={`viz-progress ${drag !== null ? "dragging" : ""}`}
      ref={ref}
      onPointerEnter={() => (state.current.hover = true)}
      onPointerLeave={() => (state.current.hover = false)}
      onPointerDown={(e) => {
        if (max <= 0) return;
        (e.target as Element).setPointerCapture(e.pointerId);
        setDrag(valueAt(e.clientX));
      }}
      onPointerMove={(e) => drag !== null && setDrag(valueAt(e.clientX))}
      onPointerUp={(e) => {
        if (drag === null) return;
        onCommit(valueAt(e.clientX));
        setDrag(null);
      }}
    >
      <canvas ref={canvas} />
      <div className="slider-thumb" style={{ left: `${state.current.pct * 100}%` }} />
    </div>
  );
}

function Slider({
  value,
  max,
  onChange,
  onCommit,
  className,
}: {
  value: number;
  max: number;
  onChange?: (v: number) => void;
  onCommit: (v: number) => void;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const shown = drag ?? value;
  const pct = max > 0 ? Math.min(100, (shown / max) * 100) : 0;

  const valueAt = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * max;
  };
  const onDown = (e: React.PointerEvent) => {
    if (max <= 0) return;
    (e.target as Element).setPointerCapture(e.pointerId);
    const v = valueAt(e.clientX);
    setDrag(v);
    onChange?.(v);
  };
  const onMove = (e: React.PointerEvent) => {
    if (drag === null) return;
    const v = valueAt(e.clientX);
    setDrag(v);
    onChange?.(v);
  };
  const onUp = (e: React.PointerEvent) => {
    if (drag === null) return;
    onCommit(valueAt(e.clientX));
    setDrag(null);
  };
  return (
    <div
      className={`slider ${drag !== null ? "dragging" : ""} ${className ?? ""}`}
      ref={ref}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
    >
      <div className="slider-track">
        <div className="slider-fill" style={{ width: `${pct}%` }} />
      </div>
      <div className="slider-thumb" style={{ left: `${pct}%` }} />
    </div>
  );
}

export function PlayerBar() {
  const player = useStore((s) => s.player);
  const volume = useStore((s) => s.settings.volume);
  const track = useCurrentTrack();
  const recordOpen = useStore((s) => s.recordOpen);
  const [muteFrom, setMuteFrom] = useState<number | null>(null);
  const view = useStore((s) => s.view);
  const panel = useStore((s) => s.settings.rightPanel);

  const meta = track ? effectiveMeta(track) : null;

  const volIcon = volume === 0 ? "volumeMute" : volume < 0.5 ? "volumeLow" : "volume";

  return (
    <footer className="player-bar">
      <div className="now-playing">
        {track && meta ? (
          <>
            <button className="np-cover-btn" onClick={() => set({ recordOpen: true })} title="Open record player (drag onto a playlist to add it)" {...nowPlayingDragProps(track.id)}>
              <Cover url={meta.coverUrl} seed={track.id} size={56} />
            </button>
            <div className="now-playing-text">
              <button className="now-playing-title" onClick={goToPlaying} {...nowPlayingDragProps(track.id)}>
                {meta.title}
              </button>
              <ArtistLinks names={meta.artists} className="now-playing-artist" />
            </div>
          </>
        ) : null}
      </div>

      <div className="player-center">
        <div className="player-controls">
          <IconButton icon="shuffle" label={player.shuffle ? "Disable shuffle" : "Enable shuffle"} active={player.shuffle} onClick={toggleShuffle} size={18} />
          <IconButton icon="prev" label="Previous" onClick={prev} size={20} />
          <button className="play-btn" onClick={toggle} aria-label={player.playing ? "Pause" : "Play"} title={player.playing ? "Pause" : "Play"}>
            <Icon name={player.playing ? "pause" : "play"} size={18} />
          </button>
          <IconButton icon="next" label="Next" onClick={() => next()} size={20} />
          <IconButton
            icon={player.repeat === "one" ? "repeatOne" : "repeat"}
            label={`Repeat: ${player.repeat}`}
            active={player.repeat !== "off"}
            onClick={cycleRepeat}
            size={18}
          />
        </div>
        <div className="player-progress">
          <span className="time">{formatDuration(player.position * 1000)}</span>
          <VizProgress value={player.position} max={player.duration} playing={player.playing} onCommit={seek} />
          <span className="time">{formatDuration(player.duration * 1000)}</span>
        </div>
      </div>

      <div className="player-right">
        <IconButton
          icon="panel"
          label="Now playing view"
          active={panel === "nowPlaying"}
          size={18}
          onClick={() => updateSettings({ rightPanel: panel === "nowPlaying" ? "none" : "nowPlaying" })}
        />
        <IconButton
          icon="mic"
          label="Lyrics"
          active={view.kind === "lyrics"}
          size={18}
          onClick={() => (view.kind === "lyrics" ? goBack() : navigate({ kind: "lyrics" }))}
        />
        <IconButton
          icon="queue"
          label="Queue"
          active={panel === "queue"}
          size={18}
          onClick={() => updateSettings({ rightPanel: panel === "queue" ? "none" : "queue" })}
        />
        <IconButton
          icon={volIcon}
          label={volume === 0 ? "Unmute" : "Mute"}
          onClick={() => {
            if (volume === 0) {
              setVolume(muteFrom ?? 0.8);
              setMuteFrom(null);
            } else {
              setMuteFrom(volume);
              setVolume(0);
            }
          }}
          size={18}
        />
        <Slider value={volume} max={1} onChange={setVolume} onCommit={setVolume} className="volume-slider" />
        <IconButton icon="vinyl" label={recordOpen ? "Close record player" : "Record player"} active={recordOpen} size={18} onClick={() => set({ recordOpen: !recordOpen, photoAlbumOpen: null })} />
      </div>
    </footer>
  );
}
