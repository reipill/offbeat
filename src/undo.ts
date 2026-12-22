// Ctrl+Z for playlists: songs moved around, added and removed. Deleting songs from the computer
// can't be undone and isn't kept here.
import { get, mutateLibrary, toast } from "./store";
import type { PlaylistEntry, Track } from "./types";

interface Step {
  playlistId: string;
  /** What was done, for the message: "adding 2 songs to Late Shift". */
  what: string;
  before: PlaylistEntry[];
  after: PlaylistEntry[];
  /** The songs involved, in case taking them out of their last playlist also took them out of the library. */
  tracks: Record<string, Track>;
}

const KEEP = 50;
const done: Step[] = [];
const undone: Step[] = [];

/** Runs a change to a playlist's songs so that it can be undone. */
export function undoable(playlistId: string, what: string, change: () => void) {
  const now = () => get().library.playlists.find((p) => p.id === playlistId)?.entries;
  const before = now();
  const lib = get().library.tracks;
  change();
  const after = now();
  if (!before || !after || before === after) return;
  const had = new Set(before.map((e) => e.trackId));
  const has = new Set(after.map((e) => e.trackId));
  const tracks: Record<string, Track> = {};
  for (const id of [...had, ...has]) if (had.has(id) !== has.has(id) && lib[id]) tracks[id] = lib[id];
  done.push({ playlistId, what, before, after, tracks });
  if (done.length > KEEP) done.shift();
  undone.length = 0;
}

/** Goes from one version of the list to the other, leaving alone what else changed since (a sync, say). */
function go(step: Step, from: PlaylistEntry[], to: PlaylistEntry[]): boolean {
  if (!get().library.playlists.some((p) => p.id === step.playlistId)) return false;
  mutateLibrary((lib) => {
    // A song whose file was deleted meanwhile stays gone.
    const back = Object.fromEntries(Object.entries(step.tracks).filter(([id, t]) => !lib.tracks[id] && !t.filePath && to.some((e) => e.trackId === id)));
    const tracks = { ...lib.tracks, ...back };
    return {
      ...lib,
      tracks,
      playlists: lib.playlists.map((p) => {
        if (p.id !== step.playlistId) return p;
        const cur = new Map(p.entries.map((e) => [e.trackId, e]));
        const was = new Set(from.map((e) => e.trackId));
        const will = new Set(to.map((e) => e.trackId));
        const entries = to.flatMap((e) => (cur.has(e.trackId) ? [cur.get(e.trackId)!] : !was.has(e.trackId) && tracks[e.trackId] ? [e] : []));
        return { ...p, entries: [...entries, ...p.entries.filter((e) => !was.has(e.trackId) && !will.has(e.trackId))] };
      }),
    };
  });
  return true;
}

export function undo() {
  const s = done.pop();
  if (!s) return toast("Nothing to undo");
  if (!go(s, s.after, s.before)) return undo();
  undone.push(s);
  toast(`Undid ${s.what}`);
}

export function redo() {
  const s = undone.pop();
  if (!s) return;
  if (!go(s, s.before, s.after)) return redo();
  done.push(s);
  toast(`Redid ${s.what}`);
}
