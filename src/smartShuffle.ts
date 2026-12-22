// Smarter shuffle: songs heard lately wait until the end, and each artist's songs are spread out
// over the list instead of landing next to each other.
import { effectiveMeta } from "./meta";
import { get, getTrack } from "./store";

const RECENT_MS = 12 * 3600_000;

const artistOf = (id: string) => {
  const t = getTrack(id);
  return (t && effectiveMeta(t).artists[0]?.toLowerCase()) || id;
};

/** Every artist gets evenly spaced spots from a random start; two in a row are then pulled apart. */
function spread(ids: string[], before: string | undefined): string[] {
  const groups = new Map<string, string[]>();
  for (const id of ids) {
    const a = artistOf(id);
    groups.set(a, [...(groups.get(a) ?? []), id]);
  }
  const spots: { id: string; a: string; at: number }[] = [];
  for (const [a, list] of groups) {
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    const gap = 1 / list.length;
    const start = Math.random() * gap;
    list.forEach((id, i) => spots.push({ id, a, at: start + (i + (Math.random() - 0.5) * 0.3) * gap }));
  }
  spots.sort((x, y) => x.at - y.at);
  let last = before ? artistOf(before) : "";
  for (let i = 0; i < spots.length; i++) {
    if (spots[i].a === last) {
      const j = spots.findIndex((s, k) => k > i && s.a !== last);
      if (j > 0) spots.splice(i, 0, ...spots.splice(j, 1));
    }
    last = spots[i].a;
  }
  return spots.map((s) => s.id);
}

/** `after` is the song playing just before these. */
export function smartOrder(ids: string[], after?: string): string[] {
  const now = Date.now();
  const heard = new Map((get().stats.played ?? []).map((p) => [p.id, Date.parse(p.at)]));
  const lately = (id: string) => now - (heard.get(id) ?? 0) < RECENT_MS;
  const fresh = spread(ids.filter((id) => !lately(id)), after);
  // The ones heard longest ago come back first.
  const old = ids.filter(lately).sort((a, b) => heard.get(a)! - heard.get(b)!);
  const half = Math.ceil(old.length / 2);
  const first = spread(old.slice(0, half), fresh[fresh.length - 1] ?? after);
  return [...fresh, ...first, ...spread(old.slice(half), first[first.length - 1])];
}
