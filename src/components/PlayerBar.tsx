import { PluginButtons, SongBadge } from "./Plugged";
import { ArtistLinks } from "./ArtistView";
import { useEffect, useRef, useState } from "react";
import { Icon } from "../icons";
import { liveActive, liveBands } from "../live";
import { effectiveMeta, formatDuration } from "../meta";
import { cycleRepeat, next, prev, seek, setVolume, toggle, toggleShuffle } from "../player";
import { notNowItems } from "../notNow";
import { goBack, navigate, openMenu, set, updateSettings, useCurrentTrack, useStore } from "../store";
import { goToPlaying, nowPlayingDragProps } from "../nav";
import { Cover, IconButton } from "./common";
import { SleepButton } from "./SleepButton";
import { StickerLayer } from "./Stickers";
import { toggleMini } from "../mini";

/**
 * The song progress bar as a row of tiny bars: the played part is a live visualizer
 * dancing to the music, the rest is a thin dim line. Click or drag to seek.
 */
function VizProgress({ value, max, playing, onCommit }: { value: number; max: number; playing: boolean; onCommit: (v: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const state = useRef({ pct: 0, playing: false, hover: false });
  const wake = useRef<() => void>(() => {});
  const shown = drag ?? value;
  state.current.pct = max > 0 ? Math.min(1, shown / max) : 0;
  state.current.playing = playing;
  useEffect(() => {
    wake.current();
  }, [state.current.pct, playing]);

  // Draws only while something moves: with the music paused and the bars settled, it stops until
  // the position, the pointer, the size or the theme changes.
  useEffect(() => {
    const c = canvas.current!;
    const ctx = c.getContext("2d")!;
    let raf = 0;
    let heights = new Float32Array(0);
    let bands: Float32Array = new Float32Array(0);
    let colors = { text: "#fff", accent: "#fff" };
    const readColors = () => {
      const css = getComputedStyle(document.documentElement);
      colors = { text: css.getPropertyValue("--text").trim() || "#fff", accent: css.getPropertyValue("--accent").trim() || "#fff" };
    };
    const frame = () => {
      raf = 0;
      const dpr = window.devicePixelRatio || 1;
      const W = c.clientWidth;
      const H = c.clientHeight;
      if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
        c.width = Math.round(W * dpr);
        c.height = Math.round(H * dpr);
      }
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
      let moving = live;
      const bars = (from: number, to: number, color: string) => {
        ctx.beginPath();
        for (let i = from; i < to; i++) {
          let target = rest;
          if (live && i < filled) {
            const k = i % 48;
            const b = bands[k < 24 ? k : 47 - k] ?? 0;
            target = Math.max(rest, b);
          }
          const d = target - heights[i];
          if (Math.abs(d) > 0.004) moving = true;
          heights[i] += d * (d > 0 ? 0.55 : 0.18);
          const h = Math.max(2, heights[i] * H);
          if (ctx.roundRect) ctx.roundRect(i * step, (H - h) / 2, bw, h, 1);
          else ctx.rect(i * step, (H - h) / 2, bw, h);
        }
        ctx.fillStyle = color;
        ctx.fill();
      };
      bars(0, filled, state.current.hover ? colors.accent : colors.text);
      bars(filled, n, "rgba(127,127,127,0.38)");
      if (moving) raf = requestAnimationFrame(frame);
    };
    const start = () => {
      raf ||= requestAnimationFrame(frame);
    };
    wake.current = start;
    readColors();
    start();
    const ro = new ResizeObserver(start);
    ro.observe(c);
    const theme = new MutationObserver(() => (readColors(), start()));
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class"] });
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      theme.disconnect();
    };
  }, []);

  const valueAt = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * max;
  };
  return (
    <div
      className={`viz-progress ${drag !== null ? "dragging" : ""}`}
      ref={ref}
      onPointerEnter={() => ((state.current.hover = true), wake.current())}
      onPointerLeave={() => ((state.current.hover = false), wake.current())}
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
  const miniOpen = useStore((s) => s.miniOpen);
  const [muteFrom, setMuteFrom] = useState<number | null>(null);
  const view = useStore((s) => s.view);
  const panel = useStore((s) => s.settings.rightPanel);

  const meta = track ? effectiveMeta(track) : null;

  const volIcon = volume === 0 ? "volumeMute" : volume < 0.5 ? "volumeLow" : "volume";

  return (
    <footer className="player-bar">
      <StickerLayer surface="bar" />
      <div className="now-playing">
        {track && meta ? (
          <>
            <button className="np-cover-btn" onClick={goToPlaying} aria-label="Go to where it's playing from" {...nowPlayingDragProps(track.id)}>
              <Cover url={meta.coverUrl} seed={track.id} size={56} />
              <SongBadge id={track.id} size={20} />
            </button>
            <div className="now-playing-text">
              <button className="now-playing-title" onClick={goToPlaying} {...nowPlayingDragProps(track.id)}>
                {meta.title}
              </button>
              <ArtistLinks names={meta.artists} className="now-playing-artist" />
            </div>
            <IconButton icon="snooze" label="Not now: skip it for a while" size={18} className="not-now-btn" onClick={(e) => openMenu(e, notNowItems([track.id]))} />
          </>
        ) : null}
      </div>

      <div className="player-center">
        <div className="player-controls">
          <IconButton
            key={player.smart ? "smart" : "plain"}
            icon={player.smart ? "shuffleSmart" : "shuffle"}
            label={player.smart ? "Smarter shuffle (click to turn off)" : player.shuffle ? "Shuffle (click for smarter shuffle)" : "Shuffle"}
            active={player.shuffle}
            onClick={toggleShuffle}
            size={18}
          />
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
        <SleepButton />
        <PluginButtons />
        <IconButton icon="pip" label={miniOpen ? "Close mini player" : "Mini player"} active={miniOpen} size={18} onClick={() => toggleMini()} />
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
