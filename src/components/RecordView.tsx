// The record player page: a spinning record (half off the right edge) over a music staff.
// A white wave scrolls across the staff at the song's tempo, taller where the music is louder.
// Dynamics and "rit." / "accel." come from the song's loudness and tempo.
// Drag the record to scratch (downloaded songs only).
import { useEffect, useRef, useState } from "react";
import { analyze, envAt, tempoAt, type Analysis } from "../analysis";
import { Icon } from "../icons";
import { effectiveMeta, resolveImage } from "../meta";
import { getAudio } from "../player";
import { prepareScratch } from "../scratch";
import { drag as spinDrag, grab, isManual, nudge, release, setRecordViewOpen, spin } from "../spin";
import { set, useCurrentTrack, useStore } from "../store";
import { useCoverColor } from "./common";


function QuarterNote({ size = 18 }: { size?: number }) {
  return (
    <svg width={size * 0.6} height={size} viewBox="0 0 12 20" className="metro-note" aria-hidden>
      <ellipse cx="4.6" cy="16" rx="4.2" ry="3" transform="rotate(-22 4.6 16)" fill="currentColor" />
      <rect x="7.6" y="1" width="1.5" height="15" fill="currentColor" />
    </svg>
  );
}

export function RecordView() {
  const open = useStore((s) => s.recordOpen);
  // Stay mounted briefly after closing so the exit animation can play.
  const [shown, setShown] = useState(open);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (open) {
      setShown(true);
      setClosing(false);
      setRecordViewOpen(true);
      return;
    }
    if (!shown) return;
    setClosing(true);
    const id = window.setTimeout(() => {
      setShown(false);
      setClosing(false);
      setRecordViewOpen(false);
    }, 420);
    return () => window.clearTimeout(id);
  }, [open]);
  if (!shown) return null;
  return <Record closing={closing} />;
}

function Record({ closing }: { closing: boolean }) {
  const track = useCurrentTrack();
  const playing = useStore((s) => s.player.playing);
  const meta = track ? effectiveMeta(track) : null;
  const color = useCoverColor(meta?.coverUrl, track?.id ?? "none");
  const local = !!track?.filePath;
  const [an, setAn] = useState<Analysis | null>(null);
  const [anState, setAnState] = useState<"idle" | "loading" | "done" | "none">("idle");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const discRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 1200, h: 700 });

  const close = () => set({ recordOpen: false });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Tempo and loudness (downloaded songs only).
  useEffect(() => {
    setAn(null);
    if (!track?.filePath) {
      setAnState("none");
      return;
    }
    let alive = true;
    setAnState("loading");
    analyze(track).then((a) => {
      if (!alive) return;
      setAn(a);
      setAnState(a ? "done" : "none");
    });
    prepareScratch(track);
    return () => {
      alive = false;
    };
  }, [track?.id, track?.filePath]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const S = Math.round(Math.min(size.h * 0.92, size.w * 0.62));
  const recLeft = size.w - S / 2;
  const recTop = (size.h - S) / 2;

  // ------------------------------------------------------------------ animation loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d")!;
    const audio = getAudio();
    const css = getComputedStyle(document.documentElement);
    const highlight = css.getPropertyValue("--highlight").trim() || "#ffffff";
    const off = document.createElement("canvas");
    const octx = off.getContext("2d")!;
    let raf = 0;

    const frame = (nowMs: number) => {
      void nowMs;
      const dpr = window.devicePixelRatio || 1;
      const W = size.w;
      const H = size.h;
      if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
      }

      // ---- the record's rotation comes from the spin module (it also handles scratching)
      if (discRef.current) discRef.current.style.transform = `rotate(${spin.angle % 360}deg)`;

      // ---- staff
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const gap = Math.max(14, Math.min(26, H / 20));
      const mid = H / 2;
      const bottom = mid + 2 * gap;
      const yOf = (p: number) => bottom - (p * gap) / 2;
      const clefX = 36;
      const startX = clefX + gap * 3.4;
      const spawnX = recLeft + S * 0.08;
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = "rgba(255,255,255,0.32)";
      for (let i = 0; i < 5; i++) {
        const y = mid + (i - 2) * gap;
        ctx.beginPath();
        ctx.moveTo(clefX - 12, y);
        ctx.lineTo(W, y);
        ctx.stroke();
      }
      // Treble clef. No time signature or bar lines: the meter isn't known.
      ctx.fillStyle = "rgba(255,255,255,0.9)";
      ctx.font = `${gap * 6.4}px "Segoe UI Symbol", "Apple Symbols", "Noto Music", "Bravura", serif`;
      ctx.textBaseline = "alphabetic";
      ctx.fillText("\u{1D11E}", clefX - 6, yOf(-2) + gap * 0.9);

      // ---- timing: a sixteenth is wide enough that neighbouring notes never touch,
      // so faster songs scroll faster.
      const now = audio.currentTime || 0;
      const bpm = an?.bpm ?? 120;
      const period = 60 / bpm;
      const offset = an?.bpm ? an.offset : 0;
      const beatPx = gap * 7.6;
      const v = beatPx / period;
      const xAt = (t: number) => spawnX - (now - t) * v;
      const tLeft = now - (spawnX - startX + gap * 4) / v;
      const alphaAt = (x: number) => Math.max(0, Math.min(1, (x - startX) / 70)) * Math.max(0, Math.min(1, (spawnX - x) / 30 + 0.2));

      // Dynamics and tempo markings every four beats (downloaded songs only).
      if (an) {
        const k0 = Math.max(0, Math.floor((tLeft - offset) / period));
        const k1 = Math.floor((now - offset) / period);
        for (let k = k0 + ((4 - (k0 % 4)) % 4); k <= k1; k += 4) {
          const x = xAt(offset + k * period);
          drawMarks(k / 4, x - gap * 0.6, alphaAt(x));
        }
      }

      drawWave();

      // ------------------------------------------------------------------ wave
      /**
       * A white wave that scrolls out of the record at the song's tempo (two waves per beat),
       * taller where the music is louder, filled underneath with white that fades out lower down.
       */
      function drawWave() {
        const x0 = startX - gap * 2;
        const x1 = spawnX;
        if (x1 <= x0) return;
        const radPerSec = (2 * Math.PI * 2) / period;
        const loud = (t: number) => {
          if (t < 0) return 0;
          if (an) {
            let sum = 0;
            for (let j = -2; j <= 2; j++) sum += envAt(an, t + j * 0.025);
            return sum / 5;
          }
          return local ? 0.15 : 0.3 + 0.1 * Math.sin(t * 0.9); // streamed songs: a gentle idle wave
        };
        const texture = (t: number) => (an ? Math.min(1, Math.abs(envAt(an, t + 0.04) - envAt(an, t - 0.04)) * 6) : 0.25);
        const pts: [number, number][] = [];
        for (let x = x0; x <= x1 + 0.5; x += 3) {
          const t = now - (x1 - x) / v;
          const ph = (t - offset) * radPerSec;
          const shape = Math.sin(ph) * 0.8 + Math.sin(ph * 2.03 + 1.3) * 0.2 * (0.4 + texture(t));
          pts.push([x, mid - gap * 2.4 * Math.max(0.04, loud(t)) * shape]);
        }

        const dprNow = window.devicePixelRatio || 1;
        if (off.width !== canvas!.width || off.height !== canvas!.height) {
          off.width = canvas!.width;
          off.height = canvas!.height;
        }
        octx.setTransform(dprNow, 0, 0, dprNow, 0, 0);
        octx.globalCompositeOperation = "source-over";
        octx.clearRect(0, 0, W, H);
        const fadeTop = mid - gap * 3;
        const fadeBottom = mid + gap * 5.5;
        const trace = () => {
          octx.beginPath();
          octx.moveTo(pts[0][0], pts[0][1]);
          for (let i = 1; i < pts.length; i++) octx.lineTo(pts[i][0], pts[i][1]);
        };
        // Fill underneath, fading out as it goes lower.
        trace();
        octx.lineTo(x1, fadeBottom);
        octx.lineTo(x0, fadeBottom);
        octx.closePath();
        const fill = octx.createLinearGradient(0, fadeTop, 0, fadeBottom);
        fill.addColorStop(0, "rgba(255,255,255,0.34)");
        fill.addColorStop(0.45, "rgba(255,255,255,0.12)");
        fill.addColorStop(1, "rgba(255,255,255,0)");
        octx.fillStyle = fill;
        octx.fill();
        // The line itself, with a soft glow.
        trace();
        octx.lineWidth = 2.6;
        octx.lineJoin = "round";
        octx.strokeStyle = "#ffffff";
        octx.shadowColor = "rgba(255,255,255,0.65)";
        octx.shadowBlur = 10;
        octx.stroke();
        octx.shadowBlur = 0;
        // Fade in from the clef, brightest where it leaves the record.
        octx.globalCompositeOperation = "destination-in";
        const across = octx.createLinearGradient(x0, 0, x1, 0);
        across.addColorStop(0, "rgba(0,0,0,0)");
        across.addColorStop(0.12, "rgba(0,0,0,0.55)");
        across.addColorStop(1, "rgba(0,0,0,1)");
        octx.fillStyle = across;
        octx.fillRect(0, 0, W, H);
        octx.globalCompositeOperation = "source-over";
        ctx.drawImage(off, 0, 0, W, H);
      }

      // ------------------------------------------------------------------ markings
      function level(val: number) {
        return val < 0.16 ? "pp" : val < 0.3 ? "p" : val < 0.45 ? "mp" : val < 0.6 ? "mf" : val < 0.78 ? "f" : "ff";
      }
      function barLoud(b: number) {
        const t0 = offset + b * 4 * period;
        let s0 = 0;
        for (let j = 0; j < 8; j++) s0 += an ? envAt(an, t0 + (j + 0.5) * (period / 2)) : 0;
        return s0 / 8;
      }
      function tempoMark(b: number): "rit." | "accel." | null {
        if (!an?.bpm) return null;
        const t0 = offset + b * 4 * period;
        const cur = tempoAt(an, t0);
        const prev = tempoAt(an, t0 - 8);
        if (!cur || !prev) return null;
        const ratio = cur / prev;
        return ratio < 0.965 ? "rit." : ratio > 1.035 ? "accel." : null;
      }
      function drawMarks(b: number, x: number, a: number) {
        if (b < 0 || a <= 0) return;
        ctx.save();
        ctx.globalAlpha = a;
        ctx.fillStyle = "rgba(255,255,255,0.92)";
        const lv = level(barLoud(b));
        if (b === 0 || level(barLoud(b - 1)) !== lv) {
          ctx.font = `italic bold ${gap * 1.35}px "Times New Roman", Georgia, serif`;
          ctx.fillText(lv, x, mid + gap * 4.6);
        } else {
          const d0 = barLoud(b) - barLoud(b - 1);
          if (Math.abs(d0) > 0.06) {
            const len = beatPx * 3.2;
            const y = mid + gap * 4.2;
            ctx.strokeStyle = "rgba(255,255,255,0.75)";
            ctx.lineWidth = 1.3;
            ctx.beginPath();
            if (d0 > 0) {
              ctx.moveTo(x + len, y - gap * 0.45);
              ctx.lineTo(x, y);
              ctx.lineTo(x + len, y + gap * 0.45);
            } else {
              ctx.moveTo(x, y - gap * 0.45);
              ctx.lineTo(x + len, y);
              ctx.lineTo(x, y + gap * 0.45);
            }
            ctx.stroke();
          }
        }
        const tm = tempoMark(b);
        const prevTm = b > 0 ? tempoMark(b - 1) : null;
        if (tm !== prevTm) {
          ctx.font = `italic ${gap * 1.2}px "Times New Roman", Georgia, serif`;
          const label = tm ?? (prevTm ? "a tempo" : null);
          if (label) {
            ctx.fillStyle = tm ? highlight : "rgba(255,255,255,0.85)";
            ctx.fillText(label, x, mid - gap * 4.2);
          }
        }
        ctx.restore();
      }

      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [an, size, S, recLeft, track?.id, local]);

  // ------------------------------------------------------------------ scratching
  const center = () => {
    const r = wrapRef.current!.getBoundingClientRect();
    return { x: r.left + recLeft + S / 2, y: r.top + recTop + S / 2 };
  };
  const angleOf = (e: React.PointerEvent) => {
    const c = center();
    return (Math.atan2(e.clientY - c.y, e.clientX - c.x) * 180) / Math.PI;
  };
  const onDown = (e: React.PointerEvent) => {
    if (!local || !track) return;
    (e.target as Element).setPointerCapture(e.pointerId);
    grab(angleOf(e));
  };
  const onMove = (e: React.PointerEvent) => spinDrag(angleOf(e));
  const onUp = () => release();
  const onWheel = (e: React.WheelEvent) => {
    if (!local || !track) return;
    nudge(e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY);
  };

  const cover = meta?.coverUrl ? resolveImage(meta.coverUrl) : undefined;
  return (
    <div className={`record-view ${closing ? "closing" : ""}`} style={{ ["--rv" as any]: color }}>
      <div className="rv-bg" style={cover ? { backgroundImage: `url("${cover}")` } : undefined} />
      <div className="rv-shade" />
      <div className="rv-stage" ref={wrapRef}>
        <canvas ref={canvasRef} className="rv-canvas" style={{ width: size.w, height: size.h }} />
        <div
          className={`rv-record ${local ? "scratchable" : ""} ${playing ? "playing" : ""}`}
          style={{ width: S, height: S, left: recLeft, top: recTop }}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onWheel={onWheel}
        >
          <div className="rv-disc" ref={discRef}>
            <div className="rv-grooves" />
            <div className="rv-label">{cover ? <img src={cover} alt="" draggable={false} /> : <Icon name="note" size={48} />}</div>
          </div>
          <div className="rv-sheen" />
          <div className="rv-spindle" />
        </div>
        <Tonearm w={size.w} h={size.h} r={S / 2} down={playing || isManual()} />
      </div>
      <div className="rv-info">
        <button className="rv-close" onClick={close} title="Close (Esc)">
          <Icon name="chevronDown" size={26} />
        </button>
        {meta ? (
          <div className="rv-text">
            <div className="rv-title">{meta.title}</div>
            <div className="rv-artist">{meta.artists.join(", ")}</div>
            {local && (
              <div className="rv-metro">
                <QuarterNote size={20} />
                <span>
                  {" = "}
                  {an?.bpm ? Math.round(an.bpm) : anState === "loading" ? "…" : "?"}
                </span>
                <small>{anState === "loading" ? "finding the tempo" : "BPM"}</small>
              </div>
            )}
          </div>
        ) : (
          <div className="rv-text">
            <div className="rv-title">Nothing playing</div>
            <div className="rv-artist">Play a song to spin the record.</div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * A decorative tonearm resting on the visible half of the record: primary color with
 * secondary-color accents. While playing it trembles very slightly and now and then bounces
 * a little, like a stylus riding the grooves; it lifts when paused.
 */
function Tonearm({ w, h, r, down }: { w: number; h: number; r: number; down: boolean }) {
  const [bump, setBump] = useState(0);
  useEffect(() => {
    if (!down) return;
    let id = 0;
    const schedule = () => {
      id = window.setTimeout(() => {
        setBump((n) => n + 1);
        schedule();
      }, 4500 + Math.random() * 9000);
    };
    schedule();
    return () => window.clearTimeout(id);
  }, [down]);

  const cx = w;
  const cy = h / 2;
  const ang = (206 * Math.PI) / 180;
  const sx = cx + Math.cos(ang) * r * 0.8;
  const sy = cy + Math.sin(ang) * r * 0.8;
  const px = w - r * 0.14;
  const py = Math.max(56, cy - r * 1.02);
  const len = Math.hypot(sx - px, sy - py);
  const deg = (Math.atan2(sy - py, sx - px) * 180) / Math.PI;
  const k = Math.max(0.6, r / 360);
  const origin = { transformOrigin: `${px}px ${py}px`, transformBox: "view-box" as const };
  return (
    <svg className={`rv-arm ${down ? "down" : ""}`} width={w} height={h} style={{ ["--pivot" as any]: `${px}px ${py}px` }}>
      <defs>
        <linearGradient id="armTube" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={{ stopColor: "color-mix(in srgb, var(--bg) 45%, #fff)" }} />
          <stop offset="0.55" style={{ stopColor: "color-mix(in srgb, var(--bg) 75%, #fff)" }} />
          <stop offset="1" style={{ stopColor: "color-mix(in srgb, var(--bg) 92%, #fff)" }} />
        </linearGradient>
      </defs>
      <g key={bump} className={`rv-arm-live ${down && bump ? "bump" : ""}`} style={origin}>
        <g transform={`translate(${px} ${py}) rotate(${deg})`}>
          <rect x={-46 * k} y={-11 * k} width={30 * k} height={22 * k} rx={5 * k} className="rv-arm-weight" />
          <rect x={-40 * k} y={-11 * k} width={4 * k} height={22 * k} className="rv-arm-accent" />
          <rect x={-18 * k} y={-3.2 * k} width={len - 16 * k} height={6.4 * k} rx={3.2 * k} fill="url(#armTube)" className="rv-arm-tube" />
          <g transform={`translate(${len - 34 * k} 0) rotate(-22)`}>
            <rect x={0} y={-8 * k} width={34 * k} height={16 * k} rx={3 * k} className="rv-arm-head" />
            <rect x={22 * k} y={-5 * k} width={9 * k} height={10 * k} rx={1.5 * k} className="rv-arm-accent" />
            <rect x={4 * k} y={-13 * k} width={3 * k} height={7 * k} rx={1 * k} className="rv-arm-accent" />
          </g>
          <circle cx={0} cy={0} r={16 * k} className="rv-arm-base" />
          <circle cx={0} cy={0} r={7 * k} className="rv-arm-accent" />
        </g>
      </g>
    </svg>
  );
}
