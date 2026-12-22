// The sleep timer button in the player bar, with its little panel.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { addSleep, cancelSleep, sleepAtSongEnd, sleepLeft, startSleep } from "../sleep";
import { useStore } from "../store";
import { IconButton } from "./common";

const CHOICES = [15, 30, 45, 60, 90];

export function SleepButton() {
  const sleep = useStore((s) => s.sleep);
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState("");
  const [, tick] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  // On the page itself, not in the player bar, so it shows over the record player too.
  useLayoutEffect(() => {
    const b = box.current?.getBoundingClientRect();
    if (!open || !b || !pop.current) return;
    pop.current.style.right = `${Math.max(8, window.innerWidth - b.right - 90)}px`;
    pop.current.style.bottom = `${window.innerHeight - b.top + 12}px`;
  }, [open]);
  useEffect(() => {
    if (!sleep?.at) return;
    const id = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [sleep?.at]);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => !box.current?.contains(e.target as Node) && !pop.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", down);
    window.addEventListener("keydown", key);
    return () => (window.removeEventListener("mousedown", down), window.removeEventListener("keydown", key));
  }, [open]);
  const pick = (f: () => void) => () => (f(), setOpen(false));
  const minutes = Number(custom);
  return (
    <div className="sleep-wrap" ref={box}>
      <IconButton icon="moon" label={sleep ? (sleep.at ? `Sleep timer: ${sleepLeft(sleep.at)} left` : "Stops when this song ends") : "Sleep timer"} active={!!sleep} size={18} onClick={() => setOpen(!open)} />
      {sleep && <span className="sleep-dot" />}
      {open &&
        createPortal(
        <div className="sleep-pop" ref={pop}>
          <div className="sleep-head">
            <strong>Sleep timer</strong>
            <small>{sleep ? (sleep.at ? "The record slows to a stop in" : "Stops when this song ends") : "The record slows to a stop when time's up."}</small>
          </div>
          {sleep?.at && <div className="sleep-left">{sleepLeft(sleep.at)}</div>}
          {sleep ? (
            <div className="sleep-row">
              {sleep.at && (
                <button className="btn outline small" onClick={() => addSleep(10)}>
                  Add 10 min
                </button>
              )}
              <button className="btn outline small" onClick={pick(cancelSleep)}>
                Turn off
              </button>
            </div>
          ) : (
            <>
              <div className="sleep-row">
                {CHOICES.map((m) => (
                  <button key={m} className="sleep-chip" onClick={pick(() => startSleep(m))}>
                    {m} min
                  </button>
                ))}
                <button className="sleep-chip" onClick={pick(sleepAtSongEnd)}>
                  End of song
                </button>
              </div>
              <form className="sleep-custom" onSubmit={(e) => (e.preventDefault(), minutes >= 1 && (startSleep(minutes), setOpen(false), setCustom("")))}>
                <input className="text-input" inputMode="numeric" placeholder="Minutes" value={custom} onChange={(e) => setCustom(e.target.value.replace(/\D/g, "").slice(0, 4))} />
                <button className="btn primary small" disabled={!(minutes >= 1)}>
                  Start
                </button>
              </form>
            </>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}
