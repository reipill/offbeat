// Search bar at the top: find a downloaded song and play just that song, or jump to an album.
import { useEffect, useMemo, useRef, useState } from "react";
import { libraryAlbums } from "../albums";
import { Icon } from "../icons";
import { effectiveMeta, formatDuration } from "../meta";
import { playSingle } from "../player";
import { navigate, useStore } from "../store";
import { Cover } from "./common";

export function TopSearch() {
  const library = useStore((s) => s.library);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState(0);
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

  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const songs = useMemo(() => {
    if (!words.length) return [];
    return Object.values(library.tracks)
      .filter((t) => t.status === "downloaded" && t.filePath)
      .map((t) => {
        const m = effectiveMeta(t);
        const title = m.title.toLowerCase();
        const hay = `${title} ${m.artists.join(" ")} ${m.album}`.toLowerCase();
        if (!words.every((w) => hay.includes(w))) return null;
        const score = (title.startsWith(words.join(" ")) ? 3 : 0) + (title.includes(words.join(" ")) ? 1 : 0);
        return { t, m, score };
      })
      .filter(Boolean)
      .sort((a, b) => b!.score - a!.score || a!.m.title.localeCompare(b!.m.title))
      .slice(0, 8) as { t: (typeof library.tracks)[string]; m: ReturnType<typeof effectiveMeta> }[];
  }, [q, library.tracks]);
  const albums = useMemo(() => {
    if (!words.length) return [];
    return [...libraryAlbums(library).values()].filter((a) => words.every((w) => `${a.name} ${a.artist}`.toLowerCase().includes(w))).slice(0, 3);
  }, [q, library]);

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
        placeholder="What do you want to play?"
        spellCheck={false}
        onFocus={() => setOpen(true)}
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
          {songs.map(({ t, m }, i) => (
            <button key={t.id} className={`spot-item ${sel === i ? "sel" : ""}`} onMouseMove={() => setSel(i)} onClick={() => pick(i)}>
              <Cover url={m.coverUrl} seed={t.id} size={40} />
              <div className="spot-text">
                <strong>{m.title}</strong>
                <small>{m.artists.join(", ")}</small>
              </div>
              <span className="spot-dur">{formatDuration(t.source.durationMs)}</span>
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
