// The profile page: a banner, a picture and a grid of widgets over a background the user makes.
// The pencil opens the edit drawer; widgets can then be dragged, resized and set up.
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, errText } from "../api";
import { getArtistInfo } from "../artist";
import { genreOfSong } from "../albums";
import { useFlip } from "../flip";
import { matcher } from "../fuzzy";
import { Icon } from "../icons";
import { liveActive, liveLevel } from "../live";
import { getLyrics } from "../lyrics";
import { effectiveMeta, resolveImage, trackDuration } from "../meta";
import { addWidget, layoutWidgets, mmss, patchWidget, pickPngTarget, removeWidget, resetProfile, startProfileMusic, STATS, stopProfileMusic, swapPicture, updateProfile, widgetContent, WIDGETS } from "../profile";
import { drawProfile, pngOf, savePng, type ExportShape, type ExportTheme } from "../profileDraw";
import type { Profile, Widget, WidgetType } from "../profileTypes";
import { ask, get, toast, updateSettings, useStore } from "../store";
import { inkOn } from "../theme";
import type { Crop, Lyrics, Track } from "../types";
import { Avatar } from "./Avatar";
import { ColorWheel, Cover, CropEditor, CroppedImage, IconButton, Modal } from "./common";
import { Tour, type Step } from "./Tutorial";

async function pickPicture(title: string): Promise<string | undefined> {
  const f = await open({ multiple: false, title, filters: [{ name: "Pictures and GIFs", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }] });
  if (typeof f !== "string") return undefined;
  try {
    return `local:${await api.saveCover(f)}`;
  } catch (e) {
    toast(errText(e), "error");
    return undefined;
  }
}

const TOUR: Step[] = [
  { art: "intro", kicker: "Your profile", title: "Make this page yours", body: "A picture, a banner, a background and any widgets you like. Here's a quick look around." },
  { target: "profile-avatar", kicker: "Step 1", title: "Your picture", body: "Pictures and banners can be GIFs. Your picture also shows at the top right of the app, and clicking it there brings you back here." },
  { target: "profile-edit", kicker: "Step 2", title: "The pencil edits everything", body: "Click it to change your name, background, motion and profile music. Click it again when you're done." },
  { target: "profile-grid", kicker: "Step 3", title: "Widgets", body: "Favorite songs, lyrics, stats and more. While editing, drag new ones in from the panel, drag them around to rearrange, and hover over one to resize it, set it up or remove it." },
  { target: "profile-export", kicker: "Step 4", title: "Share it as a picture", body: "Save your profile as an image, in landscape for a desktop or portrait for a phone." },
];

function useDesignVars(p: Profile): React.CSSProperties {
  return { ["--p-accent" as any]: p.accent, ["--p-ink" as any]: inkOn(p.accent), ["--p-a" as any]: 0.28 + (1 - p.glass / 100) * 0.55 };
}

export function ProfileView() {
  const p = useStore((s) => s.profile);
  const toured = useStore((s) => s.settings.profileTourDone);
  const playing = useStore((s) => s.player.playing);
  const [edit, setEdit] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [setup, setSetup] = useState<string | null>(null);
  const [music, setMusic] = useState(false);
  const [tour, setTour] = useState(false);
  const [crop, setCrop] = useState<CropTarget | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const dnd = useWidgetDrag(p, root, setSetup);

  useEffect(() => {
    if (toured) return;
    const id = window.setTimeout(() => setTour(true), 900); // after the page has arrived
    return () => window.clearTimeout(id);
  }, []);
  useEffect(() => {
    let alive = true;
    startProfileMusic().then((on) => (alive ? setMusic(on) : stopProfileMusic()));
    return () => {
      alive = false;
      stopProfileMusic();
    };
  }, [p.music?.trackId, p.music?.start]);
  useEffect(() => {
    if (playing) setMusic(false);
  }, [playing]);
  // "Beat": the ring around the picture follows the music.
  useEffect(() => {
    if (p.avatarFx !== "beat") return;
    let raf = 0;
    let v = 0;
    const loop = () => {
      const t = liveActive(get().player.playing) ? liveLevel() : 0;
      v += (t - v) * 0.3;
      root.current?.style.setProperty("--beat", v.toFixed(3));
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [p.avatarFx]);

  const song = useStore((s) => (p.music ? s.library.tracks[p.music.trackId] : undefined));
  const setPic = async (key: "avatar" | "banner") => {
    const next = await pickPicture(key === "avatar" ? "Choose your picture" : "Choose a banner");
    if (!next) return;
    swapPicture(p[key], next);
    updateProfile({ [key]: next, [`${key}Crop`]: undefined });
    setCrop(key);
  };
  const bgStyle: React.CSSProperties =
    p.bg.kind === "color" ? { background: p.bg.color } : p.bg.kind === "gradient" ? { background: `linear-gradient(${p.bg.angle}deg, ${p.bg.color}, ${p.bg.color2})` } : { backgroundColor: p.bg.color, backgroundImage: p.bg.image ? `url("${resolveImage(p.bg.image)}")` : undefined };
  return (
    <div ref={root} className={`profile ${edit ? "editing" : ""} fx-${p.avatarFx} enter-${p.enter}`} style={useDesignVars(p)}>
      <div className="profile-bg" aria-hidden>
        <div className={`profile-bg-art ${p.bg.kind} bgfx-${p.bgFx}`} style={{ ...bgStyle, filter: p.bg.kind === "image" && p.blur ? `blur(${p.blur}px)` : undefined }} />
        <div className="profile-dim" style={{ opacity: p.dim / 100 }} />
      </div>

      <div className="profile-main">
        <div className="profile-corner">
          {song && (
            <button className="profile-round" title={music ? "Mute profile music" : playing ? "Pause your music to hear the profile song" : "Play profile music"} onClick={() => (music ? (stopProfileMusic(), setMusic(false)) : startProfileMusic().then(setMusic))}>
              <Icon name={music ? "volume" : "volumeMute"} size={17} />
            </button>
          )}
          <button className="profile-round" data-tour="profile-export" title="Save as a picture" onClick={() => setExporting(true)}>
            <Icon name="download" size={17} />
          </button>
          <button className={`profile-round ${edit ? "on" : ""}`} data-tour="profile-edit" title={edit ? "Done editing" : "Edit profile"} aria-label={edit ? "Done editing" : "Edit profile"} onClick={() => setEdit(!edit)}>
            <Icon name={edit ? "check" : "pencil"} size={17} />
          </button>
        </div>

        <header className="profile-head">
          <div className={`profile-banner ${edit ? "can" : ""}`} onClick={edit ? () => setPic("banner") : undefined}>
            {p.banner ? <CroppedImage url={p.banner} crop={p.bannerCrop ?? { x: 50, y: p.bannerY, zoom: 1 }} /> : <span className="profile-banner-blank" />}
            {edit && (
              <span className="profile-change">
                <Icon name="image" size={20} /> {p.banner ? "Change banner" : "Add a banner"}
              </span>
            )}
            {edit && p.banner && (
              <button className="profile-crop" title="Crop banner" aria-label="Crop banner" onClick={(e) => (e.stopPropagation(), setCrop("banner"))}>
                <Icon name="crop" size={16} />
              </button>
            )}
          </div>
          <div className="profile-id">
            <div className={`profile-avatar ${edit ? "can" : ""}`} data-tour="profile-avatar" onClick={edit ? () => setPic("avatar") : undefined}>
              <span className="profile-ring" />
              <Avatar size={128} p={p} />
              {edit && (
                <span className="profile-change round">
                  <Icon name="pencil" size={24} />
                </span>
              )}
              {edit && p.avatar && (
                <button className="profile-crop" title="Crop picture" aria-label="Crop picture" onClick={(e) => (e.stopPropagation(), setCrop("avatar"))}>
                  <Icon name="crop" size={16} />
                </button>
              )}
            </div>
            <div className="profile-text">
              {edit ? (
                <>
                  <input className="profile-name-in" value={p.name} maxLength={40} placeholder="Your name" onChange={(e) => updateProfile({ name: e.target.value })} aria-label="Name" />
                  <textarea className="profile-bio-in" value={p.bio} maxLength={300} rows={2} placeholder="Say something about yourself" onChange={(e) => updateProfile({ bio: e.target.value })} aria-label="About you" />
                </>
              ) : (
                <>
                  <h1>{p.name.trim() || "Offbeat listener"}</h1>
                  {p.bio.trim() && <p>{p.bio}</p>}
                  {song && music && (
                    <span className="profile-song">
                      <i />
                      <i />
                      <i />
                      {effectiveMeta(song).title}, {effectiveMeta(song).artists[0]}
                    </span>
                  )}
                </>
              )}
            </div>
          </div>
        </header>

        <Grid edit={edit} dnd={dnd} onSetup={setSetup} onCrop={(id) => setCrop({ widget: id })} />
      </div>

      {edit && <Drawer p={p} dnd={dnd} onSetup={setSetup} onCrop={setCrop} onClose={() => setEdit(false)} />}
      {setup && <WidgetSetup id={setup} onClose={() => setSetup(null)} onCrop={() => setCrop({ widget: setup })} />}
      {crop && <PictureCrop key={typeof crop === "string" ? crop : crop.widget} p={p} target={crop} onClose={() => setCrop(null)} />}
      {dnd.ghost}
      {exporting && <ExportProfile onClose={() => setExporting(false)} />}
      {tour && <Tour steps={TOUR} last="Start editing" onDone={(finished) => (updateSettings({ profileTourDone: true }), setTour(false), finished && setEdit(true))} />}
    </div>
  );
}

// ------------------------------------------------------------------ cropping

type CropTarget = "avatar" | "banner" | { widget: string };

/** The crop editor for one of the profile's pictures, in the shape it has on the page. */
function PictureCrop({ p, target, onClose }: { p: Profile; target: CropTarget; onClose: () => void }) {
  const w = typeof target === "string" ? undefined : p.widgets.find((x) => x.id === target.widget);
  const url = target === "avatar" ? p.avatar : target === "banner" ? p.banner : w?.image;
  const [aspect] = useState(() => {
    if (target === "avatar") return 1;
    const el = document.querySelector(typeof target === "string" ? ".profile-banner" : `[data-widget="${CSS.escape(target.widget)}"]`);
    return el && el.clientHeight ? el.clientWidth / el.clientHeight : 2;
  });
  if (!url) return null;
  const value: Crop | undefined = target === "avatar" ? p.avatarCrop : target === "banner" ? p.bannerCrop ?? { x: 50, y: p.bannerY, zoom: 1 } : w?.crop;
  const done = (crop: Crop) => {
    if (target === "avatar") updateProfile({ avatarCrop: crop });
    else if (target === "banner") updateProfile({ bannerCrop: crop });
    else patchWidget(target.widget, { crop });
    onClose();
  };
  return createPortal(<CropEditor url={url} aspect={aspect} round={target === "avatar"} value={value} onDone={done} onCancel={onClose} />, document.body);
}

// ------------------------------------------------------------------ dragging widgets

/** The id of a widget being dragged in from the panel, before it's let go. */
const NEW = "new-widget";
const NEEDS_SETUP: WidgetType[] = ["songs", "lyrics", "note", "image", "stat"];
type Dragged = { id: string } | { type: WidgetType };
interface WidgetDrag {
  /** The widgets as they'd be if the drag ended now. */
  widgets: Widget[];
  active: string | null;
  start: (e: React.PointerEvent, what: Dragged) => void;
  /** Whether the press that just ended was a drag (so its click is ignored). */
  dragged: () => boolean;
  ghost: React.ReactNode;
}

/** Drags widgets around the grid, and new ones in from the panel. Made with pointer events: the web view's own drag and drop differs between systems. */
function useWidgetDrag(p: Profile, root: React.RefObject<HTMLElement | null>, onSetup: (id: string) => void): WidgetDrag {
  const [now, setNow] = useState<{ what: Dragged; list: Widget[] } | null>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const at = useRef({ x: 0, y: 0 });
  const moved = useRef(false);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  useLayoutEffect(() => {
    if (ghost.current) ghost.current.style.translate = `${at.current.x}px ${at.current.y}px`;
  });

  const start = (e: React.PointerEvent, what: Dragged) => {
    moved.current = false;
    if (e.button !== 0 || (e.target as Element).closest(".widget-tools")) return;
    stop.current?.();
    const from = { x: e.clientX, y: e.clientY };
    const me = "id" in what ? what.id : NEW;
    const def = "type" in what ? WIDGETS.find((d) => d.type === what.type)! : null;
    let list = get().profile.widgets;
    let last: string | null = null;
    let raf = 0;

    const place = () => {
      const { x, y } = at.current;
      const main = root.current?.querySelector(".profile-main")?.getBoundingClientRect();
      const inside = !!main && x >= main.left && x <= main.right && y >= main.top && y <= main.bottom;
      const i = list.findIndex((w) => w.id === me);
      if (!inside) {
        // A new one taken back out isn't added.
        if (def && i >= 0) setNow({ what, list: (list = list.filter((w) => w.id !== me)) });
        last = null;
        return;
      }
      const hit = document.elementsFromPoint(x, y).map((n) => n.closest<HTMLElement>("[data-widget]")?.dataset.widget).find(Boolean) ?? null;
      if (hit === me) return void (last = null);
      if (hit && hit === last) return; // it already made room; widgets of different sizes would swap back and forth
      last = hit;
      const rest = list.filter((w) => w.id !== me);
      const self = i >= 0 ? list[i] : ({ id: NEW, type: def!.type, w: def!.w, h: def!.h, ...(def!.type === "stat" ? { value: "minutesAll" } : {}) } as Widget);
      let to = hit ? list.findIndex((w) => w.id === hit) : -1;
      if (to < 0) {
        const grid = root.current?.querySelector(".profile-grid")?.getBoundingClientRect();
        // Above the widgets: first. Below them, or new and over a gap: last.
        if (grid && y < grid.top) to = 0;
        else if (i < 0 || (grid && y > grid.bottom)) to = rest.length;
        else return;
      }
      if (to === i) return;
      rest.splice(to, 0, self);
      setNow({ what, list: (list = rest) });
    };
    const scroll = () => {
      raf = requestAnimationFrame(scroll);
      const main = root.current?.querySelector<HTMLElement>(".profile-main");
      const r = main?.getBoundingClientRect();
      const { x, y } = at.current;
      if (!main || !r || x < r.left || x > r.right) return;
      const d = y < r.top + 70 ? y - r.top - 70 : y > r.bottom - 70 ? y - r.bottom + 70 : 0;
      if (d) main.scrollTop += Math.max(-16, Math.min(16, d * 0.25));
    };
    const move = (ev: PointerEvent) => {
      at.current = { x: ev.clientX, y: ev.clientY };
      if (!moved.current) {
        if (Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < 6) return;
        moved.current = true;
        document.documentElement.classList.add("widget-dragging");
        raf = requestAnimationFrame(scroll);
        setNow({ what, list });
      }
      ev.preventDefault();
      if (ghost.current) ghost.current.style.translate = `${ev.clientX}px ${ev.clientY}px`;
      place();
    };
    const end = (keep: boolean) => {
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
      document.documentElement.classList.remove("widget-dragging");
      stop.current = null;
      if (!moved.current) return;
      setNow(null);
      const i = list.findIndex((w) => w.id === me);
      if (!keep || i < 0) return;
      if (!def) return updateProfile({ widgets: list });
      const w = addWidget(def.type, i);
      if (NEEDS_SETUP.includes(def.type)) onSetup(w.id);
    };
    const up = () => end(true);
    const cancel = () => end(false);
    const key = (ev: KeyboardEvent) => ev.key === "Escape" && (ev.stopPropagation(), end(false));
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
    stop.current = cancel;
  };

  const what = now?.what;
  const def = what && WIDGETS.find((d) => d.type === ("type" in what ? what.type : p.widgets.find((w) => w.id === what.id)?.type));
  return {
    widgets: now?.list ?? p.widgets,
    active: what ? ("id" in what ? what.id : NEW) : null,
    start,
    dragged: () => moved.current,
    ghost: def
      ? createPortal(
          <div ref={ghost} className="widget-ghost" style={{ ["--p-accent" as any]: p.accent, ["--p-ink" as any]: inkOn(p.accent) }}>
            <Icon name={def.icon} size={18} />
            {def.name}
          </div>,
          document.body,
        )
      : null,
  };
}

// ------------------------------------------------------------------ widgets

function useCols(ref: React.RefObject<HTMLElement | null>) {
  const [cols, setCols] = useState(4);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setCols(el.clientWidth < 560 ? 2 : 4));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return cols;
}

function Grid({ edit, dnd, onSetup, onCrop }: { edit: boolean; dnd: WidgetDrag; onSetup: (id: string) => void; onCrop: (id: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const cols = useCols(ref);
  // Widgets read listening and what's playing: redraw when those change.
  useStore((s) => s.stats.years);
  useStore((s) => s.remoteStats);
  useStore((s) => s.player.index);
  useStore((s) => s.player.playing);
  useStore((s) => s.library.tracks);
  const placed = layoutWidgets(dnd.widgets, cols);
  useFlip(ref, "data-widget", placed.map((x) => `${x.w.id}:${x.x},${x.y},${x.cw},${x.ch}`).join());
  return (
    <div ref={ref} className="profile-grid" data-tour="profile-grid" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
      {placed.map(({ w, x, y, cw, ch }, i) => (
        <div
          key={w.id}
          data-widget={w.id}
          className={`widget type-${w.type} ${dnd.active === w.id ? "dragging" : ""}`}
          style={{ gridColumn: `${x + 1} / span ${cw}`, gridRow: `${y + 1} / span ${ch}`, ["--i" as any]: i }}
          onPointerDown={edit ? (e) => dnd.start(e, { id: w.id }) : undefined}
        >
          <WidgetBody w={w} />
          {edit && w.id !== NEW && (
            <div className="widget-tools">
              {!["months", "clock", "topSongs", "topArtists", "nowPlaying"].includes(w.type) && <IconButton icon="pencil" label="Set up" size={15} onClick={() => onSetup(w.id)} />}
              {w.type === "image" && w.image && <IconButton icon="crop" label="Crop" size={15} onClick={() => onCrop(w.id)} />}
              <IconButton icon="minus" label="Narrower" size={15} disabled={w.w <= 1} onClick={() => patchWidget(w.id, { w: w.w - 1 })} />
              <IconButton icon="plus" label="Wider" size={15} disabled={w.w >= 4} onClick={() => patchWidget(w.id, { w: w.w + 1 })} />
              <IconButton icon={w.h > 1 ? "chevronUp" : "chevronDown"} label={w.h > 1 ? "Shorter" : "Taller"} size={15} onClick={() => patchWidget(w.id, { h: w.h > 1 ? 1 : 2 })} />
              <IconButton icon="trash" label="Remove" size={15} onClick={() => removeWidget(w.id)} />
            </div>
          )}
        </div>
      ))}
      {!placed.length && <p className="profile-none">{edit ? "Drag widgets here from the panel." : "No widgets yet. Use the pencil to add some."}</p>}
    </div>
  );
}

function WidgetBody({ w }: { w: Widget }) {
  const d = widgetContent(w);
  const box = useRef<HTMLDivElement>(null);
  // Quotes shrink until they fit.
  useLayoutEffect(() => {
    const el = box.current?.querySelector<HTMLElement>(".w-quote");
    if (!el) return;
    const size = () => {
      let s = 24;
      el.style.fontSize = `${s}px`;
      while (el.scrollHeight > el.clientHeight + 1 && s > 11) el.style.fontSize = `${--s}px`;
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, [d.big, w.w, w.h]);
  const max = Math.max(1, ...(d.bars ?? []));
  return (
    <div ref={box} className={`w-body w-${d.kind}`}>
      {d.kind === "image" && <CroppedImage url={d.image!} crop={d.crop} />}
      {d.kind === "stat" && (
        <>
          <i className="w-tab" />
          <strong className={d.big!.length > 8 ? "long" : ""}>{d.big}</strong>
          <span>{d.sub}</span>
        </>
      )}
      {d.kind === "person" && (
        <>
          <Cover url={d.image} seed={d.big!} size={0} radius={10} className="w-art" />
          <div>
            <small>{d.kicker}</small>
            <strong>{d.big}</strong>
            <span>{d.sub}</span>
          </div>
        </>
      )}
      {d.kind === "quote" && (
        <>
          <p className="w-quote">{d.big}</p>
          {d.sub && <span>{d.sub}</span>}
        </>
      )}
      {d.kind === "list" && (
        <>
          <small>{d.kicker}</small>
          <ol>
            {d.rows!.map((r) => (
              <li key={r.id}>
                <Cover url={r.cover} seed={r.id} size={38} radius={6} />
                <div>
                  <strong>{r.title}</strong>
                  <span>{r.sub}</span>
                </div>
                {r.value && <em>{r.value}</em>}
              </li>
            ))}
          </ol>
        </>
      )}
      {d.kind === "bars" && (
        <>
          <small>{d.kicker}</small>
          <div className="w-chart">
            {d.bars!.map((v, i) => (
              <div key={i} title={`${Math.round(v / 60_000).toLocaleString()} min`}>
                <i className={v === max && v > 1 ? "top" : ""} style={{ height: `calc((100% - 17px) * ${Math.max(0.03, v / max).toFixed(3)})`, ["--k" as any]: i }} />
                <span>{d.labels![i]}</span>
              </div>
            ))}
          </div>
        </>
      )}
      {d.kind === "empty" && (
        <>
          <small>{d.kicker}</small>
          <span>{d.sub}</span>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ edit drawer

function Range({ label, value, min = 0, max, unit = "", onChange }: { label: string; value: number; min?: number; max: number; unit?: string; onChange: (n: number) => void }) {
  return (
    <label className="pd-range">
      <span>
        {label}
        <b>
          {Math.round(value)}
          {unit}
        </b>
      </span>
      <input type="range" min={min} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}
function Picks<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="pd-picks">
      {options.map(([v, name]) => (
        <button key={v} className={v === value ? "on" : ""} onClick={() => onChange(v)}>
          {name}
        </button>
      ))}
    </div>
  );
}

function Drawer({ p, dnd, onSetup, onCrop, onClose }: { p: Profile; dnd: WidgetDrag; onSetup: (id: string) => void; onCrop: (t: CropTarget) => void; onClose: () => void }) {
  const [color, setColor] = useState<"color" | "color2" | "accent" | null>(null);
  const song = useStore((s) => (p.music ? s.library.tracks[p.music.trackId] : undefined));
  const [pickSong, setPickSong] = useState(false);
  const swatch = (key: "color" | "color2" | "accent", label: string) => {
    const v = key === "accent" ? p.accent : p.bg[key];
    return (
      <>
        <button className={`pd-swatch ${color === key ? "on" : ""}`} onClick={() => setColor(color === key ? null : key)}>
          <i style={{ background: v }} />
          <span>{label}</span>
        </button>
        {color === key && (
          <div className="pd-wheel">
            <ColorWheel value={v} size={150} onChange={(hex) => updateProfile(key === "accent" ? { accent: hex } : { bg: { ...get().profile.bg, [key]: hex } })} />
          </div>
        )}
      </>
    );
  };
  // With the right panel open there's little room: the drawer goes over that panel instead.
  const over = useStore((s) => s.settings.rightPanel !== "none");
  const drawer = (
    <aside className={`profile-drawer ${over ? "over" : ""}`} onWheel={(e) => e.stopPropagation()}>
      <div className="pd-head">
        <strong>Edit profile</strong>
        <IconButton icon="close" label="Done editing" size={16} onClick={onClose} />
      </div>

      <h3>Widgets</h3>
      <p className="form-hint">Drag one onto your profile, or click to add it at the end.</p>
      <div className="pd-widgets">
        {WIDGETS.map((d) => (
          <button
            key={d.type}
            title={d.hint}
            onPointerDown={(e) => dnd.start(e, { type: d.type })}
            onClick={() => {
              if (dnd.dragged()) return;
              const w = addWidget(d.type);
              if (NEEDS_SETUP.includes(d.type)) onSetup(w.id);
            }}
          >
            <Icon name={d.icon} size={17} />
            <span>{d.name}</span>
          </button>
        ))}
      </div>
      <Range label="See-through" value={p.glass} max={100} unit="%" onChange={(glass) => updateProfile({ glass })} />

      <h3>Background</h3>
      <Picks
        value={p.bg.kind}
        options={[
          ["color", "Color"],
          ["gradient", "Gradient"],
          ["image", "Picture"],
        ]}
        onChange={(kind) => (setColor(null), updateProfile({ bg: { ...p.bg, kind } }))}
      />
      {p.bg.kind !== "image" && swatch("color", p.bg.kind === "gradient" ? "From" : "Color")}
      {p.bg.kind === "gradient" && (
        <>
          {swatch("color2", "To")}
          <Range label="Direction" value={p.bg.angle} max={360} unit="°" onChange={(angle) => updateProfile({ bg: { ...p.bg, angle } })} />
        </>
      )}
      {p.bg.kind === "image" && (
        <>
          <button
            className="btn outline small"
            onClick={async () => {
              const image = await pickPicture("Choose a background");
              if (!image) return;
              swapPicture(p.bg.image, image);
              updateProfile({ bg: { ...get().profile.bg, image } });
            }}
          >
            {p.bg.image ? "Change picture" : "Choose a picture or GIF"}
          </button>
          <Range label="Blur" value={p.blur} max={40} unit="px" onChange={(blur) => updateProfile({ blur })} />
        </>
      )}
      <Range label="Darken" value={p.dim} max={90} unit="%" onChange={(dim) => updateProfile({ dim })} />
      {swatch("accent", "Accent")}

      {p.avatar && (
        <>
          <h3>Picture</h3>
          <div className="pd-row">
            <button className="btn outline small" onClick={() => onCrop("avatar")}>
              Crop
            </button>
            <button className="btn plain small" onClick={() => (swapPicture(p.avatar, undefined), updateProfile({ avatar: undefined, avatarCrop: undefined }))}>
              Remove picture
            </button>
          </div>
        </>
      )}
      {p.banner && (
        <>
          <h3>Banner</h3>
          <div className="pd-row">
            <button className="btn outline small" onClick={() => onCrop("banner")}>
              Crop
            </button>
            <button className="btn plain small" onClick={() => (swapPicture(p.banner, undefined), updateProfile({ banner: undefined, bannerCrop: undefined }))}>
              Remove banner
            </button>
          </div>
        </>
      )}

      <h3>Motion</h3>
      <span className="pd-label">Widgets arrive</span>
      <Picks value={p.enter} options={[["none", "Still"], ["rise", "Rise"], ["pop", "Pop"], ["flip", "Flip"], ["deal", "Deal"]]} onChange={(enter) => updateProfile({ enter })} />
      <span className="pd-label">Around your picture</span>
      <Picks value={p.avatarFx} options={[["none", "Still"], ["spin", "Record"], ["glow", "Glow"], ["beat", "Beat"]]} onChange={(avatarFx) => updateProfile({ avatarFx })} />
      <span className="pd-label">Background</span>
      <Picks value={p.bgFx} options={[["none", "Still"], ["drift", "Drift"], ["breathe", "Breathe"], ["pan", "Pan"]]} onChange={(bgFx) => updateProfile({ bgFx })} />

      <h3>Profile music</h3>
      {song ? (
        <>
          <div className="pd-song">
            <Cover url={effectiveMeta(song).coverUrl} seed={song.id} size={40} />
            <div>
              <strong>{effectiveMeta(song).title}</strong>
              <span>{effectiveMeta(song).artists.join(", ")}</span>
            </div>
            <IconButton icon="close" label="Remove" size={14} onClick={() => updateProfile({ music: undefined })} />
          </div>
          <label className="pd-range">
            <span>
              Starts at <b>{mmss(p.music!.start)}</b>
            </span>
            <input type="range" min={0} max={Math.max(1, Math.floor(trackDuration(song) / 1000) - 15)} value={p.music!.start} onChange={(e) => updateProfile({ music: { ...p.music!, start: Number(e.target.value) } })} />
          </label>
        </>
      ) : (
        <button className="btn outline small" onClick={() => setPickSong(true)}>
          Choose a song
        </button>
      )}
      <p className="form-hint">Plays when your profile opens, if nothing else is playing.</p>

      <h3>Start over</h3>
      <div className="pd-row">
        <button
          className="btn plain small"
          onClick={async () => {
            const ok = await ask({ title: "Reset your profile?", body: "This removes your name, pictures, background and widgets, and the copies of the pictures Offbeat saved.", buttons: [{ label: "Cancel", value: "cancel", variant: "plain" }, { label: "Reset", value: "ok", variant: "danger" }] });
            if (ok === "ok") resetProfile();
          }}
        >
          Reset profile
        </button>
      </div>
      {pickSong && (
        <Modal title="Profile music" width={460} onClose={() => setPickSong(false)}>
          <SongSearch onPick={(t) => (updateProfile({ music: { trackId: t.id, start: 0 } }), setPickSong(false))} />
        </Modal>
      )}
    </aside>
  );
  return over ? createPortal(drawer, document.querySelector(".app") ?? document.body) : drawer;
}

function SongSearch({ onPick, skip = [], placeholder = "Search your songs" }: { onPick: (t: Track) => void; skip?: string[]; placeholder?: string }) {
  const tracks = useStore((s) => s.library.tracks);
  const [q, setQ] = useState("");
  const list = useMemo(() => {
    const all = Object.values(tracks).filter((t) => t.status === "downloaded" && t.filePath && !skip.includes(t.id));
    const f = matcher(q);
    if (!f) return all.sort((a, b) => b.addedAt.localeCompare(a.addedAt)).slice(0, 30);
    return all
      .map((t) => ({ t, s: f(`${effectiveMeta(t).title} ${effectiveMeta(t).artists.join(" ")}`) }))
      .filter((x) => x.s)
      .sort((a, b) => b.s - a.s)
      .slice(0, 30)
      .map((x) => x.t);
  }, [q, tracks, skip.join()]);
  return (
    <div className="song-search">
      <input className="text-input" autoFocus placeholder={placeholder} value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="song-search-list">
        {list.map((t) => (
          <button key={t.id} onClick={() => onPick(t)}>
            <Cover url={effectiveMeta(t).coverUrl} seed={t.id} size={36} />
            <div>
              <strong>{effectiveMeta(t).title}</strong>
              <span>{effectiveMeta(t).artists.join(", ")}</span>
            </div>
          </button>
        ))}
        {!list.length && <p className="form-hint">No downloaded songs match.</p>}
      </div>
    </div>
  );
}

function WidgetSetup({ id, onClose, onCrop }: { id: string; onClose: () => void; onCrop: () => void }) {
  const w = useStore((s) => s.profile.widgets.find((x) => x.id === id));
  const tracks = useStore((s) => s.library.tracks);
  if (!w) return null;
  const def = WIDGETS.find((d) => d.type === w.type)!;
  const done = (
    <button className="btn primary" onClick={onClose}>
      Done
    </button>
  );
  const names = (f: (t: Track) => string | undefined) => {
    const n = new Map<string, number>();
    for (const t of Object.values(tracks)) {
      const k = f(t);
      if (k) n.set(k, (n.get(k) ?? 0) + 1);
    }
    return [...n.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  };
  return (
    <Modal title={def.name} width={480} onClose={onClose} footer={done}>
      <div className="w-setup">
        {w.type === "songs" && (
          <>
            {(w.trackIds ?? []).map((tid, i) => {
              const t = tracks[tid];
              if (!t) return null;
              return (
                <div key={tid} className="pd-song">
                  <Cover url={effectiveMeta(t).coverUrl} seed={tid} size={36} />
                  <div>
                    <strong>{effectiveMeta(t).title}</strong>
                    <span>{effectiveMeta(t).artists.join(", ")}</span>
                  </div>
                  {i > 0 && <IconButton icon="chevronUp" label="Move up" size={14} onClick={() => patchWidget(id, { trackIds: w.trackIds!.map((x, k) => (k === i - 1 ? tid : k === i ? w.trackIds![i - 1] : x)) })} />}
                  <IconButton icon="close" label="Remove" size={14} onClick={() => patchWidget(id, { trackIds: w.trackIds!.filter((x) => x !== tid) })} />
                </div>
              );
            })}
            {(w.trackIds?.length ?? 0) < 5 ? <SongSearch skip={w.trackIds} onPick={(t) => patchWidget(id, { trackIds: [...(w.trackIds ?? []), t.id] })} /> : <p className="form-hint">That's five. Remove one to add another.</p>}
          </>
        )}
        {w.type === "lyrics" && <LyricPicker w={w} />}
        {w.type === "stat" && (
          <div className="stat-picks">
            {Object.entries(STATS).map(([k, s]) => (
              <button key={k} className={w.value === k ? "on" : ""} onClick={() => patchWidget(id, { value: k })}>
                <strong>{s.get().big}</strong>
                <span>{s.name}</span>
              </button>
            ))}
          </div>
        )}
        {w.type === "note" && <textarea className="text-input" autoFocus rows={5} maxLength={400} placeholder="Write something" value={w.text ?? ""} onChange={(e) => patchWidget(id, { text: e.target.value })} />}
        {w.type === "artist" && (
          <NamePick
            value={w.value}
            names={names((t) => effectiveMeta(t).artists[0])}
            onPick={(value) => {
              patchWidget(id, { value, image: undefined });
              // Their photo, when there is one; the album cover until then.
              if (value) getArtistInfo(value).then((a) => a?.image && get().profile.widgets.find((x) => x.id === id)?.value === value && patchWidget(id, { image: a.image })).catch(() => {});
            }}
          />
        )}
        {w.type === "genre" && <NamePick value={w.value} names={names((t) => genreOfSong(effectiveMeta(t)))} onPick={(value) => patchWidget(id, { value })} />}
        {w.type === "image" && (
          <>
            {w.image && <img className="w-setup-img" src={resolveImage(w.image)} alt="" />}
            <button
              className="btn outline"
              onClick={async () => {
                const image = await pickPicture("Choose a picture or GIF");
                if (!image) return;
                swapPicture(w.image, image);
                patchWidget(id, { image, crop: undefined });
                onCrop();
              }}
            >
              {w.image ? "Change picture" : "Choose a picture or GIF"}
            </button>
            {w.image && (
              <button className="btn plain" onClick={onCrop}>
                Crop
              </button>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

function NamePick({ value, names, onPick }: { value?: string; names: string[]; onPick: (v: string | undefined) => void }) {
  const [q, setQ] = useState("");
  const typed = q.trim();
  const shown = names.filter((n) => n.toLowerCase().includes(typed.toLowerCase())).slice(0, 40);
  return (
    <>
      <input className="text-input" autoFocus placeholder="Search, or type your own" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && typed && onPick(typed)} />
      <div className="name-picks">
        <button className={!value ? "on" : ""} onClick={() => onPick(undefined)}>
          Whatever I play most
        </button>
        {typed && !names.some((n) => n.toLowerCase() === typed.toLowerCase()) && <button onClick={() => onPick(typed)}>Use "{typed}"</button>}
        {shown.map((n) => (
          <button key={n} className={value === n ? "on" : ""} onClick={() => onPick(n)}>
            {n}
          </button>
        ))}
      </div>
    </>
  );
}

function LyricPicker({ w }: { w: Widget }) {
  const t = useStore((s) => (w.trackIds?.[0] ? s.library.tracks[w.trackIds[0]] : undefined));
  const [lyrics, setLyrics] = useState<Lyrics | null | undefined>(undefined);
  useEffect(() => {
    if (!t) return;
    let alive = true;
    setLyrics(undefined);
    getLyrics(t).then((l) => alive && setLyrics(l)).catch(() => alive && setLyrics(null));
    return () => void (alive = false);
  }, [t?.id]);
  if (!t) return <SongSearch placeholder="Which song?" onPick={(s) => patchWidget(w.id, { trackIds: [s.id], text: "" })} />;
  const lines = (lyrics?.synced?.map((l) => l.text) ?? lyrics?.plain?.split("\n") ?? []).map((l) => l.trim());
  const chosen = (w.text ?? "").split("\n").filter(Boolean);
  const pick = (l: string) => patchWidget(w.id, { text: (chosen.includes(l) ? chosen.filter((x) => x !== l) : [...chosen, l].slice(-4).sort((a, b) => lines.indexOf(a) - lines.indexOf(b))).join("\n") });
  return (
    <>
      <div className="pd-song">
        <Cover url={effectiveMeta(t).coverUrl} seed={t.id} size={36} />
        <div>
          <strong>{effectiveMeta(t).title}</strong>
          <span>{effectiveMeta(t).artists.join(", ")}</span>
        </div>
        <button className="btn plain small" onClick={() => patchWidget(w.id, { trackIds: [], text: "" })}>
          Change song
        </button>
      </div>
      {lyrics === undefined ? (
        <Icon name="spinner" size={20} />
      ) : lines.length ? (
        <>
          <p className="form-hint">Click up to four lines.</p>
          <div className="lyric-picks">
            {lines.filter(Boolean).map((l, i) => (
              <button key={i} className={chosen.includes(l) ? "on" : ""} onClick={() => pick(l)}>
                {l}
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <p className="form-hint">No lyrics found for this one, but you can type them.</p>
          <textarea className="text-input" rows={4} maxLength={300} value={w.text ?? ""} onChange={(e) => patchWidget(w.id, { text: e.target.value })} />
        </>
      )}
    </>
  );
}

// ------------------------------------------------------------------ export

function ExportProfile({ onClose }: { onClose: () => void }) {
  const p = useStore((s) => s.profile);
  const [shape, setShape] = useState<ExportShape>("landscape");
  // Starts on the look the app has right now.
  const [theme, setTheme] = useState<ExportTheme>(get().settings.leatherTexture ? "leather" : "solid");
  const [pics, setPics] = useState<Partial<Record<string, { blob: Blob; url: string }>>>({});
  const [busy, setBusy] = useState(false);
  const made = useRef<string[]>([]);
  useEffect(() => () => made.current.forEach((u) => URL.revokeObjectURL(u)), []);
  useEffect(() => {
    let alive = true;
    (["landscape", "portrait"] as const).forEach((s) => pics[`${s} ${theme}`] || drawProfile(p, s, theme)
          .then(pngOf)
          .then((blob) => {
            if (!alive) return;
            // Shown as a picture, not the canvas: WebKit can blank a canvas that's been taken off the page.
            const url = URL.createObjectURL(blob);
            made.current.push(url);
            setPics((x) => ({ ...x, [`${s} ${theme}`]: { blob, url } }));
          }).catch((e) => alive && toast(`Couldn't draw your profile: ${errText(e)}`, "error")));
    return () => void (alive = false);
  }, [theme]);
  const pic = pics[`${shape} ${theme}`];
  const save = async () => {
    if (!pic) return;
    const stem = `${(p.name.trim() || "Offbeat").replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "_")} profile ${shape}`;
    const target = await pickPngTarget(stem);
    if (!target) return;
    setBusy(true);
    try {
      const path = await savePng(pic.blob, target);
      toast("Profile picture saved");
      revealItemInDir(path).catch(() => {});
      onClose();
    } catch (e) {
      toast(errText(e), "error");
    }
    setBusy(false);
  };
  const gif = [p.avatar, p.banner, p.bg.kind === "image" ? p.bg.image : "", ...p.widgets.map((w) => w.image)].some((x) => x?.toLowerCase().endsWith(".gif"));
  return (
    <Modal
      title="Save as a picture"
      width={680}
      onClose={onClose}
      footer={
        <>
          <button className="btn plain" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!pic || busy} onClick={save}>
            Save picture
          </button>
        </>
      }
    >
      <div className="seg-tabs">
        <button className={shape === "landscape" ? "on" : ""} onClick={() => setShape("landscape")}>
          Desktop (landscape)
        </button>
        <button className={shape === "portrait" ? "on" : ""} onClick={() => setShape("portrait")}>
          Portrait
        </button>
      </div>
      <div className="export-theme">
        <span>Look</span>
        <div className="seg">
          <button className={theme === "solid" ? "on" : ""} onClick={() => setTheme("solid")}>
            Solid
          </button>
          <button className={theme === "leather" ? "on" : ""} onClick={() => setTheme("leather")}>
            Leather Binding
          </button>
        </div>
      </div>
      <div className={`export-preview ${shape}`}>
        {pic ? <img src={pic.url} alt="" draggable={false} /> : <Icon name="spinner" size={24} />}
      </div>
      {gif && <p className="form-hint">The result is one still image, so GIFs show their first frame.</p>}
    </Modal>
  );
}
