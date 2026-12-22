// Wear on covers, and the little repair job that makes them good as new: scrape off the grime,
// then paint over the worn spots.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { Icon } from "../icons";
import { hexToRgb } from "../theme";
import { set, useStore, type RepairJob } from "../store";
import type { WearPart } from "../types";
import { devLevels, EDGES, isWorn, levelsNow, NO_WEAR, paintWear, repairParts, wearImage, wearLevels, type WearLevels } from "../wear";
import { Cover, CroppedImage, IconButton } from "./common";

/** Drawn over a cover (its parent must be positioned). Shows nothing when it's not worn. */
export function WearLayer({ target, radius = 6 }: { target: string | null; radius?: number }) {
  const on = useStore((s) => s.settings.wear);
  const rec = useStore((s) => (target ? s.library.wear?.[target] : undefined));
  const dev = useStore((s) => (target ? devLevels(target, s.devWear) : undefined));
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!on || !target) return setUrl(null);
    let alive = true;
    const now = wearImage(target, wearLevels(target, rec, dev), (u) => alive && setUrl(u));
    if (now !== "") setUrl(now);
    return () => void (alive = false);
  }, [on, target, rec, dev]);
  if (!url) return null;
  return <span className="wear-layer" style={{ backgroundImage: `url("${url}")`, borderRadius: radius }} aria-hidden />;
}

/** Opens the repair shop for a cover. Only there when the cover is worn. */
export function RepairButton({ job }: { job: Omit<RepairJob, "target"> & { target: string | null } }) {
  const on = useStore((s) => s.settings.wear);
  // Redrawn as the wear changes.
  useStore((s) => (job.target ? s.library.wear?.[job.target] : undefined));
  useStore((s) => s.devWear);
  const { target } = job;
  if (!on || !target || !isWorn(levelsNow(target))) return null;
  return (
    <IconButton icon="brush" label="Repair cover" size={24} className="repair-btn" onClick={() => set({ repair: { ...job, target } })} />
  );
}

export function RepairView() {
  const job = useStore((s) => s.repair);
  if (!job) return null;
  return <Workshop key={job.target} job={job} />;
}

/** A flat brush, its tip at 0,0 and loaded with paint. */
function Brush({ paint }: { paint: string }) {
  return (
    <svg width="190" height="210" viewBox="-40 -40 190 210" aria-hidden>
      <defs>
        <linearGradient id="brush-hair" x1="-20" x2="20" y1="0" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#6b4a2c" />
          <stop offset="0.4" stopColor="#c79b66" />
          <stop offset="1" stopColor="#7a5531" />
        </linearGradient>
        <linearGradient id="brush-metal" x1="-19" x2="19" y1="0" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#7d858b" />
          <stop offset="0.28" stopColor="#f4f7f8" />
          <stop offset="0.55" stopColor="#aeb6bb" />
          <stop offset="1" stopColor="#5f676d" />
        </linearGradient>
        <linearGradient id="brush-wood" x1="-13" x2="13" y1="0" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#7a2417" />
          <stop offset="0.32" stopColor="#d9573c" />
          <stop offset="1" stopColor="#7c2216" />
        </linearGradient>
      </defs>
      <g transform="rotate(-40)">
        <path d="M-15 57h30c0 13-8 17-8.500 31-.5 17 3.500 30 2.500 46-.8 12-17.200 12-18 0-1-16 3-29 2.500-46C-7 74-15 70-15 57z" fill="url(#brush-wood)" />
        <circle cx="0" cy="133" r="3" fill="#2a0d08" />
        <path d="M-18 38L-20.500 5C-17-1-14 3-11-1c3-4 6 1 9-2s6 2 9-1 6 1 8 1 4 3 5.500 8L18 38z" fill="url(#brush-hair)" />
        <path d="M-14 36l-2-22M-8 36l-1.500-24M-2 36l-.5-25M4 36l.5-25M10 36l1.500-24M15 36l2-21" stroke="#4d331c" strokeOpacity="0.5" strokeWidth="1" fill="none" />
        <path d="M-20.500 5C-17-1-14 3-11-1c3-4 6 1 9-2s6 2 9-1 6 1 8 1 4 3 5.500 8l-.9 10c-2.600 5-4.600-1-7.600 4s-5-3-8 1-5 2-7.500-2-4.500 5-7.500 1-5 2-7.700-2.500z" fill={paint} />
        <path d="M-15 6c3-3 5 0 8-2M2 3c3-2 5 1 8-1" stroke="#fff" strokeOpacity="0.45" strokeWidth="2" strokeLinecap="round" fill="none" />
        <rect x="-19" y="36" width="38" height="23" rx="2.500" fill="url(#brush-metal)" />
        <path d="M-19 42h38M-19 53h38" stroke="#4e565b" strokeOpacity="0.55" strokeWidth="1.500" />
        <circle cx="-11" cy="47.500" r="1.500" fill="#5a6268" />
        <circle cx="11" cy="47.500" r="1.500" fill="#5a6268" />
      </g>
    </svg>
  );
}

const SIZE = 440;
const GRID = 40;
/** How much of the wear has to be painted over for it to count as done. */
const ENOUGH = 0.94;
/** Which edge a spot belongs to: the nearest one. */
function edgeOf(x: number, y: number): WearPart {
  const d: [WearPart, number][] = [["t", y], ["r", SIZE - x], ["b", SIZE - y], ["l", x]];
  return d.sort((a, b) => a[1] - b[1])[0][0];
}

function Workshop({ job }: { job: RepairJob }) {
  const start = useMemo(() => levelsNow(job.target), [job.target]);
  const [grimy, setGrimy] = useState(start.g > 0.02);
  const rubbed = useMemo(() => EDGES.filter((e) => start[e] > 0.02), [start]);
  const [worky, setWorky] = useState(rubbed.length > 0);
  const [cleaned, setCleaned] = useState(0);
  const [painted, setPainted] = useState(0);
  const [paint, setPaint] = useState("#a0522d");
  const [leaving, setLeaving] = useState(false);
  const [flying, setFlying] = useState(false);
  const bench = useRef<HTMLDivElement>(null);
  const phase = grimy ? "scrape" : worky ? "paint" : "done";
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  const grime = useRef<HTMLCanvasElement>(null);
  const worn = useRef<HTMLCanvasElement>(null);
  const wet = useRef<HTMLCanvasElement>(null);
  const bits = useRef<HTMLCanvasElement>(null);
  const tool = useRef<HTMLDivElement>(null);
  const cells = useRef(new Uint8Array(GRID * GRID));
  /** Worn spots still to paint, by the edge they're on, and how many there were. */
  const spots = useRef(new Map<number, WearPart>());
  const spotCount = useRef(0);
  const flakes = useRef<{ x: number; y: number; vx: number; vy: number; r: number; a: number; life: number }[]>([]);

  /** The cover on the page underneath: where this one came from and goes back to. */
  const place = () => [...document.querySelectorAll<HTMLElement>(".main-scroll .header-cover-wrap")].pop();
  const flight = useRef<() => void>(() => {});
  /** Glides the cover between its place on the page and the bench, moved by hand each frame (WebKit). */
  const fly = (home: HTMLElement, back: boolean, then: () => void) => {
    flight.current();
    const cover = bench.current!.querySelector<HTMLElement>(".workshop-cover")!;
    cover.style.transform = "none";
    const c = cover.getBoundingClientRect();
    const h = home.getBoundingClientRect();
    const dx = h.left + h.width / 2 - (c.left + c.width / 2);
    const dy = h.top + h.height / 2 - (c.top + c.height / 2);
    const from = performance.now();
    let raf = 0;
    home.style.visibility = "hidden";
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - from) / (back ? 520 : 460)));
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      const away = back ? e : 1 - e;
      const k = 1 + (h.width / c.width - 1) * away;
      cover.style.transform = `translate(${dx * away}px, ${dy * away}px) rotate(${-1.2 * (1 - away)}deg) scale(${k})`;
      if (t < 1) return void (raf = requestAnimationFrame(step));
      flight.current();
      then();
    };
    flight.current = () => {
      cancelAnimationFrame(raf);
      home.style.visibility = "";
      if (!back) cover.style.transform = "";
      flight.current = () => {};
    };
    step(from);
  };
  const canFly = (home: HTMLElement | undefined): home is HTMLElement => {
    if (!home || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
    const r = home.getBoundingClientRect();
    return r.bottom > 60 && r.top < window.innerHeight - 90;
  };
  const close = () => {
    if (leaving || flying) return;
    const home = place();
    if (canFly(home)) {
      setFlying(true);
      fly(home, true, () => set({ repair: null }));
      return;
    }
    setLeaving(true);
    window.setTimeout(() => set({ repair: null }), 260);
  };
  const closeRef = useRef(close);
  closeRef.current = close;
  useLayoutEffect(() => {
    const home = place();
    if (canFly(home)) fly(home, false, () => {});
    return () => flight.current();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeRef.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (job.cover) api.imageColor(job.cover).then(setPaint).catch(() => {});
  }, [job.cover]);

  // Lay the grime and the rubbed edges over the cover. Light grime is shown a bit stronger here,
  // so there's something to scrape.
  useEffect(() => {
    const g = grime.current!.getContext("2d")!;
    const w = worn.current!.getContext("2d")!;
    g.clearRect(0, 0, SIZE, SIZE);
    w.clearRect(0, 0, SIZE, SIZE);
    if (start.g > 0.02) g.drawImage(paintWear(job.target, { ...NO_WEAR, g: Math.max(0.55, start.g) }, "grime"), 0, 0, SIZE, SIZE);
    const only: WearLevels = { ...start, g: 0 };
    for (const e of EDGES) if (only[e] > 0.02) only[e] = Math.max(0.25, only[e]);
    w.drawImage(paintWear(job.target, only, "edges"), 0, 0, SIZE, SIZE);
    // The spots that count are wherever the wear can actually be seen.
    const seen = w.getImageData(0, 0, SIZE, SIZE).data;
    const cell = SIZE / GRID;
    spots.current.clear();
    for (let gy = 0; gy < GRID; gy++)
      for (let gx = 0; gx < GRID; gx++) {
        let a = 0;
        for (let y = 1; y < cell; y += 3) for (let x = 1; x < cell; x += 3) a += seen[((Math.floor(gy * cell + y) * SIZE + Math.floor(gx * cell + x)) << 2) + 3];
        const e = edgeOf((gx + 0.5) * cell, (gy + 0.5) * cell);
        if (a > 16 * 26 && rubbed.includes(e)) spots.current.set(gy * GRID + gx, e);
      }
    spotCount.current = spots.current.size;
  }, [job.target]);

  // Flakes falling off, and wet paint drying.
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const c = bits.current?.getContext("2d");
      if (c) {
        c.clearRect(0, 0, SIZE + 120, SIZE + 160);
        flakes.current = flakes.current.filter((f) => (f.life -= dt) > 0);
        for (const f of flakes.current) {
          f.vy += 900 * dt;
          f.x += f.vx * dt;
          f.y += f.vy * dt;
          f.a += dt * 8;
          c.save();
          c.translate(f.x + 60, f.y + 40);
          c.rotate(f.a);
          c.globalAlpha = Math.min(1, f.life * 2.5);
          c.fillStyle = phaseRef.current === "scrape" ? "#e9e6da" : paint;
          c.fillRect(-f.r, -f.r / 2, f.r * 2, f.r);
          c.restore();
        }
      }
      const p = wet.current?.getContext("2d");
      if (p) {
        p.globalCompositeOperation = "destination-out";
        p.fillStyle = "rgba(0,0,0,0.045)";
        p.fillRect(0, 0, SIZE, SIZE);
        p.globalCompositeOperation = "source-over";
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [paint]);

  const finishGrime = () => {
    grime.current?.classList.add("gone");
    repairParts(job.target, ["g"]);
    setCleaned(1);
    window.setTimeout(() => setGrimy(false), 420);
  };
  const finishPaint = () => {
    repairParts(job.target, rubbed);
    worn.current?.classList.add("gone");
    setPainted(1);
    setWorky(false);
  };

  // ------------------------------------------------------------------ the tools
  const at = useRef<{ x: number; y: number } | null>(null);
  const angle = useRef(0);
  /** The brush tips over a little the way it's dragged. */
  const lean = useRef(0);
  const lastX = useRef(0);
  const pos = (e: React.PointerEvent) => {
    const r = grime.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * SIZE, y: ((e.clientY - r.top) / r.height) * SIZE };
  };
  const moveTool = (p: { x: number; y: number }) => {
    if (tool.current) tool.current.style.transform = `translate(${p.x}px, ${p.y}px) rotate(${phase === "scrape" ? angle.current : lean.current}rad)`;
  };
  const stroke = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    const steps = Math.max(1, Math.ceil(dist / 5));
    for (let i = 1; i <= steps; i++) {
      const x = from.x + ((to.x - from.x) * i) / steps;
      const y = from.y + ((to.y - from.y) * i) / steps;
      if (phaseRef.current === "scrape") scrapeAt(x, y);
      else if (phaseRef.current === "paint") paintAt(x, y);
    }
    if (phaseRef.current === "scrape") {
      const done = cells.current.reduce((a, b) => a + b, 0) / cells.current.length;
      if (done >= 0.94) finishGrime();
      else setCleaned(done);
    }
  };
  const scrapeAt = (x: number, y: number) => {
    const c = grime.current!.getContext("2d")!;
    c.save();
    c.globalCompositeOperation = "destination-out";
    c.translate(x, y);
    c.rotate(angle.current);
    // A blade with a slightly uneven edge.
    for (let k = -4; k <= 4; k++) {
      c.globalAlpha = 0.55 + Math.random() * 0.45;
      c.fillRect(-7, k * 8 - 4, 14, 8.4);
    }
    c.restore();
    let fresh = 0;
    const cos = Math.cos(angle.current);
    const sin = Math.sin(angle.current);
    for (let k = -36; k <= 36; k += 6) {
      const gx = Math.floor(((x - sin * k) / SIZE) * GRID);
      const gy = Math.floor(((y + cos * k) / SIZE) * GRID);
      if (gx < 0 || gy < 0 || gx >= GRID || gy >= GRID) continue;
      const i = gy * GRID + gx;
      if (!cells.current[i]) (cells.current[i] = 1), fresh++;
    }
    if (fresh && flakes.current.length < 160) {
      for (let k = 0; k < Math.min(3, fresh); k++) flakes.current.push({ x: x + (Math.random() - 0.5) * 60, y: y + (Math.random() - 0.5) * 20, vx: (Math.random() - 0.5) * 240, vy: -120 * Math.random(), r: 1.5 + Math.random() * 4, a: Math.random() * 6, life: 0.5 + Math.random() * 0.5 });
    }
  };
  // Paint goes anywhere; the bar goes up when it covers a worn spot.
  const paintAt = (x: number, y: number) => {
    const cell = SIZE / GRID;
    const left = spots.current.size;
    for (let gy = Math.floor((y - 24) / cell); gy <= Math.floor((y + 24) / cell); gy++)
      for (let gx = Math.floor((x - 24) / cell); gx <= Math.floor((x + 24) / cell); gx++) {
        if (gx < 0 || gx >= GRID || Math.hypot((gx + 0.5) * cell - x, (gy + 0.5) * cell - y) > 27) continue;
        const e = spots.current.get(gy * GRID + gx);
        if (!e) continue;
        spots.current.delete(gy * GRID + gx);
        // A whole edge done is kept, even if the job is left for later.
        if (![...spots.current.values()].includes(e)) repairParts(job.target, [e]);
      }
    if (spots.current.size !== left) {
      const done = 1 - spots.current.size / Math.max(1, spotCount.current);
      if (done >= ENOUGH) finishPaint();
      else setPainted(done / ENOUGH);
    }
    const w = worn.current!.getContext("2d")!;
    w.save();
    w.globalCompositeOperation = "destination-out";
    const soft = w.createRadialGradient(x, y, 6, x, y, 30);
    soft.addColorStop(0, "rgba(0,0,0,0.9)");
    soft.addColorStop(1, "rgba(0,0,0,0)");
    w.fillStyle = soft;
    w.fillRect(x - 30, y - 30, 60, 60);
    w.restore();
    const p = wet.current!.getContext("2d")!;
    const [r, g, b] = hexToRgb(paint);
    for (let k = 0; k < 7; k++) {
      p.fillStyle = `rgba(${r + Math.random() * 30},${g + Math.random() * 30},${b + Math.random() * 30},0.5)`;
      p.beginPath();
      p.arc(x + (Math.random() - 0.5) * 34, y + (Math.random() - 0.5) * 34, 3 + Math.random() * 6, 0, Math.PI * 2);
      p.fill();
    }
  };

  const steps = [
    ...(start.g > 0.02 ? [{ id: "g", label: "Scrape off the grime", pct: grimy ? cleaned : 1 }] : []),
    ...(rubbed.length ? [{ id: "paint", label: "Repaint the worn spots", pct: worky ? painted : 1 }] : []),
  ];
  return (
    <div className={`workshop ${leaving ? "leaving" : ""} ${flying ? "flying" : ""}`} onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="workshop-bench" ref={bench}>
        <div
          className={`workshop-cover phase-${phase}`}
          onPointerDown={(e) => {
            if (phase === "done") return;
            e.currentTarget.setPointerCapture(e.pointerId);
            at.current = pos(e);
            stroke(at.current, at.current);
          }}
          onPointerMove={(e) => {
            const p = pos(e);
            if (at.current) {
              const dx = p.x - at.current.x;
              const dy = p.y - at.current.y;
              if (Math.hypot(dx, dy) > 3) {
                // The blade turns to face the way it's pushed.
                const want = Math.atan2(dy, dx);
                const turn = Math.atan2(Math.sin(want - angle.current), Math.cos(want - angle.current));
                angle.current += turn * 0.35;
                stroke(at.current, p);
                at.current = p;
              }
            }
            const sway = at.current ? Math.max(-0.32, Math.min(0.32, (p.x - lastX.current) * -0.03)) : 0;
            lean.current += (sway - lean.current) * 0.18;
            lastX.current = p.x;
            moveTool(p);
          }}
          onPointerUp={() => (at.current = null)}
          onPointerCancel={() => (at.current = null)}
        >
          <div className="workshop-art">
            {job.liked && !job.cover ? (
              <div className="cover cover-liked" style={{ width: SIZE, height: SIZE }}>
                <Icon name="heart" size={150} />
              </div>
            ) : job.cover && job.crop ? (
              <div className="cover cover-cropped" style={{ width: SIZE, height: SIZE }}>
                <CroppedImage url={job.cover} crop={job.crop} />
              </div>
            ) : (
              <Cover url={job.cover} seed={job.seed} size={SIZE} radius={0} />
            )}
          </div>
          <canvas ref={worn} width={SIZE} height={SIZE} className="workshop-grime" />
          <canvas ref={wet} width={SIZE} height={SIZE} className="workshop-wet" />
          <canvas ref={grime} width={SIZE} height={SIZE} className="workshop-grime" />
          <span className="workshop-shine" />
          <canvas ref={bits} width={SIZE + 120} height={SIZE + 160} className="workshop-bits" />
          {phase !== "done" && (
            <div ref={tool} className={`workshop-tool ${phase}`}>
              {phase === "scrape" ? (
                <svg width="110" height="84" viewBox="0 0 110 84" aria-hidden>
                  <path d="M10 6h16v72H10z" fill="#cfd6db" stroke="#5c666d" strokeWidth="2" />
                  <path d="M10 6h5v72h-5z" fill="#f5f8fa" />
                  <path d="M26 24l26 9v18l-26 9z" fill="#8d979e" stroke="#5c666d" strokeWidth="2" />
                  <rect x="50" y="31" width="54" height="22" rx="10" fill="#c8412b" stroke="#6d1d12" strokeWidth="2" />
                </svg>
              ) : (
                <Brush paint={paint} />
              )}
            </div>
          )}
        </div>
        <div className="workshop-side">
          <div className="workshop-kicker">Repair shop</div>
          <h2>{job.name}</h2>
          <p>
            {phase === "scrape"
              ? "Hold and drag the scraper across the cover until the grime is gone."
              : phase === "paint"
                ? "Now brush paint over the worn spots, in any order. It matches the cover as it dries."
                : steps.length
                  ? "Good as new."
                  : "This one doesn't need any work."}
          </p>
          <ul className="workshop-steps">
            {steps.map((s) => (
              <li key={s.id} className={s.pct >= 1 ? "done" : ""}>
                <span className="workshop-tick">{s.pct >= 1 && <Icon name="check" size={14} />}</span>
                <span>{s.label}</span>
                <i>
                  <b style={{ width: `${Math.min(1, s.pct) * 100}%` }} />
                </i>
              </li>
            ))}
          </ul>
          <div className="workshop-actions">
            {phase === "done" ? (
              <button className="btn primary" onClick={close}>
                Done
              </button>
            ) : (
              <>
                <button
                  className="btn outline small"
                  onClick={() => {
                    if (grimy) finishGrime();
                    if (rubbed.length) finishPaint();
                  }}
                >
                  Do it for me
                </button>
                <button className="btn plain small" onClick={close}>
                  {painted > 0 || (start.g > 0.02 && !grimy) ? "Finish later" : "Close"}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
