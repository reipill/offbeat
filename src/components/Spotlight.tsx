// Spotlight-style "Add song": your library first, then YouTube results, or paste a link.
import { useEffect, useMemo, useRef, useState } from "react";
import { addSongFromSpotifyLink, addSongFromYoutube, addToPlaylist } from "../actions";
import { api, errText } from "../api";
import { Icon } from "../icons";
import { effectiveMeta, formatDuration, trackDuration } from "../meta";
import { videoIdFromUrl } from "../sources";
import { set, toast, useStore } from "../store";
import type { MatchCandidate, Track } from "../types";
import { Cover } from "./common";
import { matcher } from "../fuzzy";

type Item =
  | { kind: "link"; url: string }
  | { kind: "local"; track: Track }
  | { kind: "online"; c: MatchCandidate };

const close = () => set({ dialog: null });

export function Spotlight({ playlistId }: { playlistId?: string }) {
  const playlist = useStore((s) => s.library.playlists.find((p) => p.id === playlistId));
  const tracks = useStore((s) => s.library.tracks);
  const ytDlp = useStore((s) => s.settings.ytDlpPath);
  const [q, setQ] = useState("");
  const [online, setOnline] = useState<MatchCandidate[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState(0);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<Set<string>>(new Set());
  const listRef = useRef<HTMLDivElement>(null);
  const text = q.trim();
  const isLink = /^https?:\/\//i.test(text) || /^spotify:/.test(text);

  const inPlaylist = useMemo(() => new Set(playlist?.entries.map((e) => e.trackId) ?? []), [playlist]);

  // Songs already in the library come first.
  const local = useMemo(() => {
    if (!text || isLink) return [];
    const match = matcher(text);
    if (!match) return [];
    return Object.values(tracks)
      .map((t) => {
        const m = effectiveMeta(t);
        return { t, score: match(`${m.artists.join(" ")} ${m.title} ${m.album}`) };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || Number(b.t.status === "downloaded") - Number(a.t.status === "downloaded"))
      .slice(0, 6)
      .map((x) => x.t);
  }, [text, isLink, tracks]);

  // Then YouTube, after a short pause in typing.
  useEffect(() => {
    setOnline(null);
    setError(null);
    if (isLink || text.length < 3) return;
    let alive = true;
    const id = window.setTimeout(async () => {
      setSearching(true);
      try {
        const r = await api.searchMatches({ search: text, title: text.split(/\s[-–]\s/).pop() ?? text, artists: [], durationMs: null }, ytDlp, 8);
        if (alive) setOnline(r);
      } catch (e) {
        if (alive) setError(errText(e));
      } finally {
        if (alive) setSearching(false);
      }
    }, 550);
    return () => {
      alive = false;
      window.clearTimeout(id);
    };
  }, [text, isLink, ytDlp]);

  const items: Item[] = useMemo(() => {
    if (isLink) return [{ kind: "link", url: text }];
    return [...local.map((track) => ({ kind: "local" as const, track })), ...(online ?? []).map((c) => ({ kind: "online" as const, c }))];
  }, [isLink, text, local, online]);

  useEffect(() => setSel(0), [text]);
  useEffect(() => {
    listRef.current?.querySelector(".spot-item.sel")?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  const keyOf = (it: Item) => (it.kind === "local" ? it.track.id : it.kind === "online" ? `yt:${it.c.videoId}` : it.url);

  const choose = async (it: Item | undefined) => {
    if (!it || busy) return;
    setError(null);
    try {
      if (it.kind === "local") {
        if (playlistId) addToPlaylist(playlistId, [it.track.id]);
        else toast("Already in your library");
      } else if (it.kind === "online") {
        addSongFromYoutube(it.c, playlistId);
      } else {
        setBusy(true);
        if (/open\.spotify\.com\/|^spotify:/.test(it.url)) {
          await addSongFromSpotifyLink(it.url, playlistId);
        } else {
          // YouTube or any other site yt-dlp understands: use that exact link.
          const vid = videoIdFromUrl(it.url);
          const r = await api.searchMatches({ search: vid ? `https://www.youtube.com/watch?v=${vid}` : it.url, title: "", artists: [], durationMs: null }, ytDlp, 1);
          const c = r[0];
          if (!c) throw new Error("Couldn't read that link.");
          addSongFromYoutube(c, playlistId);
        }
        setQ("");
      }
      setAdded((s) => new Set(s).add(keyOf(it)));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="spot-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="spot">
        <div className="spot-input">
          <Icon name={busy || searching ? "spinner" : isLink ? "link" : "search"} size={22} />
          <input
            autoFocus
            value={q}
            placeholder="artist - song"
            spellCheck={false}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") close();
              else if (e.key === "ArrowDown") (e.preventDefault(), setSel((v) => Math.min(items.length - 1, v + 1)));
              else if (e.key === "ArrowUp") (e.preventDefault(), setSel((v) => Math.max(0, v - 1)));
              else if (e.key === "Enter") (e.preventDefault(), choose(items[sel]));
            }}
          />
          {playlist && <span className="spot-target">to {playlist.name}</span>}
        </div>
        {(items.length > 0 || error || (text.length >= 3 && !isLink)) && (
          <div className="spot-list" ref={listRef}>
            {isLink && (
              <SpotRow sel={sel === 0} onHover={() => setSel(0)} onClick={() => choose(items[0])} done={added.has(text)}>
                <div className="spot-icon">
                  <Icon name="link" size={20} />
                </div>
                <div className="spot-text">
                  <strong>Add from this link</strong>
                  <small>{text}</small>
                </div>
              </SpotRow>
            )}
            {local.length > 0 && <div className="spot-section">In your library</div>}
            {local.map((t, i) => {
              const m = effectiveMeta(t);
              const already = inPlaylist.has(t.id);
              return (
                <SpotRow key={t.id} sel={sel === i} onHover={() => setSel(i)} onClick={() => choose({ kind: "local", track: t })} done={already || added.has(t.id)}>
                  <Cover url={m.coverUrl} seed={t.id} size={40} />
                  <div className="spot-text">
                    <strong>{m.title}</strong>
                    <small>
                      {m.artists.join(", ")}
                      {t.status !== "downloaded" ? " · not downloaded" : ""}
                    </small>
                  </div>
                  <span className="spot-dur">{formatDuration(trackDuration(t))}</span>
                </SpotRow>
              );
            })}
            {!isLink && text.length >= 3 && <div className="spot-section">{searching && !online ? "Searching YouTube…" : "From YouTube"}</div>}
            {online?.length === 0 && <div className="spot-empty">No results.</div>}
            {online?.map((c, j) => {
              const i = local.length + j;
              return (
                <SpotRow key={c.videoId} sel={sel === i} onHover={() => setSel(i)} onClick={() => choose({ kind: "online", c })} done={added.has(`yt:${c.videoId}`) || !!tracks[`yt:${c.videoId}`]}>
                  <Cover url={c.thumbnail} seed={c.videoId} size={40} icon="video" />
                  <div className="spot-text">
                    <strong>{c.title}</strong>
                    <small>{c.channel}</small>
                  </div>
                  <span className="spot-dur">{c.durationSec ? formatDuration(c.durationSec * 1000) : ""}</span>
                </SpotRow>
              );
            })}
            {error && (
              <div className="spot-error">
                <Icon name="alert" size={16} /> {error}
              </div>
            )}
          </div>
        )}
        <div className="spot-foot">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> choose
          </span>
          <span>
            <kbd>Enter</kbd> add
          </span>
          <span>
            <kbd>Esc</kbd> close
          </span>
        </div>
      </div>
    </div>
  );
}

function SpotRow({ sel, done, onHover, onClick, children }: { sel: boolean; done?: boolean; onHover: () => void; onClick: () => void; children: React.ReactNode }) {
  return (
    <button className={`spot-item ${sel ? "sel" : ""} ${done ? "done" : ""}`} onMouseMove={onHover} onClick={onClick}>
      {children}
      <span className="spot-add">{done ? <Icon name="check" size={18} /> : <Icon name="plus" size={18} />}</span>
    </button>
  );
}
