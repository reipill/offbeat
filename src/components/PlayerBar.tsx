import { useRef, useState } from "react";
import { Icon } from "../icons";
import { effectiveMeta, formatDuration } from "../meta";
import { cycleRepeat, next, prev, seek, setVolume, toggle, toggleShuffle } from "../player";
import { goBack, navigate, set, updateSettings, useCurrentTrack, useStore } from "../store";
import type { View } from "../types";

function contextView(contextId: string | null): View | null {
  if (!contextId || contextId === "search" || contextId === "queue" || contextId === "recap") return null;
  if (contextId === "all") return { kind: "all" };
  if (contextId === "discover") return { kind: "discover" };
  if (contextId.startsWith("album:")) return { kind: "album", key: contextId.slice(6) };
  if (contextId.startsWith("mix:")) return { kind: "mix", index: Number(contextId.slice(4)) };
  return { kind: "playlist", id: contextId };
}
import { Cover, IconButton } from "./common";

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
            <button className="np-cover-btn" onClick={() => set({ recordOpen: true })} title="Open record player">
              <Cover url={meta.coverUrl} seed={track.id} size={56} />
            </button>
            <div className="now-playing-text">
              <button
                className="now-playing-title"
                onClick={() => {
                  const v = contextView(player.contextId);
                  if (v) navigate(v);
                }}
              >
                {meta.title}
              </button>
              <span className="now-playing-artist">{meta.artists.join(", ")}</span>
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
          <Slider value={player.position} max={player.duration} onCommit={seek} />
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
        <IconButton icon="vinyl" label={recordOpen ? "Close record player" : "Record player"} active={recordOpen} size={18} onClick={() => set({ recordOpen: !recordOpen })} />
      </div>
    </footer>
  );
}
