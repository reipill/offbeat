// Prepares album photos off the main thread: reads the file, makes a screen-sized copy (big
// camera photos are shrunk so showing and moving them is cheap), and finds its two main colors.
// GIFs keep their original file so they still animate.

interface Job {
  id: number;
  url: string;
  /** A video frame: only find its colors. */
  frame?: ImageBitmap;
  /** Longest side of the copy, in pixels. */
  max: number;
  /** False for GIFs: only measure them. */
  shrink: boolean;
}

const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);

self.onmessage = async (e: MessageEvent<Job>) => {
  const { id, url, max, shrink, frame } = e.data;
  if (frame) {
    try {
      post({ id, colors: mainColors(frame) });
    } catch (err) {
      post({ id, error: String(err) });
    }
    frame.close();
    return;
  }
  try {
    const blob = await (await fetch(url)).blob();
    const bmp = await createImageBitmap(blob);
    const ratio = bmp.width / bmp.height;
    const colors = mainColors(bmp);
    let out: Blob | null = null;
    if (shrink && Math.max(bmp.width, bmp.height) > max) {
      const k = max / Math.max(bmp.width, bmp.height);
      const w = Math.round(bmp.width * k);
      const h = Math.round(bmp.height * k);
      const c = new OffscreenCanvas(w, h);
      const ctx = c.getContext("2d")!;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bmp, 0, 0, w, h);
      out = await c.convertToBlob({ type: "image/webp", quality: 0.92 });
    }
    bmp.close();
    post({ id, ratio, colors, blob: out });
  } catch (err) {
    post({ id, error: String(err) });
  }
};

/** The two most common colors, by hue (vivid ones count more): main and a clearly different second. */
function mainColors(bmp: ImageBitmap): [string, string] | null {
  const c = new OffscreenCanvas(40, 40);
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0, 40, 40);
  const d = ctx.getImageData(0, 0, 40, 40).data;
  const buckets = Array.from({ length: 25 }, (_, i) => ({ i, w: 0, r: 0, g: 0, b: 0 }));
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i] / 255;
    const g = d[i + 1] / 255;
    const b = d[i + 2] / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const sat = max ? (max - min) / max : 0;
    let k = 24;
    let w = 0.3;
    if (sat > 0.18 && max > 0.12) {
      let h = max === r ? (g - b) / (max - min) : max === g ? 2 + (b - r) / (max - min) : 4 + (r - g) / (max - min);
      h = (h * 60 + 360) % 360;
      k = Math.min(23, Math.floor(h / 15));
      w = sat * (0.4 + max);
    }
    const bk = buckets[k];
    bk.w += w;
    bk.r += d[i] * w;
    bk.g += d[i + 1] * w;
    bk.b += d[i + 2] * w;
  }
  const ranked = buckets.filter((b) => b.w > 0).sort((a, b) => b.w - a.w);
  const first = ranked[0];
  if (!first) return null;
  const hex = (b: (typeof buckets)[number]) => "#" + [b.r, b.g, b.b].map((v) => Math.round(v / b.w).toString(16).padStart(2, "0")).join("");
  const far = (b: (typeof buckets)[number]) => first.i === 24 || b.i === 24 || Math.min(Math.abs(b.i - first.i), 24 - Math.abs(b.i - first.i)) > 2;
  const second = ranked.find((b) => b !== first && far(b)) ?? ranked[1] ?? first;
  return [hex(first), hex(second)];
}
