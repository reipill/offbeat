// The little record that shows how rare a pressing is, and a song's colored vinyl (see tiers.ts).
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../../src/icons";
import { api } from "../../src/api";
import { rng } from "../../src/mixes";
import { COLOR_FROM, TIERS, useListTier, useSongPlays, useSongTier, useVinylPlays } from "./tiers";
import { grooves } from "../../src/components/Vinyl";
import { hexToRgb, hslHex, rgbToHsl } from "../../src/theme";
import { effectiveMeta, hueOf } from "../../src/meta";
import { getTrack, set } from "../../src/store";

export function Badge({ tier, size, onClick }: { tier: number; size: number; onClick?: () => void }) {
  if (!tier) return null;
  // Covers are clicked, dragged and grabbed themselves, so none of that gets past the badge.
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <span
      key={tier}
      className={`press press-${tier}`}
      style={{ width: size, height: size }}
      role={onClick && "button"}
      aria-label={`${TIERS[tier - 1]} pressing`}
      onPointerDown={onClick && stop}
      onDoubleClick={onClick && stop}
      onClick={onClick && ((e) => (e.preventDefault(), e.stopPropagation(), onClick()))}
    >
      <i />
    </span>
  );
}
/** `from`: the lowest tier shown (lists leave out the common ones). Clicking it tells how pressings work. */
export function SongBadge({ id, size = 16, from = 1 }: { id: string; size?: number; from?: number }) {
  const tier = useSongTier(id);
  const about = () => {
    const t = getTrack(id);
    if (t) set({ dialog: { kind: "pressing", song: id, name: effectiveMeta(t).title } });
  };
  return tier >= from ? <Badge tier={tier} size={size} onClick={about} /> : null;
}
export function ListBadge({ target, name, size = 24 }: { target: string | null; name: string; size?: number }) {
  const tier = useListTier(target);
  return <Badge tier={tier} size={size} onClick={target ? () => set({ dialog: { kind: "pressing", target, name } }) : undefined} />;
}

/** In the record view: opens the menu where the record's look is chosen. */
export function LookButton({ id }: { id: string }) {
  const colored = useSongPlays(id) > COLOR_FROM;
  const t = getTrack(id);
  if (!colored || !t) return null;
  return (
    <button className="rv-close rv-look" onClick={() => set({ dialog: { kind: "pressing", song: id, name: effectiveMeta(t).title } })} title="How the record looks">
      <Icon name="vinyl" size={22} />
    </button>
  );
}

// ------------------------------------------------------------------ the song's record

const palettes = new Map<string, Promise<string[]>>();
/** The ones already worked out, so a record can be drawn without waiting. */
const ready = new Map<string, string[]>();
function paletteOf(url: string | undefined, seed: string): Promise<string[]> {
  const key = url ?? `seed:${seed}`;
  let p = palettes.get(key);
  if (!p) {
    p = (url ? api.imagePalette(url).catch(() => [] as string[]) : Promise.resolve([] as string[])).then((found) => {
      const out = found.length ? [...found] : [hslHex(hueOf(seed), 0.6, 0.45)];
      const apart = (x: string, y: string) => {
        const a = hexToRgb(x);
        const b = hexToRgb(y);
        // Roughly how different they look: green counts most, blue least.
        return Math.hypot((a[0] - b[0]) * 0.9, (a[1] - b[1]) * 1.25, (a[2] - b[2]) * 0.65);
      };
      // Splatter has to stand out from the vinyl and from the other splatter. When the cover has no
      // more colors that do, it gets shades of the ones it has.
      const [first] = out;
      const [h, sat, l] = rgbToHsl(...hexToRgb(first));
      const more = [...found.slice(1), hslHex(h, Math.min(1, sat), l > 0.5 ? 0.14 : 0.86), hslHex(h, sat * 0.6, l > 0.5 ? 0.95 : 0.07), hslHex((h + 180) % 360, Math.max(0.55, sat), 0.55), "#f4f1ea", "#101012"];
      out.length = 1;
      while (out.length < 3) {
        const far = (x: string) => Math.min(...out.map((o) => apart(o, x)));
        out.push(more.find((x) => far(x) > 95) ?? more.sort((x, y) => far(y) - far(x))[0]);
      }
      return out;
    });
    palettes.set(key, p);
    p.then((list) => ready.set(key, list));
  }
  return p;
}

const part = (p: number, from: number, to: number) => Math.min(1, Math.max(0, (p - from) / (to - from)));
const css = (c: number[], a = 1) => `rgba(${c.map(Math.round).join(",")},${a})`;
const mix = (a: number[], b: number[], t: number) => a.map((v, i) => v + (b[i] - v) * t);

type Ctx = CanvasRenderingContext2D;

/** A drop flung outward: thin at the tail, fat at the end. Drawn along x from `from`. */
function drop(c: Ctx, from: number, len: number, w: number, bend: number, color: string) {
  c.save();
  c.translate(from, 0);
  c.rotate(bend);
  c.beginPath();
  c.moveTo(0, 0);
  c.bezierCurveTo(len * 0.45, -w * 0.4, len * 0.62, -w * 1.4, len * 0.88, -w);
  c.bezierCurveTo(len + w * 0.9, -w * 0.5, len + w * 0.9, w * 0.6, len * 0.88, w);
  c.bezierCurveTo(len * 0.62, w * 1.2, len * 0.45, w * 0.3, 0, 0);
  c.fillStyle = color;
  c.fill();
  c.restore();
}

/** Drops: a thick burst around the label, and looser drops flung toward the edge. */
function drops(c: Ctx, r: () => number, color: number[], amount: number, R: number) {
  const jets = Array.from({ length: 6 }, () => r() * Math.PI * 2);
  const N = 250;
  const count = N * amount;
  for (let i = 0; i < N; i++) {
    const v = Array.from({ length: 9 }, () => r()); // always the same numbers, however many are drawn
    if (i >= count) break;
    const grown = Math.min(1, count - i);
    const inner = i % 5 < 3;
    const a = !inner && v[0] < 0.55 ? jets[Math.floor(v[1] * 6)] + (v[2] - 0.5) * 0.6 : v[1] * Math.PI * 2;
    const big = Math.pow(v[4], 2.2);
    const from = R * (inner ? 0.3 + 0.13 * v[3] : 0.44 + 0.5 * v[3]);
    const len = R * (inner ? 0.05 + 0.24 * big + 0.05 * v[5] : 0.03 + 0.05 * v[5] + 0.16 * big) * grown;
    const w = R * (0.007 + 0.009 * v[6] + 0.017 * big) * grown;
    c.save();
    c.rotate(a);
    drop(c, from, len, w, (v[7] - 0.5) * 0.3, css(color, 0.74 + 0.22 * v[8]));
    if (big > 0.3) {
      // Thicker paint inside the big ones.
      c.beginPath();
      c.ellipse(from + len * 0.82, 0, len * 0.09, w * 0.5, 0, 0, 7);
      c.fillStyle = css(mix(color, [0, 0, 0], 0.3), 0.45);
      c.fill();
    }
    if (v[6] > 0.6) {
      c.beginPath();
      c.arc(from + len + w * (2 + v[7] * 6), (v[2] - 0.5) * w * 6, Math.max(0.8, w * 0.4), 0, 7);
      c.fillStyle = css(color, 0.8);
      c.fill();
    }
    c.restore();
  }
}

/** Columns: fingers pressed outward from the label, packed close, each ending in a round dark tip. */
function columns(c: Ctx, r: () => number, color: number[], amount: number, R: number) {
  const [p1, p2, p3] = [r() * 7, r() * 7, r() * 7];
  const N = 230;
  const count = N * amount;
  c.lineCap = "round";
  for (let i = 0; i < N; i++) {
    const v = Array.from({ length: 7 }, () => r());
    if (i >= count) break;
    const grown = Math.min(1, count - i);
    const a = v[0] * Math.PI * 2;
    // Uneven all around, like a torn flower.
    const lobe = 0.5 + 0.2 * Math.sin(a * 3 + p1) + 0.17 * Math.sin(a * 5 + p2) + 0.13 * Math.sin(a * 11 + p3);
    const end = R * (0.4 + 0.44 * Math.max(0, lobe) * (0.35 + 0.65 * v[1]) + (v[2] > 0.9 ? 0.17 : 0));
    const from = R * 0.3;
    const to = from + (Math.min(R * 0.94, end) - from) * grown;
    const w = R * (0.018 + 0.017 * v[3]);
    c.save();
    c.rotate(a);
    const g = c.createLinearGradient(from, 0, to, 0);
    g.addColorStop(0, css(color, 0.62));
    g.addColorStop(0.6, css(color, 0.42 + 0.2 * v[4]));
    g.addColorStop(1, css(color, 0.95));
    c.strokeStyle = g;
    c.lineWidth = w;
    c.beginPath();
    c.moveTo(from, 0);
    c.lineTo(to, 0);
    c.stroke();
    c.beginPath();
    c.ellipse(to, 0, w * (0.95 + v[5] * 0.7), w * 0.72, 0, 0, 7);
    c.fillStyle = css(mix(color, [0, 0, 0], 0.18), 0.95);
    c.fill();
    if (v[6] > 0.72) {
      // A faint smear on to the edge.
      c.strokeStyle = css(color, 0.2);
      c.lineWidth = w * 0.6;
      c.beginPath();
      c.moveTo(to, 0);
      c.lineTo(to + (R * 0.98 - to) * grown, 0);
      c.stroke();
    }
    c.restore();
  }
}

/** Bars: straight beams from the label to the edge, wider farther out, with short blocks in between. */
function bars(c: Ctx, r: () => number, color: number[], amount: number, R: number) {
  const N = 170;
  const count = N * amount;
  for (let i = 0; i < N; i++) {
    const v = Array.from({ length: 7 }, () => r());
    if (i >= count) break;
    const grown = Math.min(1, count - i);
    const a = v[0] * Math.PI * 2;
    c.save();
    c.rotate(a);
    if (i % 3 === 0) {
      const from = R * 0.29;
      const to = from + (R * (v[1] < 0.7 ? 1.02 : 0.66 + 0.25 * v[2]) - from) * grown;
      const wide = (0.012 + 0.05 * v[3] * v[3]) * (to / R);
      const g = c.createLinearGradient(from, 0, to, 0);
      g.addColorStop(0, css(color, 0.55));
      g.addColorStop(0.35, css(color, 0.72));
      g.addColorStop(1, css(color, 0.92));
      c.beginPath();
      c.moveTo(from, -R * 0.005);
      c.lineTo(to, -R * wide);
      c.quadraticCurveTo(to + R * wide * 0.7, 0, to, R * wide * (0.7 + 0.5 * v[4]));
      c.lineTo(from, R * 0.005);
      c.fillStyle = g;
      c.fill();
    } else {
      // Blocks with round ends, more of them toward the middle.
      const from = R * (0.32 + 0.52 * Math.pow(v[1], 1.5));
      const len = R * (0.05 + 0.13 * v[2]) * grown;
      const w = R * (0.012 + 0.02 * v[3]) * (0.6 + from / R);
      const g = c.createLinearGradient(from, 0, from + len, 0);
      g.addColorStop(0, css(color, 0.1));
      g.addColorStop(0.5, css(color, 0.6));
      g.addColorStop(1, css(mix(color, [0, 0, 0], 0.1), 0.92));
      c.strokeStyle = g;
      c.lineCap = "round";
      c.lineWidth = w;
      c.beginPath();
      c.moveTo(from, 0);
      c.lineTo(from + len, 0);
      c.stroke();
    }
    c.restore();
  }
}

const STYLES = [drops, columns, bars];

/** Draws a song's record. The same song looks the same everywhere: it all follows from its id. */
export function drawVinyl(el: HTMLCanvasElement, res: number, id: string, colors: string[], plays: number) {
  el.width = el.height = res;
  const c = el.getContext("2d")!;
  const R = res / 2;
  const [a, b, d] = colors.map(hexToRgb);
  c.translate(R, R);
  c.beginPath();
  c.arc(0, 0, R, 0, 7);
  c.clip();
  // Black, and solid, turns into the cover's color, and see-through.
  const t = part(plays, 10, 50);
  const base = mix([13, 13, 13], mix(a, [255, 255, 255], 0.08), t);
  const see = 1 - 0.34 * t;
  const g = c.createRadialGradient(0, 0, R * 0.3, 0, 0, R);
  g.addColorStop(0, css(mix(base, [0, 0, 0], 0.18), Math.min(1, see + 0.14)));
  g.addColorStop(0.4, css(base, see));
  g.addColorStop(0.95, css(mix(base, [255, 255, 255], 0.1), see));
  // The rim is thicker.
  g.addColorStop(0.975, css(mix(base, [255, 255, 255], 0.22), Math.min(1, see + 0.2)));
  g.addColorStop(1, css(mix(base, [0, 0, 0], 0.25), Math.min(1, see + 0.25)));
  c.fillStyle = g;
  c.fillRect(-R, -R, res, res);
  const splat = STYLES[Math.floor(rng(`style${id}`)() * STYLES.length)];
  const [one, two] = [part(plays, 78, 175), part(plays, 245, 500)];
  if (one) splat(c, rng(`splat1${id}`), b, one, R);
  // The second color goes on top, and leaves room for the first.
  if (two) splat(c, rng(`splat2${id}`), d, two * 0.5, R);
  if (plays >= 750 && typeof c.createConicGradient === "function") {
    // Platinum: a rainbow that turns with the record.
    const holo = c.createConicGradient(0, 0, 0);
    for (let i = 0; i <= 12; i++) holo.addColorStop(i / 12, `hsla(${(i * 60) % 360}, 95%, 72%, ${i % 2 ? 0.5 : 0.1})`);
    c.globalCompositeOperation = "screen";
    c.fillStyle = holo;
    c.fillRect(-R, -R, res, res);
    c.globalCompositeOperation = "source-over";
  }
  grooves(c, R, t);
  c.beginPath();
  c.arc(0, 0, R * 0.352, 0, 7);
  c.strokeStyle = "rgba(0,0,0,0.3)";
  c.lineWidth = R * 0.012;
  c.stroke();
}

/** Works out a song's colors ahead of time. */
export const prepareVinyl = (id: string, cover: string | undefined) => void paletteOf(cover, id);

/** The record in the record view: black until the song has been played a few times. */
export function PressedVinyl({ id, cover, size, smooth }: { id: string | undefined; cover: string | undefined; size: number; smooth?: boolean }) {
  const plays = useVinylPlays(id);
  const ref = useRef<HTMLCanvasElement>(null);
  const [colors, setColors] = useState<{ id: string; list: string[] } | null>(() => {
    const list = id && ready.get(cover ?? `seed:${id}`);
    return id && list ? { id, list } : null;
  });
  const on = plays > COLOR_FROM && !!id;
  useEffect(() => {
    if (!on || !id) return;
    let alive = true;
    paletteOf(cover, id).then((list) => alive && setColors({ id, list }));
    return () => void (alive = false);
  }, [on, id, cover]);
  const list = colors?.id === id ? colors!.list : null;
  // Black ones all look the same, however often they're played.
  const shown = list && on ? plays : 0;
  /** What's drawn right now (`smooth`: another look grows out of this one). */
  const at = useRef<number | null>(null);
  useLayoutEffect(() => {
    const draw = (n: number) => {
      at.current = n;
      if (ref.current) drawVinyl(ref.current, Math.min(1600, Math.round(size * (window.devicePixelRatio || 1))), id ?? "", list ?? BLACK, n);
    };
    const from = at.current;
    if (!smooth || from === null || from === shown) return draw(shown);
    let raf = 0;
    let start = 0;
    const step = (now: number) => {
      start ||= now;
      const k = Math.min(1, (now - start) / 380);
      const e = 1 - Math.pow(1 - k, 2);
      draw(k === 1 ? shown : Math.pow(Math.sqrt(from) + (Math.sqrt(shown) - Math.sqrt(from)) * e, 2));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [list, shown, size, id, smooth]);
  return <canvas ref={ref} className="rv-pressed" />;
}
const BLACK = ["#0d0d0d", "#0d0d0d", "#0d0d0d"];
