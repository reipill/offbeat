// Recap stories: full-screen slides like Instagram stories / Spotify Wrapped.
// Tap right for next, left for back, hold to pause, Esc to close.
import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../icons";
import { resolveImage } from "../meta";
import { getAudio, playSingle } from "../player";
import { get, set, useStore } from "../store";
import type { Recap } from "../types";
import { Cover } from "./common";

const SLIDE_MS = 7000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function minutes(ms: number) {
  return Math.round(ms / 60000);
}

function CountUp({ to, ms = 1600 }: { to: number; ms?: number }) {
  const [v, setV] = useState(0);
  useEffect(() => {
    const start = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / ms);
      setV(Math.round(to * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [to, ms]);
  return <>{v.toLocaleString()}</>;
}

function personality(r: Recap): { name: string; text: string } {
  const h = r.peakHour;
  const variety = r.songCount / Math.max(1, minutes(r.totalMs) / 3.5);
  if (h >= 0 && h < 5) return { name: "The Night Owl", text: "Your music comes alive after midnight." };
  if (h >= 5 && h < 10) return { name: "The Early Bird", text: "You start your days with a soundtrack." };
  if (variety > 0.6) return { name: "The Explorer", text: "You kept finding new songs all year." };
  if (r.topTracks[0] && r.topTracks[0].ms > r.totalMs * 0.08) return { name: "The Loyalist", text: "When you love a song, you really love it." };
  if (h >= 17) return { name: "The Evening Unwinder", text: "Evenings are when you press play." };
  return { name: "The Daydreamer", text: "Music keeps you company through the day." };
}

type Slide = { key: string; bg: string; render: () => React.ReactNode };

function buildSlides(r: Recap): Slide[] {
  const s: Slide[] = [];
  s.push({
    key: "intro",
    bg: "linear-gradient(160deg, #ff5a1f, #ff2e88 60%, #7b2cff)",
    render: () => (
      <div className="rs-center">
        <div className="rs-blob b1" />
        <div className="rs-blob b2" />
        <div className="rs-kicker rs-in">Offbeat Recap</div>
        <div className="rs-huge rs-in d1">{r.year}</div>
        <div className="rs-sub rs-in d2">Let's look back at your year in music.</div>
      </div>
    ),
  });
  s.push({
    key: "minutes",
    bg: "linear-gradient(200deg, #1b1464, #3a0ca3 50%, #4cc9f0)",
    render: () => (
      <div className="rs-center">
        <div className="rs-rings" />
        <div className="rs-kicker rs-in">You listened for</div>
        <div className="rs-huge rs-in d1">
          <CountUp to={minutes(r.totalMs)} />
        </div>
        <div className="rs-big rs-in d2">minutes</div>
        <div className="rs-sub rs-in d3">
          That's {Math.round(r.totalMs / 3600000).toLocaleString()} hours across {r.daysListened} days, {r.songCount.toLocaleString()} songs and {r.artistCount.toLocaleString()} artists.
        </div>
      </div>
    ),
  });
  if (r.topGenres.length) {
    s.push({
      key: "genre",
      bg: "linear-gradient(170deg, #0b6e4f, #08a045 55%, #c5f277)",
      render: () => (
        <div className="rs-center">
          <div className="rs-kicker rs-in">Your top genre was</div>
          <div className="rs-huge rs-fit rs-in d1">{r.topGenres[0].name}</div>
          <div className="rs-bars rs-in d2">
            {r.topGenres.map((g, i) => (
              <div key={g.name} className="rs-bar" style={{ ["--w" as any]: `${Math.max(6, g.share * 100)}%`, animationDelay: `${0.6 + i * 0.15}s` }}>
                <span>{g.name}</span>
                <b>{Math.round(g.share * 100)}%</b>
              </div>
            ))}
          </div>
        </div>
      ),
    });
  }
  const top = r.topTracks[0];
  if (top) {
    s.push({
      key: "topsong",
      bg: "linear-gradient(180deg, #ff9e00, #ff4800)",
      render: () => (
        <div className="rs-center">
          <div className="rs-kicker rs-in">Your top song</div>
          <div className="rs-cover rs-pop d1">
            <Cover url={top.cover} seed={top.name} size={0} radius={8} className="fill" />
          </div>
          <div className="rs-big rs-in d2">{top.name}</div>
          <div className="rs-sub rs-in d2">{top.sub}</div>
          <div className="rs-note rs-in d3">You played it for {minutes(top.ms).toLocaleString()} minutes.</div>
        </div>
      ),
    });
  }
  if (r.topTracks.length > 1) {
    s.push({
      key: "toptracks",
      bg: "linear-gradient(160deg, #240046, #7b2cbf 60%, #e0aaff)",
      render: () => (
        <div className="rs-list-wrap">
          <div className="rs-title rs-in">Your top songs</div>
          <ol className="rs-list">
            {r.topTracks.map((t, i) => (
              <li key={i} className="rs-in" style={{ animationDelay: `${0.25 + i * 0.18}s` }}>
                <span className="rs-rank">{i + 1}</span>
                <Cover url={t.cover} seed={t.name} size={56} radius={4} />
                <div>
                  <strong>{t.name}</strong>
                  <small>{t.sub}</small>
                </div>
              </li>
            ))}
          </ol>
        </div>
      ),
    });
  }
  const ta = r.topArtists[0];
  if (ta) {
    s.push({
      key: "topartist",
      bg: "linear-gradient(200deg, #e63946, #a4133c 60%, #2b061e)",
      render: () => (
        <div className="rs-center">
          <div className="rs-kicker rs-in">Your top artist</div>
          <div className="rs-cover round rs-pop d1">
            <Cover url={ta.cover} seed={ta.name} size={0} radius={999} className="fill" />
          </div>
          <div className="rs-huge rs-fit rs-in d2">{ta.name}</div>
          <div className="rs-note rs-in d3">{minutes(ta.ms).toLocaleString()} minutes together this year.</div>
        </div>
      ),
    });
  }
  if (r.topArtists.length > 1) {
    s.push({
      key: "topartists",
      bg: "linear-gradient(160deg, #003049, #0077b6 55%, #90e0ef)",
      render: () => (
        <div className="rs-list-wrap">
          <div className="rs-title rs-in">Your top artists</div>
          <ol className="rs-list">
            {r.topArtists.map((t, i) => (
              <li key={i} className="rs-in" style={{ animationDelay: `${0.25 + i * 0.18}s` }}>
                <span className="rs-rank">{i + 1}</span>
                <Cover url={t.cover} seed={t.name} size={56} radius={999} />
                <div>
                  <strong>{t.name}</strong>
                  <small>{minutes(t.ms).toLocaleString()} min</small>
                </div>
              </li>
            ))}
          </ol>
        </div>
      ),
    });
  }
  const al = r.topAlbums[0];
  if (al) {
    s.push({
      key: "topalbum",
      bg: "linear-gradient(170deg, #fcbf49, #f77f00 50%, #d62828)",
      render: () => (
        <div className="rs-center">
          <div className="rs-kicker rs-in">The album you couldn't stop playing</div>
          <div className="rs-vinyl rs-pop d1">
            <div className="rs-vinyl-disc" />
            <div className="rs-vinyl-sleeve">
              <Cover url={al.cover} seed={al.name} size={0} radius={4} className="fill" />
            </div>
          </div>
          <div className="rs-big rs-in d2">{al.name}</div>
          <div className="rs-sub rs-in d2">{al.sub}</div>
        </div>
      ),
    });
  }
  const maxMonth = Math.max(...r.months, 1);
  const best = r.months.indexOf(Math.max(...r.months));
  if (r.totalMs > 0) {
    s.push({
      key: "months",
      bg: "linear-gradient(180deg, #10002b, #3c096c)",
      render: () => (
        <div className="rs-center">
          <div className="rs-kicker rs-in">Your biggest month was</div>
          <div className="rs-huge rs-in d1">{["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][best]}</div>
          <div className="rs-months rs-in d2">
            {r.months.map((m, i) => (
              <div key={i} className={`rs-month ${i === best ? "best" : ""}`}>
                <div className="rs-month-bar" style={{ ["--h" as any]: `${(m / maxMonth) * 100}%`, animationDelay: `${0.5 + i * 0.06}s` }} />
                <span>{MONTHS[i]}</span>
              </div>
            ))}
          </div>
          {r.topDay && (
            <div className="rs-note rs-in d3">
              Your biggest day: {new Date(r.topDay.date + "T12:00:00").toLocaleDateString(undefined, { month: "long", day: "numeric" })}, with {minutes(r.topDay.ms)} minutes.
            </div>
          )}
        </div>
      ),
    });
  }
  const p = personality(r);
  s.push({
    key: "persona",
    bg: "linear-gradient(140deg, #f72585, #7209b7 50%, #3a0ca3)",
    render: () => (
      <div className="rs-center">
        <div className="rs-stars" />
        <div className="rs-kicker rs-in">Your listening personality</div>
        <div className="rs-huge rs-fit rs-in d1">{p.name}</div>
        <div className="rs-sub rs-in d2">{p.text}</div>
        <div className="rs-note rs-in d3">Your peak listening hour: {((r.peakHour + 11) % 12) + 1} {r.peakHour < 12 ? "AM" : "PM"}</div>
      </div>
    ),
  });
  s.push({
    key: "summary",
    bg: "linear-gradient(170deg, #111, #2b2b2b)",
    render: () => (
      <div className="rs-summary rs-in">
        <div className="rs-summary-head">
          <Cover url={r.topTracks[0]?.cover ?? r.topAlbums[0]?.cover} seed="sum" size={120} radius={6} />
          <div>
            <div className="rs-kicker">Offbeat Recap</div>
            <div className="rs-big">{r.year}</div>
          </div>
        </div>
        <div className="rs-summary-cols">
          <div>
            <h4>Top artists</h4>
            <ol>
              {r.topArtists.map((a, i) => (
                <li key={i}>{a.name}</li>
              ))}
            </ol>
          </div>
          <div>
            <h4>Top songs</h4>
            <ol>
              {r.topTracks.map((t, i) => (
                <li key={i}>{t.name}</li>
              ))}
            </ol>
          </div>
        </div>
        <div className="rs-summary-cols">
          <div>
            <h4>Minutes listened</h4>
            <div className="rs-stat">{minutes(r.totalMs).toLocaleString()}</div>
          </div>
          <div>
            <h4>Top genre</h4>
            <div className="rs-stat">{r.topGenres[0]?.name ?? "—"}</div>
          </div>
        </div>
      </div>
    ),
  });
  return s;
}

export function RecapStories() {
  const recap = useStore((s) => s.recapOpen);
  if (!recap) return null;
  return <Stories recap={recap} />;
}

function Stories({ recap }: { recap: Recap }) {
  const slides = useMemo(() => buildSlides(recap), [recap]);
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const [progress, setProgress] = useState(0);
  const elapsed = useRef(0);
  const holdTimer = useRef<number | undefined>(undefined);
  const held = useRef(false);
  const close = () => set({ recapOpen: null });

  // Play the top song in the background, like Wrapped, if nothing else is playing.
  useEffect(() => {
    const top = recap.topTracks[0]?.trackId;
    const t = top ? get().library.tracks[top] : undefined;
    if (t?.status === "downloaded" && getAudio().paused) {
      playSingle(t.id, "recap");
      const a = getAudio();
      const jump = () => {
        if (a.duration > 60) a.currentTime = a.duration * 0.3;
        a.removeEventListener("loadedmetadata", jump);
      };
      a.addEventListener("loadedmetadata", jump);
    }
  }, [recap.id]);

  useEffect(() => {
    elapsed.current = 0;
    setProgress(0);
  }, [i]);

  useEffect(() => {
    if (paused) return;
    let last = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      elapsed.current += t - last;
      last = t;
      const p = elapsed.current / SLIDE_MS;
      if (p >= 1) {
        if (i < slides.length - 1) setI((v) => v + 1);
        else setPaused(true);
        return;
      }
      setProgress(p);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [i, paused, slides.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      else if (e.key === "ArrowRight") setI((v) => Math.min(slides.length - 1, v + 1));
      else if (e.key === "ArrowLeft") setI((v) => Math.max(0, v - 1));
      else if (e.code === "Space") (e.preventDefault(), e.stopPropagation(), setPaused((p) => !p));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [slides.length]);

  const slide = slides[i];
  return (
    <div className="recap-overlay">
      <div className="recap-bg" style={{ backgroundImage: recap.topTracks[0]?.cover ? `url("${resolveImage(recap.topTracks[0].cover)}")` : undefined }} />
      <div
        className="story"
        style={{ background: slide.bg }}
        onPointerDown={() => {
          held.current = false;
          holdTimer.current = window.setTimeout(() => {
            held.current = true;
            setPaused(true);
          }, 220);
        }}
        onPointerUp={(e) => {
          window.clearTimeout(holdTimer.current);
          if (held.current) {
            setPaused(false);
            return;
          }
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          if (e.clientX - r.left < r.width * 0.33) setI((v) => Math.max(0, v - 1));
          else if (i < slides.length - 1) setI((v) => v + 1);
          else close();
        }}
        onPointerLeave={() => {
          window.clearTimeout(holdTimer.current);
          if (held.current) setPaused(false);
          held.current = false;
        }}
      >
        <div className="story-bars">
          {slides.map((_, k) => (
            <div key={k} className="story-bar">
              <div style={{ width: `${k < i ? 100 : k === i ? progress * 100 : 0}%` }} />
            </div>
          ))}
        </div>
        <div className="story-top">
          <span className="story-brand">
            Recap {recap.year}
            {recap.dev ? " · Dev" : ""}
          </span>
          <div className="story-top-actions">
            <button className="story-btn" title={paused ? "Play" : "Pause"} onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => (e.stopPropagation(), setPaused((p) => !p))}>
              <Icon name={paused ? "play" : "pause"} size={18} />
            </button>
            <button className="story-btn" title="Close" onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => (e.stopPropagation(), close())}>
              <Icon name="close" size={20} />
            </button>
          </div>
        </div>
        <div className="story-content" key={slide.key}>
          {slide.render()}
        </div>
      </div>
      <button className="story-nav left" title="Previous" onClick={() => setI((v) => Math.max(0, v - 1))} disabled={i === 0}>
        <Icon name="chevronLeft" size={28} />
      </button>
      <button className="story-nav right" title="Next" onClick={() => (i < slides.length - 1 ? setI(i + 1) : close())}>
        <Icon name="chevronRight" size={28} />
      </button>
    </div>
  );
}
