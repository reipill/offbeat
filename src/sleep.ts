// Sleep timer: stops the music after a while or when the song ends. The record slows down and the
// tonearm lifts, instead of the sound just cutting out.
import { onSongEnd, sleepStop } from "./player";
import { get, set, toast } from "./store";

let timer: number | undefined;

export function startSleep(minutes: number) {
  const m = Math.min(24 * 60, Math.max(1, Math.round(minutes)));
  set({ sleep: { at: Date.now() + m * 60_000, endOfTrack: false } });
  watch();
  toast(`Music stops in ${m} minute${m === 1 ? "" : "s"}`);
}
export function sleepAtSongEnd() {
  set({ sleep: { at: null, endOfTrack: true } });
  toast("Music stops when this song ends");
}
export function addSleep(minutes: number) {
  const s = get().sleep;
  if (s?.at) set({ sleep: { ...s, at: s.at + minutes * 60_000 } });
}
export function cancelSleep() {
  set({ sleep: null });
}

// Checked against the clock every second, so a computer that napped in between still stops on time.
function watch() {
  window.clearInterval(timer);
  timer = window.setInterval(() => {
    const s = get().sleep;
    if (!s?.at) return window.clearInterval(timer);
    if (Date.now() < s.at) return;
    window.clearInterval(timer);
    set({ sleep: null });
    sleepStop();
  }, 1000);
}

/** The song ended by itself. True: the sleep timer was waiting for that, so nothing plays next. */
onSongEnd(() => {
  if (!get().sleep?.endOfTrack) return false;
  set({ sleep: null });
  return true;
});

/** "12:04" (or "1:02:04") until the music stops. */
export function sleepLeft(at: number, now = Date.now()) {
  const s = Math.max(0, Math.round((at - now) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
