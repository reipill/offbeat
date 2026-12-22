// Mixtapes: a cassette with two sides of a fixed length, a label you write on, and stickers.
// Exported as a video (video.ts).
import { uid, trackDuration } from "../../src/meta";
import { get, mutateLibrary, navigate, toast } from "../../src/store";
import type { Mixtape, Track } from "../../src/types";

export const SIDES = [15, 30, 45, 60];
export const SHELLS = ["#f26d3d", "#e8302a", "#ffc531", "#3aa57a", "#2f6fd0", "#7a55c7", "#f29bbd", "#3b3532", "#e9e2d0"];
export const PENS = ["#17171a", "#c8261f", "#1f7a4d", "#7a2fa0", "#e07a12"];

export const lengthOf = (t: Track) => t.fileDurationMs ?? trackDuration(t);
const usable = (id: string): Track | undefined => {
  const t = get().library.tracks[id];
  return t?.status === "downloaded" && t.filePath ? t : undefined;
};

export interface TapeSides {
  a: Track[];
  b: Track[];
  /** Songs that don't fit on either side. */
  over: Track[];
  aMs: number;
  bMs: number;
}

/** Fills side A in order, then side B. A song never splits across sides. */
export function sidesOf(m: Pick<Mixtape, "side" | "tracks">): TapeSides {
  const max = m.side * 60_000;
  const out: TapeSides = { a: [], b: [], over: [], aMs: 0, bMs: 0 };
  let side: "a" | "b" = "a";
  for (const id of m.tracks) {
    const t = usable(id);
    if (!t) continue;
    const ms = lengthOf(t);
    if (side === "a" && out.aMs + ms > max) side = "b";
    if (side === "a") (out.a.push(t), (out.aMs += ms));
    else if (out.bMs + ms <= max && !out.over.length) (out.b.push(t), (out.bMs += ms));
    else out.over.push(t);
  }
  return out;
}

export function createMixtape(name?: string, trackIds: string[] = []): string {
  const n = (get().library.mixtapes?.length ?? 0) + 1;
  // From a playlist: as many songs as fit, in order.
  const tracks: string[] = [];
  for (const id of trackIds) {
    if (!usable(id)) continue;
    if (sidesOf({ side: 30, tracks: [...tracks, id] }).over.length) break;
    tracks.push(id);
  }
  const m: Mixtape = {
    id: uid(),
    name: name ?? `Mixtape #${n}`,
    side: 30,
    tracks,
    shell: SHELLS[(n - 1) % SHELLS.length],
    strokes: [],
    stickers: [],
    createdAt: new Date().toISOString(),
  };
  mutateLibrary((lib) => ({ ...lib, mixtapes: [...(lib.mixtapes ?? []), m] }));
  navigate({ kind: "mixtape", id: m.id });
  if (trackIds.length && tracks.length < trackIds.filter(usable).length) toast(`The first ${tracks.length} songs fit on a 60-minute tape`);
  return m.id;
}

export function updateMixtape(id: string, patch: Partial<Mixtape>) {
  mutateLibrary((lib) => ({ ...lib, mixtapes: lib.mixtapes?.map((m) => (m.id === id ? { ...m, ...patch } : m)) }));
}
export function deleteMixtape(id: string) {
  mutateLibrary((lib) => ({ ...lib, mixtapes: lib.mixtapes?.filter((m) => m.id !== id) }));
}
