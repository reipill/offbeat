import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { setAutoColor } from "../actions";
import { api } from "../api";
import { Icon } from "../icons";
import { hueOf, resolveImage } from "../meta";
import { get, set, useStore, type MenuItem } from "../store";
import { headerShade, hexToRgb, hslHex, isHex, normalizeHex, rgbToHsl } from "../theme";
import type { Crop, Playlist } from "../types";

export function Cover({
  url,
  seed,
  size,
  icon = "note",
  radius = 4,
  className,
  crop,
}: {
  url?: string;
  seed: string;
  size: number;
  icon?: string;
  radius?: number;
  className?: string;
  crop?: Crop;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [url]);
  const style: React.CSSProperties =
    size === 0
      ? { width: "100%", aspectRatio: "1", borderRadius: radius }
      : { width: size, height: size, borderRadius: radius, minWidth: size };
  if (url && !failed && crop && (crop.zoom !== 1 || crop.x !== 50 || crop.y !== 50 || crop.flipX || crop.flipY)) {
    return (
      <div className={`cover cover-cropped ${className ?? ""}`} style={style}>
        <CroppedImage url={url} crop={crop} onError={() => setFailed(true)} />
      </div>
    );
  }
  if (url && !failed) {
    return <img className={`cover ${className ?? ""}`} src={resolveImage(url)} style={style} onError={() => setFailed(true)} alt="" draggable={false} />;
  }
  const hue = hueOf(seed);
  return (
    <div
      className={`cover cover-placeholder ${className ?? ""}`}
      style={{ ...style, background: `linear-gradient(135deg, hsl(${hue} 45% 32%), hsl(${(hue + 40) % 360} 40% 18%))` }}
    >
      <Icon name={icon} size={size === 0 ? 48 : Math.max(16, size * 0.4)} />
    </div>
  );
}

/** An image filling its box (like object-fit: cover), panned and zoomed by a Crop. */
export function CroppedImage({ url, crop, onError, className }: { url: string; crop?: Crop; onError?: () => void; className?: string }) {
  const c = crop ?? { x: 50, y: 50, zoom: 1 };
  // Zoom toward the focus point (as a move plus a zoom around the middle), then mirror the
  // framed result around the middle, so a flip never changes what part of the image is shown.
  const tx = (1 - c.zoom) * (c.x - 50);
  const ty = (1 - c.zoom) * (c.y - 50);
  const flip = `${c.flipX ? "scaleX(-1) " : ""}${c.flipY ? "scaleY(-1) " : ""}`;
  return (
    <img
      className={`cropped-img ${className ?? ""}`}
      src={resolveImage(url)}
      alt=""
      draggable={false}
      onError={onError}
      style={{ objectPosition: `${c.x}% ${c.y}%`, transform: `${flip}translate(${tx}%, ${ty}%) scale(${c.zoom})`, transformOrigin: "50% 50%" }}
    />
  );
}

export function IconButton({
  icon,
  label,
  onClick,
  active,
  size = 20,
  className,
  disabled,
}: {
  icon: string;
  label: string;
  onClick?: (e: React.MouseEvent) => void;
  active?: boolean;
  size?: number;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <button
      className={`icon-btn ${active ? "active" : ""} ${className ?? ""}`}
      onClick={onClick}
      title={label}
      aria-label={label}
      disabled={disabled}
    >
      <Icon name={icon} size={size} />
    </button>
  );
}

export function Modal({
  title,
  onClose,
  children,
  width = 520,
  footer,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  width?: number;
  footer?: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  // Drawn at the top of the page, so it covers the whole app even when opened from inside a
  // scrolling or animated page (which otherwise trapped it inside that page).
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ width }}>
        <div className="modal-head">
          <h2>{title}</h2>
          <IconButton icon="close" label="Close" onClick={onClose} />
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function PromptDialog() {
  const prompt = useStore((s) => s.prompt);
  if (!prompt) return null;
  const cancel = prompt.buttons.find((b) => b.value === "cancel" || b.value === "keep")?.value ?? prompt.buttons[0].value;
  return (
    <Modal
      title={prompt.title}
      onClose={() => prompt.resolve(cancel)}
      width={480}
      footer={prompt.buttons.map((b) => (
        <button key={b.value} className={`btn ${b.variant ?? "plain"}`} onClick={() => prompt.resolve(b.value)}>
          {b.label}
        </button>
      ))}
    >
      <p className="prompt-body">{prompt.body}</p>
      {prompt.details && prompt.details.length > 0 && (
        <ul className="prompt-details">
          {prompt.details.map((d, i) => (
            <li key={i}>{d}</li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

function MenuList({ items, x, y, onDone }: { items: MenuItem[]; x: number; y: number; onDone: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [openSub, setOpenSub] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Its real size: it opens slightly scaled down.
    const r = { width: el.offsetWidth, height: el.offsetHeight };
    // Keep the whole menu inside the window.
    setPos({
      x: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)),
      y: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)),
    });
  }, [x, y]);
  return (
    <div
      className="menu"
      ref={ref}
      style={{ left: pos?.x ?? x, top: pos?.y ?? y, visibility: pos ? "visible" : "hidden" }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {items.map((it, i) =>
        it.separator ? (
          <div key={i} className="menu-sep" />
        ) : (
          <div key={i} className="menu-item-wrap" onMouseEnter={() => setOpenSub(it.submenu ? i : null)}>
            <button
              className={`menu-item ${it.danger ? "danger" : ""}`}
              disabled={it.disabled}
              title={it.hint}
              onClick={() => {
                if (it.submenu) return;
                onDone();
                it.onClick?.();
              }}
            >
              {it.icon && <Icon name={it.icon} size={16} />}
              <span>{it.label}</span>
              {it.submenu && <Icon name="chevronRight" size={14} className="menu-chevron" />}
            </button>
            {it.submenu && openSub === i && (
              <SubMenu items={it.submenu} onDone={onDone} />
            )}
          </div>
        ),
      )}
    </div>
  );
}

function SubMenu({ items, onDone }: { items: MenuItem[]; onDone: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ flip: boolean; dy: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const parent = el?.parentElement;
    if (!el || !parent) return;
    const r = { width: el.offsetWidth, height: el.offsetHeight };
    const p = parent.getBoundingClientRect();
    // Open to the left when there's no room on the right; shift up when it would run off the bottom.
    const flip = p.right + r.width + 4 > window.innerWidth - 8 && p.left - r.width - 4 > 8;
    const dy = Math.min(0, window.innerHeight - 8 - (p.top - 4 + r.height));
    setPlace({ flip, dy: Math.max(dy, 8 - (p.top - 4)) });
  }, [items]);
  return (
    <div
      ref={ref}
      className={`menu submenu ${place?.flip ? "flip" : ""}`}
      style={{ marginTop: place?.dy ?? 0, visibility: place ? "visible" : "hidden" }}
    >
      {items.length === 0 && <div className="menu-empty">No playlists yet</div>}
      {items.map((it, i) =>
        it.separator ? (
          <div key={i} className="menu-sep" />
        ) : (
          <button
            key={i}
            className="menu-item"
            disabled={it.disabled}
            onClick={() => {
              onDone();
              it.onClick?.();
            }}
          >
            {it.icon && <Icon name={it.icon} size={16} />}
            <span>{it.label}</span>
          </button>
        ),
      )}
    </div>
  );
}

/** Things needed now and then, kept in a submenu so the menu itself stays short. */
export function moreItems(items: MenuItem[], label = "More"): MenuItem[] {
  return items.length < 2 ? items : [{ label, icon: "more", submenu: items }];
}

export function ContextMenu() {
  const menu = useStore((s) => s.menu);
  useEffect(() => {
    if (!menu) return;
    const close = () => set({ menu: null });
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", close);
    };
  }, [menu]);
  if (!menu) return null;
  return <MenuList items={menu.items} x={menu.x} y={menu.y} onDone={() => set({ menu: null })} />;
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} onClick={() => set({ toasts: get().toasts.filter((x) => x.id !== t.id) })}>
          {t.kind === "error" && <Icon name="alert" size={16} />}
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button className={`toggle ${checked ? "on" : ""}`} role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}>
      <span className="toggle-knob" />
    </button>
  );
}

// ------------------------------------------------------------------ tooltips

/**
 * Instant custom tooltips for every element with a title (or data-tip). The native title is
 * moved to data-tip on hover so the browser's slow tooltip never shows.
 */
export function Tooltips() {
  const [tip, setTip] = useState<{ text: string; rect: DOMRect } | null>(null);
  const [pos, setPos] = useState<{ x: number; y: number; below: boolean } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const current = useRef<Element | null>(null);

  useEffect(() => {
    const find = (el: EventTarget | null): HTMLElement | null => {
      let n = el as HTMLElement | null;
      while (n && n !== document.body) {
        if (n.getAttribute?.("title")) {
          n.setAttribute("data-tip", n.getAttribute("title")!);
          n.removeAttribute("title");
        }
        if (n.dataset?.tip) return n;
        n = n.parentElement;
      }
      return null;
    };
    const over = (e: MouseEvent) => {
      const el = find(e.target);
      if (el === current.current) return;
      current.current = el;
      if (!el) return setTip(null);
      setTip({ text: el.dataset.tip!, rect: el.getBoundingClientRect() });
    };
    const hide = () => {
      current.current = null;
      setTip(null);
    };
    const leaveWindow = (e: MouseEvent) => !e.relatedTarget && hide();
    document.addEventListener("mouseover", over);
    document.addEventListener("mousedown", hide, true);
    document.addEventListener("wheel", hide, { passive: true });
    document.addEventListener("mouseout", leaveWindow);
    window.addEventListener("blur", hide);
    return () => {
      document.removeEventListener("mouseover", over);
      document.removeEventListener("mousedown", hide, true);
      document.removeEventListener("wheel", hide);
      document.removeEventListener("mouseout", leaveWindow);
      window.removeEventListener("blur", hide);
    };
  }, []);

  // Tooltip text can change while hovered (e.g. Play becomes Pause).
  useEffect(() => {
    if (!tip) return;
    const id = window.setInterval(() => {
      const el = current.current as HTMLElement | null;
      if (!el || !el.isConnected) return setTip(null);
      if (el.getAttribute("title")) {
        el.setAttribute("data-tip", el.getAttribute("title")!);
        el.removeAttribute("title");
      }
      if (el.dataset.tip !== tip.text) setTip({ text: el.dataset.tip ?? "", rect: el.getBoundingClientRect() });
    }, 150);
    return () => window.clearInterval(id);
  }, [tip]);

  useLayoutEffect(() => {
    if (!tip || !ref.current) return setPos(null);
    // Its real size: it opens slightly scaled down.
    const t = { width: ref.current.offsetWidth, height: ref.current.offsetHeight };
    const r = tip.rect;
    const below = r.top - t.height - 8 < 8;
    const y = below ? r.bottom + 6 : r.top - t.height - 6;
    const x = Math.max(8, Math.min(r.left + r.width / 2 - t.width / 2, window.innerWidth - t.width - 8));
    setPos({ x, y: Math.min(y, window.innerHeight - t.height - 8), below });
  }, [tip]);

  if (!tip || !tip.text) return null;
  return (
    <div ref={ref} className={`tooltip ${pos ? "show" : ""}`} style={{ left: pos?.x ?? -9999, top: pos?.y ?? -9999 }}>
      {tip.text}
    </div>
  );
}

// ------------------------------------------------------------------ colors

const colorMemo = new Map<string, Promise<string | null>>();
export function coverColor(url: string | undefined): Promise<string | null> {
  if (!url) return Promise.resolve(null);
  let p = colorMemo.get(url);
  if (!p) {
    p = api.imageColor(url).catch(() => null);
    colorMemo.set(url, p);
  }
  return p;
}

/** Header color for a playlist: the user's pick, else the cover's color, else a stable hue. */
export function usePlaylistColor(p: Playlist | undefined): string {
  const fallback = p ? hslHex(hueOf(p.id), 0.45, 0.32) : "#333333";
  const cover = p?.coverUrl;
  const auto = p?.autoColor && p.autoColor.cover === cover ? p.autoColor.color : undefined;
  useEffect(() => {
    if (!p || p.color || !cover || auto) return;
    let alive = true;
    coverColor(cover).then((c) => alive && c && setAutoColor(p.id, cover, c));
    return () => {
      alive = false;
    };
  }, [p?.id, p?.color, cover, auto]);
  if (!p) return fallback;
  if (p.color) return p.color;
  if (p.source.kind === "liked" && !cover) return "#5038a0";
  return auto ? headerShade(auto) : fallback;
}

/** Header color from any cover image (albums, mixes). */
export function useCoverColor(url: string | undefined, seed: string): string {
  const [c, setC] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setC(null);
    coverColor(url).then((v) => alive && setC(v));
    return () => {
      alive = false;
    };
  }, [url]);
  return c ? headerShade(c) : hslHex(hueOf(seed), 0.45, 0.32);
}

/** A hue/saturation wheel with a lightness slider and a hex field. */
export function ColorWheel({ value, onChange, size = 200 }: { value: string; onChange: (hex: string) => void; size?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [h, s, l] = rgbToHsl(...hexToRgb(isHex(value) ? value : "#ffffff"));
  const [light, setLight] = useState(l);
  const [hex, setHex] = useState(normalizeHex(isHex(value) ? value : "#ffffff"));
  const hs = useRef({ h, s });
  useEffect(() => {
    if (!isHex(value)) return;
    const n = normalizeHex(value);
    setHex(n);
    const [nh, ns, nl] = rgbToHsl(...hexToRgb(n));
    hs.current = { h: nh, s: ns };
    setLight(nl);
  }, [value]);

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = size * dpr;
    c.height = size * dpr;
    const ctx = c.getContext("2d")!;
    const img = ctx.createImageData(c.width, c.height);
    const R = c.width / 2;
    for (let y = 0; y < c.height; y++) {
      for (let x = 0; x < c.width; x++) {
        const dx = x - R;
        const dy = y - R;
        const d = Math.sqrt(dx * dx + dy * dy);
        const i = (y * c.width + x) * 4;
        if (d > R) continue;
        const hue = (Math.atan2(dy, dx) * 180) / Math.PI + 180;
        const [r, g, b] = hexToRgb(hslHex(hue, d / R, Math.max(0.08, Math.min(0.92, light))));
        img.data[i] = r;
        img.data[i + 1] = g;
        img.data[i + 2] = b;
        img.data[i + 3] = d > R - 1 ? Math.round(255 * (R - d)) : 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, [light, size]);

  const pick = useCallback(
    (e: React.PointerEvent) => {
      const r = canvas.current!.getBoundingClientRect();
      const dx = e.clientX - r.left - r.width / 2;
      const dy = e.clientY - r.top - r.height / 2;
      const R = r.width / 2;
      const d = Math.min(R, Math.sqrt(dx * dx + dy * dy));
      const hue = (Math.atan2(dy, dx) * 180) / Math.PI + 180;
      hs.current = { h: hue, s: d / R };
      const out = hslHex(hue, d / R, light);
      setHex(out);
      onChange(out);
    },
    [light, onChange],
  );

  const R = size / 2;
  const ang = ((hs.current.h - 180) * Math.PI) / 180;
  const kx = R + Math.cos(ang) * hs.current.s * R;
  const ky = R + Math.sin(ang) * hs.current.s * R;

  return (
    <div className="color-wheel">
      <div className="color-wheel-disc" style={{ width: size, height: size }}>
        <canvas
          ref={canvas}
          style={{ width: size, height: size }}
          onPointerDown={(e) => {
            (e.target as Element).setPointerCapture(e.pointerId);
            pick(e);
          }}
          onPointerMove={(e) => e.buttons & 1 && pick(e)}
        />
        <span className="color-wheel-knob" style={{ left: kx, top: ky, background: hex }} />
      </div>
      <input
        className="color-wheel-light"
        type="range"
        min={0.05}
        max={0.95}
        step={0.01}
        value={light}
        style={{ background: `linear-gradient(90deg, #000, ${hslHex(hs.current.h, hs.current.s, 0.5)}, #fff)` }}
        onChange={(e) => {
          const v = Number(e.target.value);
          setLight(v);
          const out = hslHex(hs.current.h, hs.current.s, v);
          setHex(out);
          onChange(out);
        }}
        aria-label="Lightness"
      />
      <div className="color-wheel-hex">
        <span className="color-swatch" style={{ background: hex }} />
        <input
          className="text-input"
          value={hex}
          spellCheck={false}
          onChange={(e) => {
            setHex(e.target.value);
            if (isHex(e.target.value)) onChange(normalizeHex(e.target.value));
          }}
        />
      </div>
    </div>
  );
}

/**
 * Pan and zoom an image inside a frame: drag to move, scroll or use the slider to zoom.
 * Nothing is cut from the file (GIFs keep playing); the framing is saved as a Crop.
 */
export function CropEditor({
  url,
  aspect,
  value,
  round,
  onDone,
  onCancel,
}: {
  url: string;
  /** Width / height of the frame (1 for covers, wider for banners). */
  aspect: number;
  value?: Crop;
  round?: boolean;
  onDone: (c: Crop) => void;
  onCancel: () => void;
}) {
  const [crop, setCrop] = useState<Crop>(value ?? { x: 50, y: 50, zoom: 1 });
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; start: Crop } | null>(null);
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const onDown = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, start: crop };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    const el = frame.current;
    if (!d || !el) return;
    // Dragging right shows more of the left side: the focus point moves the other way
    // (the opposite way again when the image is mirrored, so it still follows the hand).
    const k = 100 / d.start.zoom;
    const sx = d.start.flipX ? -1 : 1;
    const sy = d.start.flipY ? -1 : 1;
    setCrop({
      ...d.start,
      x: clamp(d.start.x - sx * ((e.clientX - d.x) / el.clientWidth) * k * 1.6, 0, 100),
      y: clamp(d.start.y - sy * ((e.clientY - d.y) / el.clientHeight) * k * 1.6, 0, 100),
    });
  };
  const zoomBy = (z: number) => setCrop((c) => ({ ...c, zoom: clamp(Math.round(z * 100) / 100, 1, 4) }));
  return (
    <div className="crop-editor" onMouseDown={(e) => e.stopPropagation()}>
      <div className="crop-head">
        <strong>Adjust image</strong>
        <small>Drag to move. Scroll or use the slider to zoom. Mirror or flip it below.</small>
      </div>
      <div
        ref={frame}
        className={`crop-frame ${round ? "round" : ""}`}
        style={{ aspectRatio: String(aspect), width: `min(${aspect <= 1.05 ? 380 : 560}px, 86vw, ${(60 * aspect).toFixed(2)}vh)` }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={() => (drag.current = null)}
        onWheel={(e) => zoomBy(crop.zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08))}
      >
        <CroppedImage url={url} crop={crop} />
        <div className="crop-grid" />
      </div>
      <div className="crop-zoom">
        <Icon name="minus" size={14} />
        <input type="range" className="range" min={1} max={4} step={0.01} value={crop.zoom} onChange={(e) => zoomBy(Number(e.target.value))} />
        <Icon name="plus" size={14} />
      </div>
      <div className="crop-actions">
        <button className={`btn small ${crop.flipX ? "primary" : "outline"}`} onClick={() => setCrop((c) => ({ ...c, flipX: !c.flipX || undefined }))} title="Mirror left to right">
          Mirror
        </button>
        <button className={`btn small ${crop.flipY ? "primary" : "outline"}`} onClick={() => setCrop((c) => ({ ...c, flipY: !c.flipY || undefined }))} title="Flip upside down">
          Flip
        </button>
        <button className="btn plain small" onClick={() => setCrop({ x: 50, y: 50, zoom: 1 })}>
          Reset
        </button>
        <span className="spacer" />
        <button className="btn plain small" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn primary small" onClick={() => onDone(crop)}>
          Done
        </button>
      </div>
    </div>
  );
}
