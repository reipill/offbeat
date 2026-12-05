// Recap design "leather-1": full-screen story slides dressed as a worn leather-bound keepsake
// (stitched edges, film grain, cream serif type, tape and vinyl), each with its own song played
// through a cassette filter.
//
// FROZEN once released: recaps made with this design keep looking and sounding like this. To
// change how recaps look, copy this file and its CSS to a new design (e.g. LeatherV2) and point
// CURRENT_RECAP_DESIGN in recap.ts at it. Only recaps made after that use the new one.
// Tap right for next, left for back, hold to pause, Esc to close.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { genreOf, genreOfSong, norm } from "../../albums";
import { Icon } from "../../icons";
import { effectiveMeta, resolveImage } from "../../meta";
import { getAudio, toggle } from "../../player";
import { CASSETTE, pauseStoryMusic, playStorySong, resumeStoryMusic, stopStoryMusic } from "../../recapAudio";
import { lifetimeTrackMs } from "../../stats";
import { combinedYear } from "../../devsync";
import { get, set } from "../../store";
import type { Recap } from "../../types";
import { Cover } from "../common";
import "./leather-v1.css";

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

/**
 * Text that shrinks until it fits: whole words stay whole (no "Decembe-r"), long names get
 * smaller first and only end in "…" if they still don't fit at the smallest size.
 */
function Fit({ className, children, min = 20 }: { className: string; children: React.ReactNode; min?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      el.style.fontSize = "";
      let size = parseFloat(getComputedStyle(el).fontSize) || 32;
      let guard = 40;
      while (guard-- > 0 && size > min && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 2)) {
        size = Math.max(min, size * 0.92);
        el.style.fontSize = `${size}px`;
      }
    };
    fit();
    const mo = new MutationObserver(fit);
    mo.observe(el, { subtree: true, childList: true, characterData: true });
    const ro = new ResizeObserver(fit);
    ro.observe(el.parentElement ?? el);
    return () => (mo.disconnect(), ro.disconnect());
  }, [min]);
  return (
    <div ref={ref} className={`${className} fit`}>
      {children}
    </div>
  );
}

type Slide = { key: string; bg: string; render: () => React.ReactNode; song?: string };

// ------------------------------------------------------------------ a song for each story

/** Downloaded songs, best first, matching a test (most listened overall). */
function librarySongs(test: (artist: string, album: string, title: string) => boolean): string[] {
  const ms = lifetimeTrackMs();
  return Object.values(get().library.tracks)
    .filter((t) => t.filePath && t.status === "downloaded")
    .filter((t) => {
      const m = effectiveMeta(t);
      return test(m.artists[0] ?? "", m.album, m.title);
    })
    .sort((a, b) => (ms[b.id] ?? 0) - (ms[a.id] ?? 0))
    .map((t) => t.id);
}

function playable(id: string | undefined) {
  const t = id ? get().library.tracks[id] : undefined;
  return t?.filePath && t.status === "downloaded" ? id : undefined;
}

const uniq = (ids: (string | undefined)[]) => [...new Set(ids.filter((x): x is string => !!x))];

/**
 * Picks the song each slide plays. A slide about something (the #1 song, the top songs, an
 * artist, an album, a genre) only ever plays a song that belongs to what's on screen; if none
 * of those songs is on this device, that slide is quiet instead of playing something else.
 * General slides (intro, minutes, months, persona, summary) play songs from the year's top
 * listening. Different slides get different songs where possible.
 */
function songsFor(r: Recap) {
  const used = new Set<string>();
  const metaOf = (id: string) => {
    const t = get().library.tracks[id];
    return t ? effectiveMeta(t) : null;
  };
  // The year's songs that are on this device, most listened first (includes other devices'
  // listening when device sync is on).
  const yearTracks = combinedYear(String(r.year))?.tracks ?? {};
  const yearSongs = uniq(Object.entries(yearTracks).sort((a, b) => b[1] - a[1]).map(([id]) => playable(id)));
  const shownTop = uniq(r.topTracks.map((t) => playable(t.trackId)));
  const hasArtist = (id: string, name: string) => !!metaOf(id)?.artists.some((a) => norm(a) === norm(name));
  const byArtist = (name?: string) =>
    name ? uniq([...yearSongs.filter((id) => hasArtist(id, name)), ...librarySongs((a) => norm(a) === norm(name))]) : [];
  const byAlbum = (name?: string) =>
    name ? uniq([...yearSongs.filter((id) => norm(metaOf(id)?.album ?? "") === norm(name)), ...librarySongs((_, al) => norm(al) === norm(name))]) : [];
  const byGenre = (g?: string) =>
    g ? uniq([...yearSongs.filter((id) => { const m = metaOf(id); return !!m && genreOfSong(m) === g; }), ...librarySongs((a) => genreOf(a) === g)]) : [];
  /** First candidate no other slide uses; else a repeat; strict slides never go further. */
  const pick = (strict: boolean, ...lists: string[][]) => {
    const flat = uniq(lists.flat());
    let id = flat.find((x) => !used.has(x)) ?? flat[0];
    if (!id && !strict) id = shownTop.find((x) => !used.has(x)) ?? yearSongs.find((x) => !used.has(x)) ?? shownTop[0] ?? yearSongs[0];
    if (id) used.add(id);
    return id;
  };
  const out: Record<string, string | undefined> = {};
  // The most specific slides choose first.
  out.topsong = pick(true, uniq([playable(r.topTracks[0]?.trackId)]));
  out.toptracks = pick(true, shownTop.slice(1), shownTop);
  out.topalbum = pick(true, byAlbum(r.topAlbums[0]?.name));
  out.topartist = pick(true, byArtist(r.topArtists[0]?.name));
  out.topartists = pick(true, ...r.topArtists.slice(1).map((a) => byArtist(a.name)), byArtist(r.topArtists[0]?.name));
  out.genre = pick(true, ...r.topGenres.map((g) => byGenre(g.name)));
  out.intro = pick(false, shownTop.slice(2));
  out.minutes = pick(false, shownTop.slice(3));
  out.months = pick(false, shownTop.slice(4), yearSongs);
  out.persona = pick(false, byGenre(r.topGenres[0]?.name), ...r.topArtists.map((a) => byArtist(a.name)));
  // The summary brings back the year's #1 (or the top song that's on this device).
  out.summary = out.topsong ?? shownTop[0] ?? yearSongs[0];
  return out;
}

/** Leather in Domo's browns and reds: a soft highlight over a deep base. */
const leather = (light: string, dark: string) => `radial-gradient(130% 90% at 28% 18%, ${light} 0%, ${dark} 62%, color-mix(in srgb, ${dark} 70%, #000) 100%)`;
const OXBLOOD = leather("#8e2a22", "#3d0d0a");
const SADDLE = leather("#8a5530", "#3a1f10");
const CHOCOLATE = leather("#5c3a26", "#1f120b");
const TAN = leather("#a8784a", "#4a2c16");
const RED = leather("#b3352a", "#4f0f0b");
const INK = leather("#3a2a22", "#120b08");

function buildSlides(r: Recap): Slide[] {
  const s: Slide[] = [];
  s.push({
    key: "intro",
    bg: OXBLOOD,
    render: () => (
      <div className="rs-center">
        <div className="rs-reels rs-in">
          <span className="rs-reel" />
          <span className="rs-tape" />
          <span className="rs-reel" />
        </div>
        <div className="rs-kicker rs-in">Offbeat Recap</div>
        <Fit className="rs-huge rs-in d1">{r.year}</Fit>
        <div className="rs-sub rs-in d2">Let's look back at your year in music.</div>
      </div>
    ),
  });
  s.push({
    key: "minutes",
    bg: CHOCOLATE,
    render: () => (
      <div className="rs-center">
        <div className="rs-rings" />
        <div className="rs-kicker rs-in">You listened for</div>
        <Fit className="rs-huge rs-in d1">
          <CountUp to={minutes(r.totalMs)} />
        </Fit>
        <Fit className="rs-big rs-in d2">minutes</Fit>
        <div className="rs-sub rs-in d3">
          That's {Math.round(r.totalMs / 3600000).toLocaleString()} hours across {r.daysListened} days, {r.songCount.toLocaleString()} songs and {r.artistCount.toLocaleString()} artists.
        </div>
      </div>
    ),
  });
  if (r.topGenres.length) {
    s.push({
      key: "genre",
      bg: SADDLE,
      render: () => (
        <div className="rs-center">
          <div className="rs-kicker rs-in">Your top genre was</div>
          <Fit className="rs-huge rs-fit rs-in d1">{r.topGenres[0].name}</Fit>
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
      bg: RED,
      render: () => (
        <div className="rs-center">
          <div className="rs-kicker rs-in">Your top song</div>
          <div className="rs-cover rs-pop d1">
            <Cover url={top.cover} seed={top.name} size={0} radius={8} className="fill" />
          </div>
          <Fit className="rs-big rs-in d2">{top.name}</Fit>
          <div className="rs-sub rs-in d2">{top.sub}</div>
          <div className="rs-note rs-in d3">You played it for {minutes(top.ms).toLocaleString()} minutes.</div>
        </div>
      ),
    });
  }
  if (r.topTracks.length > 1) {
    s.push({
      key: "toptracks",
      bg: INK,
      render: () => (
        <div className="rs-list-wrap">
          <Fit className="rs-title rs-in">Your top songs</Fit>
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
      bg: OXBLOOD,
      render: () => (
        <div className="rs-center">
          <div className="rs-kicker rs-in">Your top artist</div>
          <div className="rs-cover round rs-pop d1">
            <Cover url={ta.cover} seed={ta.name} size={0} radius={999} className="fill" />
          </div>
          <Fit className="rs-huge rs-fit rs-in d2">{ta.name}</Fit>
          <div className="rs-note rs-in d3">{minutes(ta.ms).toLocaleString()} minutes together this year.</div>
        </div>
      ),
    });
  }
  if (r.topArtists.length > 1) {
    s.push({
      key: "topartists",
      bg: TAN,
      render: () => (
        <div className="rs-list-wrap">
          <Fit className="rs-title rs-in">Your top artists</Fit>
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
      bg: SADDLE,
      render: () => (
        <div className="rs-center">
          <div className="rs-kicker rs-in">The album you couldn't stop playing</div>
          <div className="rs-vinyl rs-pop d1">
            <div className="rs-vinyl-disc" />
            <div className="rs-vinyl-sleeve">
              <Cover url={al.cover} seed={al.name} size={0} radius={4} className="fill" />
            </div>
          </div>
          <Fit className="rs-big rs-in d2">{al.name}</Fit>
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
      bg: CHOCOLATE,
      render: () => (
        <div className="rs-center">
          <div className="rs-kicker rs-in">Your biggest month was</div>
          <Fit className="rs-huge rs-in d1">{["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][best]}</Fit>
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
    bg: RED,
    render: () => (
      <div className="rs-center">
        <div className="rs-kicker rs-in">Your listening personality</div>
        <Fit className="rs-stamp rs-stamp-in d1">{p.name}</Fit>
        <div className="rs-sub rs-in d2">{p.text}</div>
        <div className="rs-note rs-in d3">Your peak listening hour: {((r.peakHour + 11) % 12) + 1} {r.peakHour < 12 ? "AM" : "PM"}</div>
      </div>
    ),
  });
  s.push({
    key: "summary",
    bg: INK,
    render: () => (
      <div className="rs-summary rs-in">
        <div className="rs-summary-head">
          <Cover url={r.topTracks[0]?.cover ?? r.topAlbums[0]?.cover} seed="sum" size={120} radius={6} />
          <div>
            <div className="rs-kicker">Offbeat Recap</div>
            <Fit className="rs-big">{r.year}</Fit>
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

export function LeatherV1Stories({ recap }: { recap: Recap }) {
  const slides = useMemo(() => {
    const songs = songsFor(recap);
    return buildSlides(recap).map((s) => ({ ...s, song: songs[s.key] }));
  }, [recap]);
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const [progress, setProgress] = useState(0);
  const elapsed = useRef(0);
  const holdTimer = useRef<number | undefined>(undefined);
  const held = useRef(false);
  const close = () => set({ recapOpen: null });

  // The main player pauses while the recap is open and picks up again afterwards.
  useEffect(() => {
    const wasPlaying = !getAudio().paused;
    if (wasPlaying) toggle();
    return () => {
      stopStoryMusic();
      if (wasPlaying && getAudio().paused) toggle();
    };
  }, [recap.id]);

  // Each story plays its own song, through the cassette filter.
  useEffect(() => {
    playStorySong(slides[i]?.song, CASSETTE);
  }, [i, slides]);
  useEffect(() => {
    if (paused) pauseStoryMusic();
    else resumeStoryMusic(CASSETTE);
  }, [paused]);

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
    <div className="recap-overlay recap-leather-1">
      <div className="recap-bg" style={{ backgroundImage: recap.topTracks[0]?.cover ? `url("${resolveImage(recap.topTracks[0].cover)}")` : undefined }} />
      <div
        className="story leather"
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
        <div className="story-leak" key={`leak-${i}`} aria-hidden />
        <div className="story-grain" aria-hidden />
        <div className="story-stitch" aria-hidden />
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
