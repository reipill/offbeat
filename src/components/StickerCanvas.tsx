// A surface's stickers on one canvas, bent around its edges. Used in the app and in the mini
// player window (so it takes ready picture addresses, and imports nothing from the app).
import { useLayoutEffect, useRef, useState } from "react";
import { drawBent, type FlatSticker } from "../stickerBend";
import type { StickerPlacement } from "../types";

const pictures = new Map<string, HTMLImageElement>();
/** The picture if it's loaded; otherwise starts loading it and calls back. */
export function picture(src: string, ready: () => void): HTMLImageElement | null {
  let img = pictures.get(src);
  if (!img) {
    img = new Image();
    img.src = src;
    pictures.set(src, img);
    if (pictures.size > 120) pictures.delete(pictures.keys().next().value!);
  }
  if (img.complete && img.naturalWidth) return img;
  img.addEventListener("load", ready, { once: true });
  return null;
}

export type Placed = StickerPlacement & { src: string };

export function StickerCanvas({ stickers, round = false, landed, draft }: { stickers: Placed[]; round?: boolean; landed?: string | null; draft?: React.RefObject<((id: string, p: Partial<StickerPlacement>) => void) | null> }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [, load] = useState(0);
  const shownLanded = useRef<string | null>(null);
  useLayoutEffect(() => {
    const canvas = ref.current!;
    const box = canvas.parentElement!;
    let list = stickers;
    let raf = 0;
    let land = 1;
    const draw = () => {
      const out: FlatSticker[] = [];
      for (const s of list) {
        const img = picture(s.src, () => load((n) => n + 1));
        if (img) out.push({ x: s.x, y: s.y, size: s.size, rot: s.rot, img, scale: s.id === landed ? land : 1 });
      }
      drawBent(canvas, box.clientWidth, box.clientHeight, round, out);
    };
    const soon = () => (raf ||= requestAnimationFrame(() => ((raf = 0), draw())));
    if (draft) draft.current = (id, p) => ((list = list.map((s) => (s.id === id ? { ...s, ...p } : s))), soon());
    // Pressed on: a touch big, a touch small, then flat.
    if (landed && landed !== shownLanded.current && stickers.some((s) => s.id === landed)) {
      const from = performance.now();
      const press = (now: number) => {
        const t = Math.min(1, (now - from) / 230);
        land = t < 0.5 ? 1.14 - (t / 0.5) * 0.19 : 0.95 + ((t - 0.5) / 0.5) * 0.05;
        draw();
        raf = t < 1 ? requestAnimationFrame(press) : 0;
      };
      land = 1.14;
      raf = requestAnimationFrame(press);
    }
    shownLanded.current = landed && stickers.some((s) => s.id === landed) ? landed : null;
    draw();
    // It always reports once at the start, when it's already drawn.
    let first = true;
    const ro = new ResizeObserver(() => (first ? void (first = false) : void soon()));
    ro.observe(box);
    return () => (cancelAnimationFrame(raf), ro.disconnect());
  });
  return <canvas ref={ref} className="sticker-canvas" />;
}
