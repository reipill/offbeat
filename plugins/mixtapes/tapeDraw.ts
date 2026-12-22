// Draws a cassette, and the frames of a mixtape video. Everything is on a 1000 x 640 grid.
import { hexToRgb, luminance, mix } from "../../src/theme";
import { bendBox, drawFlat } from "../../src/stickerBend";
import type { Mixtape, TapeStroke } from "../../src/types";

export const TAPE_W = 1000;
export const TAPE_H = 640;
/** The part of the label you write on. */
export const WRITE = { x: 100, y: 78, w: 800, h: 150 };
// Measured from a real cassette (100.4 x 63.8 mm, hubs 42.5 mm apart).
const REELS = [
  { x: 288, y: 308 },
  { x: 712, y: 308 },
];
/** The front face, and below it the edge you can see because the tape is tipped back a little. */
const FACE = { x: 6, y: 6, w: 988, h: 606, r: 24 };
const EDGE = 24;
/** The rounding where the face turns into the sides. */
const BEVEL = 34;
/** How squashed the bottom edge looks from here. */
const TIP = 0.24;
export const HAND_FONT = `"Segoe Print", "Bradley Hand", "Marker Felt", "Comic Sans MS", "Comic Neue", "Chalkboard SE", cursive`;

export type StickerImages = Map<string, HTMLImageElement | ImageBitmap>;

export interface TapeLook {
  tape: Pick<Mixtape, "shell" | "strokes" | "typed" | "stickers">;
  side: "A" | "B";
  /** How much has been played on this side, 0..1 (tape moves from the left reel to the right). */
  played: number;
  /** Reel rotation, degrees. */
  angle: number;
  /** How much of the label has been written, 0..1. */
  written?: number;
  /** How far each sticker has landed, 0..1, in order (all of them are on if left out). */
  landing?: (i: number) => number;
  images: StickerImages;
}

const rr = (c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => {
  c.beginPath();
  c.roundRect(x, y, w, h, r);
};
const alpha = (hex: string, a: number) => {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
};

/** A stroke as many short steps along its smooth curve, with the distance to each, so any part of it can be drawn. */
interface Path {
  pts: number[];
  dist: number[];
  length: number;
}
const paths = new WeakMap<TapeStroke, Path>();
function pathOf(s: TapeStroke): Path {
  const known = paths.get(s);
  if (known) return known;
  const X = (i: number) => WRITE.x + s.p[i] * WRITE.w;
  const Y = (i: number) => WRITE.y + s.p[i + 1] * WRITE.h;
  const pts = [X(0), Y(0)];
  for (let i = 2; i < s.p.length; i += 2) {
    const [x0, y0] = [pts[pts.length - 2], pts[pts.length - 1]];
    const last = i + 2 >= s.p.length;
    const [x1, y1] = last ? [X(i), Y(i)] : [(X(i) + X(i + 2)) / 2, (Y(i) + Y(i + 2)) / 2];
    for (let q = 1; q <= 6; q++) {
      const t = q / 6;
      const [u, v, w] = [(1 - t) * (1 - t), 2 * t * (1 - t), t * t];
      pts.push(u * x0 + v * X(i) + w * x1, u * y0 + v * Y(i) + w * y1);
    }
  }
  const dist = [0];
  for (let i = 2; i < pts.length; i += 2) dist.push(dist[dist.length - 1] + Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]));
  const path = { pts, dist, length: dist[dist.length - 1] };
  paths.set(s, path);
  return path;
}
/** Moving on to the next stroke takes a moment too. */
const LIFT = 26;

/** Draws the label's writing up to `upTo` (0..1). */
function drawWriting(c: CanvasRenderingContext2D, tape: TapeLook["tape"], upTo: number) {
  const typed = tape.typed?.trim();
  const typedLen = typed ? Math.max(300, typed.length * 60) : 0;
  let left = (tape.strokes.reduce((a, s) => a + pathOf(s).length + LIFT, 0) + typedLen) * upTo;
  c.save();
  if (typed) {
    // Tapes from before the label was handwriting only.
    let size = 100;
    do c.font = `800 ${size}px ${HAND_FONT}`;
    while (c.measureText(typed).width > WRITE.w - 40 && (size -= 4) > 26);
    c.save();
    c.beginPath();
    c.rect(WRITE.x + 10, WRITE.y - 30, (c.measureText(typed).width + 20) * Math.min(1, left / typedLen), WRITE.h + 70);
    c.clip();
    c.fillStyle = "#17171a";
    c.textBaseline = "alphabetic";
    c.fillText(typed, WRITE.x + 20, WRITE.y + WRITE.h * 0.62);
    c.restore();
    left -= typedLen;
  }
  c.lineCap = "round";
  c.lineJoin = "round";
  for (const s of tape.strokes) {
    if (left <= 0) break;
    const { pts, dist, length } = pathOf(s);
    const upto = Math.min(left, length);
    let [x, y] = [pts[0], pts[1]];
    c.strokeStyle = s.c;
    c.fillStyle = s.c;
    c.lineWidth = s.w;
    c.beginPath();
    c.moveTo(x, y);
    for (let i = 1; i < dist.length; i++) {
      const t = dist[i] <= upto ? 1 : (upto - dist[i - 1]) / (dist[i] - dist[i - 1] || 1);
      [x, y] = [pts[i * 2 - 2] + (pts[i * 2] - pts[i * 2 - 2]) * t, pts[i * 2 - 1] + (pts[i * 2 + 1] - pts[i * 2 - 1]) * t];
      c.lineTo(x, y);
      if (t < 1) break;
    }
    // Marker ink: it soaks a little past the line, and pools where the tip lands and lifts.
    if (length > 0) {
      c.stroke();
      c.save();
      c.globalAlpha = 0.16;
      c.lineWidth = s.w + 5;
      c.stroke();
      c.restore();
    }
    for (const [px, py] of [[pts[0], pts[1]], [x, y]]) {
      c.beginPath();
      c.arc(px, py, s.w * (left >= length ? 0.56 : 0.5), 0, Math.PI * 2);
      c.fill();
    }
    left -= length + LIFT;
  }
  c.restore();
}

// ------------------------------------------------------------------ layers
//
// The parts that stay the same are kept as pictures, so a turning reel or a dragged sticker only
// redraws itself.

type Layer = { key: unknown[]; canvas: HTMLCanvasElement };
const layers = new Map<string, Layer[]>();
/** A picture of the whole tape at this many pixels per unit, drawn again only when `key` changes. */
function layer(name: string, k: number, key: unknown[], draw: (c: CanvasRenderingContext2D) => void, pad = 0): HTMLCanvasElement {
  const all = layers.get(name) ?? [];
  layers.set(name, all);
  const full = [k, ...key];
  const hit = all.findIndex((l) => l.key.length === full.length && l.key.every((v, i) => v === full[i]));
  if (hit >= 0) {
    all.unshift(all.splice(hit, 1)[0]);
    return all[0].canvas;
  }
  // A few are kept, for a shelf of tapes; the oldest is drawn over.
  const canvas = all.length >= 6 ? all.pop()!.canvas : document.createElement("canvas");
  canvas.width = Math.ceil((TAPE_W + pad * 2) * k);
  canvas.height = Math.ceil((TAPE_H + pad * 2) * k);
  const c = canvas.getContext("2d")!;
  c.setTransform(k, 0, 0, k, pad * k, pad * k);
  draw(c);
  all.unshift({ key: full, canvas });
  return canvas;
}

const faceShape = (c: CanvasRenderingContext2D, inset = 0) => rr(c, FACE.x + inset, FACE.y + inset, FACE.w - inset * 2, FACE.h - inset * 2, Math.max(2, FACE.r - inset * 0.6));
/** The outline of everything you see: the face and the edge under it. */
function wholeShape(c: CanvasRenderingContext2D) {
  c.beginPath();
  c.roundRect(FACE.x, FACE.y, FACE.w, FACE.h + EDGE, FACE.r);
}

/** The cutout in the label that shows the hubs. */
const STRIP = { x: 196, y: 240, w: 608, h: 136, r: 26 };
const GLASS = { x: 378, y: 262, w: 244, h: 92, r: 9 };

/** Shell, label paper, screws and the raised part at the bottom. */
function drawBase(c: CanvasRenderingContext2D, shell: string, side: string) {
  const dk = (n: number) => mix(shell, "#000000", n);
  const lt = (n: number) => mix(shell, "#ffffff", n);
  // The bottom edge, with the openings where the tape passes the heads.
  wholeShape(c);
  const eg = c.createLinearGradient(0, FACE.y + FACE.h - 14, 0, TAPE_H - 4);
  eg.addColorStop(0, dk(0.3));
  eg.addColorStop(1, dk(0.55));
  c.fillStyle = eg;
  c.fill();
  c.save();
  c.clip();
  for (const [x, w] of [[300, 62], [420, 160], [638, 62]]) {
    c.fillStyle = "#0b0807";
    rr(c, x, 615, w, 15, 3);
    c.fill();
    c.fillStyle = "#5a3826";
    c.fillRect(x + 2, 619, w - 4, 6);
  }
  c.restore();

  // The face.
  const g = c.createLinearGradient(0, FACE.y, 260, FACE.y + FACE.h);
  g.addColorStop(0, lt(0.13));
  g.addColorStop(0.45, shell);
  g.addColorStop(1, dk(0.12));
  c.fillStyle = g;
  faceShape(c);
  c.fill();

  // Label: paper in a shallow recess.
  c.fillStyle = dk(0.24);
  rr(c, 56, 40, 888, 412, 17);
  c.fill();
  c.strokeStyle = alpha("#ffffff", 0.22);
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(74, 453);
  c.lineTo(926, 453);
  c.stroke();
  c.fillStyle = "#fbf4e4";
  rr(c, 60, 45, 880, 404, 14);
  c.fill();
  c.save();
  c.clip();
  // Printed bands beside and under the hubs.
  c.fillStyle = shell;
  c.fillRect(60, 392, 880, 26);
  c.fillStyle = alpha(shell, 0.55);
  c.fillRect(60, 423, 880, 9);
  c.fillStyle = alpha(shell, 0.28);
  c.fillRect(60, 437, 880, 12);
  c.strokeStyle = "rgba(90,120,170,.35)";
  c.lineWidth = 2;
  for (const y of [126, 176, 226]) {
    c.beginPath();
    c.moveTo(150, y);
    c.lineTo(916, y);
    c.stroke();
  }
  // Paper isn't perfectly flat or clean.
  const pg = c.createLinearGradient(60, 45, 940, 449);
  pg.addColorStop(0, "rgba(255,255,255,.35)");
  pg.addColorStop(0.5, "rgba(255,255,255,0)");
  pg.addColorStop(1, "rgba(120,85,40,.13)");
  c.fillStyle = pg;
  c.fillRect(60, 45, 880, 404);
  c.restore();
  // Side letter.
  c.fillStyle = shell;
  rr(c, 78, 64, 56, 56, 6);
  c.fill();
  c.fillStyle = luminance(shell) > 0.4 ? "#1c1512" : "#fff";
  c.font = `900 42px "Arial Black", Arial, sans-serif`;
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.fillText(side, 106, 94);
  // Small print.
  c.fillStyle = "rgba(28,21,18,.66)";
  c.font = `700 17px Arial, sans-serif`;
  c.fillText("NORMAL BIAS", 128, 296);
  c.font = `500 15px Arial, sans-serif`;
  c.fillText("120 µs EQ", 128, 320);
  c.font = `700 17px Arial, sans-serif`;
  c.fillText("NR", 863, 296);
  c.strokeStyle = "rgba(28,21,18,.6)";
  c.lineWidth = 2;
  c.font = `500 15px Arial, sans-serif`;
  c.textAlign = "left";
  for (const [x, t] of [[822, "in"], [866, "out"]] as const) {
    c.strokeRect(x, 313, 12, 12);
    c.fillText(t, x + 17, 320);
  }

  // The raised part where the heads reach in: wider at the bottom, lit along its top edge.
  const foot = (o: number) => {
    c.beginPath();
    c.moveTo(178 - o, FACE.y + FACE.h);
    c.lineTo(206 - o * 0.7, 486 - o);
    c.quadraticCurveTo(209, 478 - o, 219, 478 - o);
    c.lineTo(781, 478 - o);
    c.quadraticCurveTo(791, 478 - o, 794 + o * 0.7, 486 - o);
    c.lineTo(822 + o, FACE.y + FACE.h);
    c.closePath();
  };
  c.save();
  faceShape(c);
  c.clip();
  foot(5);
  c.fillStyle = dk(0.34);
  c.fill();
  foot(0);
  const fg = c.createLinearGradient(0, 478, 0, 612);
  fg.addColorStop(0, lt(0.2));
  fg.addColorStop(0.12, lt(0.05));
  fg.addColorStop(1, dk(0.1));
  c.fillStyle = fg;
  c.fill();
  c.restore();
  c.textAlign = "left";

  // Holes through the shell: round ones for the capstans, square ones that seat the tape.
  const hole = (draw: () => void) => {
    c.save();
    c.fillStyle = alpha("#ffffff", 0.3);
    c.translate(0, 2.5);
    draw();
    c.fill();
    c.translate(0, -2.5);
    c.fillStyle = "#0d0908";
    draw();
    c.fill();
    c.restore();
  };
  for (const x of [352, 648]) hole(() => (c.beginPath(), c.arc(x, 566, 17, 0, Math.PI * 2)));
  for (const x of [268, 732]) hole(() => rr(c, x - 13, 552, 26, 28, 5));
  // Five screws, like the ones that come apart.
  for (const [x, y, a] of [[36, 36, 0.5], [964, 36, 1.2], [36, 580, 0.1], [964, 580, 0.8], [500, 530, 0.35]]) {
    c.fillStyle = dk(0.42);
    c.beginPath();
    c.arc(x, y, 15, 0, Math.PI * 2);
    c.fill();
    const m = c.createLinearGradient(x - 9, y - 11, x + 9, y + 11);
    m.addColorStop(0, "#f0eee9");
    m.addColorStop(1, "#8d8a84");
    c.fillStyle = m;
    c.beginPath();
    c.arc(x, y, 11.5, 0, Math.PI * 2);
    c.fill();
    c.save();
    c.translate(x, y);
    c.rotate(a);
    c.fillStyle = "#2b2826";
    c.fillRect(-7.5, -1.7, 15, 3.4);
    c.fillRect(-1.7, -7.5, 3.4, 15);
    c.restore();
  }
}

/** The hubs, the wound tape behind the window, and the plastic around them. */
function drawReels(c: CanvasRenderingContext2D, shell: string, played: number, angle: number) {
  // Bare shell showing through the label.
  c.fillStyle = mix(shell, "#000000", 0.38);
  rr(c, STRIP.x - 3, STRIP.y - 3, STRIP.w + 6, STRIP.h + 6, STRIP.r + 3);
  c.fill();
  const sg = c.createLinearGradient(0, STRIP.y, 0, STRIP.y + STRIP.h);
  sg.addColorStop(0, mix(shell, "#000000", 0.24));
  sg.addColorStop(0.2, mix(shell, "#000000", 0.08));
  sg.addColorStop(1, mix(shell, "#ffffff", 0.08));
  c.fillStyle = sg;
  rr(c, STRIP.x, STRIP.y, STRIP.w, STRIP.h, STRIP.r);
  c.fill();

  // Window: the tape's area moves from one hub to the other.
  const p = Math.min(1, Math.max(0, played));
  const R0 = 104;
  const R1 = 232;
  const packs = [Math.sqrt(R1 * R1 + (R0 * R0 - R1 * R1) * p), Math.sqrt(R0 * R0 + (R1 * R1 - R0 * R0) * p)];
  c.save();
  rr(c, GLASS.x, GLASS.y, GLASS.w, GLASS.h, GLASS.r);
  c.fillStyle = mix(shell, "#120d0b", 0.86);
  c.fill();
  c.clip();
  REELS.forEach((r, i) => {
    c.fillStyle = "#4a2f22";
    c.beginPath();
    c.arc(r.x, r.y, packs[i], 0, Math.PI * 2);
    c.fill();
    c.lineWidth = 1.5;
    for (let q = R0; q < packs[i]; q += 7) {
      c.strokeStyle = q % 3 < 1.5 ? "rgba(255,225,195,.13)" : "rgba(0,0,0,.18)";
      c.beginPath();
      c.arc(r.x, r.y, q, 0, Math.PI * 2);
      c.stroke();
    }
    c.strokeStyle = "rgba(255,220,190,.4)";
    c.lineWidth = 2;
    c.beginPath();
    c.arc(r.x, r.y, packs[i] - 1, 0, Math.PI * 2);
    c.stroke();
  });
  // How much is left, moulded in the plastic, and a streak of light.
  c.fillStyle = "rgba(255,255,255,.55)";
  for (let i = 0; i <= 10; i++) c.fillRect(420 + i * 16 - 1, GLASS.y + GLASS.h - (i % 5 ? 10 : 17), 2, i % 5 ? 7 : 14);
  c.fillStyle = "rgba(255,255,255,.09)";
  c.beginPath();
  c.moveTo(400, GLASS.y);
  c.lineTo(470, GLASS.y);
  c.lineTo(420, GLASS.y + GLASS.h);
  c.lineTo(350, GLASS.y + GLASS.h);
  c.closePath();
  c.moveTo(486, GLASS.y);
  c.lineTo(502, GLASS.y);
  c.lineTo(452, GLASS.y + GLASS.h);
  c.lineTo(436, GLASS.y + GLASS.h);
  c.closePath();
  c.fill();
  c.restore();
  c.strokeStyle = "rgba(0,0,0,.5)";
  c.lineWidth = 3;
  rr(c, GLASS.x, GLASS.y, GLASS.w, GLASS.h, GLASS.r);
  c.stroke();
  c.strokeStyle = alpha("#ffffff", 0.25);
  c.lineWidth = 1.5;
  rr(c, GLASS.x - 2.5, GLASS.y - 2.5, GLASS.w + 5, GLASS.h + 5, GLASS.r + 2);
  c.stroke();

  for (const r of REELS) {
    // The opening, then the white hub turning inside it with its six teeth.
    c.fillStyle = mix(shell, "#000000", 0.45);
    c.beginPath();
    c.arc(r.x, r.y, 57, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = "#0d0908";
    c.beginPath();
    c.arc(r.x, r.y, 53, 0, Math.PI * 2);
    c.fill();
    c.save();
    c.translate(r.x, r.y);
    c.rotate((angle * Math.PI) / 180);
    c.fillStyle = "#efe9dc";
    c.beginPath();
    c.arc(0, 0, 49, 0, Math.PI * 2);
    c.arc(0, 0, 37, 0, Math.PI * 2, true);
    c.fill();
    for (let k = 0; k < 6; k++) {
      c.rotate(Math.PI / 3);
      rr(c, -5.5, -40, 11, 19, 3);
      c.fill();
    }
    c.restore();
    c.strokeStyle = "rgba(0,0,0,.28)";
    c.lineWidth = 2;
    c.beginPath();
    c.arc(r.x, r.y, 37.5, Math.PI * 0.9, Math.PI * 1.7);
    c.stroke();
    // Shade from the shell above it.
    c.strokeStyle = "rgba(0,0,0,.35)";
    c.lineWidth = 6;
    c.beginPath();
    c.arc(r.x, r.y, 50, Math.PI * 1.1, Math.PI * 1.9);
    c.stroke();
  }
}

/** Light on the rounded edges, over the shell and whatever is stuck to it. */
function drawShade(c: CanvasRenderingContext2D) {
  c.save();
  wholeShape(c);
  c.clip();
  const B = BEVEL;
  const strip = (x: number, y: number, w: number, h: number, gx0: number, gy0: number, gx1: number, gy1: number, stops: [number, string][]) => {
    const g = c.createLinearGradient(gx0, gy0, gx1, gy1);
    for (const [o, v] of stops) g.addColorStop(o, v);
    c.fillStyle = g;
    c.fillRect(x, y, w, h);
  };
  const x1 = FACE.x + FACE.w;
  const y1 = FACE.y + FACE.h;
  // Lit from the top left.
  strip(FACE.x, FACE.y, FACE.w, B, 0, FACE.y, 0, FACE.y + B, [[0, "rgba(0,0,0,.12)"], [0.25, "rgba(255,255,255,.5)"], [1, "rgba(255,255,255,0)"]]);
  strip(FACE.x, FACE.y, B, FACE.h, FACE.x, 0, FACE.x + B, 0, [[0, "rgba(0,0,0,.3)"], [0.35, "rgba(255,255,255,.34)"], [1, "rgba(255,255,255,0)"]]);
  strip(x1 - B, FACE.y, B, FACE.h, x1 - B, 0, x1, 0, [[0, "rgba(0,0,0,0)"], [0.6, "rgba(0,0,0,.24)"], [1, "rgba(0,0,0,.55)"]]);
  strip(FACE.x, y1 - B, FACE.w, B + EDGE, 0, y1 - B, 0, y1 + EDGE, [[0, "rgba(255,255,255,0)"], [0.24, "rgba(255,255,255,.2)"], [0.5, "rgba(0,0,0,.2)"], [1, "rgba(0,0,0,.42)"]]);
  c.restore();
  c.strokeStyle = "rgba(0,0,0,.38)";
  c.lineWidth = 2;
  wholeShape(c);
  c.stroke();
}

// ------------------------------------------------------------------ stickers, bent around the edges

/** How far past the face stickers are drawn before they're bent back (see stickerBend.ts). */
const PAD = 170;
const EDGES = { l: FACE.x, t: FACE.y, r: FACE.x + FACE.w, b: FACE.y + FACE.h, bevel: BEVEL, under: { h: EDGE, tip: TIP } };

/** Stickers on their way down: from a little above to pressed on. */
function drawLanding(c: CanvasRenderingContext2D, list: TapeLook["tape"]["stickers"], landing: (i: number) => number, from: number, images: StickerImages, k: number) {
  for (let i = from; i < list.length; i++) {
    const on = Math.min(1, landing(i));
    const img = images.get(list[i].art);
    if (on <= 0 || !img) continue;
    const down = 1 - Math.pow(1 - on, 3);
    c.save();
    c.globalAlpha = Math.min(1, on * 3);
    drawFlat(c, { ...list[i], img, scale: 1 + (1 - down) * 0.7 }, TAPE_W, TAPE_H, k, 1 - down);
    c.restore();
  }
}

export function drawTape(c: CanvasRenderingContext2D, look: TapeLook) {
  const { tape, side, played, angle, images } = look;
  const t = c.getTransform();
  const k = Math.min(2, Math.max(0.2, Math.ceil(Math.hypot(t.c, t.d) * 10) / 10));
  const all = (l: HTMLCanvasElement) => c.drawImage(l, 0, 0, l.width / k, l.height / k);
  c.save();
  c.imageSmoothingQuality = "high";
  all(layer("base", k, [tape.shell, side], (b) => drawBase(b, tape.shell, side)));
  drawWriting(c, tape, look.written ?? 1);
  drawReels(c, tape.shell, played, angle);
  // Landing stickers are still in the air: they aren't bent until they're down.
  const { landing } = look;
  const flying = landing ? tape.stickers.findIndex((_, i) => landing(i) < 1) : -1;
  const down = flying < 0 ? tape.stickers.length : flying;
  if (down > 0) {
    all(
      layer("stickers", k, [tape.stickers, images, down], (b) => {
        const flat = document.createElement("canvas");
        flat.width = Math.ceil((TAPE_W + PAD * 2) * k);
        flat.height = Math.ceil((TAPE_H + PAD * 2) * k);
        const f = flat.getContext("2d")!;
        f.setTransform(k, 0, 0, k, PAD * k, PAD * k);
        drawLanding(f, tape.stickers.slice(0, down), () => 1, 0, images, k);
        b.save();
        wholeShape(b);
        b.clip();
        bendBox(b, flat, k, PAD, EDGES);
        b.restore();
      }),
    );
  }
  all(layer("shade", k, [], drawShade));
  if (landing) drawLanding(c, tape.stickers, landing, down, images, k);
  c.restore();
}

// ------------------------------------------------------------------ video frames

/** Longest text that fits, ending in "…". */
function fit(c: CanvasRenderingContext2D, text: string, w: number) {
  if (c.measureText(text).width <= w) return text;
  let t = text;
  while (t.length > 1 && c.measureText(`${t}…`).width > w) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
}

export interface Scene {
  look: TapeLook;
  /** Tape offset from its place (in frame heights), extra tilt (degrees) and size. */
  drop?: number;
  tilt?: number;
  squeeze?: number;
  lift?: number;
  name: string;
  song?: { title: string; artist: string; n: number; count: number };
  /** How far the song's caption has slid in, 0..1. */
  caption?: number;
}

export function drawScene(c: CanvasRenderingContext2D, W: number, H: number, s: Scene) {
  const shell = s.look.tape.shell;
  const tall = H > W;
  const bg = c.createRadialGradient(W * 0.5, H * 0.4, 0, W * 0.5, H * 0.45, Math.max(W, H) * 0.75);
  bg.addColorStop(0, mix(shell, "#1a0f0a", 0.62));
  bg.addColorStop(1, mix(shell, "#0c0605", 0.9));
  c.fillStyle = bg;
  c.fillRect(0, 0, W, H);
  // A stitched border, like the recaps.
  c.strokeStyle = "rgba(243,230,207,.28)";
  c.lineWidth = 3;
  c.setLineDash([14, 12]);
  rr(c, 22, 22, W - 44, H - 44, 18);
  c.stroke();
  c.setLineDash([]);

  const scale = (tall ? W * 0.86 : Math.min(W * 0.62, H * 0.62 * (TAPE_W / TAPE_H))) / TAPE_W;
  const cy = tall ? H * 0.4 : H * 0.42;
  c.save();
  c.translate(W / 2, cy + (s.drop ?? 0) * H + (s.lift ?? 0));
  c.rotate(((-2 + (s.tilt ?? 0)) * Math.PI) / 180);
  c.scale(scale * (s.squeeze ?? 1), scale);
  c.save();
  c.shadowColor = "rgba(0,0,0,.6)";
  c.shadowBlur = 50 * scale;
  c.shadowOffsetY = 34 * scale;
  c.fillStyle = shell;
  rr(c, -TAPE_W / 2 + 8, -TAPE_H / 2 + 8, TAPE_W - 16, TAPE_H - 16, 24);
  c.fill();
  c.restore();
  c.translate(-TAPE_W / 2, -TAPE_H / 2);
  drawTape(c, s.look);
  c.restore();

  const k = Math.min(1, Math.max(0, s.caption ?? 0));
  if (s.song && k > 0) {
    const e = 1 - Math.pow(1 - k, 3);
    const base = tall ? H * 0.7 : H * 0.83;
    const big = tall ? W * 0.075 : H * 0.066;
    c.save();
    c.globalAlpha = e;
    c.translate((1 - e) * -60, 0);
    c.textAlign = "center";
    c.textBaseline = "alphabetic";
    c.fillStyle = "#fff8ea";
    c.font = `800 ${big}px "Figtree", "Inter", "Segoe UI", sans-serif`;
    c.fillText(fit(c, s.song.title, W * 0.84), W / 2, base);
    c.fillStyle = "rgba(255,248,234,.72)";
    c.font = `500 ${big * 0.58}px "Figtree", "Inter", "Segoe UI", sans-serif`;
    c.fillText(fit(c, s.song.artist, W * 0.84), W / 2, base + big * 0.92);
    // How far through the tape it is: one piece per song, up to the one playing.
    const n = s.song.count;
    const whole = W * (tall ? 0.7 : 0.46);
    const space = Math.min(6, whole / n / 4);
    const piece = (whole - space * (n - 1)) / n;
    const thick = Math.max(5, big * 0.17);
    for (let i = 0; i < n; i++) {
      c.fillStyle = i < s.song.n ? mix(shell, "#ffffff", 0.3) : "rgba(255,255,255,.2)";
      rr(c, (W - whole) / 2 + i * (piece + space), base + big * 1.42, piece, thick, Math.min(thick / 2, piece / 2));
      c.fill();
    }
    c.restore();
  }
}
