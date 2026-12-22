// The record player page: a spinning record (half off the right edge) over a music staff.
// A white wave scrolls across the staff at the song's tempo, taller where the music is louder
// (read live from the audio).
// Drag the record to scratch (downloaded songs only).
import { LookButton, Vinyl } from "./Plugged";
import { plug } from "../plugins";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { analyze, type Analysis } from "../analysis";
import { liveLevel } from "../live";
import { Icon } from "../icons";
import { effectiveMeta, resolveImage } from "../meta";
import { getAudio, heardNow } from "../player";
import { prepareScratch } from "../scratch";
import { drag as spinDrag, grab, handTime, isManual, nudge, release, setRecordViewOpen, spin } from "../spin";
import { set, useCurrentTrack, useStore } from "../store";
import { useCoverColor } from "./common";
import { StickerLayer, StickerTray } from "./Stickers";
import { SongVideo } from "./SongVideo";
import { showsVideo, soundPath } from "../sound";
import { activeLine, LyricsOffset, useLyrics } from "./LyricsView";
import type { Track } from "../types";

/**
 * The current lyric line under the staff. Lines sit side by side and slide left as the song
 * goes, with a wide gap so the next line has room. Only for lyrics with timestamps.
 */
function LyricTicker({ track, left, width, top }: { track: Track | undefined; left: number; width: number; top: number }) {
  const { lyrics } = useLyrics(track);
  const position = useStore((s) => s.player.position);
  const row = useRef<HTMLDivElement>(null);
  const [tx, setTx] = useState(0);
  const lines = lyrics?.synced ?? null;
  const cur = lyrics && lines ? activeLine(lyrics, position, track?.lyricsOffset ?? 0) : -1;
  useLayoutEffect(() => {
    // Center the current line in the space between the clef and the record.
    const el = row.current?.children[Math.max(0, cur)] as HTMLElement | undefined;
    setTx(el ? width / 2 - (el.offsetLeft + el.offsetWidth / 2) : width / 2);
  }, [cur, lines, width]);
  if (!lines?.length || width < 160) return null;
  return (
    <>
    {track && <LyricsOffset trackId={track.id} className="rv-lyrics-offset" />}
    <div className="rv-lyrics" style={{ left, width, top, ["--line-max" as any]: `${Math.round(width * 0.8)}px` }}>
      <div className="rv-lyrics-row" ref={row} style={{ transform: `translateX(${tx}px)`, gap: Math.max(120, width * 0.45) }}>
        {lines.map((l, i) => (
          <span key={i} className={i === cur ? "on" : i < cur ? "past" : "next"}>
            {l.text || "\u266A"}
          </span>
        ))}
      </div>
    </div>
    </>
  );
}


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
  const anRef = useRef<Analysis | null>(null);
  anRef.current = an;
  const trackIdRef = useRef("");
  trackIdRef.current = track?.id ?? "";
  const wrapRef = useRef<HTMLDivElement>(null);
  const discRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 1200, h: 700 });

  const stickering = useStore((s) => s.stickerMode);
  const close = () => set({ recordOpen: false, stickerMode: false });
  useEffect(() => () => set({ stickerMode: false }), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Tempo (downloaded songs only).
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
    // Scratch audio is prepared a moment later, after the open animation.
    const t = track;
    const prep = window.setTimeout(() => prepareScratch(t), 900);
    return () => {
      alive = false;
      window.clearTimeout(prep);
    };
  }, [track?.id, track && soundPath(track)]);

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
  const recordRef = useRef<HTMLDivElement>(null);
  const { disc, changing } = useRecordChange(track, recordRef, S);
  const discCover = disc ? effectiveMeta(disc).coverUrl : undefined;
  const discImage = discCover ? resolveImage(discCover) : undefined;

  // ------------------------------------------------------------------ animation loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d")!;
    // The wave is a strip of "tape": each frame the tape moves by (song time passed × speed),
    // and the live loudness is written onto it. When the tempo becomes known the speed eases
    // toward it, so the wave just speeds up or slows down instead of jumping.
    type Sample = { x: number; ph: number; v: number };
    const tape: Sample[] = [];
    let tapePos = 0;
    let phase = 0;
    let speed = 0;
    let rad = 0;
    let lastNow = -1;
    let lastId = "";
    let wasHand = false;
    /** A smooth song clock: moves every frame, gently following the player's position. */
    let clock = -1;
    let lastMs = -1;
    const off = document.createElement("canvas");
    const octx = off.getContext("2d")!;
    let raf = 0;
    /** Frames since anything last moved, and what was on screen then. */
    let quiet = 0;
    let seen: unknown[] = [];

    const frame = (nowMs: number) => {
      // Paused, at rest and already drawn: nothing to do until something changes.
      // Where the record is right now: it rolls in, and slides away between songs.
      const box = recordRef.current?.getBoundingClientRect();
      const recX = box ? box.left + box.width / 2 - canvas.getBoundingClientRect().left : 0;
      const recY = box ? box.top + box.height / 2 - canvas.getBoundingClientRect().top : 0;
      const now0 = [getAudio().currentTime, anRef.current, window.devicePixelRatio, recX, recY];
      const still = getAudio().paused && handTime() == null && Math.abs(spin.omega) < 0.05 && now0.every((v, i) => v === seen[i]);
      seen = now0;
      quiet = still ? quiet + 1 : 0;
      if (quiet > 90) return void (raf = requestAnimationFrame(frame));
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
      const audio = getAudio();
      // While the record is spun by hand, follow the hand's position every frame (the audio
      // element is only moved now and then, which would make the wave stutter).
      // Otherwise a smooth clock: the player's own position only updates now and then (especially
      // on macOS and Linux), and following it directly made the wave move in steps.
      const hand = handTime();
      // Linux's player runs up to a second ahead of what's heard: this is what's heard.
      const at = heardNow() || 0;
      if (hand != null || clock < 0 || audio.paused || lastMs < 0) clock = hand ?? at;
      else {
        clock += (Math.min(100, nowMs - lastMs) / 1000) * (audio.playbackRate || 1);
        const err = at - clock;
        if (Math.abs(err) > 0.3) clock = at;
        else clock += err * 0.04;
      }
      lastMs = nowMs;
      const now = clock;
      const a0 = anRef.current;
      const bpm = a0?.bpm ?? 120;
      const period = 60 / bpm;
      const beatPx = gap * 7.6;
      const targetSpeed = beatPx / period;
      const targetRad = (2 * Math.PI * 2) / period;
      if (!speed) (speed = targetSpeed), (rad = targetRad);
      speed += (targetSpeed - speed) * 0.04;
      rad += (targetRad - rad) * 0.04;
      const id = trackIdRef.current;
      const manual = hand != null;
      let dt = lastNow < 0 ? 0 : now - lastNow;
      // Grabbed or let go just now: the two clocks aren't quite the same, which isn't movement.
      if (manual !== wasHand) dt = 0;
      wasHand = manual;
      // A seek or skip within the song: the strip simply carries on from where it is.
      if (!manual && (dt < -0.3 || dt > 1.5)) dt = 0;
      if (id !== lastId) {
        // New song: the strip keeps flowing; only the time jumps.
        dt = 0;
        lastId = id;
      }
      lastNow = now;
      if (dt !== 0) {
        tapePos += dt * speed;
        phase += dt * rad;
        if (dt < 0) {
          // Spinning backwards by hand rewinds the strip.
          while (tape.length && tape[tape.length - 1].x > tapePos) tape.pop();
        }
        if (!tape.length || tapePos - tape[tape.length - 1].x >= 2) tape.push({ x: tapePos, ph: phase, v: liveLevel() });
        const keep = tapePos - (spawnX + 40);
        while (tape.length > 2 && tape[0].x < keep) tape.shift();
      }
      drawWave();
      // Colored vinyl is see-through: the staff and the wave stop at its edge instead of
      // running on underneath.
      if (box) {
        ctx.globalCompositeOperation = "destination-out";
        ctx.fillStyle = "#000";
        ctx.beginPath();
        ctx.arc(recX, recY, S / 2 - 1, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalCompositeOperation = "source-over";
      }

      // ------------------------------------------------------------------ wave
      /**
       * A white wave that scrolls out of the record at the song's tempo (two waves per beat),
       * taller where the music is louder, filled underneath with white that fades out lower down.
       */
      function drawWave() {
        const x0 = startX - gap * 2;
        const x1 = spawnX;
        if (x1 <= x0) return;
        const pts: [number, number][] = [];
        const n = tape.length;
        if (n >= 2) {
          for (let i = 0; i < n; i++) {
            const smp = tape[i];
            const x = x1 - (tapePos - smp.x);
            if (x < x0 - 4) continue;
            let loud = 0;
            let cnt = 0;
            for (let j = Math.max(0, i - 3); j <= Math.min(n - 1, i + 3); j++) (loud += tape[j].v), cnt++;
            loud /= cnt;
            const tex = Math.min(1, Math.abs((tape[Math.min(n - 1, i + 2)].v ?? 0) - (tape[Math.max(0, i - 2)].v ?? 0)) * 6);
            const shape = Math.sin(smp.ph) * 0.8 + Math.sin(smp.ph * 2.03 + 1.3) * 0.2 * (0.4 + tex);
            pts.push([Math.min(x1, x), mid - gap * 2.4 * Math.max(0.04, loud) * shape]);
          }
        }
        if (pts.length < 2) return; // nothing heard yet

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
        // The glow under the wave starts where the wave starts (not at the clef).
        octx.lineTo(pts[pts.length - 1][0], fadeBottom);
        octx.lineTo(pts[0][0], fadeBottom);
        octx.closePath();
        const fill = octx.createLinearGradient(0, fadeTop, 0, fadeBottom);
        fill.addColorStop(0, "rgba(255,255,255,0.34)");
        fill.addColorStop(0.45, "rgba(255,255,255,0.12)");
        fill.addColorStop(1, "rgba(255,255,255,0)");
        octx.fillStyle = fill;
        octx.fill();
        // The line itself, with a soft glow (wide faint strokes underneath: a shadow blur here is
        // costly enough to drop frames).
        trace();
        octx.lineJoin = "round";
        octx.lineCap = "round";
        octx.strokeStyle = "rgba(255,255,255,0.1)";
        octx.lineWidth = 12;
        octx.stroke();
        octx.strokeStyle = "rgba(255,255,255,0.22)";
        octx.lineWidth = 6;
        octx.stroke();
        octx.strokeStyle = "#ffffff";
        octx.lineWidth = 2.6;
        octx.stroke();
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

      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [size, S, recLeft]);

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
    if (!local || !track || changing) return;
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
      {showsVideo(track) && <SongVideo t={track} className="rv-video" height={270} />}
      <div className="rv-shade" />
      <div className="rv-stage" ref={wrapRef}>
        <canvas ref={canvasRef} className="rv-canvas" style={{ width: size.w, height: size.h }} />
        <StickerLayer surface="page" />
        {/* Part of the player, not the record: it shows through the hole and stays when the record leaves. */}
        <div className="rv-spindle" style={{ left: recLeft + S / 2, top: recTop + S / 2, width: S * 0.026, height: S * 0.026 }} />
        <div
          ref={recordRef}
          className={`rv-record ${local ? "scratchable" : ""} ${playing ? "playing" : ""} ${changing ? "changing" : ""}`}
          style={{ width: S, height: S, left: recLeft, top: recTop }}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onWheel={onWheel}
        >
          <div className="rv-disc" ref={discRef}>
            <Vinyl key={disc?.id} id={disc?.id} cover={discCover || undefined} size={S} />
            <div className="rv-grooves" />
            <div className="rv-label">{discImage ? <img src={discImage} alt="" draggable={false} /> : <Icon name="note" size={48} />}</div>
            <StickerLayer surface="disc" round />
          </div>
          <div className="rv-sheen" />
        </div>
        <Tonearm w={size.w} h={size.h} r={S / 2} down={(playing || isManual()) && !changing} lifted={changing} />
        {(() => {
          // Same layout numbers as the staff drawn on the canvas.
          const gap = Math.max(14, Math.min(26, size.h / 20));
          const startX = 36 + gap * 4.2;
          const endX = recLeft - gap;
          return <LyricTicker track={track} left={startX} width={endX - startX} top={size.h / 2 + gap * 3.6} />;
        })()}
      </div>
      <div className="rv-info">
        <div className="rv-buttons">
          <button className="rv-close" onClick={close} title="Close (Esc)">
            <Icon name="chevronDown" size={26} />
          </button>
          <button className={`rv-close ${stickering ? "on" : ""}`} onClick={() => set({ stickerMode: !stickering })} title="Stickers">
            <Icon name="sticker" size={22} />
          </button>
          {track && <LookButton id={track.id} />}
        </div>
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
      <StickerTray />
    </div>
  );
}

interface Moving {
  raf: number;
  phase: "idle" | "up" | "out" | "in" | "down";
  x: number;
  lift: number;
}

/**
 * Changing records: when the next song starts, the needle lifts, the record pops up and slides off
 * the screen, and the next one slides in and is put down. The music just plays on meanwhile.
 *
 * `disc` is the song whose record is on the platter. The record is moved by hand each frame, since
 * WebKit misplaces layers that turn inside a layer with a running animation.
 */
function useRecordChange(track: Track | undefined, record: React.RefObject<HTMLDivElement | null>, size: number) {
  const [disc, setDisc] = useState(track);
  const [changing, setChanging] = useState(false);
  const latest = useRef(track);
  latest.current = track;
  const width = useRef(size);
  width.current = size;
  const on = useRef(track?.id);
  const move = useRef<Moving>({ raf: 0, phase: "idle", x: 0, lift: 0 });

  useEffect(() => () => cancelAnimationFrame(move.current.raf), []);
  useEffect(() => {
    const m = move.current;
    if (!track) return;
    // Already on its way off: the newest song's record is the one that comes back.
    if (m.phase === "up" || m.phase === "out") return void plug("rare-pressings")?.prepareVinyl(track.id, effectiveMeta(track).coverUrl || undefined);
    if (track.id === on.current) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      on.current = track.id;
      setDisc(track);
      return;
    }
    const cover = effectiveMeta(track).coverUrl;
    plug("rare-pressings")?.prepareVinyl(track.id, cover || undefined);
    if (cover) new Image().src = resolveImage(cover) ?? "";
    cancelAnimationFrame(m.raf);
    setChanging(true);

    const put = () => {
      const el = record.current;
      if (el) el.style.transform = m.x || m.lift ? `translate(${m.x * width.current}px, ${-16 * m.lift}px) scale(${1 + 0.045 * m.lift})` : "";
    };
    let start = 0;
    let from = { x: m.x, lift: m.lift };
    const go = (phase: Moving["phase"]) => {
      m.phase = phase;
      start = 0;
      from = { x: m.x, lift: m.lift };
    };
    const outBack = (t: number) => 1 + 2.7 * Math.pow(t - 1, 3) + 1.7 * Math.pow(t - 1, 2);
    const step = (now: number) => {
      start ||= now;
      const t = (ms: number) => Math.min(1, (now - start) / ms);
      if (m.phase === "up") {
        const k = t(240);
        m.lift = from.lift + (1 - from.lift) * outBack(k);
        if (k === 1) go("out");
      } else if (m.phase === "out") {
        const k = t(360);
        m.x = from.x + (0.66 - from.x) * k * k * k;
        if (k === 1) {
          // Out of sight: the next record takes its place.
          on.current = latest.current?.id;
          setDisc(latest.current);
          go("in");
          start = now + 70; // time to be drawn
        }
      } else if (m.phase === "in") {
        const k = Math.max(0, t(520));
        m.x = from.x * Math.pow(1 - k, 3);
        if (k === 1) go("down");
      } else {
        // Dropped on the platter, with a tiny bounce.
        const k = t(260);
        m.lift = k < 0.6 ? 1 - Math.pow(k / 0.6, 2) : 0.14 * Math.sin(((k - 0.6) / 0.4) * Math.PI);
        if (k === 1) {
          m.x = m.lift = 0;
          m.phase = "idle";
          put();
          setChanging(false);
          return;
        }
      }
      put();
      m.raf = requestAnimationFrame(step);
    };
    go("up");
    m.raf = requestAnimationFrame(step);
  }, [track?.id]);

  // Edits to the song on the platter show up right away.
  return { disc: disc && disc.id === track?.id ? track : disc, changing };
}

/**
 * A decorative tonearm resting on the visible half of the record, in the theme's primary color. While playing it trembles very slightly and now and then bounces
 * a little, like a stylus riding the grooves; it lifts when paused.
 */
function Tonearm({ w, h, r, down, lifted }: { w: number; h: number; r: number; down: boolean; lifted: boolean }) {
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
    <svg className={`rv-arm ${down ? "down" : ""} ${lifted ? "lifted" : ""}`} width={w} height={h} style={{ ["--pivot" as any]: `${px}px ${py}px` }}>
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
