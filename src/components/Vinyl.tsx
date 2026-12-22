// The plain black record. The Rare Pressings plugin draws its own colored ones, with the same grooves.
import { useLayoutEffect, useRef } from "react";
import { rng } from "../mixes";

type Ctx = CanvasRenderingContext2D;

/**
 * The grooves, drawn as real rings in the picture: as a repeating CSS gradient, Linux's web view
 * turned them into wide bars while the record spun. `color`: 0 on black vinyl, 1 on colored.
 */
export function grooves(c: Ctx, R: number, color: number) {
  // Never finer than the screen can show.
  const step = Math.max(2.6, R * 0.0052);
  const r = rng("grooves");
  // The wider gaps between songs.
  const gaps = [0.5, 0.63, 0.74, 0.87].map((g) => g + (r() - 0.5) * 0.04);
  c.lineWidth = step * 0.42;
  for (let q = R * 0.37, i = 0; q < R * 0.965; q += step, i++) {
    const gap = gaps.some((g) => Math.abs(q / R - g) < 0.0035);
    // Slowly changing light and dark, like louder and quieter parts.
    const wave = 0.5 + 0.5 * Math.sin(i * 0.21) * Math.sin(i * 0.047 + 1);
    c.beginPath();
    c.arc(0, 0, q, 0, 7);
    c.strokeStyle = gap ? `rgba(0,0,0,${color > 0.5 ? 0.09 : 0.16})` : color > 0.5 ? `rgba(0,0,0,${0.025 + 0.03 * wave})` : `rgba(255,255,255,${0.012 + 0.02 * wave})`;
    c.stroke();
  }
}

export function BlackVinyl({ size }: { size: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const res = Math.min(1600, Math.round(size * (window.devicePixelRatio || 1)));
    el.width = el.height = res;
    const c = el.getContext("2d")!;
    const R = res / 2;
    c.translate(R, R);
    c.beginPath();
    c.arc(0, 0, R, 0, 7);
    c.clip();
    const g = c.createRadialGradient(0, 0, R * 0.3, 0, 0, R);
    g.addColorStop(0, "#0b0b0b");
    g.addColorStop(0.4, "#0d0d0d");
    g.addColorStop(0.95, "#252525");
    g.addColorStop(0.975, "#424242");
    g.addColorStop(1, "#0a0a0a");
    c.fillStyle = g;
    c.fillRect(-R, -R, res, res);
    grooves(c, R, 0);
    c.beginPath();
    c.arc(0, 0, R * 0.352, 0, 7);
    c.strokeStyle = "rgba(0,0,0,0.3)";
    c.lineWidth = R * 0.012;
    c.stroke();
  }, [size]);
  return <canvas ref={ref} className="rv-pressed" />;
}
