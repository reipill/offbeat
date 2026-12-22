// The "Not now" menu.
import { notNow } from "./player";
import { SNOOZE_TIMES, isSnoozed, wake } from "./snooze";
import { toast, type MenuItem } from "./store";

export function notNowItems(ids: string[]): MenuItem[] {
  const items: MenuItem[] = SNOOZE_TIMES.map((t) => ({
    label: t.label,
    onClick: () => {
      notNow(ids, t.ms);
      toast(ids.length === 1 ? "Okay, not now" : `${ids.length} songs set aside for now`);
    },
  }));
  if (ids.some(isSnoozed)) items.push({ separator: true, label: "" }, { label: "Bring back now", icon: "reset", onClick: () => wake(ids) });
  return items;
}
