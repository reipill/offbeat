// The profile on every linked device. It travels as "pl:profile|main" (everything but the
// pictures) plus one "pl:profile|pic|<id>" record per picture, sent the way playlist covers are.
// A picture's record never changes once made, and the newest edit of the profile wins.
import { get, set } from "./store";
import { emptyProfile, type Profile } from "./profileTypes";
import { saveProfile } from "./profile";

type Records = Record<string, Record<string, unknown>>;
const MAIN = "pl:profile|main";
const PIC = "pl:profile|pic|";
/** A picture that's still on its way from the other device. */
const PENDING = "pic:";

/** Bumped to send this device's newer profile again after an older one overwrote it in the sync data. */
let nudge = 0;
/** What the other devices sent last. */
let shared: Profile | null = null;
const arrived = new Map<string, string>();

/** Runs `f` over every picture in a profile, in a fixed order. */
function mapPictures(p: Profile, f: (url: string) => string | undefined): Profile {
  const go = (u: string | undefined) => (u ? f(u) : undefined);
  return { ...p, avatar: go(p.avatar), banner: go(p.banner), bg: { ...p.bg, image: go(p.bg.image) }, widgets: p.widgets.map((w) => (w.image ? { ...w, image: go(w.image) } : w)) };
}

export function profilePictures(): string[] {
  const out: string[] = [];
  mapPictures(get().profile, (u) => (out.push(u), u));
  return out.filter((u) => u.startsWith("local:"));
}

const idOf = (p: Profile, url: string) => p.picIds?.[url] ?? (url.split(/[\\/]/).pop() ?? url).replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9]/g, "").slice(0, 64);

export function projectProfile(): Records {
  const p = get().profile;
  if (!p.at) return {}; // never touched: nothing to share yet
  const out: Records = {};
  const data = mapPictures(p, (u) => {
    if (/^https?:/.test(u)) return u;
    if (u.startsWith(PENDING)) return u;
    const id = idOf(p, u);
    out[`${PIC}${id}`] = { del: false, kind: "profile", pic: u };
    return PENDING + id;
  });
  delete data.picIds;
  const text = JSON.stringify(data, Object.keys(flat(data)).sort());
  if (text.length > 60_000) return {};
  out[MAIN] = { del: false, kind: "profile", data: text, at: p.at, n: nudge };
  return out;
}
/** Every key name anywhere in the profile, so JSON comes out in the same order on every device. */
function flat(v: unknown, out: Record<string, true> = {}): Record<string, true> {
  if (Array.isArray(v)) v.forEach((x, i) => ((out[i] = true), flat(x, out)));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) ((out[k] = true), flat(x, out));
  return out;
}

/** Takes in what another device sent. True: this device's profile is newer and must be sent again. */
export function applySharedProfile(recs: Records): boolean {
  let touched = false;
  for (const [key, f] of Object.entries(recs)) {
    if (!key.startsWith(PIC)) continue;
    if (typeof f.pic === "string" && f.pic.startsWith("local:")) {
      arrived.set(key.slice(PIC.length), f.pic);
      touched = true;
    }
  }
  const main = recs[MAIN];
  let again = false;
  if (main && typeof main.data === "string") {
    try {
      const p = clean(JSON.parse(main.data));
      if (p.at > get().profile.at) (shared = p), (touched = true);
      else if (p.at < get().profile.at) {
        nudge++;
        again = true;
      }
    } catch {
      /* not a profile this version understands */
    }
  }
  if (!touched) return again;
  const cur = get().profile;
  if (shared && shared.at > cur.at) adopt(shared);
  else {
    // Pictures the profile was still waiting for.
    let filled = false;
    const picIds = { ...cur.picIds };
    const next = mapPictures(cur, (u) => {
      const url = u.startsWith(PENDING) ? arrived.get(u.slice(PENDING.length)) : undefined;
      if (!url) return u;
      filled = true;
      picIds[url] = u.slice(PENDING.length);
      return url;
    });
    if (filled) (set({ profile: { ...next, picIds } }), saveProfile());
  }
  return again;
}

function adopt(p: Profile) {
  const cur = get().profile;
  const picIds: Record<string, string> = {};
  // Pictures this device already has are kept as they are.
  const mine = new Map<string, string>();
  mapPictures(cur, (u) => (u.startsWith("local:") && mine.set(idOf(cur, u), u), u));
  const next = mapPictures(p, (u) => {
    if (!u.startsWith(PENDING)) return u;
    const id = u.slice(PENDING.length);
    const url = mine.get(id) ?? arrived.get(id);
    if (!url) return u;
    picIds[url] = id;
    return url;
  });
  set({ profile: { ...next, picIds } });
  saveProfile();
}

/** Only fields and pictures that belong in a profile (this comes from another device). */
function clean(v: any): Profile {
  const d = emptyProfile();
  if (!v || typeof v !== "object" || typeof v.at !== "number") throw new Error("not a profile");
  const text = (x: unknown, n: number) => (typeof x === "string" ? x.slice(0, n) : "");
  const n = (x: unknown, lo: number, hi: number, or: number) => (typeof x === "number" && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : or);
  const pic = (x: unknown) => (typeof x === "string" && (/^https?:\/\//.test(x) || /^pic:[A-Za-z0-9]{1,64}$/.test(x)) ? x : undefined);
  const crop = (x: any) =>
    x && typeof x === "object" && [x.x, x.y, x.zoom].every((k) => typeof k === "number" && Number.isFinite(k))
      ? { x: n(x.x, 0, 100, 50), y: n(x.y, 0, 100, 50), zoom: n(x.zoom, 1, 4, 1), ...(x.flipX === true ? { flipX: true } : {}), ...(x.flipY === true ? { flipY: true } : {}) }
      : undefined;
  const hex = (x: unknown, or: string) => (typeof x === "string" && /^#[0-9a-f]{3,8}$/i.test(x) ? x : or);
  const one = <T extends string>(x: unknown, all: readonly T[], or: T) => (all.includes(x as T) ? (x as T) : or);
  return {
    version: 1,
    at: v.at,
    name: text(v.name, 40),
    bio: text(v.bio, 300),
    avatar: pic(v.avatar),
    avatarCrop: crop(v.avatarCrop),
    avatarFx: one(v.avatarFx, ["none", "spin", "glow", "beat"], d.avatarFx),
    banner: pic(v.banner),
    bannerCrop: crop(v.bannerCrop),
    bannerY: n(v.bannerY, 0, 100, 50),
    bg: { kind: one(v.bg?.kind, ["color", "gradient", "image"], "gradient"), color: hex(v.bg?.color, d.bg.color), color2: hex(v.bg?.color2, d.bg.color2), angle: n(v.bg?.angle, 0, 360, 160), image: pic(v.bg?.image) },
    bgFx: one(v.bgFx, ["none", "drift", "breathe", "pan"], d.bgFx),
    blur: n(v.blur, 0, 40, 0),
    dim: n(v.dim, 0, 90, 20),
    glass: n(v.glass, 0, 100, 45),
    accent: hex(v.accent, d.accent),
    enter: one(v.enter, ["none", "rise", "pop", "flip", "deal"], d.enter),
    music: typeof v.music?.trackId === "string" ? { trackId: v.music.trackId, start: n(v.music.start, 0, 36000, 0) } : undefined,
    widgets: (Array.isArray(v.widgets) ? v.widgets : []).slice(0, 60).flatMap((w: any) =>
      w && typeof w.id === "string" && ["songs", "lyrics", "artist", "genre", "stat", "months", "clock", "topSongs", "topArtists", "nowPlaying", "note", "image"].includes(w.type)
        ? [{ id: w.id.slice(0, 60), type: w.type, w: Math.round(n(w.w, 1, 4, 1)), h: Math.round(n(w.h, 1, 2, 1)), title: text(w.title, 60) || undefined, trackIds: Array.isArray(w.trackIds) ? w.trackIds.filter((x: unknown) => typeof x === "string").slice(0, 5) : undefined, text: typeof w.text === "string" ? w.text.slice(0, 1000) : undefined, value: text(w.value, 100) || undefined, image: pic(w.image), crop: crop(w.crop) }]
        : [],
    ),
  };
}
