// Cobwebs and dust bunnies drawn over covers and page headers (see dusty.ts). Moving the mouse
// over them on a playlist's or album's own page brushes them off.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Dusty } from "../../src/pluginApi";
import { dustOff, useDust } from "./dusty";
import { rng } from "../../src/mixes";

/** Everything is drawn on a 256 x 256 cover and scaled to its real size. */
const N = 256;
const CELL = 16;
const BRUSH = 25;

type Rand = () => number;

function web(c: CanvasRenderingContext2D, r: Rand, x: number, y: number, facing: number, size: number) {
  const threads = Array.from({ length: 6 }, (_, i) => {
    const a = facing - Math.PI / 4 + (i / 5) * (Math.PI / 2) + (r() - 0.5) * 0.08;
    const len = size * (0.72 + r() * 0.35);
    return { x: Math.cos(a) * len, y: Math.sin(a) * len };
  });
  c.beginPath();
  for (const t of threads) {
    c.moveTo(x, y);
    c.lineTo(x + t.x, y + t.y);
  }
  for (let k = 1; k <= 6; k++) {
    const f = Math.pow(k / 6.4, 1.15);
    for (let i = 0; i < 5; i++) {
      if (r() < 0.07) continue; // a torn bit
      const [a, b] = [threads[i], threads[i + 1]];
      c.moveTo(x + a.x * f, y + a.y * f);
      c.quadraticCurveTo(x + ((a.x + b.x) / 2) * f * 0.8, y + ((a.y + b.y) / 2) * f * 0.8, x + b.x * f, y + b.y * f);
    }
  }
  c.lineWidth = 2.6;
  c.strokeStyle = "rgba(20,16,14,0.3)";
  c.stroke();
  c.lineWidth = 1.1;
  c.strokeStyle = "rgba(244,243,238,0.9)";
  c.stroke();
}

export function paint(c: CanvasRenderingContext2D, target: string, level: number) {
  const r = rng(`dust${target}`);
  // A film of dust.
  c.fillStyle = `rgba(190,184,172,${0.16 * level})`;
  c.fillRect(0, 0, N, N);
  for (let i = 0; i < 520 * level; i++) {
    c.fillStyle = `rgba(${220 + r() * 25},${215 + r() * 25},${205 + r() * 25},${0.25 + r() * 0.4})`;
    c.fillRect(r() * N, r() * N, 0.7 + r() * 1.3, 0.7 + r() * 1.3);
  }
  const corners = [[0, 0, 0.25], [N, 0, 0.75], [N, N, 1.25], [0, N, 1.75]].sort(() => r() - 0.5);
  for (let i = 0; i < Math.ceil(level * 4); i++) {
    const [x, y, a] = corners[i];
    web(c, r, x, y, a * Math.PI, (62 + 95 * level) * (0.8 + r() * 0.4));
  }
  if (level > 0.6) {
    // Long threads from side to side.
    c.beginPath();
    for (let i = 0; i < 3; i++) {
      const y = 20 + r() * 120;
      c.moveTo(0, y);
      c.quadraticCurveTo(N / 2, y + 40 + r() * 50, N, 20 + r() * 120);
    }
    c.lineWidth = 0.9;
    c.strokeStyle = "rgba(240,238,232,0.6)";
    c.stroke();
  }
}

interface Bunny {
  x: number;
  y: number;
  r: number;
  hairs: number[][];
  vx: number;
  vy: number;
  spin: number;
  life: number;
  off: boolean;
}

function bunny(c: CanvasRenderingContext2D, b: Bunny) {
  c.save();
  c.translate(b.x, b.y);
  c.rotate(b.spin);
  c.globalAlpha = Math.max(0, Math.min(1, b.life * 2));
  c.lineCap = "round";
  c.fillStyle = "#8f8a84";
  for (const s of [-1, 1]) {
    c.beginPath();
    c.ellipse(s * b.r * 0.4, -b.r * 1.05, b.r * 0.2, b.r * 0.62, s * 0.22, 0, 7);
    c.fill();
  }
  c.beginPath();
  c.arc(0, 0, b.r * 0.78, 0, 7);
  c.fill();
  c.lineWidth = 1;
  for (const [a, from, to, shade] of b.hairs) {
    c.strokeStyle = `rgb(${shade},${shade - 4},${shade - 9})`;
    c.beginPath();
    c.moveTo(Math.cos(a) * from, Math.sin(a) * from);
    c.quadraticCurveTo(Math.cos(a + 0.3) * to * 0.8, Math.sin(a + 0.3) * to * 0.8, Math.cos(a) * to, Math.sin(a) * to);
    c.stroke();
  }
  for (const s of [-1, 1]) {
    c.fillStyle = "#1d1917";
    c.beginPath();
    c.arc(s * b.r * 0.3, -b.r * 0.08, b.r * 0.15, 0, 7);
    c.fill();
    c.fillStyle = "#fff";
    c.beginPath();
    c.arc(s * b.r * 0.3 + 0.7, -b.r * 0.14, b.r * 0.05, 0, 7);
    c.fill();
  }
  c.restore();
}

/** Over a cover (its parent must be positioned). Nothing when it's clean. `brush`: the mouse can clean it. */
export function DustLayer({ radius = 6, brush = false, ...d }: Dusty & { radius?: number; brush?: boolean }) {
  const level = useDust(d);
  if (!level || !d.target) return null;
  return <Dust key={`${d.target}${level}`} target={d.target} level={level} radius={radius} canBrush={brush} />;
}

function Dust({ target, level, radius, canBrush }: { target: string; level: number; radius: number; canBrush: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const brush = useRef<(x: number, y: number) => void>(() => {});
  const last = useRef<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const res = Math.round(Math.max(160, Math.min(720, el.clientWidth * (window.devicePixelRatio || 1))));
    el.width = el.height = res;
    const c = el.getContext("2d")!;
    const k = res / N;
    const layer = document.createElement("canvas");
    layer.width = layer.height = res;
    const l = layer.getContext("2d")!;
    l.setTransform(k, 0, 0, k, 0, 0);
    paint(l, target, level);

    const r = rng(`bunny${target}`);
    const bunnies: Bunny[] = Array.from({ length: Math.round(level * 4) }, (_, i, all = Math.round(level * 4)) => {
      const size = 9 + r() * 7;
      return {
        x: ((i + 0.2 + r() * 0.6) / all) * N,
        y: N - size * 0.7,
        r: size,
        hairs: Array.from({ length: 80 }, () => [r() * 7, size * 0.4 * r(), size * (0.8 + r() * 0.4), 125 + Math.floor(r() * 65)]),
        vx: 0,
        vy: 0,
        spin: 0,
        life: 1,
        off: false,
      };
    });
    const bits: { x: number; y: number; vx: number; vy: number; a: number; len: number; life: number }[] = [];
    // The squares left to brush.
    const cells = new Set(Array.from({ length: (N / CELL) ** 2 }, (_, i) => i));
    const total = cells.size;
    let ending = 0;
    let raf = 0;
    let prev = 0;
    let timer = 0;

    const draw = () => {
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, res, res);
      c.globalAlpha = ending ? Math.max(0, 1 - (performance.now() - ending) / 380) : 1;
      c.drawImage(layer, 0, 0);
      c.globalAlpha = 1;
      c.setTransform(k, 0, 0, k, 0, 0);
      for (const b of bunnies) if (b.life > 0) bunny(c, b);
      c.lineWidth = 1.2;
      for (const p of bits) {
        c.strokeStyle = `rgba(240,238,232,${Math.min(0.9, p.life * 1.6)})`;
        c.beginPath();
        c.moveTo(p.x, p.y);
        c.quadraticCurveTo(p.x + Math.cos(p.a) * p.len, p.y + Math.sin(p.a) * p.len, p.x + Math.cos(p.a + 0.8) * p.len * 1.6, p.y + Math.sin(p.a + 0.8) * p.len * 1.6);
        c.stroke();
      }
    };
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - (prev || now)) / 1000);
      prev = now;
      for (const b of bunnies) {
        if (!b.off || b.life <= 0) continue;
        b.vy += 620 * dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.spin += b.vx * 0.012 * dt;
        // Hops along the bottom edge while it goes.
        if (b.y > N - b.r * 0.7 && b.vy > 0) (b.y = N - b.r * 0.7), (b.vy = -150);
        b.life -= dt * 0.9;
      }
      for (let i = bits.length - 1; i >= 0; i--) {
        const p = bits[i];
        p.vy += 130 * dt;
        p.vx *= 1 - 2 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.a += dt * 2;
        if ((p.life -= dt) <= 0) bits.splice(i, 1);
      }
      draw();
      const moving = bits.length > 0 || bunnies.some((b) => b.off && b.life > 0) || (ending > 0 && performance.now() - ending < 420);
      raf = moving ? requestAnimationFrame(frame) : 0;
      if (!raf) prev = 0;
    };
    const flee = (b: Bunny, from: number) => {
      if (b.off) return;
      b.off = true;
      b.vx = (b.x >= from ? 1 : -1) * (70 + Math.random() * 60);
      b.vy = -150 - Math.random() * 60;
    };
    brush.current = (x, y) => {
      if (ending) return;
      l.save();
      l.globalCompositeOperation = "destination-out";
      const g = l.createRadialGradient(x, y, BRUSH * 0.45, x, y, BRUSH);
      g.addColorStop(0, "rgba(0,0,0,1)");
      g.addColorStop(1, "rgba(0,0,0,0)");
      l.fillStyle = g;
      l.fillRect(x - BRUSH, y - BRUSH, BRUSH * 2, BRUSH * 2);
      l.restore();
      const had = cells.size;
      for (let gy = Math.floor((y - BRUSH) / CELL); gy <= (y + BRUSH) / CELL; gy++)
        for (let gx = Math.floor((x - BRUSH) / CELL); gx <= (x + BRUSH) / CELL; gx++)
          if (gx >= 0 && gy >= 0 && gx < N / CELL && gy < N / CELL && Math.hypot((gx + 0.5) * CELL - x, (gy + 0.5) * CELL - y) < BRUSH * 0.95) cells.delete(gy * (N / CELL) + gx);
      if (cells.size < had && bits.length < 70)
        for (let i = 0; i < 2; i++)
          bits.push({ x: x + (Math.random() - 0.5) * 30, y: y + (Math.random() - 0.5) * 30, vx: (Math.random() - 0.5) * 90, vy: -30 * Math.random(), a: Math.random() * 7, len: 3 + Math.random() * 7, life: 0.5 + Math.random() * 0.5 });
      for (const b of bunnies) if (Math.hypot(b.x - x, b.y - y) < b.r + BRUSH) flee(b, x);
      if (cells.size < total * 0.42) {
        // Mostly clean: the rest comes off by itself.
        ending = performance.now();
        bunnies.forEach((b) => flee(b, x));
        timer = window.setTimeout(() => ((timer = 0), dustOff(target)), 1150);
      }
      raf ||= requestAnimationFrame(frame);
    };
    draw();
    return () => {
      cancelAnimationFrame(raf);
      // Left while the last bits were falling: it's clean all the same.
      if (timer) (window.clearTimeout(timer), dustOff(target));
      brush.current = () => {};
    };
  }, [target, level]);

  const move = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    const p = { x: ((e.clientX - r.left) / r.width) * N, y: ((e.clientY - r.top) / r.height) * N };
    const from = last.current ?? p;
    const steps = Math.max(1, Math.ceil(Math.hypot(p.x - from.x, p.y - from.y) / 12));
    for (let i = 1; i <= steps; i++) brush.current(from.x + ((p.x - from.x) * i) / steps, from.y + ((p.y - from.y) * i) / steps);
    last.current = p;
  };
  return <canvas ref={ref} className={`dust-layer ${canBrush ? "brushable" : ""}`} style={{ borderRadius: radius }} onPointerMove={canBrush ? move : undefined} onPointerLeave={() => (last.current = null)} aria-hidden />;
}

/** The threads of a web in the top left corner, `size` across. */
function webPath(size: number, seed: string): string {
  const r = rng(seed);
  const threads = [0.02, 0.4, 0.79, 1.18, 1.55].map((a) => ({ a, len: size * (0.78 + r() * 0.22) }));
  const at = (t: { a: number; len: number }, f: number) => `${(Math.cos(t.a) * t.len * f).toFixed(1)} ${(Math.sin(t.a) * t.len * f).toFixed(1)}`;
  let path = threads.map((t) => `M0 0L${at(t, 1)}`).join("");
  for (const f of [0.22, 0.38, 0.55, 0.74, 0.93])
    for (let i = 0; i < 4; i++) {
      const [p, q] = [threads[i], threads[i + 1]];
      path += `M${at(p, f)}Q${at({ a: (p.a + q.a) / 2, len: (p.len + q.len) / 2 }, f * 0.8)} ${at(q, f)}`;
    }
  return path;
}

function BunnyIcon({ size }: { size: number }) {
  return (
    <svg width={size} height={size * 1.1} viewBox="-11 -14 22 24" aria-hidden>
      <g fill="#a19b94" stroke="#7d7771" strokeWidth="0.7">
        <ellipse cx="-3" cy="-8" rx="1.7" ry="4.6" transform="rotate(-12 -3 -8)" />
        <ellipse cx="3" cy="-8" rx="1.7" ry="4.6" transform="rotate(12 3 -8)" />
      </g>
      <circle r="6.6" cy="1.5" fill="#a19b94" stroke="#8a847d" strokeWidth="2.4" strokeDasharray="0.9 1.1" />
      <circle cx="-2.2" cy="0.7" r="1.1" fill="#1d1917" />
      <circle cx="2.2" cy="0.7" r="1.1" fill="#1d1917" />
    </svg>
  );
}

/** On a playlist's or album's page: webs in the corners of its header and bunnies along the bottom. */
export function DustPage(d: Dusty) {
  const level = useDust(d);
  // What's shown while the last of it falls off.
  const [shown, setShown] = useState(level);
  const [gone, setGone] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (level) {
      setGone(new Set());
      return setShown(level);
    }
    const id = window.setTimeout(() => setShown(0), 700);
    return () => window.clearTimeout(id);
  }, [level, d.target]);
  if (!shown || !d.target) return null;
  const r = rng(`page${d.target}`);
  const off = (key: string) => () => setGone((g) => (g.has(key) ? g : new Set(g).add(key)));
  const cls = (key: string) => (!level || gone.has(key) ? "gone" : "");
  const webs = [
    { key: "tr", size: 110 + 150 * shown, flip: true },
    ...(shown > 0.45 ? [{ key: "tl", size: 60 + 90 * shown, flip: false }] : []),
  ];
  return (
    <div className="dust-page" aria-hidden>
      {webs.map((w) => {
        const path = webPath(w.size, `${d.target}${w.key}`);
        return (
          <span key={w.key} className={`dust-web ${w.key}`}>
            <svg className={cls(w.key)} width={w.size} height={w.size} viewBox={`0 0 ${w.size} ${w.size}`} onPointerEnter={off(w.key)}>
              <path d={`M0 0H${w.size}L0 ${w.size}Z`} className="hit" />
              <path d={path} fill="none" stroke="rgba(20,16,14,0.3)" strokeWidth="2.6" />
              <path d={path} fill="none" stroke="#f4f3ee" strokeWidth="1.1" opacity="0.85" />
            </svg>
          </span>
        );
      })}
      {Array.from({ length: Math.round(shown * 5) }, (_, i) => (
        <span key={i} className={`dust-bunny ${cls(`b${i}`)}`} style={{ left: `${30 + ((i + 0.15 + r() * 0.7) / Math.round(shown * 5)) * 66}%`, animationDelay: gone.has(`b${i}`) || !level ? "0s" : `${-r() * 3}s` }} onPointerEnter={off(`b${i}`)}>
          <BunnyIcon size={20 + r() * 14} />
        </span>
      ))}
    </div>
  );
}
