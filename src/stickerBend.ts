// Stickers that run over an edge bend around it: squeezed more and more toward the outline, with
// the rest out of sight round the side. No app imports: the mini player window and the cassette
// drawing use this too.

export interface FlatSticker {
  /** Its middle, 0 to 1 across the surface. */
  x: number;
  y: number;
  /** Width in pixels (or drawing units). */
  size: number;
  rot: number;
  img: HTMLImageElement | ImageBitmap;
  /** Grows or shrinks it for a moment, as when it lands. */
  scale?: number;
}

/** For a spot this far into a rounded edge of radius B, how far along the sticker that is. */
const around = (d: number, B: number) => B * Math.asin(Math.min(1, d / B));

export interface Edges {
  l: number;
  t: number;
  r: number;
  b: number;
  /** Radius of the rounding. */
  bevel: number;
  /** A side that can be seen under the bottom edge: its height, and how squashed it looks. */
  under?: { h: number; tip: number };
}

/**
 * Bends a flat picture around the edges of a box. `k` is pixels per unit, `pad` how many units the
 * flat picture reaches past the box's origin on every side.
 */
export function bendBox(c: CanvasRenderingContext2D, flat: HTMLCanvasElement, k: number, pad: number, e: Edges) {
  const [W, H, V] = [flat.width, flat.height, e.bevel];
  const mid = document.createElement("canvas");
  mid.width = W;
  mid.height = H;
  const m = mid.getContext("2d")!;
  const px = (v: number) => (v + pad) * k;
  const step = 1 / k;
  const [L, R, T, B] = [e.l + V, e.r - V, e.t + V, e.b - V];
  const quarter = (V * Math.PI) / 2;
  const down = (d: number) => (d < V ? around(d, V) : quarter + (d - V) / e.under!.tip);
  const wide = (from: number, to: number) => Math.max(0.5, (to - from) * k);
  m.drawImage(flat, px(L), 0, px(R) - px(L), H, px(L), 0, px(R) - px(L), H);
  for (let d = 0; d < V; d += step) {
    const from = around(d, V);
    const w = wide(from, around(Math.min(V - 0.01, d + step), V));
    m.drawImage(flat, px(R + from), 0, w, H, px(R + d), 0, 1.05, H);
    m.drawImage(flat, px(L - from) - w, 0, w, H, px(L - d) - 1, 0, 1.05, H);
  }
  const row = (from: number, h: number, to: number, th: number) => c.drawImage(mid, 0, from, W, h, -pad, to / k - pad, W / k, th / k);
  row(px(T), px(B) - px(T), px(T), px(B) - px(T));
  for (let d = 0; d < V + (e.under?.h ?? 0); d += step) {
    const from = down(d);
    row(px(B + from), wide(from, d < V ? down(Math.min(V - 0.01, d + step)) : down(d + step)), px(B + d), 1.05);
    if (d >= V) continue;
    const up = around(d, V);
    const h = wide(up, around(Math.min(V - 0.01, d + step), V));
    row(px(T - up) - h, h, px(T - d) - 1, 1.05);
  }
}

/** The same around the rim of a disc: ring by ring, from further out on the flat picture. */
function bendDisc(c: CanvasRenderingContext2D, flat: HTMLCanvasElement, k: number, pad: number, size: number, bevel: number) {
  const R = size / 2;
  const inner = R - bevel;
  const put = (scale: number) => {
    c.translate(R, R);
    c.scale(scale, scale);
    c.drawImage(flat, -pad - R, -pad - R, flat.width / k, flat.height / k);
  };
  c.save();
  c.beginPath();
  c.arc(R, R, inner, 0, Math.PI * 2);
  c.clip();
  put(1);
  c.restore();
  const step = 1 / k;
  for (let d = 0; d < bevel - step / 2; d += step) {
    const at = inner + d + step / 2;
    c.save();
    c.beginPath();
    c.arc(R, R, inner + d + step * 1.15, 0, Math.PI * 2);
    c.arc(R, R, inner + d, 0, Math.PI * 2, true);
    c.clip();
    put(at / (inner + around(d + step / 2, bevel)));
    c.restore();
  }
}

export function drawFlat(c: CanvasRenderingContext2D, s: FlatSticker, W: number, H: number, k: number, lift = 0) {
  const h = (s.size * (s.img.height || 1)) / (s.img.width || 1);
  c.save();
  c.translate(s.x * W, s.y * H);
  c.rotate((s.rot * Math.PI) / 180);
  const n = s.scale ?? 1;
  c.scale(n, n);
  c.shadowColor = "rgba(0,0,0,.42)";
  c.shadowBlur = (3.5 + lift * 30) * k;
  c.shadowOffsetY = (1.5 + lift * 24) * k;
  c.drawImage(s.img as CanvasImageSource, -s.size / 2, -h / 2, s.size, h);
  c.restore();
}

/** Draws a surface's stickers on its canvas, bent around its edges. */
export function drawBent(canvas: HTMLCanvasElement, W: number, H: number, round: boolean, stickers: FlatSticker[]) {
  const k = window.devicePixelRatio || 1;
  const [w, h] = [Math.round(W * k), Math.round(H * k)];
  if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
  const c = canvas.getContext("2d")!;
  c.setTransform(k, 0, 0, k, 0, 0);
  c.clearRect(0, 0, W, H);
  if (!stickers.length || !w || !h) return;
  const bevel = round ? Math.min(22, Math.max(11, W * 0.03)) : 11;
  const pad = Math.ceil(bevel * 2);
  const flat = document.createElement("canvas");
  flat.width = Math.ceil((W + pad * 2) * k);
  flat.height = Math.ceil((H + pad * 2) * k);
  const f = flat.getContext("2d")!;
  f.setTransform(k, 0, 0, k, pad * k, pad * k);
  for (const s of stickers) drawFlat(f, s, W, H, k);
  if (round) bendDisc(c, flat, k, pad, W, bevel);
  else bendBox(c, flat, k, pad, { l: 0, t: 0, r: W, b: H, bevel });
  // Darker where it turns away, on the stickers only.
  c.globalCompositeOperation = "source-atop";
  const shade = (g: CanvasGradient, x: number, y: number, gw: number, gh: number) => {
    g.addColorStop(0, "rgba(255,255,255,0)");
    g.addColorStop(0.4, "rgba(255,255,255,.16)");
    g.addColorStop(1, "rgba(0,0,0,.6)");
    c.fillStyle = g;
    c.fillRect(x, y, gw, gh);
  };
  if (round) shade(c.createRadialGradient(W / 2, H / 2, W / 2 - bevel, W / 2, H / 2, W / 2), 0, 0, W, H);
  else {
    shade(c.createLinearGradient(bevel, 0, 0, 0), 0, 0, bevel, H);
    shade(c.createLinearGradient(W - bevel, 0, W, 0), W - bevel, 0, bevel, H);
    shade(c.createLinearGradient(0, bevel, 0, 0), 0, 0, W, bevel);
    shade(c.createLinearGradient(0, H - bevel, 0, H), 0, H - bevel, W, bevel);
  }
  c.globalCompositeOperation = "source-over";
}

// ------------------------------------------------------------------ peeling

const FRAMES_MS = 620;
/** Peels a sticker off: a corner lifts, the back of it rolls across, and it comes away. */
export function peelAway(img: HTMLImageElement | ImageBitmap, x: number, y: number, size: number, rot: number, delay = 0) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const h = (size * (img.height || 1)) / (img.width || 1);
  const reach = Math.ceil(Math.hypot(size, h) * 1.1);
  const k = window.devicePixelRatio || 1;
  const el = document.createElement("canvas");
  el.className = "sticker-peeling";
  el.width = el.height = reach * 2 * k;
  el.style.width = el.style.height = `${reach * 2}px`;
  document.body.append(el);
  const c = el.getContext("2d")!;
  // The back is the same shape in plain paper.
  const back = document.createElement("canvas");
  back.width = Math.max(1, Math.round(size * k));
  back.height = Math.max(1, Math.round(h * k));
  const b = back.getContext("2d")!;
  b.drawImage(img as CanvasImageSource, 0, 0, back.width, back.height);
  b.globalCompositeOperation = "source-in";
  b.fillStyle = "#eceae6";
  b.fillRect(0, 0, back.width, back.height);
  // It rolls from the bottom right corner to the top left.
  const len = Math.hypot(size, h) / 2;
  const [ux, uy] = [size / 2 / len, h / 2 / len];
  const turn = Math.atan2(uy, ux);
  const half = (from: number, to: number) => {
    c.save();
    c.rotate(turn);
    c.beginPath();
    c.rect(from, -reach, to - from, reach * 2);
    c.restore();
    c.clip();
  };
  const started = performance.now() + delay;
  const step = (now: number) => {
    const t = Math.min(1, Math.max(0, (now - started) / FRAMES_MS));
    const roll = Math.min(1, t / 0.72);
    const p = roll * roll * (3 - 2 * roll);
    const off = Math.max(0, (t - 0.45) / 0.55);
    el.style.transform = `translate3d(${x - reach - off * off * size * 0.5}px, ${y - reach - off * size * 0.55}px, 0) rotate(${rot - off * 26}deg) scale(${1 + off * 0.12})`;
    el.style.opacity = String(1 - Math.max(0, (t - 0.7) / 0.3));
    c.setTransform(k, 0, 0, k, reach * k, reach * k);
    c.clearRect(-reach, -reach, reach * 2, reach * 2);
    const fold = len - p * len * 1.45;
    // Still stuck down.
    c.save();
    half(-reach, fold);
    c.drawImage(img as CanvasImageSource, -size / 2, -h / 2, size, h);
    c.restore();
    // Folded over, mirrored across the fold.
    if (p > 0) {
      c.save();
      half(-reach, fold);
      c.shadowColor = "rgba(0,0,0,.5)";
      c.shadowBlur = 10 * k;
      c.shadowOffsetX = 3 * k;
      c.rotate(turn);
      c.translate(fold * 2, 0);
      c.scale(-1, 1);
      c.rotate(-turn);
      c.drawImage(back, -size / 2, -h / 2, size, h);
      c.restore();
      c.save();
      c.globalCompositeOperation = "source-atop";
      c.rotate(turn);
      const g = c.createLinearGradient(fold - 22, 0, fold, 0);
      g.addColorStop(0, "rgba(0,0,0,0)");
      g.addColorStop(0.55, "rgba(255,255,255,.35)");
      g.addColorStop(1, "rgba(0,0,0,.35)");
      c.fillStyle = g;
      c.fillRect(fold - 22, -reach, 22, reach * 2);
      c.restore();
    }
    if (t < 1) requestAnimationFrame(step);
    else el.remove();
  };
  requestAnimationFrame(step);
}
