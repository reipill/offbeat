// "Not now": songs left out of what plays on its own for a while. Playing one by hand still works.
import { get, updateSettings } from "./store";

const MIN = 60_000;
export const SNOOZE_TIMES: { label: string; ms: number | null }[] = [
  { label: "30 minutes", ms: 30 * MIN },
  { label: "6 hours", ms: 360 * MIN },
  { label: "1 day", ms: 1440 * MIN },
  { label: "1 week", ms: 7 * 1440 * MIN },
  { label: "Until Offbeat closes", ms: null },
];

/** The ones that come back when the app is closed: only kept in memory. */
const session = new Set<string>();

export function isSnoozed(id: string): boolean {
  return session.has(id) || (get().settings.snoozed[id] ?? 0) > Date.now();
}

/** "3 h left", for the label in lists. */
export function snoozeLeft(id: string): string {
  const until = get().settings.snoozed[id] ?? 0;
  if (until <= Date.now()) return "until Offbeat closes";
  const min = Math.ceil((until - Date.now()) / MIN);
  return min < 90 ? `${min} min left` : min < 2880 ? `${Math.round(min / 60)} h left` : `${Math.round(min / 1440)} days left`;
}

function save(change: (s: Record<string, number>) => void) {
  const now = Date.now();
  const next = Object.fromEntries(Object.entries(get().settings.snoozed).filter(([, until]) => until > now));
  change(next);
  updateSettings({ snoozed: next });
}

export function snooze(ids: string[], ms: number | null) {
  for (const id of ids) ms === null ? session.add(id) : session.delete(id);
  save((s) => ids.forEach((id) => (ms === null ? delete s[id] : (s[id] = Date.now() + ms))));
}

export function wake(ids: string[]) {
  ids.forEach((id) => session.delete(id));
  save((s) => ids.forEach((id) => delete s[id]));
}
