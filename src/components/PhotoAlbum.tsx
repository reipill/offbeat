// Photo album view: a playlist's folder of pictures shown as a little stack of prints on a
// leather backdrop. The front photo bounces to the music, a bar visualizer glows underneath,
// and the pages turn on the beat (every N beats, lined up to 4/4 measures). Drag a photo to
// tilt it in 3D; it springs back when you let go. Scroll to zoom. The leather takes the photo's
// main color and the visualizer its second color. Pictures are read straight from the folder.
// Videos in the folder play (muted) when they're the front photo: either turning on the beat like
// photos and resuming where they left off, or playing to the end (Settings: photoVideoMode).
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, errText } from "../api";
import { Icon } from "../icons";
import { liveActive, liveBands } from "../live";
import { getAudio, playList } from "../player";
import { rng } from "../mixes";
import { get, set, updateSettings, useStore } from "../store";
import { convertFileSrc } from "@tauri-apps/api/core";

const BEATS_PER_MEASURE = 4;
const FLIP_CHOICES = [4, 8, 16, 32];

export function PhotoAlbumView() {
  const open = useStore((s) => s.photoAlbumOpen);
  // Stay mounted briefly after closing so the exit animation can play.
  const [shown, setShown] = useState<string | null>(open);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (open) {
      setShown(open);
      setClosing(false);
      return;
    }
    if (!shown) return;
    setClosing(true);
    const id = window.setTimeout(() => (setShown(null), setClosing(false)), 480);
    return () => window.clearTimeout(id);
  }, [open]);
  if (!shown) return null;
  return <Album playlistId={shown} closing={closing} />;
}

/** The playing song's tempo (120 when it hasn't been measured). */
function currentBpm(): number {
  const s = get();
  const id = s.player.queue[s.player.index];
  return (id ? s.library.tracks[id]?.bpm : undefined) || 120;
}

/** The beat the song is on right now (fractional), from the playing song's BPM. */
function currentBeat(): number {
  const s = get();
  const id = s.player.queue[s.player.index];
  const t = id ? s.library.tracks[id] : undefined;
  const offset = t?.beatOffset ?? 0;
  return (getAudio().currentTime - offset) / (60 / currentBpm());
}

const VIDEO = /\.(mp4|webm|mov|m4v)$/i;
const isVideo = (file: string) => VIDEO.test(file);
/** Where each video was left ("beat" mode resumes it there next time it comes round). */
const videoTimes = new Map<string, number>();

/** The first beat of the next measure, then N beats on from there. */
function nextFlipFrom(beat: number, every: number) {
  return Math.ceil(beat / BEATS_PER_MEASURE) * BEATS_PER_MEASURE + every;
}

/** Opens a playlist's photo album, starting the playlist unless it's already playing. */
export function openPhotoAlbum(playlistId: string) {
  const s = get();
  const p = s.library.playlists.find((x) => x.id === playlistId);
  if (!p) return;
  if (!(s.player.contextId === p.id && s.player.playing)) playList(p.id, p.entries.map((e) => e.trackId));
  set({ photoAlbumOpen: p.id, recordOpen: false });
}

// ------------------------------------------------------------------ photo preparation

export interface PhotoInfo {
  /** What to show: a screen-sized copy, or the original file (GIFs, videos, or if the copy failed). */
  src: string;
  ratio: number;
  colors: [string, string] | null;
  video?: boolean;
}

let worker: Worker | null = null;
let jobId = 0;
const jobs = new Map<number, (r: { ratio?: number; colors?: [string, string] | null; blob?: Blob | null; error?: string }) => void>();
const infos = new Map<string, Promise<PhotoInfo>>();
const blobUrls = new Map<string, string>();

/** Longest side for the shown copy: enough for this screen, not more. */
function displayMax() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  return Math.min(2400, Math.round(Math.max(window.innerWidth, window.innerHeight) * dpr));
}

function photoWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("../photo.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e) => {
      jobs.get(e.data.id)?.(e.data);
      jobs.delete(e.data.id);
    };
  }
  return worker;
}

/** A video's shape and colors (from a frame a second in). The video itself is shown as is. */
function videoInfo(file: string): Promise<PhotoInfo> {
  const src = convertFileSrc(file);
  return new Promise<PhotoInfo>((resolve) => {
    const v = document.createElement("video");
    let done = false;
    const finish = (ratio: number, colors: [string, string] | null) => {
      if (done) return;
      done = true;
      v.removeAttribute("src");
      v.load();
      resolve({ src, ratio, colors, video: true });
    };
    const ratioOf = () => (v.videoWidth && v.videoHeight ? v.videoWidth / v.videoHeight : 16 / 9);
    v.muted = true;
    v.preload = "auto";
    // Needed to read a frame's colors; Tauri's asset protocol sends CORS headers.
    v.crossOrigin = "anonymous";
    v.onerror = () => finish(16 / 9, null);
    v.onloadedmetadata = () => {
      v.currentTime = Math.min(1, (v.duration || 0) / 2);
    };
    v.onseeked = async () => {
      try {
        const frame = await createImageBitmap(v, { resizeWidth: 40, resizeHeight: 40 });
        const id = ++jobId;
        jobs.set(id, (r) => finish(ratioOf(), r.colors ?? null));
        photoWorker().postMessage({ id, frame }, [frame]);
      } catch {
        finish(ratioOf(), null);
      }
    };
    window.setTimeout(() => finish(v.readyState ? ratioOf() : 16 / 9, null), 8000);
    v.src = src;
  });
}

/** Gets a photo ready (in a worker): its size, colors and a light copy to show. Cached. */
function photoInfo(file: string): Promise<PhotoInfo> {
  let p = infos.get(file);
  if (p) return p;
  const original = convertFileSrc(file);
  p = isVideo(file)
    ? videoInfo(file)
    : new Promise<PhotoInfo>((resolve) => {
    try {
      const worker = photoWorker();
      const id = ++jobId;
      jobs.set(id, (r) => {
        if (r.error) return resolve({ src: original, ratio: 4 / 3, colors: null });
        let src = original;
        if (r.blob) {
          src = URL.createObjectURL(r.blob);
          blobUrls.set(file, src);
        }
        resolve({ src, ratio: r.ratio ?? 4 / 3, colors: r.colors ?? null });
      });
      worker.postMessage({ id, url: original, max: displayMax(), shrink: !/\.gif$/i.test(file) });
    } catch {
      resolve({ src: original, ratio: 4 / 3, colors: null });
    }
  });
  infos.set(file, p);
  // Keep memory in check: forget the oldest prepared photos.
  if (infos.size > 40) {
    const old = infos.keys().next().value!;
    infos.delete(old);
    const url = blobUrls.get(old);
    if (url) window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    blobUrls.delete(old);
  }
  return p;
}

/**
 * The leather's color: two plain gradient layers, and a new color fades in by opacity only
 * (cheap for the GPU). The leather grain itself sits on top and never repaints.
 */
function LeatherTint({ color }: { color?: string }) {
  const [layers, setLayers] = useState<{ a?: string; b?: string; top: "a" | "b" }>({ top: "a" });
  useEffect(() => {
    if (!color) return;
    setLayers((l) => {
      const cur = l.top === "a" ? l.a : l.b;
      if (cur === color) return l;
      return l.top === "a" ? { ...l, b: color, top: "b" } : { ...l, a: color, top: "a" };
    });
  }, [color]);
  const style = (c?: string) => (c ? ({ ["--tint" as any]: c } as React.CSSProperties) : undefined);
  return (
    <>
      <div className="pa-tint" style={style(layers.a)} data-on={layers.top === "a"} />
      <div className="pa-tint" style={style(layers.b)} data-on={layers.top === "b"} />
    </>
  );
}

function Album({ playlistId, closing }: { playlistId: string; closing: boolean }) {
  // Only what's needed from the playlist, so downloads elsewhere don't redraw the album.
  const playlistName = useStore((s) => s.library.playlists.find((p) => p.id === playlistId)?.name);
  const albumDir = useStore((s) => s.library.playlists.find((p) => p.id === playlistId)?.photoAlbum);
  const shuffle = useStore((s) => s.settings.photoShuffle);
  const every = useStore((s) => s.settings.photoFlipBeats);
  const videoMode = useStore((s) => s.settings.photoVideoMode) ?? "beat";
  const playing = useStore((s) => s.player.playing);
  const trackId = useStore((s) => s.player.queue[s.player.index]);
  const [files, setFiles] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pos, setPos] = useState(0);
  const [seed] = useState(() => String(Math.random()));
  const [zoom, setZoom] = useState(1);
  const [info, setInfo] = useState<Record<string, PhotoInfo>>({});
  const [colors, setColors] = useState<[string, string] | null>(null);
  const [box, setBox] = useState({ w: 800, h: 600 });
  const stage = useRef<HTMLDivElement>(null);
  /** Each photo gets its own small random tilt when it first joins the stack. */
  const rots = useRef(new Map<number, number>());
  const rotFor = (key: number) => {
    let r = rots.current.get(key);
    if (r === undefined) {
      r = (Math.random() * 2 - 1) * 8;
      if (Math.abs(r) < 1.5) r = r < 0 ? -1.5 : 1.5;
      rots.current.set(key, r);
      if (rots.current.size > 60) rots.current.delete(rots.current.keys().next().value!);
    }
    return r;
  };
  /** The visualizer's color: eases toward the photo's second color (read each frame, no style lookups). */
  const vizTarget = useRef<[number, number, number]>([232, 48, 42]);
  const root = useRef<HTMLDivElement>(null);

  const canvas = useRef<HTMLCanvasElement>(null);
  const bounce = useRef<HTMLDivElement>(null);
  const nextFlip = useRef<number>(Number.POSITIVE_INFINITY);
  const held = useRef(false);
  const lastBeat = useRef(0);
  /** The front card's video, if it's a video. */
  const frontVideo = useRef<HTMLVideoElement | null>(null);
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);

  const close = () => set({ photoAlbumOpen: null });

  useEffect(() => {
    if (!albumDir) return;
    let alive = true;
    api
      .listImages(albumDir)
      .then((l) => alive && setFiles(l))
      .catch((e) => alive && setError(errText(e)));
    return () => {
      alive = false;
    };
  }, [albumDir]);

  const order = useMemo(() => {
    if (!files) return [];
    if (!shuffle) return files;
    const r = rng(seed);
    const a = [...files];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }, [files, shuffle, seed]);
  const n = order.length;
  const hasVideos = useMemo(() => order.some(isVideo), [order]);
  const at = (k: number) => order[((k % n) + n) % n];

  // Photos on screen and the next few get prepared in the worker ahead of time, so turning a
  // page shows an image that's already small and decoded.
  useEffect(() => {
    if (!n) return;
    let alive = true;
    for (const k of [0, 1, 2, -1, 3, 4]) {
      const f = at(pos + k);
      if (!f || info[f]) continue;
      photoInfo(f).then((i) => {
        if (!alive) return;
        if (i.video) return void setInfo((m) => (m[f] ? m : { ...m, [f]: i }));
        // Decode before it's shown, so the swap doesn't stall a frame.
        const img = new Image();
        img.src = i.src;
        img.decode().catch(() => {}).finally(() => alive && setInfo((m) => (m[f] ? m : { ...m, [f]: i })));
      });
    }
    return () => {
      alive = false;
    };
  }, [pos, n, order]);

  const reschedule = () => {
    nextFlip.current = nextFlipFrom(currentBeat(), every);
  };
  useEffect(reschedule, [every, trackId]);

  const flip = (dir: 1 | -1, manual = false) => {
    if (n < 2) return;
    setPos((p) => p + dir);
    if (manual) reschedule();
  };

  // The stage's size: photos are as big as fits, keeping their own shape.
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Leather takes the photo's main color, the visualizer its second color.
  const front = n ? at(pos) : undefined;
  const frontColors = front ? info[front]?.colors : null;
  useEffect(() => {
    if (!frontColors) return;
    setColors(frontColors);
    const h = frontColors[1].replace("#", "");
    vizTarget.current = [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }, [frontColors]);

  // The front video plays (muted); the one leaving is paused, and in "beat" mode its spot is kept
  // so it picks up there next time it comes round. "full" mode starts videos from the beginning.
  const frontIsVideo = !!(front && info[front]?.video);
  useEffect(() => {
    const v = frontVideo.current;
    const file = front;
    if (!v || !file || !frontIsVideo) return;
    const mode = videoMode;
    const start = () => {
      const t = mode === "beat" ? videoTimes.get(file) ?? 0 : 0;
      try {
        v.currentTime = Number.isFinite(v.duration) && t < v.duration - 0.2 ? t : 0;
      } catch {
        /* not seekable yet */
      }
      v.play().catch(() => {});
    };
    // Played through but not turned yet (the music is paused): go round again.
    const onEnded = () => {
      v.currentTime = 0;
      v.play().catch(() => {});
    };
    v.addEventListener("ended", onEnded);
    if (v.readyState >= 1) start();
    else v.addEventListener("loadedmetadata", start, { once: true });
    return () => {
      v.removeEventListener("ended", onEnded);
      v.removeEventListener("loadedmetadata", start);
      if (mode === "beat") videoTimes.set(file, v.currentTime);
      v.pause();
    };
  }, [pos, front, frontIsVideo, videoMode]);

  // Keyboard: arrows turn pages, Esc closes.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      else if (e.key === "ArrowRight") flip(1, true);
      else if (e.key === "ArrowLeft") flip(-1, true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Every frame: turn the page on the beat, bounce the photos and draw the visualizer.
  useEffect(() => {
    let raf = 0;
    let bands: Float32Array = new Float32Array(0);
    let heights = new Float32Array(0);
    const rgb: [number, number, number] = [...vizTarget.current];
    let grad: CanvasGradient | null = null;
    const frame = () => {
      const live = liveActive(get().player.playing);
      // Beat clock.
      const beat = currentBeat();
      const prevBeat = lastBeat.current;
      if (beat < prevBeat - 0.5 || beat > prevBeat + 8) nextFlip.current = nextFlipFrom(beat, get().settings.photoFlipBeats);
      lastBeat.current = beat;
      const v = frontVideo.current;
      if (v && get().settings.photoVideoMode === "full") {
        // A video playing through: turn on the last beat before it ends (no beat after this one
        // would come before the end), then carry on with the usual beat count.
        const beatSec = 60 / currentBpm();
        const onBeat = Math.floor(beat) > Math.floor(prevBeat) && beat - prevBeat < 1;
        const left = v.duration - v.currentTime;
        if (live && !held.current && onBeat && Number.isFinite(left) && left < beatSec) {
          nextFlip.current = nextFlipFrom(beat, get().settings.photoFlipBeats);
          setPos((p) => p + 1);
        }
      } else if (live && !held.current && beat >= nextFlip.current) {
        nextFlip.current += get().settings.photoFlipBeats;
        setPos((p) => p + 1);
      }

      bands = liveBands(48, bands);
      // Bounce: on each new beat (from the song's BPM) the stack bumps up and shakes, then
      // settles. Only the beat moves it, not the loudness of the audio. No BPM yet: it stays still.
      const frac = beat - Math.floor(beat);
      const e = live && get().library.tracks[get().player.queue[get().player.index]]?.bpm ? Math.exp(-frac * 7) : 0;
      // Held: the stack stays still. Moving its parent every frame while the photo is tilted in 3D
      // makes macOS redraw the tilted layer each frame, which showed as ghosting and flicker.
      if (bounce.current && !held.current) {
        const t = performance.now() / 1000;
        const shake = e * 1.4;
        bounce.current.style.transform = `translateY(${-e * 10}px) scale(${1 + e * 0.035}) rotate(${Math.sin(t * 31) * shake}deg) translateX(${Math.sin(t * 23) * shake * 2}px)`;
      }

      // Bars along the bottom, mirrored from the middle, edge to edge with no gaps.
      const c = canvas.current;
      if (c) {
        const dpr = 1; // soft glow: full resolution isn't needed
        const W = c.clientWidth;
        const H = c.clientHeight;
        if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
          c.width = Math.round(W * dpr);
          c.height = Math.round(H * dpr);
          grad = null;
        }
        const ctx = c.getContext("2d")!;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, W, H);
        const count = 64;
        if (heights.length !== count) heights = new Float32Array(count);
        const tgt = vizTarget.current;
        let moved = false;
        for (let i = 0; i < 3; i++) {
          const d = tgt[i] - rgb[i];
          if (Math.abs(d) > 0.5) (rgb[i] += d * 0.06), (moved = true);
        }
        if (moved || !grad) {
          const col = `${Math.round(rgb[0])},${Math.round(rgb[1])},${Math.round(rgb[2])}`;
          grad = ctx.createLinearGradient(0, H, 0, H * 0.2);
          grad.addColorStop(0, `rgba(${col},0.9)`);
          grad.addColorStop(1, `rgba(${col},0)`);
        }
        ctx.fillStyle = grad;
        const bw = W / count;
        ctx.beginPath();
        for (let i = 0; i < count; i++) {
          const k = Math.abs(i - (count - 1) / 2) / (count / 2);
          const v = live ? bands[Math.min(47, Math.floor(k * 47))] ?? 0 : 0;
          heights[i] += (v - heights[i]) * (v > heights[i] ? 0.5 : 0.12);
          const h = Math.max(3, heights[i] * H * 0.7);
          // Each bar slightly overlaps the next so there's never a seam between them.
          ctx.rect(Math.floor(i * bw), H - h, Math.ceil(bw) + 1, h);
        }
        ctx.fill();
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Dragging tilts the front photo in 3D; letting go springs it back and restarts the beat
  // count. Done straight on the element (no re-render per mouse move).
  const frontInner = () => stage.current?.querySelector<HTMLElement>('.pa-card[data-slot="0"] .pa-card-inner') ?? null;
  // At most one tilt per frame (mouse moves can come faster than the screen draws).
  const tiltRaf = useRef(0);
  const tiltWant = useRef<{ x: number; y: number; isHeld: boolean } | null>(null);
  const applyTilt = (x: number, y: number, isHeld: boolean) => {
    tiltWant.current = { x, y, isHeld };
    if (tiltRaf.current) return;
    tiltRaf.current = requestAnimationFrame(() => {
      tiltRaf.current = 0;
      const w = tiltWant.current;
      const el = frontInner();
      if (!w || !el) return;
      el.classList.toggle("held", w.isHeld);
      el.style.transform = `rotateX(${w.x.toFixed(2)}deg) rotateY(${w.y.toFixed(2)}deg)`;
      el.style.setProperty("--gx", `${(50 + w.y * 1.2).toFixed(1)}%`);
      el.style.setProperty("--gy", `${(30 - w.x * 1.2).toFixed(1)}%`);
    });
  };
  useEffect(() => () => cancelAnimationFrame(tiltRaf.current), []);
  const onDown = (e: React.PointerEvent) => {
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, moved: false };
    held.current = true;
    applyTilt(0, 0, true);
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 5) d.moved = true;
    const clamp = (v: number) => Math.max(-55, Math.min(55, v));
    applyTilt(clamp(-dy * 0.35), clamp(dx * 0.35), true);
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    held.current = false;
    applyTilt(0, 0, false);
    if (d && !d.moved) flip(1, true);
    else reschedule();
  };

  const cards = n ? [-1, 0, 1, 2].filter((k) => k < n || k === -1) : [];
  // Size for a photo of this shape: as big as fits the stage (times the zoom), frame included.
  const sizeFor = (file: string) => {
    const r = info[file]?.ratio ?? 4 / 3;
    const maxW = box.w * 0.78 * zoom;
    const maxH = box.h * 0.86 * zoom;
    const pad = 14;
    const bottom = 44;
    let w = maxW;
    let h = (w - pad * 2) / r + pad + bottom;
    if (h > maxH) {
      h = maxH;
      w = (h - pad - bottom) * r + pad * 2;
    }
    return { width: Math.round(w), height: Math.round(h) };
  };
  return (
    <div
      ref={root}
      className={`photo-album ${closing ? "closing" : ""}`}
    >
      <LeatherTint color={colors?.[0]} />
      <div className="pa-leather" />
      <div className="pa-stitch" />
      <canvas ref={canvas} className="pa-viz" />

      <div className="pa-top">
        <div className="pa-title">
          <Icon name="photos" size={18} />
          <span>{playlistName ?? "Photo album"}</span>
        </div>
        <button className="pa-close" onClick={close} title="Close (Esc)">
          <Icon name="close" size={22} />
        </button>
      </div>

      <div
        className="pa-stage"
        ref={stage}
        onWheel={(e) => setZoom((z) => Math.min(1.8, Math.max(0.45, z * (e.deltaY < 0 ? 1.08 : 1 / 1.08))))}
        onDoubleClick={() => setZoom(1)}
      >
        {error ? (
          <div className="pa-empty">
            <Icon name="alert" size={28} />
            <p>{error}</p>
          </div>
        ) : files && !files.length ? (
          <div className="pa-empty">
            <Icon name="image" size={32} />
            <p>This folder has no pictures yet. Add PNG, JPG, WEBP or GIF files (or MP4, WEBM or MOV videos) to it.</p>
          </div>
        ) : (
          <div className="pa-bounce" ref={bounce}>
            {cards.map((k) => {
              const key = pos + k;
              const file = at(key);
              if (!file) return null;
              const isFront = k === 0;
              return (
                <div key={key} className="pa-card" data-slot={k} style={{ ...sizeFor(file), ["--rot" as any]: `${rotFor(key)}deg` }}>
                  <div
                    className="pa-card-inner"
                    onPointerDown={isFront ? onDown : undefined}
                    onPointerMove={isFront ? onMove : undefined}
                    onPointerUp={isFront ? onUp : undefined}
                    onPointerCancel={isFront ? onUp : undefined}
                  >
                    {!info[file] ? (
                      <div className="pa-loading" />
                    ) : info[file].video ? (
                      <video
                        ref={isFront ? (el) => void (frontVideo.current = el) : undefined}
                        src={info[file].src}
                        muted
                        playsInline
                        preload="auto"
                        loop={videoMode === "beat"}
                        draggable={false}
                      />
                    ) : (
                      <img decoding="async" src={info[file].src} alt="" draggable={false} />
                    )}
                    <span className="pa-glare" />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="pa-controls" onPointerDown={(e) => e.stopPropagation()}>
        <button className="pa-btn" onClick={() => flip(-1, true)} title="Previous photo" disabled={n < 2}>
          <Icon name="chevronLeft" size={22} />
        </button>
        <span className="pa-count">{n ? `${(((pos % n) + n) % n) + 1} / ${n}` : files ? "0" : "…"}</span>
        <button className="pa-btn" onClick={() => flip(1, true)} title="Next photo" disabled={n < 2}>
          <Icon name="chevronRight" size={22} />
        </button>
        <span className="pa-sep" />
        <button className={`pa-btn ${shuffle ? "on" : ""}`} onClick={() => updateSettings({ photoShuffle: !shuffle })} title={shuffle ? "Shuffle on" : "Shuffle off"}>
          <Icon name="shuffle" size={18} />
        </button>
        <span className="pa-sep" />
        <span className="pa-label">Turn every</span>
        <div className="seg pa-seg">
          {FLIP_CHOICES.map((b) => (
            <button key={b} className={every === b ? "on" : ""} onClick={() => updateSettings({ photoFlipBeats: b })}>
              {b}
            </button>
          ))}
        </div>
        <span className="pa-label">beats</span>
        {hasVideos && (
          <>
            <span className="pa-sep" />
            <span className="pa-label">Videos</span>
            <div className="seg pa-seg">
              <button className={videoMode === "beat" ? "on" : ""} onClick={() => updateSettings({ photoVideoMode: "beat" })} title="Turn on the beat like photos, and pick up where they left off next time">
                On beat
              </button>
              <button className={videoMode === "full" ? "on" : ""} onClick={() => updateSettings({ photoVideoMode: "full" })} title="Play to the end, turning on the last beat before it finishes">
                Play through
              </button>
            </div>
          </>
        )}
        {zoom !== 1 && (
          <button className="pa-zoom" onClick={() => setZoom(1)} title="Reset zoom">
            {Math.round(zoom * 100)}%
          </button>
        )}
        {!playing && <span className="pa-hint">Paused: pages turn with the music</span>}
      </div>
    </div>
  );
}
