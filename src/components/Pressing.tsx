// The little record that shows how rare a pressing is, and a song's colored vinyl (see pressing.ts).
import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { rng } from "../mixes";
import { TIERS, useListTier, useSongPlays, useSongTier } from "../pressing";
import { hexToRgb, hslHex, rgbToHsl } from "../theme";
import { hueOf } from "../meta";

function Badge({ tier, size }: { tier: number; size: number }) {
  if (!tier) return null;
  return (
    <span key={tier} className={`press press-${tier}`} style={{ width: size, height: size }} title={`${TIERS[tier - 1]} pressing`}>
      <i />
    </span>
  );
}
/** `from`: the lowest tier shown (lists leave out the common ones). */
export function SongBadge({ id, size = 16, from = 1 }: { id: string; size?: number; from?: number }) {
  const tier = useSongTier(id);
  return tier >= from ? <Badge tier={tier} size={size} /> : null;
}
export function ListBadge({ target, kind, id, size = 24 }: { target: string | null; kind: "playlist" | "album"; id: string; size?: number }) {
  return <Badge tier={useListTier(target, kind, id)} size={size} />;
}

// ------------------------------------------------------------------ the song's record

const palettes = new Map<string, Promise<string[]>>();
function paletteOf(url: string | undefined, seed: string): Promise<string[]> {
  const key = url ?? `seed:${seed}`;
  let p = palettes.get(key);
  if (!p) {
    p = (url ? api.imagePalette(url).catch(() => [] as string[]) : Promise.resolve([] as string[])).then((found) => {
      const out = found.length ? [...found] : [hslHex(hueOf(seed), 0.6, 0.45)];
      const light = (h: string) => rgbToHsl(...hexToRgb(h));
      // A cover with fewer colors gets darker and lighter versions of what it has.
      while (out.length < 3) {
        const [h, s, l] = light(out[0]);
        out.push(hslHex(h, s, out.length === 1 ? (l > 0.45 ? l * 0.35 : 0.8) : l > 0.45 ? 0.94 : 0.1));
      }
      // Splatter has to stand out from what it's on.
      for (const i of [1, 2]) {
        const [h, s, l] = light(out[i]);
        const near = out.slice(0, i).some((o) => {
          const a = hexToRgb(o);
          const b = hexToRgb(out[i]);
          return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 90;
        });
        if (near) out[i] = hslHex(h, s, l > 0.5 ? Math.max(0.08, l - 0.42) : Math.min(0.94, l + 0.42));
      }
      return out;
    });
    palettes.set(key, p);
  }
  return p;
}

const part = (p: number, from: number, to: number) => Math.min(1, Math.max(0, (p - from) / (to - from)));
const css = (c: number[], a = 1) => `rgba(${c.map(Math.round).join(",")},${a})`;
const mix = (a: number[], b: number[], t: number) => a.map((v, i) => v + (b[i] - v) * t);

/** Paint thrown at the middle of the spinning vinyl: drops stretched outward, thin at the tail. */
function splatter(c: CanvasRenderingContext2D, seed: string, color: number[], amount: number, R: number) {
  const r = rng(seed);
  const N = 150;
  // A few directions get most of it.
  const jets = Array.from({ length: 5 }, () => r() * Math.PI * 2);
  const count = N * amount;
  for (let i = 0; i < N; i++) {
    const v = Array.from({ length: 9 }, () => r()); // always the same numbers, however many are drawn
    if (i >= count) break;
    const grown = Math.min(1, count - i);
    const a = v[0] < 0.6 ? jets[Math.floor(v[1] * 5)] + (v[2] - 0.5) * 0.75 : v[1] * Math.PI * 2;
    const from = R * (0.34 + 0.62 * Math.pow(v[3], 0.8));
    const big = Math.pow(v[4], 3);
    const len = R * (0.018 + 0.05 * v[5] + 0.17 * big) * (0.6 + from / R) * grown;
    const w = R * (0.004 + 0.008 * v[6] + 0.014 * big) * grown;
    c.save();
    c.rotate(a);
    c.translate(from, 0);
    c.rotate((v[7] - 0.5) * 0.35);
    c.beginPath();
    c.moveTo(0, 0);
    c.bezierCurveTo(len * 0.45, -w * 0.5, len * 0.6, -w * 1.5, len * 0.88, -w);
    c.bezierCurveTo(len + w * 0.9, -w * 0.5, len + w * 0.9, w * 0.6, len * 0.88, w);
    c.bezierCurveTo(len * 0.6, w * (0.8 + v[8] * 0.8), len * 0.45, w * 0.3, 0, 0);
    c.fillStyle = css(color, 0.72 + 0.25 * v[8]);
    c.fill();
    // Thicker paint in the bigger drops.
    if (big > 0.12) {
      c.beginPath();
      c.ellipse(len * 0.8, 0, len * 0.1, w * 0.55, 0, 0, 7);
      c.fillStyle = css(mix(color, [0, 0, 0], 0.28), 0.5);
      c.fill();
    }
    // Specks flying off the end.
    if (v[6] > 0.45) {
      c.beginPath();
      c.arc(len + w * (2 + v[7] * 5), (v[2] - 0.5) * w * 5, Math.max(0.8, w * 0.35), 0, 7);
      c.fillStyle = css(color, 0.8);
      c.fill();
    }
    c.restore();
  }
}

/** Under the grooves of the record. Black until the song has been played a few times. */
export function PressedVinyl({ id, cover, size }: { id: string | undefined; cover: string | undefined; size: number }) {
  const plays = useSongPlays(id);
  const ref = useRef<HTMLCanvasElement>(null);
  const [colors, setColors] = useState<{ id: string; list: string[] } | null>(null);
  const on = plays > 10 && !!id;
  useEffect(() => {
    if (!on || !id) return;
    let alive = true;
    paletteOf(cover, id).then((list) => alive && setColors({ id, list }));
    return () => void (alive = false);
  }, [on, id, cover]);
  useEffect(() => {
    const el = ref.current;
    if (!el || !id || colors?.id !== id) return;
    const res = Math.min(1400, Math.round(size * (window.devicePixelRatio || 1)));
    el.width = el.height = res;
    const c = el.getContext("2d")!;
    const R = res / 2;
    const [a, b, d] = colors.list.map(hexToRgb);
    c.translate(R, R);
    c.beginPath();
    c.arc(0, 0, R, 0, 7);
    c.clip();
    // Black turns into the cover's color.
    const base = mix([13, 13, 13], a, part(plays, 10, 50));
    const g = c.createRadialGradient(0, 0, R * 0.3, 0, 0, R);
    g.addColorStop(0, css(mix(base, [0, 0, 0], 0.2)));
    g.addColorStop(0.5, css(base));
    g.addColorStop(0.95, css(mix(base, [255, 255, 255], 0.06)));
    g.addColorStop(1, css(mix(base, [0, 0, 0], 0.3)));
    c.fillStyle = g;
    c.fillRect(-R, -R, res, res);
    splatter(c, `splat1${id}`, b, part(plays, 78, 175), R);
    splatter(c, `splat2${id}`, d, part(plays, 245, 500), R);
    if (plays >= 750 && c.createConicGradient) {
      // Platinum: a rainbow that turns with the record.
      const holo = c.createConicGradient(0, 0, 0);
      for (let i = 0; i <= 12; i++) holo.addColorStop(i / 12, `hsla(${(i * 60) % 360}, 95%, 72%, ${i % 2 ? 0.5 : 0.1})`);
      c.globalCompositeOperation = "screen";
      c.fillStyle = holo;
      c.fillRect(-R, -R, res, res);
      c.globalCompositeOperation = "source-over";
    }
    // Grooves, drawn in here since the black record's own are left out.
    for (let r = R * 0.36; r < R * 0.965; r += Math.max(3, R * 0.009)) {
      c.beginPath();
      c.arc(0, 0, r, 0, 7);
      c.strokeStyle = "rgba(0,0,0,0.13)";
      c.lineWidth = 1.2;
      c.stroke();
    }
    c.beginPath();
    c.arc(0, 0, R * 0.352, 0, 7);
    c.strokeStyle = "rgba(0,0,0,0.3)";
    c.lineWidth = R * 0.012;
    c.stroke();
  }, [colors, plays, size, id]);
  if (!on) return null;
  return <canvas ref={ref} className={`rv-pressed ${colors?.id === id ? "shown" : ""}`} />;
}
