// The user's profile: loading, saving, the numbers its widgets show, and its music.
import { save } from "@tauri-apps/plugin-dialog";
import { genreOfSong } from "./albums";
import { api } from "./api";
import { fileUrl } from "./audiofile";
import { deletePicture } from "./components/Stickers";
import { combinedYear, combinedYears } from "./devsync";
import { effectiveMeta, formatDuration, uid } from "./meta";
import { emptyProfile, type Profile, type Widget, type WidgetType } from "./profileTypes";
import { get, getTrack, set, useStore } from "./store";
import type { Crop, YearStats } from "./types";

// ------------------------------------------------------------------ saving

export async function loadProfile() {
  try {
    const raw = await api.loadJson("profile");
    if (!raw) return;
    const p = JSON.parse(raw) as Profile;
    const d = emptyProfile();
    set({ profile: { ...d, ...p, bg: { ...d.bg, ...p.bg }, widgets: Array.isArray(p.widgets) ? p.widgets : d.widgets } });
  } catch {
    /* start fresh */
  }
}

let timer: number | undefined;
export function updateProfile(patch: Partial<Profile>) {
  set((s) => ({ profile: { ...s.profile, ...patch, at: Math.max(Date.now(), s.profile.at + 1) } }));
  saveProfile();
}
/** Saves the profile as it is (edits go through updateProfile). */
export function saveProfile() {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => api.saveJson("profile", JSON.stringify(get().profile)).catch(() => {}), 400);
}
export function patchWidget(id: string, p: Partial<Widget>) {
  updateProfile({ widgets: get().profile.widgets.map((w) => (w.id === id ? { ...w, ...p } : w)) });
}
export function removeWidget(id: string) {
  const w = get().profile.widgets.find((x) => x.id === id);
  updateProfile({ widgets: get().profile.widgets.filter((x) => x.id !== id) });
  if (w?.type === "image") deletePicture(w.image);
}
/** Swaps a picture for a new one, deleting the app's copy of the old one. */
export function swapPicture(old: string | undefined, next: string | undefined) {
  if (old && old !== next) deletePicture(old);
}
export function resetProfile() {
  const p = get().profile;
  for (const x of [p.avatar, p.banner, p.bg.image, ...p.widgets.filter((w) => w.type === "image").map((w) => w.image)]) deletePicture(x);
  updateProfile({ avatar: undefined, avatarCrop: undefined, banner: undefined, bannerCrop: undefined, music: undefined, picIds: undefined, ...emptyProfile() });
}

export const WIDGETS: { type: WidgetType; name: string; hint: string; icon: string; w: number; h: number }[] = [
  { type: "songs", name: "Favorite songs", hint: "Up to five songs you pick", icon: "heart", w: 2, h: 2 },
  { type: "lyrics", name: "Favorite lyrics", hint: "A few lines from a song", icon: "mic", w: 2, h: 1 },
  { type: "artist", name: "Favorite artist", hint: "Pick one, or let your listening decide", icon: "user", w: 2, h: 1 },
  { type: "genre", name: "Favorite genre", hint: "Pick one, or let your listening decide", icon: "vinyl", w: 1, h: 1 },
  { type: "stat", name: "Listening stat", hint: "One number, your choice", icon: "sparkle", w: 1, h: 1 },
  { type: "topSongs", name: "Most played songs", hint: "This year, updates itself", icon: "songs", w: 2, h: 2 },
  { type: "topArtists", name: "Most played artists", hint: "This year, updates itself", icon: "user", w: 2, h: 2 },
  { type: "months", name: "Your year", hint: "Minutes by month", icon: "sliders", w: 2, h: 1 },
  { type: "clock", name: "Listening hours", hint: "When in the day you listen", icon: "clock", w: 2, h: 1 },
  { type: "nowPlaying", name: "Now playing", hint: "What's on right now", icon: "play", w: 2, h: 1 },
  { type: "note", name: "Note", hint: "Anything you want to say", icon: "pencil", w: 2, h: 1 },
  { type: "image", name: "Picture or GIF", hint: "PNG, JPG, WEBP or GIF", icon: "image", w: 1, h: 1 },
];
/** Adds a widget, at a place in the order or at the end. */
export function addWidget(type: WidgetType, at?: number): Widget {
  const d = WIDGETS.find((x) => x.type === type)!;
  const w: Widget = { id: uid(), type, w: d.w, h: d.h, ...(type === "stat" ? { value: "minutesAll" } : {}), ...(type === "songs" ? { trackIds: [] } : {}) };
  const ws = [...get().profile.widgets];
  ws.splice(at ?? ws.length, 0, w);
  updateProfile({ widgets: ws });
  return w;
}

// ------------------------------------------------------------------ numbers

const none = (): YearStats => ({ tracks: {}, months: Array(12).fill(0), days: {}, hours: Array(24).fill(0), meta: {} });
const thisYear = () => combinedYear(String(new Date().getFullYear())) ?? none();
const everyYear = () => combinedYears().map((y) => combinedYear(y) ?? none());
const min = (ms: number) => Math.round(ms / 60_000).toLocaleString();
const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const hourName = (h: number) => `${h % 12 || 12} ${h < 12 ? "AM" : "PM"}`;

function allDays(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const y of everyYear()) for (const [d, ms] of Object.entries(y.days)) out[d] = (out[d] ?? 0) + ms;
  return out;
}
function streak(): number {
  const days = allDays();
  const d = new Date();
  if (!days[dayKey(d)]) d.setDate(d.getDate() - 1); // today can still count
  let n = 0;
  while (days[dayKey(d)] > 0) {
    n++;
    d.setDate(d.getDate() - 1);
  }
  return n;
}
function longest(): number {
  let best = 0;
  let run = 0;
  let prev = 0;
  for (const k of Object.keys(allDays()).sort()) {
    const [y, m, d] = k.split("-").map(Number);
    const t = Date.UTC(y, m - 1, d) / 86_400_000;
    run = t === prev + 1 ? run + 1 : 1;
    prev = t;
    best = Math.max(best, run);
  }
  return best;
}
function peak(hours: number[]) {
  const i = hours.indexOf(Math.max(...hours));
  return hours[i] > 0 ? hourName(i) : "None yet";
}

export const STATS: Record<string, { name: string; get: () => { big: string; sub: string } }> = {
  minutesYear: { name: "Minutes this year", get: () => ({ big: min(sum(thisYear().tracks)), sub: "minutes this year" }) },
  minutesAll: { name: "Minutes of all time", get: () => ({ big: min(everyYear().reduce((a, y) => a + sum(y.tracks), 0)), sub: "minutes of all time" }) },
  minutesToday: { name: "Minutes today", get: () => ({ big: min(allDays()[dayKey(new Date())] ?? 0), sub: "minutes today" }) },
  average: { name: "Average per day", get: () => { const d = Object.values(thisYear().days); return { big: min(d.length ? d.reduce((a, b) => a + b, 0) / d.length : 0), sub: "minutes on days you listen" }; } },
  streak: { name: "Current streak", get: () => { const n = streak(); return { big: n.toLocaleString(), sub: n === 1 ? "day in a row" : "days in a row" }; } },
  longest: { name: "Longest streak", get: () => ({ big: longest().toLocaleString(), sub: "days, longest streak" }) },
  days: { name: "Days with music", get: () => ({ big: Object.keys(thisYear().days).length.toLocaleString(), sub: "days with music this year" }) },
  songs: { name: "Different songs", get: () => ({ big: Object.keys(thisYear().tracks).length.toLocaleString(), sub: "different songs this year" }) },
  artists: { name: "Different artists", get: () => ({ big: new Set(Object.values(thisYear().meta).map((m) => m.artists[0])).size.toLocaleString(), sub: "different artists this year" }) },
  bestDay: { name: "Biggest day", get: () => { const d = Object.entries(allDays()).sort((a, b) => b[1] - a[1])[0]; return d ? { big: min(d[1]), sub: `minutes on ${new Date(`${d[0]}T12:00`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}` } : { big: "0", sub: "minutes on your biggest day" }; } },
  peakHour: { name: "Favorite hour", get: () => ({ big: peak(thisYear().hours), sub: "is when you listen most" }) },
  library: { name: "Songs in library", get: () => ({ big: Object.values(get().library.tracks).filter((t) => t.status === "downloaded").length.toLocaleString(), sub: "songs in the library" }) },
};

function ranked(by: (m: { artists: string[]; genre?: string }) => string | undefined): { name: string; ms: number; cover?: string }[] {
  const y = thisYear();
  const out = new Map<string, { ms: number; cover?: string; top: number }>();
  for (const [id, ms] of Object.entries(y.tracks)) {
    const t = getTrack(id);
    const m = t ? effectiveMeta(t) : y.meta[id];
    const k = m && by(m);
    if (!k) continue;
    const cur = out.get(k) ?? { ms: 0, top: 0 };
    const cover = t ? effectiveMeta(t).coverUrl : y.meta[id]?.cover;
    out.set(k, { ms: cur.ms + ms, top: Math.max(cur.top, ms), cover: ms >= cur.top ? cover || cur.cover : cur.cover });
  }
  return [...out.entries()].map(([name, x]) => ({ name, ms: x.ms, cover: x.cover })).sort((a, b) => b.ms - a.ms);
}

/** What a widget shows, in a form both the page and the exported picture can draw. */
export interface WidgetContent {
  kind: "stat" | "list" | "bars" | "quote" | "person" | "image" | "empty";
  kicker?: string;
  big?: string;
  sub?: string;
  image?: string;
  crop?: Crop;
  rows?: { id: string; title: string; sub: string; cover?: string; value?: string }[];
  bars?: number[];
  labels?: string[];
}

export function widgetContent(w: Widget): WidgetContent {
  const row = (id: string, value?: string) => {
    const t = getTrack(id);
    const m = t ? effectiveMeta(t) : thisYear().meta[id];
    if (!m) return [];
    return [{ id, title: m.title, sub: m.artists.join(", "), cover: t ? effectiveMeta(t).coverUrl : (m as { cover?: string }).cover, value }];
  };
  const room = w.h > 1 ? 5 : 2;
  switch (w.type) {
    case "stat":
      return { kind: "stat", ...(STATS[w.value ?? ""] ?? STATS.minutesYear).get() };
    case "songs": {
      const rows = (w.trackIds ?? []).slice(0, room).flatMap((id) => row(id));
      return rows.length ? { kind: "list", kicker: w.title || "Favorite songs", rows } : { kind: "empty", kicker: w.title || "Favorite songs", sub: "Pick a few songs" };
    }
    case "topSongs": {
      const rows = Object.entries(thisYear().tracks).sort((a, b) => b[1] - a[1]).slice(0, room).flatMap(([id, ms]) => row(id, `${min(ms)} min`));
      return rows.length ? { kind: "list", kicker: w.title || "Most played this year", rows } : { kind: "empty", kicker: "Most played this year", sub: "Fills in as you listen" };
    }
    case "topArtists": {
      const rows = ranked((m) => m.artists[0]).slice(0, room).map((a) => ({ id: a.name, title: a.name, sub: `${min(a.ms)} minutes`, cover: a.cover }));
      return rows.length ? { kind: "list", kicker: w.title || "Top artists this year", rows } : { kind: "empty", kicker: "Top artists this year", sub: "Fills in as you listen" };
    }
    case "artist": {
      const top = ranked((m) => m.artists[0]);
      const name = w.value || top[0]?.name;
      if (!name) return { kind: "empty", kicker: "Favorite artist", sub: "Pick one, or keep listening" };
      const heard = top.find((x) => x.name === name);
      const any = Object.values(get().library.tracks).find((t) => effectiveMeta(t).artists.includes(name));
      return { kind: "person", kicker: w.title || "Favorite artist", big: name, sub: heard ? `${min(heard.ms)} minutes this year` : undefined, image: w.image || heard?.cover || (any && effectiveMeta(any).coverUrl) || undefined };
    }
    case "genre": {
      const name = w.value || ranked((m) => genreOfSong(m))[0]?.name;
      return name ? { kind: "stat", big: name, sub: "favorite genre" } : { kind: "empty", kicker: "Favorite genre", sub: "Pick one, or keep listening" };
    }
    case "months":
      return { kind: "bars", kicker: w.title || String(new Date().getFullYear()), bars: [...thisYear().months], labels: ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"] };
    case "clock":
      return { kind: "bars", kicker: w.title || "When you listen", bars: [...thisYear().hours], labels: Array.from({ length: 24 }, (_, i) => (i % 6 === 0 ? hourName(i) : "")) };
    case "nowPlaying": {
      const s = get().player;
      const t = getTrack(s.queue[s.index]);
      if (!t) return { kind: "empty", kicker: "Now playing", sub: "Nothing right now" };
      const m = effectiveMeta(t);
      return { kind: "person", kicker: s.playing ? "Now playing" : "Paused", big: m.title, sub: m.artists.join(", "), image: m.coverUrl || undefined };
    }
    case "lyrics": {
      if (!w.text?.trim()) return { kind: "empty", kicker: "Favorite lyrics", sub: "Pick a song, then its best lines" };
      const t = getTrack(w.trackIds?.[0]);
      const m = t && effectiveMeta(t);
      return { kind: "quote", big: w.text, sub: m ? `${m.title}, ${m.artists[0]}` : undefined };
    }
    case "note":
      return w.text?.trim() ? { kind: "quote", big: w.text } : { kind: "empty", kicker: "Note", sub: "Write something" };
    case "image":
      return w.image ? { kind: "image", image: w.image, crop: w.crop } : { kind: "empty", kicker: "Picture", sub: "Pick a picture or GIF" };
  }
}

/** Where each widget lands on a grid this many columns wide (the same way the page lays them out). */
export function layoutWidgets(ws: Widget[], cols: number): { w: Widget; x: number; y: number; cw: number; ch: number }[] {
  const taken = new Set<string>();
  const out = [];
  for (const w of ws) {
    const cw = Math.min(cols, w.w);
    const ch = w.h;
    place: for (let y = 0; ; y++)
      for (let x = 0; x + cw <= cols; x++) {
        let ok = true;
        for (let j = 0; j < ch && ok; j++) for (let i = 0; i < cw && ok; i++) ok = !taken.has(`${x + i},${y + j}`);
        if (!ok) continue;
        for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) taken.add(`${x + i},${y + j}`);
        out.push({ w, x, y, cw, ch });
        break place;
      }
  }
  return out;
}

// ------------------------------------------------------------------ profile music

let el: HTMLAudioElement | null = null;
let fade: number | undefined;
function fadeTo(to: number, then?: () => void) {
  window.clearInterval(fade);
  fade = window.setInterval(() => {
    if (!el) return window.clearInterval(fade);
    const d = to - el.volume;
    if (Math.abs(d) < 0.03) {
      el.volume = Math.max(0, Math.min(1, to));
      window.clearInterval(fade);
      then?.();
    } else el.volume = Math.max(0, Math.min(1, el.volume + Math.sign(d) * 0.03));
  }, 40);
}

/** Plays the profile's song, unless the user is already listening to something. Not counted as listening. */
export async function startProfileMusic(): Promise<boolean> {
  const p = get().profile.music;
  const t = p && get().library.tracks[p.trackId];
  if (!p || !t?.filePath || get().player.playing) return false;
  el ??= new Audio();
  el.loop = true;
  el.volume = 0;
  const url = await fileUrl(t.filePath);
  el.src = url;
  el.onloadedmetadata = () => el && (el.currentTime = Math.min(p.start, Math.max(0, el.duration - 5)));
  try {
    await el.play();
  } catch {
    return false;
  }
  fadeTo(get().settings.volume * 0.7);
  return true;
}
export function stopProfileMusic() {
  if (!el || el.paused) return;
  fadeTo(0, () => el?.pause());
}
useStore.subscribe((s, p) => {
  if (s.player.playing && !p.player.playing) stopProfileMusic();
});

export async function pickPngTarget(name: string) {
  return save({ title: "Save profile picture", defaultPath: `${name}.png`, filters: [{ name: "PNG image", extensions: ["png"] }] });
}
export const mmss = (s: number) => formatDuration(s * 1000);
