// Makes the mixtape's video: draws the frames here, and FFmpeg (on the Rust side) joins them with
// the songs. Each song needs only a couple of seconds of frames, which are then repeated.
import { invoke } from "@tauri-apps/api/core";
import { effectiveMeta } from "../../src/meta";
import { lengthOf, sidesOf } from "./tapes";
import { get } from "../../src/store";
import { builtInSticker } from "../../src/stickerArt";
import { drawScene, type Scene, type StickerImages } from "./tapeDraw";
import type { Mixtape, Track } from "../../src/types";

const FPS = 30; // the same in mixtape.rs
/** Reels turn 180° per 60-frame loop: they look the same every 60°, so loops join up. */
const DEG = 3;
const LEAD = 20;
const LOOP = 60;
/** The label writes itself, quickly, as the first song starts. */
const WRITE_FROM = 8;
const WRITE_MAX = 1.6 * FPS;

export interface VideoOptions {
  shape: "wide" | "tall";
  /** Seconds of each song, or null for whole songs. */
  clip: number | null;
}

export async function loadStickers(arts: string[]): Promise<StickerImages> {
  const out: StickerImages = new Map();
  await Promise.all(
    [...new Set(arts)].map(async (art) => {
      let made: string | undefined;
      try {
        const builtIn = builtInSticker(art);
        const src = builtIn ?? (made = URL.createObjectURL(new Blob([await invoke<ArrayBuffer>("image_bytes_of", { src: art })])));
        const img = new Image();
        img.src = src;
        await img.decode();
        out.set(art, img);
      } catch {
        /* a sticker whose file is gone is left out */
      } finally {
        if (made) URL.revokeObjectURL(made);
      }
    }),
  );
  return out;
}

const ease = (t: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);
/** Eases in and out, but keeps an even pace through the middle. */
const smooth = (t: number) => t * 0.6 + t * t * (3 - 2 * t) * 0.4;
const span = (f: number, from: number, to: number) => Math.min(1, Math.max(0, (f - from) / (to - from)));

let running = 0;
export function cancelVideo() {
  running++;
  invoke("mixtape_cancel").catch(() => {});
}

export async function exportVideo(m: Mixtape, opts: VideoOptions, onProgress: (p: number) => void): Promise<string> {
  const mine = ++running;
  const check = () => {
    if (mine !== running) throw new Error("cancelled");
  };
  const { a, b } = sidesOf(m);
  if (!a.length) throw new Error("Add a song first.");
  const ffmpeg = get().settings.ffmpegPath.trim() || null;
  const images = await loadStickers(m.stickers.map((s) => s.art));
  const [W, H] = opts.shape === "wide" ? [1280, 720] : [720, 1280];
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext("2d", { alpha: false })!;

  // What happens, in order.
  const hasInk = m.strokes.length > 0 || !!m.typed?.trim();
  const writeLen = hasInk ? Math.min(WRITE_MAX, Math.round((0.8 + m.strokes.length * 0.08) * FPS)) : 0;
  // The stickers all go on in one quick run, half a second however many there are.
  const stickFrom = 15;
  const each = 8;
  const gap = Math.min(3, 12 / Math.max(1, m.stickers.length));
  const introLen = m.stickers.length ? Math.ceil(stickFrom + gap * (m.stickers.length - 1) + each) + 8 : 24;
  interface Seg {
    lead: number;
    loop: number;
    total: number;
    draw: (f: number) => Scene;
    clip: { path: string | null; start: number; seconds: number };
  }
  const look = (side: "A" | "B", played: number, f: number): Scene["look"] => ({ tape: m, side, played, angle: (f * DEG) % 360, images });
  const segs: Seg[] = [
    {
      lead: introLen,
      loop: 0,
      total: introLen,
      draw: (f) => {
        const land = span(f, 0, 14);
        return {
          name: m.name,
          drop: -(1 - ease(land)) * 0.9,
          tilt: (1 - ease(land)) * -9 + (f >= 14 && f < 22 ? Math.sin((f - 14) * 1.1) * (22 - f) * 0.17 : 0),
          look: { ...look("A", 0, 0), written: hasInk ? 0 : 1, landing: (i) => (f - stickFrom - i * gap) / each },
        };
      },
      clip: { path: null, start: 0, seconds: introLen / FPS },
    },
  ];
  const all = [...a.map((t) => ({ t, side: "A" as const })), ...b.map((t) => ({ t, side: "B" as const }))];
  const sideMs = m.side * 60_000;
  let done = 0;
  all.forEach(({ t, side }, i) => {
    if (side === "B" && all[i - 1]?.side === "A") {
      // Turning the tape over.
      const F = 38;
      const from = done / sideMs;
      segs.push({
        lead: F,
        loop: 0,
        total: F,
        draw: (f) => {
          const q = span(f, 3, F - 5);
          return { name: m.name, squeeze: Math.max(0.03, Math.abs(Math.cos(q * Math.PI))), lift: -Math.sin(q * Math.PI) * 26, look: look(q < 0.5 ? "A" : "B", q < 0.5 ? from : 0, 0) };
        },
        clip: { path: null, start: 0, seconds: F / FPS },
      });
      done = 0;
    }
    const ms = lengthOf(t);
    const secs = opts.clip ? Math.min(opts.clip, ms / 1000) : ms / 1000;
    const total = Math.max(LEAD + 1, Math.round(secs * FPS));
    // Clips start a third of the way in, where songs have usually got going.
    const start = opts.clip ? Math.max(0, Math.min((ms / 1000) * 0.33, ms / 1000 - secs - 1)) : 0;
    const played = (done + ms / 2) / sideMs;
    done += ms;
    const meta = effectiveMeta(t);
    const lead = i === 0 && hasInk ? Math.min(total - 1, WRITE_FROM + writeLen + 2) : LEAD;
    segs.push({
      lead,
      loop: LOOP,
      total,
      draw: (f) => ({
        name: m.name,
        look: { ...look(side, played, f), written: i === 0 && hasInk ? smooth(span(f, WRITE_FROM, Math.min(lead, WRITE_FROM + writeLen))) : 1 },
        lift: f >= lead ? Math.sin(((f - lead) / LOOP) * Math.PI * 2) * 5 : 0,
        song: { title: meta.title, artist: meta.artists.join(", "), n: i + 1, count: all.length },
        caption: span(f, 0, LEAD - 3),
      }),
      clip: { path: (t as Track).filePath!, start, seconds: total / FPS },
    });
  });

  const frames = segs.reduce((n, s) => n + Math.min(s.total, s.lead + s.loop), 0);
  let drawn = 0;
  await invoke("mixtape_begin");
  try {
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      const n = Math.min(s.total, s.lead + s.loop);
      for (let f = 0; f < n; f++) {
        check();
        drawScene(c, W, H, s.draw(f));
        const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.92));
        if (!blob) throw new Error("Couldn't draw the video");
        await invoke("mixtape_frame", new Uint8Array(await blob.arrayBuffer()), { headers: { index: String(f) } });
        onProgress((++drawn / frames) * 0.9);
      }
      check();
      await invoke("mixtape_part", { part: { index: i, lead: s.lead, loopLen: s.loop, total: s.total, ffmpeg } });
    }
    check();
    onProgress(0.93);
    const path = await invoke<string>("mixtape_finish", { name: m.name || "Mixtape", parts: segs.length, clips: segs.map((s) => s.clip), ffmpeg });
    check();
    onProgress(1);
    return path;
  } catch (e) {
    if (mine === running) invoke("mixtape_cancel").catch(() => {});
    throw e;
  }
}

export { sidesOf };
