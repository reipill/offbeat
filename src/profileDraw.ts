// Draws the profile as a picture: landscape (1920 x 1080) or portrait (1080 x 1920).
// GIFs are drawn as a still, since the result is one image.
import { invoke } from "@tauri-apps/api/core";
import { hueOf } from "./meta";
import { layoutWidgets, widgetContent, type WidgetContent } from "./profile";
import leatherUrl from "./assets/leather-overlay.webp";
import type { Crop } from "./types";
import type { Profile } from "./profileTypes";

export type ExportShape = "landscape" | "portrait";
/** Solid: flat panels. Leather: the leather-bound look from Settings > Appearance > Leather binding. */
export type ExportTheme = "solid" | "leather";
const THREAD = "rgba(243,230,207,.34)";
const CREAM = "#f6ead2";
const FONT = `"Figtree", "Inter", -apple-system, "Segoe UI", Roboto, sans-serif`;

const pics = new Map<string, Promise<HTMLImageElement | null>>();
function picture(src: string | undefined): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null);
  let p = pics.get(src);
  if (!p) {
    p = (async () => {
      const bytes = await invoke<ArrayBuffer>("image_bytes_of", { src });
      const img = new Image();
      img.src = URL.createObjectURL(new Blob([bytes]));
      await img.decode();
      return img;
    })().catch(() => (pics.delete(src), null));
    pics.set(src, p);
  }
  return p;
}

type C = CanvasRenderingContext2D;
const box = (c: C, x: number, y: number, w: number, h: number, r: number) => (c.beginPath(), c.roundRect(x, y, w, h, r));
function coverFit(c: C, img: HTMLImageElement | HTMLCanvasElement, x: number, y: number, w: number, h: number, fy = 0.5) {
  const k = Math.max(w / img.width, h / img.height);
  const sw = w / k;
  const sh = h / k;
  c.drawImage(img, (img.width - sw) / 2, (img.height - sh) * fy, sw, sh, x, y, w, h);
}
/** The same framing as CroppedImage on the page. */
function cropFit(c: C, img: HTMLImageElement | HTMLCanvasElement, x: number, y: number, w: number, h: number, crop: Crop | undefined, fy = 0.5) {
  if (!crop) return coverFit(c, img, x, y, w, h, fy);
  const k = Math.max(w / img.width, h / img.height);
  const [iw, ih] = [img.width * k, img.height * k];
  c.save();
  c.beginPath();
  c.rect(x, y, w, h);
  c.clip();
  c.translate(x + w / 2, y + h / 2);
  c.scale(crop.flipX ? -1 : 1, crop.flipY ? -1 : 1);
  c.translate(((1 - crop.zoom) * (crop.x - 50) * w) / 100, ((1 - crop.zoom) * (crop.y - 50) * h) / 100);
  c.scale(crop.zoom, crop.zoom);
  c.drawImage(img, -w / 2 + ((w - iw) * crop.x) / 100, -h / 2 + ((h - ih) * crop.y) / 100, iw, ih);
  c.restore();
}
function fit(c: C, t: string, w: number) {
  if (c.measureText(t).width <= w) return t;
  while (t.length > 1 && c.measureText(`${t}…`).width > w) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
}
function wrap(c: C, text: string, w: number, max: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/(?<=\s)/)) {
      if (line && c.measureText(line + word).width > w) (out.push(line.trimEnd()), (line = ""));
      line += word;
    }
    out.push(line.trimEnd());
  }
  const kept = out.slice(0, max).map((l) => fit(c, l, w));
  if (out.length > max) kept[max - 1] = fit(c, `${kept[max - 1]}…`, w);
  return kept;
}
/** Blur by shrinking and growing (canvas filters aren't available everywhere). */
function blurred(src: HTMLCanvasElement, amount: number): HTMLCanvasElement {
  let cur = src;
  const small = Math.max(12, Math.round(src.width / (1 + amount * 1.6)));
  const step = (w: number) => {
    const n = document.createElement("canvas");
    n.width = Math.max(1, Math.round(w));
    n.height = Math.max(1, Math.round((w * src.height) / src.width));
    const c = n.getContext("2d")!;
    c.imageSmoothingQuality = "high";
    c.drawImage(cur, 0, 0, n.width, n.height);
    cur = n;
  };
  while (cur.width / 2 > small) step(cur.width / 2);
  step(small);
  while (cur.width * 2 < src.width) step(cur.width * 2);
  step(src.width);
  return cur;
}

export function gradientLine(angle: number, w: number, h: number): [number, number, number, number] {
  const a = ((angle - 90) * Math.PI) / 180;
  const l = Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a));
  return [w / 2 - (Math.cos(a) * l) / 2, h / 2 - (Math.sin(a) * l) / 2, w / 2 + (Math.cos(a) * l) / 2, h / 2 + (Math.sin(a) * l) / 2];
}

const U = 300; // one grid column
const RH = 176; // one grid row
const GAP = 18;

let hide: Promise<HTMLImageElement | null> | null = null;
/** The leather texture (part of the app, so it can be drawn directly). */
function leatherImage(): Promise<HTMLImageElement | null> {
  return (hide ??= (async () => {
    const img = new Image();
    img.src = leatherUrl;
    await img.decode();
    return img;
  })().catch(() => ((hide = null), null)));
}

export async function drawProfile(p: Profile, shape: ExportShape, theme: ExportTheme): Promise<HTMLCanvasElement> {
  const hideImg = theme === "leather" ? await leatherImage() : null;
  const [W, H] = shape === "landscape" ? [1920, 1080] : [1080, 1920];
  const items = layoutWidgets(p.widgets, 4).map((x) => ({ ...x, c: widgetContent(x.w) })).filter((x) => x.c.kind !== "empty");
  // Close the holes left by widgets with nothing to show.
  const pack = (cols: number) => layoutWidgets(items.map((x) => x.w), cols).map((x, i) => ({ ...x, c: items[i].c }));
  let packed = pack(4);
  const need = [p.avatar, p.banner, p.bg.kind === "image" ? p.bg.image : undefined, ...packed.flatMap((x) => [x.c.image, ...(x.c.rows ?? []).map((r) => r.cover)])];
  const got = new Map<string, HTMLImageElement | null>();
  await Promise.all([...new Set(need.filter((x): x is string => !!x))].map(async (s) => got.set(s, await picture(s))));
  const pic = (s?: string) => (s ? got.get(s) ?? null : null);

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext("2d")!;
  c.textBaseline = "alphabetic";

  // Background.
  const bg = document.createElement("canvas");
  bg.width = W;
  bg.height = H;
  const b = bg.getContext("2d")!;
  b.fillStyle = p.bg.color;
  b.fillRect(0, 0, W, H);
  const back = p.bg.kind === "image" ? pic(p.bg.image) : null;
  if (p.bg.kind === "gradient") {
    const g = b.createLinearGradient(...gradientLine(p.bg.angle, W, H));
    g.addColorStop(0, p.bg.color);
    g.addColorStop(1, p.bg.color2);
    b.fillStyle = g;
    b.fillRect(0, 0, W, H);
  } else if (back) coverFit(b, back, 0, 0, W, H);
  c.drawImage(back && p.blur > 0 ? blurred(bg, p.blur) : bg, 0, 0, W, H);
  c.fillStyle = `rgba(0,0,0,${p.dim / 100})`;
  c.fillRect(0, 0, W, H);
  /** Lays the texture over the current clip. */
  const grain = (x: number, y: number, w: number, h: number, a: number) => {
    if (!hideImg) return;
    c.save();
    c.globalAlpha = a;
    for (let i = x; i < x + w; i += 460) for (let j = y; j < y + h; j += 460) c.drawImage(hideImg, i, j, 460, 460);
    c.restore();
  };
  if (hideImg) {
    grain(0, 0, W, H, 0.28);
    const v = c.createRadialGradient(W / 2, H * 0.45, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.72);
    v.addColorStop(0, "rgba(0,0,0,0)");
    v.addColorStop(1, "rgba(0,0,0,.5)");
    c.fillStyle = v;
    c.fillRect(0, 0, W, H);
    seam(c, 16, 16, W - 32, H - 32, 22);
  }

  // The person.
  const pad = 56;
  const wide = shape === "landscape";
  const bannerH = wide ? 250 : 270;
  // The card is as tall as what's in it.
  c.font = `500 26px ${FONT}`;
  const bio = p.bio.trim() ? wrap(c, p.bio.trim(), wide ? 460 : W - pad * 2 - 80, wide ? 12 : 3) : [];
  const headH = wide ? Math.min(H - pad * 2, bannerH + 92 + 88 + (bio.length ? 58 + bio.length * 37 : 40) + 20) : bannerH + 92 + (bio.length ? 50 + bio.length * 37 + 12 : 34);
  const head = wide ? { x: pad, y: Math.round((H - headH) / 2), w: 520, h: headH } : { x: pad, y: pad, w: W - pad * 2, h: headH };
  const panel = (x: number, y: number, w: number, h: number, r: number) => {
    const a = 0.28 + (1 - p.glass / 100) * 0.55;
    if (!hideImg) {
      c.fillStyle = `rgba(18,18,18,${a})`;
      box(c, x, y, w, h, r);
      return c.fill();
    }
    // A patch of darker leather, sewn on.
    c.save();
    c.shadowColor = "rgba(0,0,0,.55)";
    c.shadowBlur = 16;
    c.shadowOffsetY = 5;
    c.fillStyle = `rgba(34,17,11,${Math.min(0.96, a + 0.16)})`;
    box(c, x, y, w, h, r);
    c.fill();
    c.restore();
    c.save();
    box(c, x, y, w, h, r);
    c.clip();
    grain(x, y, w, h, 0.2);
    c.restore();
    c.lineWidth = 2;
    c.strokeStyle = "rgba(255,226,180,.13)";
    box(c, x + 1, y + 1, w - 2, h - 2, r);
    c.stroke();
  };
  panel(head.x, head.y, head.w, head.h, 30);
  c.save();
  box(c, head.x, head.y, head.w, bannerH, [30, 30, 0, 0] as unknown as number);
  c.clip();
  const ban = pic(p.banner);
  if (ban) cropFit(c, ban, head.x, head.y, head.w, bannerH, p.bannerCrop, p.bannerY / 100);
  else {
    const g = c.createLinearGradient(head.x, head.y, head.x + head.w, head.y + bannerH);
    g.addColorStop(0, p.accent);
    g.addColorStop(1, "rgba(0,0,0,.35)");
    c.fillStyle = g;
    c.fillRect(head.x, head.y, head.w, bannerH);
  }
  c.restore();
  if (hideImg) seam(c, head.x + 10, head.y + 10, head.w - 20, head.h - 20, 22);
  const R = 92;
  const ax = wide ? head.x + head.w / 2 : head.x + 40 + R;
  const ay = head.y + bannerH;
  c.fillStyle = p.accent;
  c.beginPath();
  c.arc(ax, ay, R + 9, 0, Math.PI * 2);
  c.fill();
  const av = pic(p.avatar);
  if (av) {
    // Cut round on its own canvas: some web views get a circular clip wrong here.
    const round = document.createElement("canvas");
    round.width = round.height = R * 4;
    const r = round.getContext("2d")!;
    r.arc(R * 2, R * 2, R * 2, 0, Math.PI * 2);
    r.fill();
    r.globalCompositeOperation = "source-in";
    cropFit(r, av, 0, 0, R * 4, R * 4, p.avatarCrop);
    c.drawImage(round, ax - R, ay - R, R * 2, R * 2);
  }
  else {
    c.fillStyle = "#2a2220";
    c.beginPath();
    c.arc(ax, ay, R, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = "#fff";
    c.font = `800 92px ${FONT}`;
    c.textAlign = "center";
    c.fillText((p.name.trim()[0] ?? "?").toUpperCase(), ax, ay + 32);
  }
  c.fillStyle = hideImg ? CREAM : "#fff";
  c.textAlign = wide ? "center" : "left";
  const tx = wide ? ax : ax + R + 34;
  const tw = wide ? head.w - 60 : head.x + head.w - tx - 30;
  const name = p.name.trim() || "Offbeat listener";
  let size = 62;
  do c.font = `900 ${size}px ${FONT}`;
  while (c.measureText(name).width > tw && (size -= 3) > 34);
  const ny = wide ? ay + R + 88 : ay + 78;
  c.fillText(fit(c, name, tw), tx, ny);
  c.font = `500 26px ${FONT}`;
  c.fillStyle = "rgba(255,255,255,.78)";
  const bioX = wide ? ax : head.x + 40;
  bio.forEach((l, i) => c.fillText(l, bioX, (wide ? ny + 58 : ay + R + 72) + i * 37));

  // Widgets, all at once scaled to fill the room there is.
  const area = wide ? { x: head.x + head.w + 32, y: pad, w: W - head.w - pad * 2 - 32, h: H - pad * 2 } : { x: pad, y: head.y + head.h + 32, w: W - pad * 2, h: H - head.h - pad * 2 - 32 - 40 };
  let nw = 0;
  let nh = 0;
  let k = 0;
  // Whichever number of columns lets everything be drawn largest.
  for (const cols of [4, 3, 2]) {
    const at = pack(cols);
    const rows = Math.max(1, ...at.map((x) => x.y + x.ch));
    const w = cols * U + (cols - 1) * GAP;
    const h = rows * RH + (rows - 1) * GAP;
    const size = Math.min(1.5, area.w / w, area.h / h);
    if (size > k * 1.04) [packed, nw, nh, k] = [at, w, h, size];
  }
  // Rows can stretch a little so short pages don't leave half the picture empty.
  const stretch = Math.min(1.35, area.h / (nh * k));
  c.save();
  c.translate(area.x + (area.w - nw * k) / 2, area.y + (wide ? Math.max(0, (area.h - nh * k * stretch) / 2) : 0));
  c.scale(k, k);
  for (const it of packed) {
    const w = it.cw * U + (it.cw - 1) * GAP;
    const h = (it.ch * RH + (it.ch - 1) * GAP) * stretch;
    c.save();
    c.translate(it.x * (U + GAP), it.y * (RH + GAP) * stretch);
    panel(0, 0, w, h, 22);
    box(c, 0, 0, w, h, 22);
    c.clip();
    drawWidget(c, it.c, w, h, p, pic, hideImg ? CREAM : "#fff");
    if (hideImg) seam(c, 8, 8, w - 16, h - 16, 16);
    c.restore();
  }
  c.restore();
  c.textAlign = "right";
  c.fillStyle = "rgba(255,255,255,.5)";
  c.font = `700 20px ${FONT}`;
  c.fillText("Made with Offbeat", W - pad, H - (hideImg ? 34 : 20));
  return canvas;
}

/** A line of stitches. */
function seam(c: C, x: number, y: number, w: number, h: number, r: number) {
  c.save();
  c.setLineDash([11, 8]);
  c.lineWidth = 2.5;
  c.strokeStyle = "rgba(0,0,0,.45)";
  box(c, x + 1, y + 2, w, h, r);
  c.stroke();
  c.strokeStyle = THREAD;
  box(c, x, y, w, h, r);
  c.stroke();
  c.restore();
}

function drawWidget(c: C, d: WidgetContent, w: number, h: number, p: Profile, pic: (s?: string) => HTMLImageElement | null, white: string) {
  const P = 22;
  const soft = white === CREAM ? "rgba(246,234,210,.72)" : "rgba(255,255,255,.7)";
  c.textAlign = "left";
  const kicker = (t: string, x = P, y = P + 16) => {
    c.font = `700 17px ${FONT}`;
    c.fillStyle = soft;
    c.fillText(fit(c, t, w - x - P), x, y);
  };
  const art = (src: string | undefined, seed: string, x: number, y: number, s: number, r: number) => {
    c.save();
    box(c, x, y, s, s, r);
    c.clip();
    const img = pic(src);
    if (img) coverFit(c, img, x, y, s, s);
    else {
      c.fillStyle = `hsl(${hueOf(seed)} 40% 30%)`;
      c.fillRect(x, y, s, s);
    }
    c.restore();
  };
  if (d.kind === "image") {
    const img = pic(d.image);
    if (img) cropFit(c, img, 0, 0, w, h, d.crop);
  } else if (d.kind === "stat") {
    let s = Math.min(74, h * 0.4);
    do c.font = `900 ${s}px ${FONT}`;
    while (c.measureText(d.big!).width > w - P * 2 && (s -= 2) > 24);
    c.fillStyle = white;
    c.fillText(fit(c, d.big!, w - P * 2), P, h / 2 + s * 0.22);
    c.font = `600 19px ${FONT}`;
    c.fillStyle = soft;
    wrap(c, d.sub ?? "", w - P * 2, 2).forEach((l, i) => c.fillText(l, P, h / 2 + s * 0.22 + 32 + i * 23));
    c.fillStyle = p.accent;
    box(c, P, P, 34, 7, 4);
    c.fill();
  } else if (d.kind === "person") {
    const s = h - P * 2;
    const S = Math.min(s, w * 0.42);
    art(d.image, d.big!, P, (h - S) / 2, S, 14);
    const x = P + S + 22;
    kicker(d.kicker!, x, h / 2 - 34);
    c.font = `800 34px ${FONT}`;
    c.fillStyle = white;
    c.fillText(fit(c, d.big!, w - x - P), x, h / 2 + 8);
    c.font = `500 20px ${FONT}`;
    c.fillStyle = soft;
    c.fillText(fit(c, d.sub ?? "", w - x - P), x, h / 2 + 40);
  } else if (d.kind === "quote") {
    let s = 34;
    let lines: string[] = [];
    const room = h - P * 2 - (d.sub ? 34 : 0);
    do {
      c.font = `800 ${s}px ${FONT}`;
      lines = wrap(c, d.big!, w - P * 2, 99);
    } while (lines.length * s * 1.25 > room && (s -= 1) > 15);
    lines = lines.slice(0, Math.max(1, Math.floor(room / (s * 1.25))));
    const top = P + (room - lines.length * s * 1.25) / 2 + s;
    c.fillStyle = white;
    lines.forEach((l, i) => c.fillText(l, P, top + i * s * 1.25));
    if (d.sub) {
      c.font = `600 18px ${FONT}`;
      c.fillStyle = soft;
      c.fillText(fit(c, d.sub, w - P * 2), P, h - P);
    }
  } else if (d.kind === "list") {
    kicker(d.kicker!);
    const top = P + 30;
    const rh = Math.min(74, (h - top - P + 8) / d.rows!.length);
    d.rows!.forEach((r, i) => {
      const y = top + i * rh;
      const s = rh - 12;
      art(r.cover, r.id, P, y, s, 8);
      const x = P + s + 16;
      let right = w - P;
      if (r.value) {
        c.font = `600 17px ${FONT}`;
        c.fillStyle = soft;
        c.textAlign = "right";
        c.fillText(r.value, right, y + s / 2 + 6);
        right -= c.measureText(r.value).width + 14;
        c.textAlign = "left";
      }
      c.font = `700 ${Math.min(22, s * 0.38)}px ${FONT}`;
      c.fillStyle = white;
      c.fillText(fit(c, r.title, right - x), x, y + s * 0.44);
      c.font = `500 ${Math.min(17, s * 0.31)}px ${FONT}`;
      c.fillStyle = soft;
      c.fillText(fit(c, r.sub, right - x), x, y + s * 0.84);
    });
  } else if (d.kind === "bars") {
    kicker(d.kicker!);
    const top = P + 32;
    const bottom = h - P - 20;
    const n = d.bars!.length;
    const max = Math.max(1, ...d.bars!);
    const bw = (w - P * 2) / n;
    d.bars!.forEach((v, i) => {
      const bh = Math.max(4, (v / max) * (bottom - top));
      c.fillStyle = v === max && v > 1 ? p.accent : "rgba(255,255,255,.38)";
      box(c, P + i * bw + bw * 0.14, bottom - bh, bw * 0.72, bh, Math.min(5, bw * 0.3));
      c.fill();
    });
    c.font = `600 14px ${FONT}`;
    c.fillStyle = soft;
    c.textAlign = n <= 12 ? "center" : "left";
    d.labels!.forEach((l, i) => l && c.fillText(l, P + i * bw + (n <= 12 ? bw / 2 : 0), h - P + 2));
    c.textAlign = "left";
  }
}

export async function pngOf(canvas: HTMLCanvasElement): Promise<Blob> {
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
  if (!blob) throw new Error("Couldn't draw the picture");
  return blob;
}
export async function savePng(blob: Blob, path: string): Promise<string> {
  return invoke<string>("save_png", new Uint8Array(await blob.arrayBuffer()), { headers: { path: encodeURIComponent(path) } });
}
