// The playing song's music video in the app: in Now Playing, behind the record, and full screen.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { errText } from "../api";
import { Icon } from "../icons";
import { effectiveMeta, formatDuration } from "../meta";
import { chooseVideoSound, downloadVideo, findVideos, importVideo, watchVideo } from "../musicVideo";
import { showsVideo, usesVideoSound, videoTiming } from "../sound";
import { getAudio, heardNow, next, prev, toggle } from "../player";
import { isManual, manualTime } from "../spin";
import { patchTrack, set, useCurrentTrack, useStore } from "../store";
import type { MatchCandidate, Track } from "../types";
import { videoIdFromUrl } from "../sources";
import { Cover, Modal } from "./common";
import { VideoScreen, type Clock } from "./VideoScreen";
import { editVideo } from "../videoEdits";

const clock = (): Clock => {
  const a = getAudio();
  const m = manualTime();
  return { t: m ?? heardNow(), playing: !a.paused, rate: a.playbackRate || 1, manual: m !== null || isManual() };
};

export function SongVideo({ t, className, height }: { t: Track; className?: string; height?: number }) {
  const ffmpeg = useStore((s) => s.settings.ffmpegPath);
  if (!showsVideo(t)) return null;
  const { offset, clips } = videoTiming(t);
  return <VideoScreen key={t.video} path={t.video} offset={offset} clips={clips} clock={clock} className={className} height={height} ffmpeg={ffmpeg} />;
}

/** Now Playing: the video in place of the cover, with a button to make it fill the screen. */
export function NowPlayingVideo({ t }: { t: Track }) {
  const hidden = useStore((s) => s.recordOpen || s.videoOpen);
  return (
    <div className="np-video" onDoubleClick={() => set({ videoOpen: true })}>
      <Cover url={effectiveMeta(t).coverUrl} seed={t.id} size={0} radius={0} className="np-video-cover" />
      {!hidden && <SongVideo t={t} />}
      <button className="np-video-expand off" onClick={() => watchVideo(t, false)} title="Don't show the video" aria-label="Don't show the video">
        <Icon name="videoOff" size={18} />
      </button>
      <button className="np-video-expand" onClick={() => set({ videoOpen: true })} title="Full screen">
        <Icon name="fullscreen" size={18} />
      </button>
    </div>
  );
}

function VideoOffset({ t }: { t: Track }) {
  if (usesVideoSound(t)) return <div className="vv-offset"><span>Playing with the video's own sound</span><button className="vv-value" onClick={() => chooseVideoSound(t, "song")}>Use the song's</button></div>;
  const v = t.videoOffset ?? 0;
  const by = (d: number) => patchTrack(t.id, editVideo(t, { videoOffset: Math.round(Math.max(-120, Math.min(120, v + d)) * 10) / 10 || undefined }));
  return (
    <div className="vv-offset" title="Move the video earlier or later against the song">
      <span>Video timing</span>
      <button onClick={() => by(-1)}>-1s</button>
      <button onClick={() => by(-0.1)}>-0.1</button>
      <button className="vv-value" onClick={() => patchTrack(t.id, editVideo(t, { videoOffset: undefined }))} title="Back to 0">
        {v > 0 ? "+" : ""}
        {v.toFixed(1)}s
      </button>
      <button onClick={() => by(0.1)}>+0.1</button>
      <button onClick={() => by(1)}>+1s</button>
    </div>
  );
}

export function VideoView() {
  const open = useStore((s) => s.videoOpen);
  const t = useCurrentTrack();
  const show = open && showsVideo(t);
  useEffect(() => {
    if (open && !showsVideo(t)) set({ videoOpen: false }); // the next song has no video
  }, [open, t?.video, t?.videoOff]);
  if (!show) return null;
  return <Screen t={t!} />;
}

function Screen({ t }: { t: Track }) {
  const playing = useStore((s) => s.player.playing);
  const pos = useStore((s) => s.player.position);
  const dur = useStore((s) => s.player.duration);
  const [busy, setBusy] = useState(true);
  const timer = useRef(0);
  const m = effectiveMeta(t);
  const wake = () => {
    setBusy(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setBusy(false), 2600);
  };
  useEffect(() => {
    wake();
    const w = getCurrentWindow();
    // The window goes full screen with it, and back to how it was afterwards.
    let was = true;
    w.isFullscreen()
      .then((f) => {
        was = f;
        if (!f) return w.setFullscreen(true);
      })
      .catch(() => {});
    const key = (e: KeyboardEvent) => e.key === "Escape" && (e.preventDefault(), set({ videoOpen: false }));
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      window.clearTimeout(timer.current);
      if (!was) w.setFullscreen(false).catch(() => {});
    };
  }, []);
  return createPortal(
    <div className={`video-view ${busy || !playing ? "" : "idle"}`} onMouseMove={wake} onDoubleClick={() => set({ videoOpen: false })}>
      <SongVideo t={t} height={720} />
      <div className="vv-bar" onDoubleClick={(e) => e.stopPropagation()}>
        <div className="vv-text">
          <strong>{m.title}</strong>
          <span>{m.artists.join(", ")}</span>
        </div>
        <div className="vv-controls">
          <button onClick={() => prev()} title="Previous">
            <Icon name="prev" size={22} />
          </button>
          <button className="vv-play" onClick={() => toggle()} title={playing ? "Pause" : "Play"}>
            <Icon name={playing ? "pause" : "play"} size={24} />
          </button>
          <button onClick={() => next()} title="Next">
            <Icon name="next" size={22} />
          </button>
          <time>
            {formatDuration(pos * 1000)} / {formatDuration(dur * 1000)}
          </time>
        </div>
        <VideoOffset t={t} />
        <button className="vv-close" onClick={() => set({ videoOpen: false })} title="Leave full screen (Esc)">
          <Icon name="fullscreenExit" size={22} />
        </button>
      </div>
    </div>,
    document.body,
  );
}

export function VideoDialog({ trackId, onClose }: { trackId: string; onClose: () => void }) {
  const t = useStore((s) => s.library.tracks[trackId]);
  const m = t ? effectiveMeta(t) : null;
  const [search, setSearch] = useState(m ? `${m.artists[0] ?? ""} ${m.title} official music video` : "");
  const [results, setResults] = useState<MatchCandidate[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState("");
  const look = async () => {
    if (!t) return;
    setBusy(true);
    setError(null);
    try {
      setResults(await findVideos(t, search));
    } catch (e) {
      setError(errText(e));
    }
    setBusy(false);
  };
  useEffect(() => void look(), []);
  if (!t || !m) return null;
  const pick = (id: string) => {
    onClose();
    downloadVideo(t, id);
  };
  return (
    <Modal title={`Music video for ${m.title}`} onClose={onClose} width={680}>
      <form className="input-row" onSubmit={(e) => (e.preventDefault(), look())}>
        <input className="text-input" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button className="btn outline" disabled={busy}>
          <Icon name={busy ? "spinner" : "search"} size={16} />
          <span>Search</span>
        </button>
      </form>
      {error && (
        <div className="form-error">
          <Icon name="alert" size={16} />
          <span>{error}</span>
        </div>
      )}
      <div className="pick-list results">
        {results?.map((c) => (
          <button key={c.videoId} className="pick-item" onClick={() => pick(c.videoId)}>
            <Cover url={c.thumbnail} seed={c.videoId} size={44} icon="video" />
            <div className="pick-text">
              <strong>{c.title}</strong>
              <small>
                {c.channel ?? "Unknown channel"} · {c.durationSec ? formatDuration(c.durationSec * 1000) : "--:--"}
              </small>
            </div>
            <Icon name="download" size={18} />
          </button>
        ))}
        {results && !results.length && <p className="form-hint">Nothing found. Try other words, or paste a link below.</p>}
      </div>
      <form
        className="input-row"
        onSubmit={(e) => {
          e.preventDefault();
          const id = videoIdFromUrl(link);
          if (id) pick(id);
          else setError("That isn't a YouTube link.");
        }}
      >
        <input className="text-input" placeholder="Or paste a YouTube link" value={link} onChange={(e) => setLink(e.target.value)} />
        <button className="btn outline" disabled={!link.trim()}>
          Download
        </button>
      </form>
      <button className="btn plain small" onClick={() => (onClose(), importVideo(t))}>
        <Icon name="import" size={14} /> Use a video file from this computer
      </button>
      <p className="form-hint">Saved in a "Music videos" folder in your music folder, at up to 720p. The song's own sound plays, unless the video is more than 5 seconds shorter than the song. You can choose either one afterwards.</p>
    </Modal>
  );
}
