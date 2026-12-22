// Search bar at the top: find a downloaded song and play just that song, or jump to an album.
import { useEffect, useMemo, useRef, useState } from "react";
import { onReadings } from "../romaji";
import { libraryAlbums } from "../albums";
import { Icon } from "../icons";
import { effectiveMeta, formatDuration, trackDuration } from "../meta";
import { playSingle } from "../player";
import { navigate, useStore } from "../store";
import type { Track } from "../types";
import { Cover } from "./common";
import { matcher } from "../fuzzy";
import { loadLyricsIndex, lyricLine, searchLyrics } from "../lyricsSearch";

export function TopSearch() {
  const library = useStore((s) => s.library);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState(0);
  const [indexed, setIndexed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        input.current?.focus();
        input.current?.select();
      }
    };
    const onDown = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, []);

  // Forgiving matching: typos, missing apostrophes and accents are fine.
  // Japanese readings are worked out in the background: search again once they're there.
  const [readings, setReadings] = useState(0);
  useEffect(() => {
    const off = onReadings(() => setReadings((v) => v + 1));
    return () => void off();
  }, []);
  const found = useMemo(() => {
    const m = matcher(q);
    if (!m) return [];
    return Object.values(library.tracks)
      .filter((t) => t.status === "downloaded" && t.filePath)
      .map((t) => {
        const meta = effectiveMeta(t);
        const title = m(meta.title);
        const all = m(`${meta.title} ${meta.artists.join(" ")} ${meta.album}`);
        if (!all) return null;
        return { t, m: meta, score: all + title * 1.5 };
      })
      .filter(Boolean)
      .sort((a, b) => b!.score - a!.score || a!.m.title.localeCompare(b!.m.title))
      .slice(0, 8) as { t: (typeof library.tracks)[string]; m: ReturnType<typeof effectiveMeta> }[];
  }, [q, library.tracks, readings]);
  // Then songs with those words in their lyrics. Each shows the line.
  const songs = useMemo(() => {
    const byName: { t: Track; m: ReturnType<typeof effectiveMeta>; line: string | null }[] = found.map((x) => ({ ...x, line: lyricLine(x.t.id, q) }));
    const byLine = searchLyrics(q, new Set(found.map((x) => x.t.id)), 6).map(({ id, line }) => ({ t: library.tracks[id], m: effectiveMeta(library.tracks[id]), line }));
    return [...byName, ...byLine];
  }, [found, q, indexed]);
  const albums = useMemo(() => {
    const m = matcher(q);
    if (!m) return [];
    return [...libraryAlbums(library).values()]
      .map((a) => ({ a, score: m(`${a.name} ${a.artist}`) }))
      .filter((x) => x.score > 0)
      .sort((x, y) => y.score - x.score)
      .slice(0, 3)
      .map((x) => x.a);
  }, [q, library, readings]);

  const total = songs.length + albums.length;
  useEffect(() => setSel(0), [q]);

  const pick = (i: number) => {
    if (i < songs.length) playSingle(songs[i].t.id);
    else if (albums[i - songs.length]) navigate({ kind: "album", key: albums[i - songs.length].key });
    setOpen(false);
    input.current?.blur();
  };

  return (
    <div className={`top-search ${open && q ? "open" : ""}`} ref={box}>
      <Icon name="search" size={18} />
      <input
        ref={input}
        value={q}
        placeholder="Search songs, albums or lyrics"
        spellCheck={false}
        onFocus={() => {
          setOpen(true);
          if (!indexed) void loadLyricsIndex().then(() => setIndexed(true));
        }}
        onChange={(e) => (setQ(e.target.value), setOpen(true))}
        onKeyDown={(e) => {
          if (e.key === "Escape") (setOpen(false), input.current?.blur());
          else if (e.key === "ArrowDown") (e.preventDefault(), setSel((v) => Math.min(total - 1, v + 1)));
          else if (e.key === "ArrowUp") (e.preventDefault(), setSel((v) => Math.max(0, v - 1)));
          else if (e.key === "Enter" && total) pick(sel);
        }}
      />
      {q && (
        <button className="icon-btn" title="Clear" onClick={() => (setQ(""), input.current?.focus())}>
          <Icon name="close" size={16} />
        </button>
      )}
      <kbd className="top-search-kbd">Ctrl K</kbd>
      {open && q && (
        <div className="top-search-results">
          {total === 0 && <div className="spot-empty">No downloaded songs match.</div>}
          {songs.length > 0 && <div className="spot-section">Songs</div>}
          {songs.map(({ t, m, line }, i) => (
            <button key={t.id} className={`spot-item ${sel === i ? "sel" : ""}`} onMouseMove={() => setSel(i)} onClick={() => pick(i)}>
              <Cover url={m.coverUrl} seed={t.id} size={40} />
              <div className="spot-text">
                <strong>{m.title}</strong>
                <small>{m.artists.join(", ")}</small>
                {line && <small className="spot-line">“{line}”</small>}
              </div>
              <span className="spot-dur">{formatDuration(trackDuration(t))}</span>
              <span className="spot-add">
                <Icon name="play" size={16} />
              </span>
            </button>
          ))}
          {albums.length > 0 && <div className="spot-section">Albums</div>}
          {albums.map((a, j) => {
            const i = songs.length + j;
            return (
              <button key={a.key} className={`spot-item ${sel === i ? "sel" : ""}`} onMouseMove={() => setSel(i)} onClick={() => pick(i)}>
                <Cover url={a.cover} seed={a.key} size={40} />
                <div className="spot-text">
                  <strong>{a.name}</strong>
                  <small>Album · {a.artist}</small>
                </div>
                <span className="spot-add">
                  <Icon name="chevronRight" size={16} />
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
