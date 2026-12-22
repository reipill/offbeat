// First-launch walkthrough: a short intro, then a spotlight that glides between buttons with a
// note next to each one. Can be replayed from Settings → About.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../icons";
import { navigate, set, updateSettings, useStore } from "../store";

export interface Step {
  /** data-tour value of the element to highlight; none = a card in the middle. */
  target?: string;
  kicker: string;
  title: string;
  body: string;
  art?: "intro" | "mixes" | "done";
}

const STEPS: Step[] = [
  {
    art: "intro",
    kicker: "Welcome",
    title: "This is Offbeat",
    body: "Your music, on your computer. Import your own files, download songs and build your playlists. Here's a 30-second tour.",
  },
  {
    target: "import",
    kicker: "Step 1",
    title: "Import your music",
    body: "Already have songs on your computer? Click here to bring in MP3, M4A, FLAC and more. They're copied into your music folder, so the originals stay untouched.",
  },
  {
    target: "create",
    kicker: "Step 2",
    title: "Add a song",
    body: "Use + and pick Add a song to download a song online with a link. Paste the link, press Enter, and it's saved to your library.",
  },
  {
    target: "create-playlist",
    kicker: "Step 3",
    title: "Make a playlist",
    body: "Create a playlist, then right-click any song and choose Add to playlist. Click the cover to give it a name, image (GIFs work too) or a banner.",
  },
  {
    art: "mixes",
    kicker: "Made for you",
    title: "Daily Mixes curate themselves",
    body: "As you add music, Offbeat sorts your songs by genre, mood and decade into six Daily Mixes. They're made fresh each day and stay put until tomorrow. Discover Weekly brings new songs every Monday, based on what you play most.",
  },
  {
    target: "settings",
    kicker: "One more thing",
    title: "Get the download tools",
    body: "Downloading songs needs two free tools. Grab them in Settings with one click. You'll also find the equalizer, crossfade and themes there.",
  },
  {
    art: "done",
    kicker: "You're set",
    title: "Press play",
    body: "That's everything. Enjoy the music.",
  },
];

type Box = { x: number; y: number; w: number; h: number } | null;

function useTargetBox(target: string | undefined): Box {
  const [box, setBox] = useState<Box>(null);
  useLayoutEffect(() => {
    if (!target) {
      setBox(null);
      return;
    }
    let raf = 0;
    const measure = () => {
      const el = document.querySelector<HTMLElement>(`[data-tour="${target}"]`);
      if (!el) setBox(null);
      else {
        const r = el.getBoundingClientRect();
        const pad = 8;
        setBox((b) => {
          const n = { x: r.left - pad, y: r.top - pad, w: r.width + pad * 2, h: r.height + pad * 2 };
          return b && Math.abs(b.x - n.x) < 0.5 && Math.abs(b.y - n.y) < 0.5 && Math.abs(b.w - n.w) < 0.5 && Math.abs(b.h - n.h) < 0.5 ? b : n;
        });
      }
      raf = requestAnimationFrame(measure);
    };
    measure();
    return () => cancelAnimationFrame(raf);
  }, [target]);
  return box;
}

function IntroArt() {
  return (
    <div className="tour-art intro">
      <div className="tour-vinyl">
        <div className="tour-vinyl-label">
          <img src="/icon.png" alt="" />
        </div>
      </div>
      <div className="tour-notes">
        <span>♪</span>
        <span>♫</span>
        <span>♪</span>
      </div>
    </div>
  );
}

function MixesArt() {
  const tiles = ["Rock", "Chill", "2010s", "Hip-Hop", "Upbeat", "Pop"];
  return (
    <div className="tour-art mixes">
      {tiles.map((t, i) => (
        <div key={t} className="tour-mix" style={{ ["--i" as any]: i, ["--h" as any]: (i * 57 + 12) % 360 }}>
          <span className="tour-mix-num">{String(i + 1).padStart(2, "0")}</span>
          <span className="tour-mix-label">{t}</span>
        </div>
      ))}
    </div>
  );
}

function DoneArt() {
  return (
    <div className="tour-art done">
      <div className="tour-check">
        <Icon name="check" size={46} />
      </div>
      {Array.from({ length: 14 }, (_, i) => (
        <i key={i} className="tour-confetti" style={{ ["--i" as any]: i }} />
      ))}
    </div>
  );
}

export function Tutorial() {
  const open = useStore((s) => s.tutorialOpen);
  if (!open) return null;
  return (
    <Tour
      steps={STEPS}
      onStart={() => navigate({ kind: "home" })}
      onDone={() => {
        updateSettings({ tutorialDone: true });
        set({ tutorialOpen: false });
      }}
    />
  );
}

/** Walks through some steps (also used by the profile page). `onDone` gets false when skipped. */
export function Tour({ steps: STEPS, onStart, onDone, last = "Let's go" }: { steps: Step[]; onStart?: () => void; onDone: (finished: boolean) => void; last?: string }) {
  const [i, setI] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const step = STEPS[i];
  const box = useTargetBox(step.target);
  const card = useRef<HTMLDivElement>(null);
  const [cardSize, setCardSize] = useState({ w: 360, h: 220 });

  useEffect(() => onStart?.(), []);
  // The card keeps its place in the page and glides to each new spot; its size is watched so
  // the position is always worked out from the real size (no jump after the text changes).
  useLayoutEffect(() => {
    const el = card.current;
    if (!el) return;
    const measure = () => setCardSize((c) => (c.w === el.offsetWidth && c.h === el.offsetHeight ? c : { w: el.offsetWidth, h: el.offsetHeight }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const finish = (all = false) => {
    if (leaving) return;
    setLeaving(true);
    window.setTimeout(() => onDone(all), 380);
  };
  const nextStep = () => (i < STEPS.length - 1 ? setI(i + 1) : finish(true));
  const prevStep = () => setI(Math.max(0, i - 1));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") finish();
      else if (e.key === "ArrowRight" || e.key === "Enter") (e.preventDefault(), nextStep());
      else if (e.key === "ArrowLeft") prevStep();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  // Put the note beside the highlighted element: right of it if there's room, else below or above.
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let pos: React.CSSProperties;
  let side = "center";
  if (box) {
    const gap = 18;
    if (box.x + box.w + gap + cardSize.w < vw - 12) {
      side = "right";
      pos = { left: box.x + box.w + gap, top: Math.min(vh - cardSize.h - 12, Math.max(12, box.y + box.h / 2 - cardSize.h / 2)) };
    } else if (box.y + box.h + gap + cardSize.h < vh - 12) {
      side = "below";
      pos = { left: Math.min(vw - cardSize.w - 12, Math.max(12, box.x + box.w / 2 - cardSize.w / 2)), top: box.y + box.h + gap };
    } else {
      side = "above";
      pos = { left: Math.min(vw - cardSize.w - 12, Math.max(12, box.x + box.w / 2 - cardSize.w / 2)), top: Math.max(12, box.y - gap - cardSize.h) };
    }
  } else {
    pos = { left: vw / 2 - cardSize.w / 2, top: vh / 2 - cardSize.h / 2 };
  }

  // One dimmer for every step: with no target the hole shrinks to a point in the middle,
  // so moving between steps is one smooth glide instead of two layers swapping.
  const hole = box ?? { x: vw / 2, y: vh / 2, w: 0, h: 0 };
  // At the top of the page: from inside a scrolling panel it would be cut off at the panel's edge.
  return createPortal(
    <div className={`tour ${leaving ? "leaving" : ""}`}>
      <div className="tour-hole" style={{ left: hole.x, top: hole.y, width: hole.w, height: hole.h }} />
      <div className={`tour-ring ${box ? "on" : ""}`} style={{ left: hole.x, top: hole.y, width: hole.w, height: hole.h }} />
      <div ref={card} className={`tour-card side-${side}`} style={pos}>
        <div className="tour-step" key={i}>
        {step.art === "intro" && <IntroArt />}
        {step.art === "mixes" && <MixesArt />}
        {step.art === "done" && <DoneArt />}
        <div className="tour-text">
          <div className="tour-kicker">{step.kicker}</div>
          <h3>{step.title}</h3>
          <p>{step.body}</p>
        </div>
        </div>
        <div className="tour-foot">
          <div className="tour-dots">
            {STEPS.map((_, k) => (
              <button key={k} className={k === i ? "on" : k < i ? "past" : ""} onClick={() => setI(k)} aria-label={`Step ${k + 1}`} />
            ))}
          </div>
          <div className="tour-buttons">
            {i === 0 ? (
              <button className="btn plain small" onClick={() => finish()}>
                Skip
              </button>
            ) : i < STEPS.length - 1 ? (
              <button className="btn plain small" onClick={prevStep}>
                Back
              </button>
            ) : null}
            <button className="btn primary small" onClick={nextStep}>
              {i === 0 ? "Show me around" : i === STEPS.length - 1 ? last : "Next"}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
