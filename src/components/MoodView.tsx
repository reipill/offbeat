// The mood page: ask how the user feels, then play a mix for it on a comic-book page.
// It moves on purpose at about 10 pictures a second (like comics animated "on twos"): one slow
// clock steps everything, and CSS animations use steps().
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createLocalPlaylist } from "../actions";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Icon } from "../icons";
import { liveActive, liveLevel } from "../live";
import { effectiveMeta, plural, resolveImage } from "../meta";
import { rng } from "../mixes";
import { startMood, type MoodLook } from "../mood";
import { FONT, loadMoodFont } from "./CupcakeButton";
import { jumpTo, next, playList, toggle } from "../player";
import { get, usePlayer, useStore } from "../store";

/** Paper, ink, and two printing colors for each mood. Paper is plain white or a cool gray, never cream. */
interface Inks {
  bg: string;
  a: string;
  b: string;
  ink: string;
  paper: string;
}
const LOOKS: Record<MoodLook, Inks> = {
  happy: { bg: "#ffcb1f", a: "#ff3d6e", b: "#0fa9c9", ink: "#141226", paper: "#ffffff" },
  sad: { bg: "#3560b8", a: "#7fc0ff", b: "#1a2f6b", ink: "#0a1130", paper: "#f3f7ff" },
  angry: { bg: "#e01f33", a: "#2b3fd6", b: "#7a0d22", ink: "#16040a", paper: "#ffffff" },
  calm: { bg: "#54bfae", a: "#f0628a", b: "#1f7680", ink: "#0a2527", paper: "#f7fffd" },
  love: { bg: "#ff5f8a", a: "#7a2fd0", b: "#b8124a", ink: "#33041a", paper: "#ffffff" },
  hype: { bg: "#6a2cff", a: "#ff3f8e", b: "#12cfa6", ink: "#10052c", paper: "#ffffff" },
  dreamy: { bg: "#8d7cf5", a: "#ff7fd0", b: "#2fc6e0", ink: "#1b1445", paper: "#ffffff" },
  dark: { bg: "#2a2438", a: "#d02a48", b: "#6f5fb0", ink: "#08060e", paper: "#e4e2ee" },
  nostalgic: { bg: "#e0604a", a: "#1f8f96", b: "#8a2f4e", ink: "#22080c", paper: "#ffffff" },
  focus: { bg: "#8fa8b8", a: "#e0523f", b: "#3d5f7a", ink: "#101a22", paper: "#ffffff" },
  any: { bg: "#3f6bff", a: "#ff4470", b: "#13b5d6", ink: "#080e2b", paper: "#ffffff" },
};
/** The same moods in deeper inks, so the page doesn't glare in a dark theme. */
const DARK: Record<MoodLook, Inks> = {
  happy: { bg: "#125a75", a: "#f2a516", b: "#c93a66", ink: "#04141b", paper: "#e3eaee" },
  sad: { bg: "#16264f", a: "#4f86d6", b: "#25427e", ink: "#050a1a", paper: "#dbe2f0" },
  angry: { bg: "#5a0f1c", a: "#d8344a", b: "#8a1a30", ink: "#120307", paper: "#ebe2e5" },
  calm: { bg: "#114745", a: "#d9587c", b: "#1f7a76", ink: "#031414", paper: "#dfeaea" },
  love: { bg: "#64183a", a: "#e0527f", b: "#98285c", ink: "#19040e", paper: "#efe3ea" },
  hype: { bg: "#32176e", a: "#e24a94", b: "#178f78", ink: "#0a0320", paper: "#e7e2f3" },
  dreamy: { bg: "#3b347a", a: "#c763a6", b: "#2b7f96", ink: "#0d0a26", paper: "#e5e3f2" },
  dark: { bg: "#1a1724", a: "#a8243c", b: "#473d70", ink: "#050408", paper: "#cfcdd9" },
  nostalgic: { bg: "#5c2233", a: "#2f9a9a", b: "#8a3548", ink: "#16060b", paper: "#ebe3e6" },
  focus: { bg: "#273744", a: "#d65a48", b: "#40647e", ink: "#080e13", paper: "#dfe5e9" },
  any: { bg: "#1a2a63", a: "#e0466f", b: "#2f62c4", ink: "#060a1c", paper: "#e2e6f2" },
};
const IDEAS = ["angry", "peaceful", "calm jazz", "160 BPM", "1990's", "sad 1960's soul", "heartbroken", "ready to dance", "studying", "sleepy", "driving at night", "like a villain"];
/** What the page asks: a different one each time it opens. Broken into lines by hand. */
const QUESTIONS = ["How are you\nfeeling?", "What are you\nup to?", "What do you\nfeel like?", "What's\nthe mood?", "What sounds\ngood?", "What's on\nyour mind?", "What are we\nplaying?", "What's\nthe vibe?", "Where's your\nhead at?"];
let lastQuestion = -1;
function nextQuestion() {
  // The first time, the classic.
  lastQuestion = lastQuestion < 0 ? 0 : (lastQuestion + 1 + Math.floor(Math.random() * (QUESTIONS.length - 1))) % QUESTIONS.length;
  return QUESTIONS[lastQuestion];
}

/** Steps `n` about 10 times a second and gives the page a new wobble each time. */
function useChoppy(ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (still) return;
    let n = 0;
    const id = window.setInterval(() => {
      const el = ref.current;
      if (!el || document.hidden) return;
      n++;
      const lv = liveActive(get().player.playing) ? liveLevel() : 0;
      el.style.setProperty("--lv", (Math.round(lv * 6) / 6).toFixed(2));
      // Line art "boils" slower than it moves.
      if (n % 3 === 0) {
        el.style.setProperty("--jx", `${((n * 7) % 5) - 2}px`);
        el.style.setProperty("--jy", `${((n * 11) % 5) - 2}px`);
        el.style.setProperty("--jr", `${(((n * 13) % 7) - 3) * 0.12}deg`);
        el.dataset.boil = String((n / 3) % 3);
      }
    }, 100);
    return () => window.clearInterval(id);
  }, []);
}

/** A panel outline with slightly wrong corners, as a CSS polygon. */
function jagged(r: () => number, k = 5) {
  const p = (x: number, y: number) => `${x + (r() - 0.5) * k}% ${y + (r() - 0.5) * k}%`;
  return `polygon(${p(k, k)}, ${p(50, k * 0.6)}, ${p(100 - k, k)}, ${p(100 - k * 0.6, 50)}, ${p(100 - k, 100 - k)}, ${p(50, 100 - k * 0.6)}, ${p(k, 100 - k)}, ${p(k * 0.6, 50)})`;
}

/** Colors the question page goes through: a new set each time it opens, and now and then while it's open. */
const ASK_LOOKS: MoodLook[] = ["any", "angry", "calm", "hype", "nostalgic", "happy", "love", "dreamy", "sad"];
let lastAsk = Math.floor(Math.random() * ASK_LOOKS.length);
const nextAsk = () => (lastAsk = (lastAsk + 1 + Math.floor(Math.random() * (ASK_LOOKS.length - 1))) % ASK_LOOKS.length);
const COLOR_MS = 8000;

export function MoodView({ ask }: { ask?: boolean }) {
  const mix = useStore((s) => s.mood);
  const root = useRef<HTMLDivElement>(null);
  const [asking, setAsking] = useState(!mix || !!ask);
  const [wipe, setWipe] = useState(0);
  const [askLook, setAskLook] = useState(nextAsk);
  useChoppy(root);
  useEffect(() => {
    if (!asking) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const id = window.setInterval(() => !document.hidden && setAskLook(nextAsk()), COLOR_MS);
    return () => window.clearInterval(id);
  }, [asking]);
  const looks = document.documentElement.classList.contains("light-theme") ? LOOKS : DARK;
  const look = looks[asking ? ASK_LOOKS[askLook] : mix?.look ?? "any"];
  const going = useRef(false);
  const submit = (text: string) => {
    if (!text.trim() || going.current) return;
    going.current = true;
    setWipe((n) => n + 1);
    // The new page is swapped in while the ink covers the screen.
    window.setTimeout(() => (startMood(text), setAsking(false), (going.current = false)), 360);
  };
  return (
    <div ref={root} className={`mood look-${asking ? "ask" : mix?.look}`} style={{ ["--m-bg" as any]: look.bg, ["--m-a" as any]: look.a, ["--m-b" as any]: look.b, ["--m-ink" as any]: look.ink, ["--m-paper" as any]: look.paper }}>
      <div className="mood-rays" />
      <div className="mood-dots" />
      {asking || !mix ? <Ask onSubmit={submit} onBack={mix ? () => setAsking(false) : undefined} /> : <Page key={`${mix.text}${mix.seed}`} onAgain={() => (setAskLook(nextAsk()), setAsking(true))} />}
      {wipe > 0 && (
        <div key={wipe} className="mood-wipe" aria-hidden>
          {[0, 1, 2, 3, 4].map((i) => (
            <i key={i} style={{ ["--i" as any]: i }} />
          ))}
        </div>
      )}
    </div>
  );
}

/** A spiky shout bubble: uneven points around an ellipse, in a 1000 x 500 box. */
function burst(seed: string, points: number, depth: number) {
  const r = rng(seed);
  const out: string[] = [];
  for (let i = 0; i < points * 2; i++) {
    const a = ((i + (r() - 0.5) * 0.5) / (points * 2)) * Math.PI * 2 - Math.PI / 2;
    const k = i % 2 ? 1 - depth : 0.86 + r() * 0.14;
    out.push(`${(500 + Math.cos(a) * 500 * k).toFixed(0)},${(250 + Math.sin(a) * 250 * k).toFixed(0)}`);
  }
  return out.join(" ");
}
const BUBBLE = burst("shout", 23, 0.25);
const PUFF = burst("puff", 13, 0.32);

const SOUNDS = ["SLAM!", "POW!", "BAM!", "WHAM!", "SPLAT!", "THWACK!", "KAPOW!", "KABOOM!", "CRUNCH!", "SMACK!", "WHAP!", "BOOM!"];
/** Where the sound words end up, from the middle of the bubble (percent of the page's width), and their tilt. */
const LANDINGS = [
  [{ x: 27, y: -30, r: 10 }, { x: -29, y: -29, r: -13 }, { x: 33, y: 27, r: -8 }, { x: -31, y: 28, r: 11 }],
  [{ x: -24, y: -32, r: -9 }, { x: 33, y: -25, r: 13 }, { x: -33, y: 25, r: 9 }, { x: 24, y: 30, r: -11 }],
  [{ x: 4, y: -35, r: 5 }, { x: -34, y: -23, r: -15 }, { x: 35, y: -22, r: 12 }, { x: 30, y: 29, r: -9 }],
];
/** Splinters thrown out all around by the slam. */
const SHARDS = Array.from({ length: 22 }, (_, i) => ({ r: (i / 22) * 360 + ((i * 37) % 11) - 5, d: 44 + ((i * 53) % 17), w: 1.1 + ((i * 29) % 10) / 9 }));

function Ask({ onSubmit, onBack }: { onSubmit: (t: string) => void; onBack?: () => void }) {
  const [text, setText] = useState("");
  const [idea, setIdea] = useState(0);
  const [loud, setLoud] = useState(true);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const id = window.setTimeout(() => setLoud(false), 2500);
    return () => window.clearTimeout(id);
  }, []);
  const [show] = useState(() => {
    const words = [...SOUNDS].sort(() => Math.random() - 0.5);
    const spots = LANDINGS[Math.floor(Math.random() * LANDINGS.length)];
    return { q: nextQuestion(), sounds: spots.map((p, i) => ({ ...p, word: words[i] })) };
  });
  useEffect(() => {
    const id = window.setInterval(() => setIdea((i) => (i + 1) % IDEAS.length), 2200);
    return () => window.clearInterval(id);
  }, []);
  // The box grows with what's typed, so all of it stays in view.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "0";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);
  // Nothing is shown in a stand-in font first and swapped a moment later.
  const [ready, setReady] = useState(() => document.fonts.check(FONT));
  useEffect(() => {
    if (ready) return;
    const go = () => setReady(true);
    loadMoodFont().then(go, go);
    const id = window.setTimeout(go, 1500);
    return () => window.clearTimeout(id);
  }, []);
  if (!ready) return null;
  return (
    <form className="mood-ask" onSubmit={(e) => (e.preventDefault(), onSubmit(text))}>
      <div className="mood-stagebox">
        {loud && (
          <div className="mood-burst" aria-hidden>
            {SHARDS.map((p, i) => (
              <i key={i} className={`mood-shard ${i % 3 ? "" : "alt"}`} style={{ ["--r" as any]: `${p.r}deg`, ["--d" as any]: `${p.d}cqi`, ["--w" as any]: `${p.w}cqi`, ["--i" as any]: 0 }} />
            ))}
            {show.sounds.map((p, i) => (
              <div key={i} className="mood-sound" style={{ ["--x" as any]: `${p.x}cqi`, ["--y" as any]: `${p.y}cqi`, ["--r" as any]: `${p.r}deg`, ["--i" as any]: i }}>
                <svg viewBox="-10 -10 1020 520" preserveAspectRatio="none">
                  <polygon points={PUFF} />
                </svg>
                <b>{p.word}</b>
              </div>
            ))}
          </div>
        )}
      <div className="mood-shout">
        <svg className="mood-bubble" viewBox="-20 -20 1050 550" preserveAspectRatio="none" aria-hidden>
          <polygon className="back" points={BUBBLE} transform="translate(16 20)" />
          <polygon className="front" points={BUBBLE} />
        </svg>
        <h1>{show.q}</h1>
      </div>
      </div>
      <div className="mood-entry">
        <textarea
          ref={input}
          autoFocus
          rows={1}
          value={text}
          className={text.length > 60 ? "long" : ""}
          placeholder={IDEAS[idea]}
          onChange={(e) => setText(e.target.value.replace(/\n/g, " "))}
          onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && (e.preventDefault(), onSubmit(text))}
          aria-label="Type how you feel"
        />
        <button type="submit" disabled={!text.trim()} aria-label="Go">
          <Icon name="chevronRight" size={30} />
        </button>
      </div>
      {onBack && (
        <button type="button" className="mood-link" onClick={onBack}>
          Back to the mix
        </button>
      )}
    </form>
  );
}

/** A box with a jagged, hand-cut outline, in the same 1000 x 500 box as the bubbles. */
const PANEL = (() => {
  const r = rng("panel");
  const out: string[] = [];
  const side = (n: number, at: (t: number, off: number) => [number, number]) => {
    for (let i = 0; i < n; i++) out.push(at((i + r() * 0.3) / n, i % 2 ? 34 : r() * 8).map((v) => v.toFixed(0)).join());
  };
  side(16, (t, o) => [t * 1000, o * 1.1]);
  side(8, (t, o) => [1000 - o * 0.9, t * 500]);
  side(16, (t, o) => [1000 - t * 1000, 500 - o * 1.1]);
  side(8, (t, o) => [o * 0.9, 500 - t * 500]);
  return out.join(" ");
})();

/** The three dots on the mix, with a menu that pops out like the rest of the page. */
function ComicMenu({ items }: { items: { label: string; icon: string; go: () => void }[] }) {
  const [open, setOpen] = useState<"open" | "closing" | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const timer = useRef(0);
  const close = () => {
    setOpen((o) => o && "closing");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(null), 180);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (open !== "open") return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && close();
    const key = (e: KeyboardEvent) => e.key === "Escape" && (e.stopPropagation(), close());
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", key, true);
    };
  }, [open]);
  return (
    <div className="mood-menu-wrap" ref={box}>
      <button className="mood-more" onClick={() => (open === "open" ? close() : (window.clearTimeout(timer.current), setOpen("open")))} title="More options" aria-label="More options" aria-expanded={open === "open"}>
        <Icon name="more" size={26} />
      </button>
      {open && (
        <div className={`mood-menu ${open}`} role="menu">
          <svg viewBox="0 0 1000 500" preserveAspectRatio="none" aria-hidden>
            <polygon className="back" points={PANEL} transform="translate(26 22)" />
            <polygon points={PANEL} />
          </svg>
          {items.map((x, i) => (
            <button key={x.label} role="menuitem" style={{ ["--i" as any]: i }} onClick={() => (close(), x.go())}>
              <Icon name={x.icon} size={20} />
              {x.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Page({ onAgain }: { onAgain: () => void }) {
  const mix = useStore((s) => s.mood)!;
  const tracks = useStore((s) => s.library.tracks);
  const player = usePlayer();
  const on = player.contextId === "mood" && player.index >= 0;
  const nowId = on ? player.queue[player.index] : mix.ids[0];
  const list = on ? player.queue : mix.ids;
  const at = Math.max(0, list.indexOf(nowId));
  const now = tracks[nowId];
  const coming = list.slice(at + 1, at + 9).filter((id) => tracks[id]);
  const shapes = useMemo(() => {
    const r = rng(`${mix.text}${mix.seed}`);
    return Array.from({ length: 10 }, () => ({ clip: jagged(r, 4), rot: (r() - 0.5) * 7, dy: (r() - 0.5) * 8 }));
  }, [mix]);
  const word = mix.care ? "Take it slow" : mix.text;

  const keep = () => {
    const name = mix.care ? "Quiet mix" : word.charAt(0).toUpperCase() + word.slice(1);
    createLocalPlaylist(name.slice(0, 80), mix.ids);
  };
  const again = () => startMood(mix.text, mix.seed + 1);
  if (!mix.ids.length || !now) {
    return (
      <div className="mood-none">
        <div className="mood-caption">Nothing to play yet. The mix is made from songs you've downloaded, so add a few first.</div>
        <button className="mood-link" onClick={onAgain}>
          Try another mood
        </button>
      </div>
    );
  }
  const m = effectiveMeta(now);
  const cover = m.coverUrl ? resolveImage(m.coverUrl) : undefined;
  return (
    <div className="mood-page">
      <div className="mood-top">
        <div className="mood-caption small">
          {mix.note.charAt(0).toUpperCase() + mix.note.slice(1)}. {plural(mix.ids.length, "song")}.
        </div>
        <ComicMenu
          items={[
            { label: "Turn into a playlist", icon: "plus", go: keep },
            { label: "Pick different songs", icon: "shuffle", go: again },
            { label: "New mood", icon: "pencil", go: onAgain },
          ]}
        />
      </div>

      <div className={`mood-word ${word.length > 14 ? "long" : ""}`} data-t={word} style={{ ["--len" as any]: Math.max(5, word.length) }} aria-hidden>
        {word}
      </div>

      {mix.care && (
        <div className="mood-care">
          If things feel really heavy right now, you don't have to handle it alone. <button onClick={() => openUrl("https://findahelpline.com")}>findahelpline.com</button> lists people you can talk to, wherever you are.
        </div>
      )}

      <div className="mood-stage">
        <div className="mood-hero" key={nowId}>
          <div className="mood-panel-shadow" style={{ clipPath: shapes[0].clip }} />
          <div className="mood-panel" style={{ clipPath: shapes[0].clip }}>
            {cover ? (
              <>
                <img src={cover} alt="" draggable={false} className="base" />
                <img src={cover} alt="" draggable={false} className="off a" />
                <img src={cover} alt="" draggable={false} className="off b" />
              </>
            ) : (
              <div className="mood-blank">
                <Icon name="note" size={90} />
              </div>
            )}
            <span className="mood-halftone" />
          </div>
          <div className="mood-title">
            <span>
              <b>{m.title}</b>
            </span>
          </div>
          <div className="mood-artist">
            <span>{m.artists.join(", ")}</span>
          </div>
        </div>

        <div className="mood-controls">
          <button className="mood-play" onClick={() => (on ? toggle() : playList("mood", mix.ids))} aria-label={on && player.playing ? "Pause" : "Play"}>
            <Icon name={on && player.playing ? "pause" : "play"} size={40} />
          </button>
          <button className="mood-next" onClick={() => next()} aria-label="Next">
            <Icon name="next" size={26} />
          </button>
        </div>
      </div>

      <div className="mood-strip">
        {coming.map((id, i) => {
          const t = effectiveMeta(tracks[id]);
          const c = t.coverUrl ? resolveImage(t.coverUrl) : undefined;
          const s = shapes[(i % 9) + 1];
          return (
            <button key={id} className="mood-card" style={{ ["--i" as any]: i, ["--rot" as any]: `${s.rot}deg`, ["--dy" as any]: `${s.dy}px` }} onClick={() => (on ? jumpTo(at + 1 + i) : playList("mood", mix.ids, id))} title={`${t.title} by ${t.artists.join(", ")}`}>
              <span className="mood-card-art" style={{ clipPath: s.clip }}>
                {c ? <img src={c} alt="" draggable={false} /> : <Icon name="note" size={34} />}
                <span className="mood-halftone" />
              </span>
              <span className="mood-card-name">{t.title}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
