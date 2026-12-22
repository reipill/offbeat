// Picks which parts of a long music video play with the song. Together they're never longer than
// the song itself.
import { useEffect, useRef, useState } from "react";
import { fileUrl } from "../audiofile";
import { Icon } from "../icons";
import { effectiveMeta, trackDuration } from "../meta";
import { videoLength } from "../musicVideo";
import { getAudio, soundChanged, toggle } from "../player";
import { get, patchTrack, useStore } from "../store";
import { usualSound, type VideoClip } from "../sound";
import { editVideo } from "../videoEdits";
import { IconButton, Modal } from "./common";
import { VideoScreen, type Clock } from "./VideoScreen";

const MIN = 0.5;
const r1 = (n: number) => Math.round(n * 10) / 10;
const stamp = (s: number) => `${Math.floor(s / 60)}:${(Math.floor(s * 10) / 10 % 60).toFixed(1).padStart(4, "0")}`;
/** "1:02.5" or "62.5" to seconds. */
function unstamp(v: string): number | null {
  const p = v.trim().split(":").map(Number);
  return !v.trim() || p.length > 3 || p.some((n) => !Number.isFinite(n) || n < 0) ? null : p.reduce((a, n) => a * 60 + n, 0);
}
const total = (cs: VideoClip[]) => cs.reduce((a, c) => a + c.to - c.from, 0);

export function VideoClipsDialog({ trackId, onClose }: { trackId: string; onClose: () => void }) {
  const t = useStore((s) => s.library.tracks[trackId]);
  const [len, setLen] = useState((t?.videoMs ?? 0) / 1000);
  useEffect(() => {
    if (t && !len) videoLength(t).then((ms) => setLen((ms ?? 0) / 1000));
  }, []);
  if (!t?.video) return null;
  if (!len)
    return (
      <Modal title="Which parts play" onClose={onClose} width={640}>
        <Icon name="spinner" size={22} />
      </Modal>
    );
  return <Editor key={len} trackId={trackId} len={len} onClose={onClose} />;
}

function TimeInput({ value, label, onSet }: { value: number; label: string; onSet: (n: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const done = () => {
    const n = text === null ? null : unstamp(text);
    if (n !== null) onSet(n);
    setText(null);
  };
  return <input className="text-input clip-time" aria-label={label} value={text ?? stamp(value)} onFocus={(e) => (setText(stamp(value)), e.target.select())} onChange={(e) => setText(e.target.value)} onBlur={done} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />;
}

function Editor({ trackId, len, onClose }: { trackId: string; len: number; onClose: () => void }) {
  const t = useStore((s) => s.library.tracks[trackId])!;
  const song = trackDuration(t) / 1000;
  const [clips, setClips] = useState<VideoClip[]>(() => (t.videoClips?.length ? t.videoClips.map((c) => ({ ...c })) : [{ from: 0, to: r1(Math.min(len, song)) }]));
  const [sel, setSel] = useState(0);
  // The video's own sound can only play from its start to its end.
  const [own, setOwn] = useState(!!t.videoAudio && (t.videoSound ?? usualSound(t)) === "video");
  const [at, setAt] = useState(clips[0].from);
  const [playing, setPlaying] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  const pos = useRef(at);
  const sound = useRef<HTMLAudioElement | null>(null);
  const run = useRef({ playing, clips });
  run.current = { playing, clips };
  const used = total(clips);
  const left = Math.max(0, song - used);
  const go = (n: number) => {
    pos.current = Math.min(len, Math.max(0, n));
    if (sound.current) sound.current.currentTime = pos.current;
    setAt(pos.current);
  };

  // Preview: the parts one after another, with the video's own sound when it has any.
  useEffect(() => {
    if (!playing) return;
    if (!getAudio().paused) toggle();
    let raf = 0;
    let last = performance.now();
    let alive = true;
    const a = sound.current;
    // From the start again when it's past the last part.
    if (!run.current.clips.some((c) => c.to > pos.current + 0.1)) pos.current = run.current.clips[0].from;
    if (a) {
      a.currentTime = pos.current;
      a.volume = get().settings.volume;
      a.play().catch(() => {});
    }
    const step = (now: number) => {
      raf = requestAnimationFrame(step);
      const cs = run.current.clips;
      let p = a && !a.paused ? a.currentTime : pos.current + (now - last) / 1000;
      last = now;
      const inside = cs.findIndex((c) => p >= c.from - 0.05 && p < c.to);
      if (inside < 0) {
        const next = cs.find((c) => c.from > p - 0.05);
        if (!next) return setPlaying(false);
        p = next.from;
        if (a) a.currentTime = p;
      }
      pos.current = p;
      if (alive) setAt(p);
    };
    raf = requestAnimationFrame(step);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      a?.pause();
    };
  }, [playing]);
  useEffect(() => {
    let alive = true;
    if (t.videoAudio)
      fileUrl(t.videoAudio).then((u) => {
        if (!alive) return;
        const a = new Audio();
        a.preload = "auto";
        a.src = u;
        sound.current = a;
      });
    return () => {
      alive = false;
      sound.current?.pause();
      sound.current?.removeAttribute("src");
      sound.current = null;
    };
  }, []);

  /** Changes one part, kept inside the video, clear of its neighbours, and within the song's length. */
  const change = (i: number, to: Partial<VideoClip>, slide = false) => {
    setClips((cs) => {
      const lo = i > 0 ? cs[i - 1].to : 0;
      const hi = i < cs.length - 1 ? cs[i + 1].from : len;
      const c = cs[i];
      const room = song - total(cs) + (c.to - c.from);
      let from = c.from;
      let end = c.to;
      if (slide) {
        const w = c.to - c.from;
        from = Math.min(hi - w, Math.max(lo, to.from!));
        end = from + w;
      } else if (to.from !== undefined) from = Math.min(c.to - MIN, Math.max(lo, c.to - room, to.from));
      else if (to.to !== undefined) end = Math.max(c.from + MIN, Math.min(hi, c.from + room, to.to));
      return cs.map((x, k) => (k === i ? { from: r1(from), to: r1(end) } : x));
    });
  };
  const time = (e: { clientX: number }) => {
    const r = bar.current!.getBoundingClientRect();
    return Math.min(len, Math.max(0, ((e.clientX - r.left) / r.width) * len));
  };
  const drag = (e: React.PointerEvent, i: number, what: "from" | "to" | "all") => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    setSel(i);
    setPlaying(false);
    const start = time(e);
    const c = clips[i];
    let moved = false;
    const move = (ev: PointerEvent) => {
      const d = time(ev) - start;
      if (!moved && Math.abs(d) < len / 400) return;
      moved = true;
      if (what === "all") change(i, { from: c.from + d }, true);
      else change(i, { [what]: c[what] + d });
      go(what === "to" ? c.to + d : c.from + d);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (!moved) go(start);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  // A new part goes at the playhead if there's room there, or else in the first gap after a part.
  const gaps = [...clips.map((c) => c.to), 0].map((from) => ({ from, to: Math.min(len, ...clips.filter((c) => c.from >= from).map((c) => c.from)) })).filter((g) => g.to - g.from >= 1);
  const canAdd = left >= 1 && gaps.length > 0;
  const add = () => {
    const free = gaps.find((g) => at >= g.from && at <= g.to - 1);
    const from = free ? at : gaps[0].from;
    const c = { from: r1(from), to: r1(Math.min((free ?? gaps[0]).to, from + left)) };
    const next = [...clips, c].sort((a, b) => a.from - b.from);
    setClips(next);
    setSel(next.indexOf(c));
    go(c.from);
  };
  const save = () => {
    const whole = clips.length === 1 && clips[0].from === 0 && clips[0].to >= Math.min(len, song) - 0.11;
    const sound = own ? "video" : "song";
    patchTrack(t.id, editVideo(t, { ...(own ? {} : { videoClips: whole ? undefined : clips, videoOffset: undefined }), ...(t.videoAudio ? { videoSound: sound === usualSound(t) ? undefined : sound } : {}) }));
    void soundChanged(t.id);
    onClose();
  };
  const clock = useRef((): Clock => ({ t: pos.current, playing: run.current.playing, rate: 1, manual: !run.current.playing })).current;
  const pct = (n: number) => `${(n / len) * 100}%`;
  return (
    <Modal
      title={`Which parts play with ${effectiveMeta(t).title}`}
      onClose={onClose}
      width={720}
      footer={
        <>
          <button className="btn plain" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={save}>
            Save
          </button>
        </>
      }
    >
      {t.videoAudio && (
        <div className="clip-sound">
          <div className="seg">
            <button className={own ? "" : "on"} onClick={() => setOwn(false)}>
              The song's sound
            </button>
            <button className={own ? "on" : ""} onClick={() => setOwn(true)}>
              The video's sound
            </button>
          </div>
          <span>{own ? "The whole video plays, from start to end." : "Pick the parts that play with the song."}</span>
        </div>
      )}
      <div className="clip-screen">
        <VideoScreen path={t.video!} clock={clock} height={360} ffmpeg={get().settings.ffmpegPath} />
        <button className="clip-play" onClick={() => setPlaying(!playing)} title={playing ? "Pause" : "Preview the parts"} aria-label={playing ? "Pause" : "Preview the parts"}>
          <Icon name={playing ? "pause" : "play"} size={22} />
        </button>
        <time>
          {stamp(at)} / {stamp(len)}
        </time>
      </div>
      <div className={`clip-parts ${own ? "off" : ""}`}>
      <div
        ref={bar}
        className="clip-bar"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          setPlaying(false);
          go(time(e));
          const move = (ev: PointerEvent) => go(time(ev));
          const up = () => (window.removeEventListener("pointermove", move), window.removeEventListener("pointerup", up));
          window.addEventListener("pointermove", move);
          window.addEventListener("pointerup", up);
        }}
      >
        {clips.map((c, i) => (
          <div key={i} className={`clip ${i === sel ? "on" : ""}`} style={{ left: pct(c.from), width: pct(c.to - c.from) }} onPointerDown={(e) => drag(e, i, "all")}>
            <i onPointerDown={(e) => drag(e, i, "from")} />
            <b>{i + 1}</b>
            <i onPointerDown={(e) => drag(e, i, "to")} />
          </div>
        ))}
        <span className="clip-head" style={{ left: pct(at) }} />
      </div>
      <div className="clip-rows">
        {clips.map((c, i) => (
          <div key={i} className={`clip-row ${i === sel ? "on" : ""}`} onPointerDown={() => setSel(i)}>
            <strong>Part {i + 1}</strong>
            <TimeInput label={`Part ${i + 1} starts`} value={c.from} onSet={(n) => (change(i, { from: n }), go(n))} />
            <span>to</span>
            <TimeInput label={`Part ${i + 1} ends`} value={c.to} onSet={(n) => change(i, { to: n })} />
            <button className="btn plain small" onClick={() => change(i, { from: at })} disabled={at >= c.to - MIN}>
              Start here
            </button>
            <button className="btn plain small" onClick={() => change(i, { to: at })} disabled={at <= c.from + MIN}>
              End here
            </button>
            <IconButton icon="trash" label="Remove this part" size={16} disabled={clips.length < 2} onClick={() => (setClips(clips.filter((_, k) => k !== i)), setSel(0))} />
          </div>
        ))}
      </div>
      <div className="clip-foot">
        <button className="btn outline small" onClick={add} disabled={!canAdd}>
          <Icon name="plus" size={14} /> Add a part
        </button>
        <span className={left < 0.15 ? "full" : ""}>
          {stamp(used)} of {stamp(song)}, the song's length{left >= 1 ? ". They repeat for the rest." : ""}
        </span>
      </div>
      </div>
    </Modal>
  );
}
