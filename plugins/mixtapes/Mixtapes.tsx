// The mixtape shelf and the page where a tape is made: songs on two sides, a label to write on,
// stickers, and exporting it as a video.
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useEffect, useMemo, useRef, useState } from "react";
import { errText } from "../../src/api";
import { useFlip } from "../../src/flip";
import { matcher } from "../../src/fuzzy";
import { Icon } from "../../src/icons";
import { effectiveMeta, formatDuration, plural, uid } from "../../src/meta";
import { createMixtape, deleteMixtape, lengthOf, PENS, SHELLS, SIDES, sidesOf, updateMixtape } from "./tapes";
import { cancelVideo, exportVideo, loadStickers, type VideoOptions } from "./video";
import { playList, toggle } from "../../src/player";
import { ask, navigate, openMenu, toast, useStore } from "../../src/store";
import { drawTape, TAPE_H, TAPE_W, WRITE, type StickerImages } from "./tapeDraw";
import { STICKER_IDS } from "../../src/stickerArt";
import type { Mixtape, StickerPlacement, Track } from "../../src/types";
import { Cover, IconButton, Modal } from "../../src/components/common";
import { Select } from "../../src/components/Select";
import { carry, grabPoint, importedMenu, importStickers, peelFx, removeImported, StickerItem, stickerSrc } from "../../src/components/Stickers";

function useStickerImages(m: Mixtape | undefined): StickerImages {
  const key = m ? [...new Set(m.stickers.map((s) => s.art))].sort().join("|") : "";
  const [images, setImages] = useState<StickerImages>(new Map());
  useEffect(() => {
    let alive = true;
    loadStickers(key ? key.split("|") : []).then((i) => alive && setImages(i));
    return () => void (alive = false);
  }, [key]);
  return images;
}

/** Stickers as they are mid-drag, drawn without touching the library. */
type DraftRef = React.RefObject<((stickers: StickerPlacement[] | null) => void) | null>;

/** The cassette on a canvas. While its songs play, the reels turn. */
function TapeCanvas({ m, live, extra, draft }: { m: Mixtape; live?: Mixtape["strokes"][number] | null; extra?: number; draft?: DraftRef }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const images = useStickerImages(m);
  const here = useStore((s) => s.player.contextId === `tape:${m.id}`);
  const playing = useStore((s) => s.player.playing) && here;
  const index = useStore((s) => (here ? s.player.queue[s.player.index] : undefined));
  const angle = useRef(0);
  useEffect(() => {
    const canvas = ref.current!;
    const c = canvas.getContext("2d")!;
    const { a, b } = sidesOf(m);
    const onB = !!index && b.some((t) => t.id === index);
    const list = onB ? b : a;
    let before = 0;
    for (const t of list) {
      if (t.id === index) break;
      before += lengthOf(t);
    }
    if (!index) before = 0;
    let moving: StickerPlacement[] | null = null;
    const draw = () => {
      const w = Math.round(canvas.clientWidth * (window.devicePixelRatio || 1));
      if (w && canvas.width !== w) {
        canvas.width = w;
        canvas.height = Math.round((w * TAPE_H) / TAPE_W);
      }
      c.setTransform(canvas.width / TAPE_W, 0, 0, canvas.width / TAPE_W, 0, 0);
      c.clearRect(0, 0, TAPE_W, TAPE_H);
      const pos = index ? useStore.getState().player.position * 1000 : 0;
      const tape = live ? { ...m, strokes: [...m.strokes, live] } : m;
      drawTape(c, { tape: moving ? { ...tape, stickers: moving } : tape, side: onB ? "B" : "A", played: (before + pos) / (m.side * 60_000), angle: angle.current, images });
    };
    draw();
    let queued = 0;
    if (draft)
      draft.current = (list) => {
        moving = list;
        queued ||= requestAnimationFrame(() => ((queued = 0), draw()));
      };
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    if (!playing) return () => (cancelAnimationFrame(queued), ro.disconnect());
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      angle.current = (angle.current + ((now - last) / 1000) * 90) % 360;
      last = now;
      draw();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => (cancelAnimationFrame(raf), cancelAnimationFrame(queued), ro.disconnect());
  }, [m, live, images, playing, index, extra]);
  return <canvas ref={ref} className="tape-canvas" />;
}

export function MixtapesView() {
  const tapes = useStore((s) => s.library.mixtapes) ?? [];
  return (
    <div className="view tapes-view">
      <div className="tapes-head">
        <h1>Mixtapes</h1>
        <button className="btn primary" onClick={() => createMixtape()}>
          <Icon name="plus" size={18} /> New mixtape
        </button>
      </div>
      {tapes.length ? (
        <div className="tapes-shelf">
          {[...tapes].reverse().map((m) => {
            const s = sidesOf(m);
            return (
              <button
                key={m.id}
                className="tape-card"
                onClick={() => navigate({ kind: "mixtape", id: m.id })}
                onContextMenu={(e) => (
                  e.preventDefault(),
                  openMenu(e, [
                    { label: "Play mixtape", icon: "play", onClick: () => playList(`tape:${m.id}`, [...s.a, ...s.b].map((t) => t.id)) },
                    { label: "Delete mixtape", icon: "trash", danger: true, onClick: () => confirmDelete(m) },
                  ])
                )}
              >
                <TapeCanvas m={m} />
                <strong>{m.name}</strong>
                <span>
                  {plural(s.a.length + s.b.length, "song")} · {m.side * 2} minutes
                </span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="home-empty">
          <Icon name="cassette" size={56} />
          <h2>No tapes yet</h2>
          <p>Fill two sides with songs, write on the label, and export it as a video to give to someone. You can also right-click a playlist and choose Make a mixtape.</p>
          <button className="btn primary" onClick={() => createMixtape()}>
            Make your first mixtape
          </button>
        </div>
      )}
    </div>
  );
}

async function confirmDelete(m: Mixtape, leave = false) {
  const ok = await ask({ title: `Delete "${m.name}"?`, body: "The tape, its label and its stickers go. The songs stay in your library.", buttons: [{ label: "Cancel", value: "cancel", variant: "plain" }, { label: "Delete", value: "ok", variant: "danger" }] });
  if (ok !== "ok") return;
  if (leave) navigate({ kind: "mixtapes" });
  deleteMixtape(m.id);
}

type Tool = "pen" | "stick";

export function MixtapeView({ id }: { id: string }) {
  const m = useStore((s) => s.library.mixtapes?.find((x) => x.id === id));
  const tracks = useStore((s) => s.library.tracks);
  const imports = useStore((s) => s.settings.stickerImports);
  const here = useStore((s) => s.player.contextId === `tape:${id}` && s.player.index >= 0);
  const playing = useStore((s) => s.player.playing);
  const nowId = useStore((s) => s.player.queue[s.player.index]);
  const [tool, setTool] = useState<Tool>("pen");
  const [pen, setPen] = useState(PENS[0]);
  const [width, setWidth] = useState(22);
  const [live, setLive] = useState<Mixtape["strokes"][number] | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [exporting, setExporting] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const draft: DraftRef = useRef(null);
  const sides = useMemo(() => (m ? sidesOf(m) : null), [m, tracks]);
  const results = useMemo(() => {
    const f = matcher(q);
    if (!f || !m) return [];
    return Object.values(tracks)
      .filter((t) => t.status === "downloaded" && t.filePath && !m.tracks.includes(t.id))
      .map((t) => ({ t, s: f(`${effectiveMeta(t).title} ${effectiveMeta(t).artists.join(" ")}`) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 8)
      .map((x) => x.t);
  }, [q, tracks, m?.tracks]);
  const lists = useRef<HTMLDivElement>(null);
  useFlip(lists, "data-song", sides && [sides.a, sides.b, sides.over].map((l) => l.map((t) => t.id).join()).join("|"));
  if (!m || !sides) return <div className="view-empty">That mixtape is gone.</div>;

  const update = (p: Partial<Mixtape>) => updateMixtape(m.id, p);
  const at = (e: React.PointerEvent | PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * TAPE_W, y: ((e.clientY - r.top) / r.height) * TAPE_H };
  };
  const inLabel = (p: { x: number; y: number }) => ({ x: Math.min(1, Math.max(0, (p.x - WRITE.x) / WRITE.w)), y: Math.min(1, Math.max(0, (p.y - WRITE.y) / WRITE.h)) });
  const round = (n: number) => Math.round(n * 1000) / 1000;

  const write = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const s = inLabel(at(e));
    setLive({ c: pen, w: width, p: [round(s.x), round(s.y)] });
  };
  const writeOn = (e: React.PointerEvent) => {
    if (!live) return;
    const s = inLabel(at(e));
    const n = live.p.length;
    if (Math.hypot((s.x - live.p[n - 2]) * WRITE.w, (s.y - live.p[n - 1]) * WRITE.h) < 3) return;
    setLive({ ...live, p: [...live.p, round(s.x), round(s.y)] });
  };
  const writeEnd = () => {
    if (live) update({ strokes: [...m.strokes, live] });
    setLive(null);
  };

  const setSticker = (sid: string, p: Partial<StickerPlacement>) => update({ stickers: m.stickers.map((s) => (s.id === sid ? { ...s, ...p } : s)) });
  const drafted = (sid: string, p: Partial<StickerPlacement>) => draft.current?.(m.stickers.map((s) => (s.id === sid ? { ...s, ...p } : s)));
  // The sticker is drawn on the tape as it moves, so it bends over the edges while you hold it.
  const dragSticker = (e: React.PointerEvent, s: StickerPlacement, el: HTMLElement) => {
    setPicked(s.id);
    const r = box.current!.getBoundingClientRect();
    const g = grabPoint(e, el);
    let pos: { x: number; y: number } | null = null;
    const from = { x: e.clientX, y: e.clientY };
    const move = (ev: PointerEvent) => {
      if (!pos && Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < 3) return;
      pos = { x: Math.min(1.02, Math.max(-0.02, (ev.clientX - g.x - r.left) / r.width)), y: Math.min(1.02, Math.max(-0.02, (ev.clientY - g.y - r.top) / r.height)) };
      el.style.left = `${pos.x * 100}%`;
      el.style.top = `${pos.y * 100}%`;
      drafted(s.id, pos);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (pos) setSticker(s.id, pos);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  const addSticker = (art: string, at?: { x: number; y: number }) => {
    const s: StickerPlacement = { id: uid(), art, surface: "tape", x: at?.x ?? 0.15 + Math.random() * 0.7, y: at?.y ?? 0.72 + Math.random() * 0.2, size: 150, rot: at ? 0 : Math.round(Math.random() * 30 - 15) };
    update({ stickers: [...m.stickers, s] });
    setPicked(s.id);
  };
  /** Drags a new one onto the tape, or drops it somewhere on it when just clicked. */
  const takeSticker = (e: React.PointerEvent, art: string) => {
    if (e.button !== 0) return;
    const r = box.current!.getBoundingClientRect();
    carry(e, { art, size: (150 / TAPE_W) * r.width, rot: 0, from: 34 }, (cx, cy, moved) => {
      if (!moved) return addSticker(art);
      const at = { x: (cx - r.left) / r.width, y: (cy - r.top) / r.height };
      if (at.x > -0.05 && at.x < 1.05 && at.y > -0.07 && at.y < 1.07) addSticker(art, at);
    });
  };
  const sel = m.stickers.find((s) => s.id === picked);
  const order = [...sides.a, ...sides.b].map((t) => t.id);
  const reorder = (tid: string, before: string | null) => {
    if (tid === before) return;
    const rest = m.tracks.filter((x) => x !== tid);
    const i = before ? rest.indexOf(before) : rest.length;
    update({ tracks: [...rest.slice(0, i), tid, ...rest.slice(i)] });
  };

  const sideList = (label: string, list: Track[], ms: number, over = false) => (
    <div
      className={`tape-side ${over ? "over" : ""}`}
      onDragOver={(e) => dragging && e.preventDefault()}
      onDrop={() => {
        // Dropped below the last song of this side: goes after it.
        const last = list[list.length - 1];
        const after = last ? m.tracks[m.tracks.indexOf(last.id) + 1] ?? null : null;
        if (dragging) reorder(dragging, after === dragging ? null : after);
        setDragging(null);
      }}
    >
      <div className="tape-side-head">
        <strong>{label}</strong>
        {!over && (
          <span>
            {formatDuration(ms)} of {m.side}:00
          </span>
        )}
      </div>
      {!over && (
        <div className="tape-meter">
          <i style={{ width: `${Math.min(100, (ms / (m.side * 60_000)) * 100)}%`, background: m.shell }} />
        </div>
      )}
      {list.map((t) => {
        const meta = effectiveMeta(t);
        return (
          <div
            key={t.id}
            data-song={t.id}
            className={`tape-song ${nowId === t.id && here ? "on" : ""} ${dragging === t.id ? "dragging" : ""}`}
            draggable
            onDragStart={(e) => (e.dataTransfer.setData("text/plain", t.id), (e.dataTransfer.effectAllowed = "move"), setDragging(t.id))}
            onDragEnd={() => setDragging(null)}
            onDragOver={(e) => dragging && (e.preventDefault(), e.stopPropagation())}
            onDrop={(e) => (e.stopPropagation(), dragging && reorder(dragging, t.id), setDragging(null))}
            onDoubleClick={() => playList(`tape:${m.id}`, order, t.id)}
          >
            <Cover url={meta.coverUrl} seed={t.id} size={36} />
            <div>
              <strong>{meta.title}</strong>
              <span>{meta.artists.join(", ")}</span>
            </div>
            <time>{formatDuration(lengthOf(t))}</time>
            <IconButton icon="close" label="Take off the tape" size={14} onClick={() => update({ tracks: m.tracks.filter((x) => x !== t.id) })} />
          </div>
        );
      })}
      {!list.length && <p className="tape-none">{label === "Side A" ? "Search below to add songs." : "Fills up after side A."}</p>}
    </div>
  );

  return (
    <div className="view tape-view" style={{ ["--shell" as any]: m.shell }}>
      <div className="tape-top">
        <input className="tape-name" value={m.name} maxLength={80} onChange={(e) => update({ name: e.target.value })} aria-label="Mixtape name" />
        <div className="tape-top-actions">
          <button className="big-play" disabled={!order.length} title={here && playing ? "Pause" : "Play"} onClick={() => (here ? toggle() : playList(`tape:${m.id}`, order))}>
            <Icon name={here && playing ? "pause" : "play"} size={24} />
          </button>
          <button className="btn outline" disabled={!order.length} onClick={() => setExporting(true)}>
            <Icon name="video" size={18} /> Export video
          </button>
          <IconButton icon="more" label="More options" size={24} onClick={(e) => openMenu(e, [{ label: "Delete mixtape", icon: "trash", danger: true, onClick: () => confirmDelete(m, true) }])} />
        </div>
      </div>

      <div className="tape-desk">
        <div className={`tape-box tool-${tool}`} ref={box}>
          <TapeCanvas m={m} live={live} draft={draft} />
          {tool === "pen" && (
            <div
              className="tape-write"
              style={{ left: `${WRITE.x / 10}%`, top: `${(WRITE.y / TAPE_H) * 100}%`, width: `${WRITE.w / 10}%`, height: `${(WRITE.h / TAPE_H) * 100}%` }}
              onPointerDown={write}
              onPointerMove={writeOn}
              onPointerUp={writeEnd}
              onPointerCancel={writeEnd}
            >
              {!m.strokes.length && !m.typed && !live && <span>Write here</span>}
            </div>
          )}
          {tool === "stick" && (
            <div className="tape-stickers" onPointerDown={() => setPicked(null)}>
              {m.stickers.map((s) => (
                <StickerItem
                  key={s.id}
                  x={s}
                  unit={(n) => `${n / 10}%`}
                  min={50}
                  max={420}
                  live
                  selected={picked === s.id}
                  onGrab={(e, el) => dragSticker(e, s, el)}
                  onDraft={(p) => drafted(s.id, p)}
                  onPatch={(p) => setSticker(s.id, p)}
                  onPeel={() => update({ stickers: m.stickers.filter((x) => x.id !== s.id) })}
                />
              ))}
            </div>
          )}
        </div>

        <div className="tape-tools">
          <div className="seg">
            <button className={tool === "pen" ? "on" : ""} onClick={() => setTool("pen")}>
              Label
            </button>
            <button className={tool === "stick" ? "on" : ""} onClick={() => setTool("stick")}>
              Stickers
            </button>
          </div>
          {tool === "pen" ? (
            <>
              <div className="tape-row">
                {PENS.map((c) => (
                  <button key={c} className={`pen-dot ${pen === c ? "on" : ""}`} style={{ background: c }} onClick={() => setPen(c)} aria-label="Marker color" />
                ))}
              </div>
              <label className="tape-range">
                Tip
                <input type="range" min={12} max={40} value={width} onChange={(e) => setWidth(Number(e.target.value))} />
              </label>
              <div className="tape-row">
                <button className="btn outline small" disabled={!m.strokes.length} onClick={() => update({ strokes: m.strokes.slice(0, -1) })}>
                  Undo
                </button>
                <button className="btn plain small" disabled={!m.strokes.length && !m.typed} onClick={() => update({ strokes: [], typed: undefined })}>
                  Clear
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="tape-sticker-grid">
                <button className="sticker-import" title="Import your own" onClick={() => importStickers()}>
                  <Icon name="plus" size={18} />
                </button>
                {[...imports].reverse().concat(STICKER_IDS).map((art) => {
                  const own = imports.includes(art);
                  return (
                    <div key={art} className="sticker-pick" onPointerDown={(e) => takeSticker(e, art)} onContextMenu={own ? (e) => importedMenu(e, art) : undefined} title={own ? "Your sticker" : undefined}>
                      <img src={stickerSrc(art)} alt="" draggable={false} />
                      {own && (
                        <button className="sticker-del" title="Delete from your stickers" aria-label="Delete from your stickers" onPointerDown={(e) => e.stopPropagation()} onClick={() => removeImported(art)}>
                          <Icon name="trash" size={11} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
              {sel && (
                <>
                  <label className="tape-range">
                    Size
                    <input type="range" min={50} max={420} value={sel.size} onChange={(e) => setSticker(sel.id, { size: Number(e.target.value) })} />
                  </label>
                  <label className="tape-range">
                    Turn
                    <input type="range" min={-180} max={180} value={sel.rot} onChange={(e) => setSticker(sel.id, { rot: Number(e.target.value) })} />
                  </label>
                  <button className="btn outline small" onClick={() => (peelFx(sel.id), update({ stickers: m.stickers.filter((s) => s.id !== sel.id) }))}>
                    Peel off
                  </button>
                </>
              )}
            </>
          )}
          <div className="tape-row shells">
            {SHELLS.map((c) => (
              <button key={c} className={`pen-dot square ${m.shell === c ? "on" : ""}`} style={{ background: c }} onClick={() => update({ shell: c })} aria-label="Cassette color" />
            ))}
          </div>
          <label className="tape-range">
            Tape
            <Select label="Tape length" value={m.side} onChange={(side) => update({ side })} options={SIDES.map((s) => ({ value: s, label: `${s * 2} min (${s} per side)` }))} />
          </label>
        </div>
      </div>

      <div className="tape-sides" ref={lists}>
        {sideList("Side A", sides.a, sides.aMs)}
        {sideList("Side B", sides.b, sides.bMs)}
      </div>
      {sides.over.length > 0 && sideList("Doesn't fit", sides.over, 0, true)}

      <div className="tape-add">
        <div className="table-filter">
          <Icon name="search" size={16} />
          <input placeholder="Add songs from your library" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {results.map((t) => {
          const meta = effectiveMeta(t);
          return (
            <button key={t.id} className="tape-song add" onClick={() => update({ tracks: [...m.tracks, t.id] })}>
              <Cover url={meta.coverUrl} seed={t.id} size={36} />
              <div>
                <strong>{meta.title}</strong>
                <span>{meta.artists.join(", ")}</span>
              </div>
              <time>{formatDuration(lengthOf(t))}</time>
              <Icon name="plus" size={18} />
            </button>
          );
        })}
      </div>
      {exporting && <ExportVideo m={m} onClose={() => setExporting(false)} />}
    </div>
  );
}

function ExportVideo({ m, onClose }: { m: Mixtape; onClose: () => void }) {
  const [opts, setOpts] = useState<VideoOptions>({ shape: "wide", clip: 12 });
  const [progress, setProgress] = useState<number | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const s = sidesOf(m);
  const songs = [...s.a, ...s.b];
  const secs = songs.reduce((a, t) => a + (opts.clip ? Math.min(opts.clip, lengthOf(t) / 1000) : lengthOf(t) / 1000), 6);
  const start = async () => {
    setProgress(0);
    try {
      const path = await exportVideo(m, opts, setProgress);
      setSaved(path);
    } catch (e) {
      if (errText(e) !== "cancelled") toast(`Couldn't make the video: ${errText(e)}`, "error");
    }
    setProgress(null);
  };
  const close = () => {
    if (progress !== null) cancelVideo();
    onClose();
  };
  return (
    <Modal
      title="Export as a video"
      width={460}
      onClose={close}
      footer={
        saved ? (
          <>
            <button className="btn plain" onClick={() => revealItemInDir(saved)}>
              Show in folder
            </button>
            <button className="btn primary" onClick={onClose}>
              Done
            </button>
          </>
        ) : (
          <>
            <button className="btn plain" onClick={close}>
              Cancel
            </button>
            <button className="btn primary" disabled={progress !== null} onClick={start}>
              {progress !== null ? `Making it… ${Math.round(progress * 100)}%` : "Export"}
            </button>
          </>
        )
      }
    >
      {saved ? (
        <p>Saved to your Downloads folder as {saved.split(/[\\/]/).pop()}.</p>
      ) : (
        <div className={`video-opts ${progress !== null ? "busy" : ""}`}>
          <div className="shape-picks">
            {(["wide", "tall"] as const).map((k) => (
              <button key={k} className={opts.shape === k ? "on" : ""} onClick={() => setOpts({ ...opts, shape: k })}>
                <i className={k} />
                {k === "wide" ? "Landscape" : "Portrait"}
              </button>
            ))}
          </div>
          <div className="seg">
            <button className={opts.clip ? "on" : ""} onClick={() => setOpts({ ...opts, clip: 12 })}>
              A bit of each song
            </button>
            <button className={!opts.clip ? "on" : ""} onClick={() => setOpts({ ...opts, clip: null })}>
              The whole tape
            </button>
          </div>
          <p className="form-hint">
            {plural(songs.length, "song")}, about {formatDuration(secs * 1000)} long. The tape drops in, the stickers go on, and the label writes itself as the first song plays.
          </p>
          {progress !== null && (
            <div className="tape-meter">
              <i style={{ width: `${progress * 100}%`, background: m.shell }} />
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
