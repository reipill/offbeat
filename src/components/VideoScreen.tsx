// A music video that follows the song: it plays along silently, stops when the song stops, and is
// stepped to wherever the record is while it's being scratched (backwards too).
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { IS_LINUX } from "../audiofile";
import { videoTime, type VideoClip } from "../sound";
import { videoUrl } from "../videoFile";

export interface Clock {
  /** Where the song is, seconds. */
  t: number;
  playing: boolean;
  rate: number;
  /** The record is being moved by hand. */
  manual: boolean;
}

interface Props {
  path: string;
  offset?: number;
  clips?: VideoClip[];
  clock: () => Clock;
  className?: string;
  /** Lines of picture needed (only matters where pictures come from FFmpeg). */
  height?: number;
  /** FFmpeg set by hand in Settings, if any. */
  ffmpeg?: string;
}

/**
 * Linux's web view plays videos through whatever GStreamer has installed, which often fails or
 * hangs, so there (and anywhere the normal player gives up) FFmpeg supplies the pictures.
 */
export function VideoScreen(p: Props) {
  const [failed, setFailed] = useState(IS_LINUX);
  return failed ? <PictureScreen {...p} /> : <PlayerScreen {...p} onFail={() => setFailed(true)} />;
}

const FPS = 24;
const BATCH = 2;
const PER = FPS * BATCH;
const KEEP = 8;

const late = new WeakMap<Element, boolean>();
const hidden = (el: Element) => late.get(el) ?? false;
/** Takes the picture away only once it's been gone for a moment, so a brief gap doesn't blink. */
function lateHide(el: Element) {
  let since = 0;
  return (gone: boolean) => {
    if (!gone) {
      since = 0;
      late.set(el, false);
      return;
    }
    since ||= performance.now();
    if (performance.now() - since > 200) {
      late.set(el, true);
      el.classList.add("out");
    }
  };
}

function PictureScreen({ path, offset = 0, clips, clock, className, height = 480, ffmpeg }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef({ clock, offset, clips });
  live.current = { clock, offset, clips };
  useEffect(() => {
    const canvas = ref.current!;
    const c = canvas.getContext("2d")!;
    /** Batches of two seconds, most recently used last. */
    const have = new Map<number, Blob[]>();
    let end = Infinity; // first batch past the end of the video
    /** Reading failed: tried again a few times before giving up on the rest. */
    let fails = 0;
    let waitUntil = 0;
    let loading = -1;
    let alive = true;
    let shown = -1;
    let decoding = false;
    let last = 0;
    let raf = 0;
    const load = (b: number) => {
      if (loading >= 0 || performance.now() < waitUntil || b < 0 || b >= end || have.has(b)) return;
      loading = b;
      invoke<ArrayBuffer>("video_frames", { path, batch: b, height, ffmpeg: ffmpeg?.trim() || null })
        .then((buf) => {
          const v = new DataView(buf);
          const n = buf.byteLength >= 4 ? v.getUint32(0, true) : 0;
          if (!n) return void (end = Math.min(end, b));
          const list: Blob[] = [];
          let at = 4;
          for (let i = 0; i < n; i++) {
            const len = v.getUint32(at, true);
            list.push(new Blob([new Uint8Array(buf, at + 4, len)], { type: "image/jpeg" }));
            at += 4 + len;
          }
          have.set(b, list);
          fails = 0;
          while (have.size > KEEP) have.delete(have.keys().next().value!);
        })
        .catch(() => {
          if (++fails >= 4) end = Math.min(end, b);
          waitUntil = performance.now() + 700;
        })
        .finally(() => (loading = -1));
    };
    const hide = lateHide(canvas);
    const step = () => {
      raf = requestAnimationFrame(step);
      const now = live.current.clock();
      const at = (s: number) => videoTime(s, live.current.offset, live.current.clips);
      const t = at(now.t);
      if (!Number.isFinite(t)) return hide(true);
      const f = Math.floor(t * FPS);
      const b = Math.floor(f / PER);
      if (t < 0 || b >= end) return hide(true);
      const back = f < last;
      if (f !== last) last = f;
      const list = have.get(b);
      if (!list) return load(b);
      have.delete(b);
      have.set(b, list);
      // The batch that's next in the direction it's moving.
      const near = f % PER;
      if (back && near < PER * 0.75) load(b - 1);
      else if (near > PER * 0.35) {
        // What plays next, which can be another part of the video.
        const soon = at(now.t + 1.2);
        const n = Number.isFinite(soon) ? Math.floor((soon * FPS) / PER) : b + 1;
        load(have.has(n) || n < 0 ? b + 1 : n);
      }
      // A batch can come out a few pictures short: its last one stays. Much shorter is the end of the video.
      const pic = list[near] ?? (list.length > PER * 0.8 ? list[list.length - 1] : undefined);
      if (!pic) return hide(true);
      hide(false);
      if (f === shown) return void canvas.classList.remove("out");
      if (decoding) return;
      decoding = true;
      createImageBitmap(pic)
        .then((img) => {
          if (!alive) return img.close();
          if (canvas.width !== img.width || canvas.height !== img.height) {
            canvas.width = img.width;
            canvas.height = img.height;
          }
          c.drawImage(img, 0, 0);
          img.close();
          shown = f;
          canvas.dataset.t = (f / FPS).toFixed(2);
          canvas.classList.toggle("out", hidden(canvas));
        })
        .catch(() => {})
        .finally(() => (decoding = false));
    };
    raf = requestAnimationFrame(step);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, [path, height, ffmpeg]);
  return <canvas ref={ref} className={`song-video out ${className ?? ""}`} />;
}

function PlayerScreen({ path, offset = 0, clips, clock, className, onFail }: Props & { onFail: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const live = useRef({ clock, offset, clips });
  live.current = { clock, offset, clips };
  useEffect(() => {
    let alive = true;
    setUrl(null);
    videoUrl(path).then((u) => alive && setUrl(u)).catch(() => alive && onFail());
    return () => void (alive = false);
  }, [path]);
  useEffect(() => {
    const v = ref.current;
    if (!v || !url) return;
    if (v.getAttribute("src") !== url) v.src = url;
    let raf = 0;
    let lastSeek = 0;
    const hide = lateHide(v);
    /** A picture has been decoded: before that the video is black. */
    let ready = false;
    const seek = (t: number) => {
      lastSeek = performance.now();
      v.currentTime = t;
    };
    const step = () => {
      raf = requestAnimationFrame(step);
      const d = v.duration;
      if (!Number.isFinite(d) || v.readyState < 1) return;
      const c = live.current.clock();
      const at = videoTime(c.t, live.current.offset, live.current.clips);
      // Before the video starts or after it ends, the cover shows instead.
      const out = at < -0.05 || at > d - 0.05;
      ready ||= v.readyState >= 2 && !v.seeking;
      hide(out || !ready);
      if (!out && ready) v.classList.remove("out");
      const want = Math.min(Math.max(0, at), Math.max(0, d - 0.06));
      if (c.manual || out || !c.playing) {
        if (!v.paused) v.pause();
        // One step at a time: the next goes out when the last one is on screen.
        if (!v.seeking && Math.abs(v.currentTime - want) > 0.03) seek(want);
        return;
      }
      if (v.paused) {
        if (Math.abs(v.currentTime - want) > 0.15) seek(want);
        v.play().catch(() => {});
        return;
      }
      const drift = v.currentTime - want;
      if (!v.seeking && performance.now() - lastSeek > (Math.abs(drift) > 2 ? 250 : 1500) && Math.abs(drift) > 0.5) seek(want + 0.08);
      // Small differences are made up by playing a touch faster or slower.
      const fix = Math.abs(drift) < 0.04 ? 0 : Math.max(-0.12, Math.min(0.12, -drift * 0.5));
      const rate = Math.max(0.1, Math.min(4, c.rate * (1 + fix)));
      if (Math.abs(v.playbackRate - rate) > 0.015) v.playbackRate = rate;
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      v.pause();
      v.removeAttribute("src");
      v.load();
    };
  }, [url]);
  if (!url) return null;
  return <video ref={ref} className={`song-video out ${className ?? ""}`} src={url} muted playsInline preload="auto" disablePictureInPicture onError={onFail} />;
}
