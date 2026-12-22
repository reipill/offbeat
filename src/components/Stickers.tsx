// Stickers on the player. The tray (opened on the record player) lists built-in and imported
// stickers; drag one onto the record, the page behind it, the player bar or the mini player.
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState } from "react";
import { api, errText } from "../api";
import { Icon } from "../icons";
import { resolveImage, uid } from "../meta";
import { builtInSticker, STICKER_IDS, stickerName } from "../stickerArt";
import { spin } from "../spin";
import { ask, get, mutateLibrary, openMenu, set, toast, updateSettings, updateSettingsSoon, useStore } from "../store";
import type { StickerPlacement, StickerSurface } from "../types";
import { peelAway } from "../stickerBend";
import { MiniFace } from "./MiniFace";
import { StickerCanvas } from "./StickerCanvas";
import { miniState } from "../mini";

// ------------------------------------------------------------------ pictures

// Stickers are shown as small bitmaps. Drawing them straight from an SVG, or from a photo that's
// thousands of pixels wide, is redone on every repaint and made dragging and the turning record lag.
const baked = new Map<string, string>();
const baking = new Set<string>();
/** Moving pictures, which have to be shown as they are. */
const stays = new Set<string>();
const PIX = 400;

async function bake(art: string) {
  if (baking.has(art)) return;
  baking.add(art);
  try {
    const own = builtInSticker(art);
    let src = own;
    if (!src) {
      if (/\.gif$/i.test(art)) return void stays.add(art);
      const bytes = await invoke<ArrayBuffer>("image_bytes_of", { src: art });
      if (new TextDecoder("latin1").decode(bytes.slice(0, 120)).includes("ANIM")) return void (stays.add(art), notify());
      src = URL.createObjectURL(new Blob([bytes]));
    }
    const img = new Image();
    img.src = src;
    await img.decode();
    const k = Math.min(own ? 9 : 1, PIX / Math.max(img.width || 100, img.height || 100));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round((img.width || 100) * k));
    c.height = Math.max(1, Math.round((img.height || 100) * k));
    const g = c.getContext("2d")!;
    g.imageSmoothingQuality = "high";
    g.drawImage(img, 0, 0, c.width, c.height);
    if (!own) URL.revokeObjectURL(src);
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/png"));
    if (!blob) return;
    baked.set(art, URL.createObjectURL(blob));
    window.clearTimeout(bakedTimer);
    bakedTimer = window.setTimeout(notify, 30);
  } catch {
    /* shown from its file instead */
  }
}
let bakedTimer: number | undefined;

/** Moving pictures keep moving: they aren't painted on a canvas. */
export const stickerMoves = (art: string) => stays.has(art) || /\.gif$/i.test(art);

export const stickerSrc = (art: string) => {
  const b = baked.get(art);
  if (b) return b;
  void bake(art);
  return builtInSticker(art) ?? resolveImage(art);
};

// ------------------------------------------------------------------ the library

export async function importStickers(): Promise<string[]> {
  const picked = await open({ multiple: true, title: "Import stickers", filters: [{ name: "Pictures", extensions: ["png", "webp", "gif", "jpg", "jpeg"] }] });
  const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
  const added: string[] = [];
  for (const p of paths) {
    try {
      added.push(`local:${await api.saveCover(p)}`);
    } catch (e) {
      toast(errText(e), "error");
    }
  }
  if (added.length) updateSettings({ stickerImports: [...get().settings.stickerImports, ...added] });
  return added;
}

export async function removeImported(art: string) {
  const s = get();
  const used = s.settings.stickers.filter((x) => x.art === art).length + (s.library.mixtapes ?? []).reduce((a, m) => a + m.stickers.filter((x) => x.art === art).length, 0);
  if (used) {
    const ok = await ask({ title: "Delete this sticker?", body: `It's stuck in ${used} place${used === 1 ? "" : "s"}. Deleting it peels it off everywhere.`, buttons: [{ label: "Cancel", value: "cancel", variant: "plain" }, { label: "Delete", value: "ok", variant: "danger" }] });
    if (ok !== "ok") return;
    if (get().library.mixtapes?.length) mutateLibrary((l) => ({ ...l, mixtapes: l.mixtapes?.map((m) => ({ ...m, stickers: m.stickers.filter((x) => x.art !== art) })) }));
  }
  const cur = get().settings;
  updateSettings({ stickerImports: cur.stickerImports.filter((x) => x !== art), stickers: cur.stickers.filter((x) => x.art !== art) });
  deletePicture(art);
  const b = baked.get(art);
  if (b) URL.revokeObjectURL(b);
  baked.delete(art);
}

/** Deletes a picture the app copied into its covers folder. */
export function deletePicture(url: string | undefined) {
  const dir = get().paths?.dataDir;
  if (!url?.startsWith("local:") || !dir) return;
  api.deleteTrackFile(url.slice(6), `${dir}/covers`).catch(() => {});
}

/** Right-click on an imported sticker in the library. */
export const importedMenu = (e: React.MouseEvent, art: string) => (e.preventDefault(), openMenu(e, [{ label: "Delete this sticker", icon: "trash", danger: true, onClick: () => removeImported(art) }]));

// ------------------------------------------------------------------ shared state

/** What's in the hand, what's picked, and what just landed. Changes only on pick up and drop. */
const hand: { held: string | null; selected: string | null; landed: string | null; subs: Set<() => void> } = { held: null, selected: null, landed: null, subs: new Set() };
function notify() {
  hand.subs.forEach((f) => f());
}
export function useStickers() {
  const [, bump] = useState(0);
  useEffect(() => {
    const f = () => bump((n) => n + 1);
    hand.subs.add(f);
    return () => void hand.subs.delete(f);
  }, []);
  return hand;
}
const select = (id: string | null) => ((hand.selected = id), notify());

// ------------------------------------------------------------------ dragging

/**
 * Carries a sticker with the pointer. The picture is one element moved directly, so nothing else
 * is redrawn on the way. `grab` is where it's held, from its middle.
 */
export function carry(e: React.PointerEvent, look: { art: string; size: number; rot: number; from?: number; grab?: { x: number; y: number } }, onEnd: (x: number, y: number, moved: boolean) => void, onStart?: () => void) {
  const grab = look.grab ?? { x: 0, y: 0 };
  const down = { x: e.clientX, y: e.clientY };
  let el: HTMLDivElement | null = null;
  const put = (x: number, y: number) => el && (el.style.transform = `translate3d(${x - grab.x}px, ${y - grab.y}px, 0)`);
  const move = (ev: PointerEvent) => {
    if (!el) {
      if (Math.hypot(ev.clientX - down.x, ev.clientY - down.y) < 4) return;
      el = document.createElement("div");
      el.className = "sticker-ghost";
      const img = document.createElement("img");
      img.src = stickerSrc(look.art) ?? "";
      img.style.width = `${look.size}px`;
      img.style.setProperty("--rot", `${look.rot}deg`);
      img.style.setProperty("--from", String((look.from ?? look.size) / look.size));
      el.append(img);
      document.body.append(el);
      document.documentElement.classList.add("sticker-dragging");
      onStart?.();
    }
    ev.preventDefault();
    put(ev.clientX, ev.clientY);
  };
  const end = (ev: PointerEvent, cancelled = false) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
    document.documentElement.classList.remove("sticker-dragging");
    const moved = !!el;
    const gone = el;
    // Over the box it came from it shrinks away; anywhere else it has just been put down.
    if (gone && !cancelled && document.elementsFromPoint(ev.clientX, ev.clientY).some((n) => n.classList.contains("sticker-grid") || n.classList.contains("tape-sticker-grid"))) {
      gone.firstElementChild!.classList.add("away");
      window.setTimeout(() => gone.remove(), 160);
    } else gone?.remove();
    if (cancelled) onEnd(NaN, NaN, moved);
    else onEnd(ev.clientX - grab.x, ev.clientY - grab.y, moved);
  };
  const up = (ev: PointerEvent) => end(ev);
  const cancel = (ev: PointerEvent) => end(ev, true);
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", cancel);
}

interface ItemProps {
  x: StickerPlacement;
  /** CSS width for a size. */
  unit?: (size: number) => string;
  min?: number;
  max?: number;
  live: boolean;
  selected?: boolean;
  landed?: boolean;
  /** Its picture is on a canvas underneath. */
  painted?: boolean;
  /** How far the surface itself is turned right now, in degrees. */
  turn?: () => number;
  onGrab?: (e: React.PointerEvent, el: HTMLElement) => void;
  /** While a handle is dragged (nothing is saved yet). */
  onDraft?: (p: Partial<StickerPlacement>) => void;
  onPatch?: (p: Partial<StickerPlacement>, soon?: boolean) => void;
  onPeel?: () => void;
}

/** Peels a placed sticker off where it is on screen. Call it before taking it away. */
export function peelFx(id: string, delay = 0) {
  const el = document.querySelector<HTMLElement>(`[data-sticker="${CSS.escape(id)}"]`);
  const img = el?.querySelector("img");
  if (!el || !img?.naturalWidth) return;
  const r = el.getBoundingClientRect();
  const turned = el.closest('[data-sticker-surface="disc"]') ? spin.angle % 360 : 0;
  peelAway(img, r.left + r.width / 2, r.top + r.height / 2, el.offsetWidth, (parseFloat(el.style.getPropertyValue("--rot")) || 0) + turned, delay);
}

const px = (n: number) => `${n}px`;

/** One sticker. When it's picked, a corner handle sizes and turns it, and an X peels it off. */
export function StickerItem({ x, unit = px, min = 22, max = 260, live, selected, landed, painted, turn = () => 0, onGrab, onDraft, onPatch, onPeel }: ItemProps) {
  const ref = useRef<HTMLDivElement>(null);
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  const handle = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const el = ref.current!;
    const polar = (ev: { clientX: number; clientY: number }) => {
      const r = el.getBoundingClientRect(); // its middle stays the middle however it's turned
      const dx = ev.clientX - (r.left + r.width / 2);
      const dy = ev.clientY - (r.top + r.height / 2);
      return { d: Math.max(6, Math.hypot(dx, dy)), a: (Math.atan2(dy, dx) * 180) / Math.PI - turn() };
    };
    const from = polar(e);
    let now: Partial<StickerPlacement> | null = null;
    const move = (ev: PointerEvent) => {
      const p = polar(ev);
      let rot = x.rot + p.a - from.a;
      const near = Math.round(rot / 90) * 90;
      if (Math.abs(rot - near) < 3.5) rot = near; // clicks into place when it's straight
      now = { size: Math.round(clamp((x.size * p.d) / from.d)), rot: Math.round(rot * 10) / 10 };
      el.style.width = unit(now.size!);
      el.style.setProperty("--rot", `${now.rot}deg`);
      onDraft?.(now);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (now) onPatch?.(now);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  return (
    <div
      ref={ref}
      data-sticker={x.id}
      className={`sticker ${live ? "live" : ""} ${selected ? "selected" : ""} ${landed ? "landed" : ""} ${painted ? "painted" : ""}`}
      style={{ left: `${x.x * 100}%`, top: `${x.y * 100}%`, width: unit(x.size), ["--rot" as any]: `${x.rot}deg` }}
      onPointerDown={live && onGrab ? (e) => e.button === 0 && (e.preventDefault(), e.stopPropagation(), onGrab(e, ref.current!)) : undefined}
      onWheel={live && onPatch ? (e) => (e.stopPropagation(), onPatch(e.shiftKey ? { rot: x.rot + Math.sign(e.deltaY || e.deltaX) * 5 } : { size: Math.round(clamp(x.size * (e.deltaY > 0 ? 0.94 : 1.064))) }, true)) : undefined}
    >
      <img src={stickerSrc(x.art)} alt="" draggable={false} />
      {live && selected && (
        <>
          <button className="sticker-peel" title="Peel off" aria-label="Peel off" onPointerDown={(e) => e.stopPropagation()} onClick={() => (peelFx(x.id), onPeel?.())}>
            <Icon name="close" size={12} />
          </button>
          <span className="sticker-turn" title="Drag to resize and turn" onPointerDown={handle} />
        </>
      )}
    </div>
  );
}

/** Where a sticker is held, from its middle, so it doesn't jump when it's picked up. */
export function grabPoint(e: React.PointerEvent, el: HTMLElement) {
  const r = el.getBoundingClientRect();
  return { x: e.clientX - (r.left + r.width / 2), y: e.clientY - (r.top + r.height / 2) };
}

/** The stickers on one surface. */
export function StickerLayer({ surface, round }: { surface: StickerSurface; round?: boolean }) {
  const all = useStore((s) => s.settings.stickers);
  const editing = useStore((s) => s.stickerMode);
  const h = useStickers();
  const draft = useRef<((id: string, p: Partial<StickerPlacement>) => void) | null>(null);
  const mine = all.filter((x) => x.surface === surface && x.id !== h.held);
  // These have edges to bend around, so they're painted on a canvas; the items over it are only
  // there to be grabbed. Moving pictures can't be painted and stay as they are.
  const bends = surface === "disc" || surface === "mini";
  const moves = (x: StickerPlacement) => stickerMoves(x.art);
  if (!mine.length && !editing) return null;
  return (
    <div className={`sticker-layer ${editing ? "editing" : ""} ${round ? "round" : ""}`} data-sticker-surface={surface}>
      {bends && <StickerCanvas stickers={mine.filter((x) => !moves(x)).map((x) => ({ ...x, src: stickerSrc(x.art) ?? "" }))} round={round} landed={h.landed} draft={draft} />}
      {(editing || !bends ? mine : mine.filter(moves)).map((x) => (
        <StickerItem
          key={x.id}
          x={x}
          painted={bends && !moves(x)}
          onDraft={(p) => draft.current?.(x.id, p)}
          live={editing}
          max={limitOf(surface)}
          selected={h.selected === x.id}
          landed={h.landed === x.id}
          turn={() => turnOf(surface)}
          onGrab={(e, el) => pickUp(e, x, el)}
          onPatch={(p, soon) => patchSticker(x.id, p, soon)}
          onPeel={() => peel(x.id, false)}
        />
      ))}
    </div>
  );
}

const limitOf = (s: StickerSurface) => (s === "bar" ? 90 : s === "mini" ? 110 : 260);
function patchSticker(id: string, p: Partial<StickerPlacement>, soon = false) {
  const stickers = get().settings.stickers.map((x) => (x.id === id ? { ...x, ...p } : x));
  (soon ? updateSettingsSoon : updateSettings)({ stickers });
}
function peel(id: string, fx = true) {
  if (fx) peelFx(id);
  hand.selected = null;
  updateSettings({ stickers: get().settings.stickers.filter((x) => x.id !== id) });
  notify();
}

const turnOf = (surface: StickerSurface) => (surface === "disc" ? spin.angle % 360 : 0);

/** Picks up a placed sticker, or a new one from the library. */
function pickUp(e: React.PointerEvent, x: StickerPlacement | { art: string }, el?: HTMLElement) {
  if (e.button !== 0) return;
  e.preventDefault();
  const placed = "id" in x ? x : null;
  const h = { id: placed?.id ?? uid(), art: x.art, size: placed?.size ?? 92, rot: placed ? placed.rot + turnOf(placed.surface) : 0 };
  if (placed) select(placed.id);
  carry(
    e,
    { ...h, from: placed ? undefined : 48, grab: placed && el ? grabPoint(e, el) : undefined },
    (cx, cy, moved) => {
      hand.held = null;
      if (moved && !Number.isNaN(cx)) drop(h, cx, cy, !!placed);
      else if (!moved && !placed) {
        // Just clicked in the library: it goes on the record, somewhere around the label.
        const a = Math.random() * Math.PI * 2;
        stick({ id: h.id, art: h.art, size: h.size, surface: "disc", x: 0.5 + Math.cos(a) * 0.33, y: 0.5 + Math.sin(a) * 0.33, rot: Math.round(Math.random() * 30 - 15) });
      }
      notify();
    },
    () => ((hand.held = h.id), notify()),
  );
}

function stick(p: StickerPlacement) {
  hand.selected = p.id;
  hand.landed = p.id;
  updateSettings({ stickers: [...get().settings.stickers.filter((x) => x.id !== p.id), { ...p, size: Math.min(limitOf(p.surface), p.size) }] });
}

function drop(h: { id: string; art: string; size: number; rot: number }, cx: number, cy: number, existed: boolean) {
  // Over the tray (but not its mini player): back in the box.
  const mini = document.querySelector('[data-sticker-surface="mini"]')?.getBoundingClientRect();
  const inside = (r: DOMRect | undefined) => !!r && cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom;
  const tray = document.querySelector(".sticker-tray")?.getBoundingClientRect();
  if (!inside(mini) && inside(tray)) {
    if (existed) peel(h.id, false);
    return;
  }
  for (const surface of ["mini", "bar", "disc", "page"] as StickerSurface[]) {
    const el = document.querySelector<HTMLElement>(`[data-sticker-surface="${surface}"]`);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if (surface !== "disc") {
      if (!inside(r)) continue;
      return stick({ id: h.id, art: h.art, size: h.size, surface, x: (cx - r.left) / r.width, y: (cy - r.top) / r.height, rot: h.rot });
    }
    // The record turns under the pointer: undo its turn to find the spot on it.
    const S = el.offsetWidth;
    const dx = cx - (r.left + r.width / 2);
    const dy = cy - (r.top + r.height / 2);
    if (Math.hypot(dx, dy) > S / 2) continue;
    const a = (-turnOf("disc") * Math.PI) / 180;
    return stick({ id: h.id, art: h.art, size: h.size, surface, x: 0.5 + (dx * Math.cos(a) - dy * Math.sin(a)) / S, y: 0.5 + (dx * Math.sin(a) + dy * Math.cos(a)) / S, rot: h.rot - turnOf("disc") });
  }
}

export function StickerTray() {
  const on = useStore((s) => s.stickerMode);
  const imports = useStore((s) => s.settings.stickerImports);
  const stickers = useStore((s) => s.settings.stickers);
  // Redrawn as the song changes, so the preview matches the mini player.
  useStore((s) => s.player.index);
  useStore((s) => s.player.playing);
  const h = useStickers();
  useEffect(() => {
    if (!on) return;
    const key = (e: KeyboardEvent) => {
      if ((e.key !== "Delete" && e.key !== "Backspace") || !hand.selected || (e.target as Element)?.closest?.("input, textarea")) return;
      e.preventDefault();
      peel(hand.selected);
    };
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      hand.selected = hand.landed = null;
    };
  }, [on]);
  if (!on) return null;
  const sel = stickers.find((x) => x.id === h.selected);
  return (
    <>
      <div className="sticker-tray" onWheel={(e) => e.stopPropagation()}>
        <div className="sticker-tray-main">
          <div className="sticker-tray-head">
            <strong>Stickers</strong>
            <span>Drag one onto the record, the page, the player bar or the mini player. Drag it back here to put it away.</span>
          </div>
          <div className="sticker-grid">
            <button className="sticker-import" onClick={() => importStickers()} title="Import your own (PNG, WEBP, GIF or JPG)">
              <Icon name="plus" size={20} />
              <span>Import</span>
            </button>
            {[...imports].reverse().map((art) => (
              <div key={art} className="sticker-pick own" onPointerDown={(e) => pickUp(e, { art })} onContextMenu={(e) => importedMenu(e, art)} title="Your sticker">
                <img src={stickerSrc(art)} alt="" draggable={false} />
                <button className="sticker-del" title="Delete from your stickers" aria-label="Delete from your stickers" onPointerDown={(e) => e.stopPropagation()} onClick={() => removeImported(art)}>
                  <Icon name="trash" size={12} />
                </button>
              </div>
            ))}
            {STICKER_IDS.map((art) => (
              <div key={art} className="sticker-pick" onPointerDown={(e) => pickUp(e, { art })} title={stickerName(art)}>
                <img src={stickerSrc(art)} alt={stickerName(art)} draggable={false} />
              </div>
            ))}
          </div>
        </div>
        <div className="sticker-tray-side">
          <div className="mini-preview">
            <MiniFace state={miniState()} preview>
              <StickerLayer surface="mini" />
            </MiniFace>
          </div>
          <div className="sticker-tools">
            {sel ? (
              <>
                <label>
                  Size
                  <input type="range" min={22} max={limitOf(sel.surface)} value={sel.size} onChange={(e) => patchSticker(sel.id, { size: Number(e.target.value) }, true)} />
                </label>
                <label>
                  Turn
                  <input type="range" min={-180} max={180} value={((((sel.rot + 180) % 360) + 360) % 360) - 180} onChange={(e) => patchSticker(sel.id, { rot: Number(e.target.value) }, true)} />
                </label>
                <button className="btn outline small" onClick={() => peel(sel.id)}>
                  Peel off
                </button>
              </>
            ) : (
              <small>Click a placed sticker, then drag its corner to resize and turn it.</small>
            )}
            <span className="spacer" />
            {stickers.length > 0 && !sel && (
              <button className="btn plain small" onClick={() => {
                  stickers.forEach((x, i) => peelFx(x.id, Math.min(600, i * 70)));
                  updateSettings({ stickers: [] });
                }}>
                Peel off all
              </button>
            )}
            <button className="btn primary small" onClick={() => set({ stickerMode: false })}>
              Done
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
