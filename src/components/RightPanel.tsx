import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useRef, useState } from "react";
import { isLiked, toggleLike } from "../actions";
import { getArtistInfo, type ArtistInfo } from "../artist";
import { Icon } from "../icons";
import { effectiveMeta, formatDuration, resolveImage, trackDuration } from "../meta";
import { getAudio, jumpTo, seek } from "../player";
import { getTrack, navigate, openMenu, updateSettings, useCurrentTrack, useStore } from "../store";
import { Cover, IconButton } from "./common";
import { activeLine, useLyrics } from "./LyricsView";
import { goToPlaying, nowPlayingDragProps } from "../nav";

function contextName(contextId: string | null, playlists: { id: string; name: string }[]): string {
  if (!contextId) return "Now playing";
  if (contextId === "all") return "All Songs";
  if (contextId === "queue") return "Queue";
  if (contextId === "search") return "Search";
  if (contextId === "recap") return "Your Recap";
  if (contextId === "discover") return "Discover Weekly";
  if (contextId.startsWith("mix:")) return `Daily Mix ${String(Number(contextId.slice(4)) + 1).padStart(2, "0")}`;
  if (contextId.startsWith("album:")) return "Album";
  return playlists.find((p) => p.id === contextId)?.name ?? "Now playing";
}

function LyricsCard() {
  const track = useCurrentTrack();
  const position = useStore((s) => s.player.position);
  const { lyrics, loading } = useLyrics(track);
  const box = useRef<HTMLDivElement>(null);
  // Once you scroll the card yourself it stops following the song, until the next song.
  const userScrolled = useRef(false);
  useEffect(() => {
    userScrolled.current = false;
  }, [track?.id]);
  const cur = lyrics ? activeLine(lyrics, position, track?.lyricsOffset ?? 0) : -1;

  // Synced lyrics: keep the current line at the top.
  useEffect(() => {
    const el = box.current;
    if (!el || !lyrics?.synced || cur < 0 || userScrolled.current) return;
    const line = el.children[cur] as HTMLElement | undefined;
    if (line) el.scrollTo({ top: Math.max(0, line.offsetTop - 2), behavior: "smooth" });
  }, [cur, lyrics]);

  // Lyrics without timestamps: scroll through them as the song plays.
  useEffect(() => {
    const el = box.current;
    if (!el || !lyrics || lyrics.synced || !lyrics.plain) return;
    let raf = 0;
    const step = () => {
      const a = getAudio();
      const d = a.duration;
      if (!userScrolled.current && Number.isFinite(d) && d > 0) {
        // A little intro and outro without words: start after 6% and finish at 92% of the song.
        const p = Math.min(1, Math.max(0, (a.currentTime / d - 0.06) / 0.86));
        const target = p * (el.scrollHeight - el.clientHeight);
        el.scrollTop += (target - el.scrollTop) * 0.12;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [lyrics]);

  if (!track || loading || !lyrics || lyrics.instrumental) return null;
  const synced = !!lyrics.synced;
  const lines = synced ? lyrics.synced!.map((l) => ({ text: l.text, time: l.time })) : (lyrics.plain ?? "").split("\n").map((text) => ({ text, time: -1 }));
  return (
    <div className="np-card np-lyrics">
      <div className="np-card-head">
        <strong>Lyrics</strong>
        <button className="link-btn" onClick={() => navigate({ kind: "lyrics" })}>
          Show lyrics
        </button>
      </div>
      <div
        className={`np-lyrics-lines ${synced ? "synced" : ""}`}
        ref={box}
        onWheel={() => (userScrolled.current = true)}
        onPointerDown={(e) => e.target === e.currentTarget && (userScrolled.current = true)}
      >
        {lines.map((l, i) => (
          <p key={i} className={`${synced && i === cur ? "on" : ""} ${synced && i < cur ? "past" : ""}`} onClick={synced ? () => seek(Math.max(0, l.time + (track?.lyricsOffset ?? 0))) : undefined}>
            <span>{l.text || "\u2022 \u2022 \u2022"}</span>
          </p>
        ))}
      </div>
    </div>
  );
}

function ArtistCard({ name, fallbackImage, title, album }: { name: string; fallbackImage?: string; title?: string; album?: string }) {
  const [info, setInfo] = useState<ArtistInfo | null | undefined>(undefined);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    let alive = true;
    setInfo(undefined);
    setExpanded(false);
    getArtistInfo(name, { title, album })
      .then((i) => alive && setInfo(i))
      .catch(() => alive && setInfo(null));
    return () => {
      alive = false;
    };
  }, [name]);
  if (info === undefined) {
    return (
      <div className="np-card np-artist loading">
        <div className="np-card-head">
          <strong>About the artist</strong>
        </div>
        <Icon name="spinner" size={18} />
      </div>
    );
  }
  if (!info) return null;
  // No photo: use the album cover instead.
  const image = info.image ?? resolveImage(fallbackImage);
  return (
    <div className="np-card np-artist">
      <div className={`np-artist-hero ${image ? "" : "no-image"}`} style={image ? { backgroundImage: `url("${image}")` } : undefined}>
        <strong>About the artist</strong>
      </div>
      <div className="np-artist-body">
        <div className="np-artist-name">{info.name}</div>
        {info.description && <div className="np-artist-desc">{info.description}</div>}
        <p className={`np-artist-bio ${expanded ? "open" : ""}`} onClick={() => setExpanded((v) => !v)}>
          {info.extract}
        </p>
        <button className="link-btn" onClick={() => openUrl(info.url)}>
          Read more on {info.source}
        </button>
      </div>
    </div>
  );
}

function NowPlaying() {
  const player = useStore((s) => s.player);
  const playlists = useStore((s) => s.library.playlists);
  const library = useStore((s) => s.library);
  const artistInfo = useStore((s) => s.settings.artistInfo);
  const track = useCurrentTrack();
  const nextTrack = getTrack(player.queue[player.index + 1]);

  if (!track) {
    return (
      <div className="np-empty">
        <Icon name="note" size={40} />
        <p>Nothing playing</p>
        <small>Pick a downloaded song to start listening.</small>
      </div>
    );
  }
  const m = effectiveMeta(track);
  const liked = isLiked(library, track.id);
  const nm = nextTrack ? effectiveMeta(nextTrack) : null;

  return (
    <div className="np-body">
      <div {...nowPlayingDragProps(track.id)}>
        <Cover url={m.coverUrl} seed={track.id} size={0} radius={8} className="np-cover" />
      </div>
      <div className="np-title-row">
        <div className="np-titles">
          <button className="np-title link-title" onClick={goToPlaying} title="Go to where this is playing from" {...nowPlayingDragProps(track.id)}>
            {m.title}
          </button>
          <div className="np-artist-line">{m.artists.join(", ")}</div>
        </div>
        {track.status === "downloaded" && <Icon name="downloaded" size={18} className="accent" title="Downloaded" />}
        <IconButton icon={liked ? "heart" : "heartOutline"} label={liked ? "Remove from Liked Songs" : "Save to Liked Songs"} active={liked} onClick={() => toggleLike([track.id])} size={20} />
      </div>

      <LyricsCard />
      {artistInfo && m.artists[0] && <ArtistCard name={m.artists[0]} fallbackImage={m.coverUrl} title={m.title} album={m.album} />}

      <div className="np-card">
        <div className="np-card-head">
          <strong>Credits</strong>
        </div>
        {m.artists.map((a, i) => (
          <div key={a} className="np-credit">
            <span>{a}</span>
            <small>{i === 0 ? "Main Artist" : "Featured Artist"}</small>
          </div>
        ))}
        {m.albumArtist && !m.artists.includes(m.albumArtist) && (
          <div className="np-credit">
            <span>{m.albumArtist}</span>
            <small>Album Artist</small>
          </div>
        )}
        {(m.album || m.year) && (
          <div className="np-credit">
            <span>{m.album || "Unknown album"}</span>
            <small>Album{m.year ? ` · ${m.year}` : ""}</small>
          </div>
        )}
        {track.match && (
          <div className="np-credit">
            <span>{track.match.title}</span>
            <small>Audio source{track.match.channel ? ` · ${track.match.channel}` : ""}</small>
          </div>
        )}
      </div>

      {nextTrack && nm && (
        <div className="np-card">
          <div className="np-card-head">
            <strong>Next in queue</strong>
            <button className="link-btn" onClick={() => updateSettings({ rightPanel: "queue" })}>
              Open queue
            </button>
          </div>
          <button className="queue-item" onClick={() => jumpTo(player.index + 1)}>
            <Cover url={nm.coverUrl} seed={nextTrack.id} size={44} />
            <div className="queue-text">
              <span>{nm.title}</span>
              <small>{nm.artists.join(", ")}</small>
            </div>
          </button>
        </div>
      )}
      <button className="np-context" onClick={goToPlaying}>
        Playing from {contextName(player.contextId, playlists)}
      </button>
    </div>
  );
}

function Queue() {
  const player = useStore((s) => s.player);
  const tracks = useStore((s) => s.library.tracks);
  const streams = useStore((s) => s.streams);
  const playlists = useStore((s) => s.library.playlists);
  const current = tracks[player.queue[player.index]] ?? streams[player.queue[player.index]];
  const upcoming = player.queue.slice(player.index + 1).map((id, i) => ({ id, i: player.index + 1 + i }));

  const row = (id: string, index: number, isCurrent = false) => {
    const t = tracks[id] ?? streams[id];
    if (!t) return null;
    const m = effectiveMeta(t);
    return (
      <button
        key={`${id}-${index}`}
        className={`queue-item ${isCurrent ? "current" : ""}`}
        onClick={() => !isCurrent && jumpTo(index)}
        onContextMenu={(e) => {
          e.preventDefault();
          openMenu(e, [{ label: "Play now", icon: "play", onClick: () => jumpTo(index) }]);
        }}
      >
        <Cover url={m.coverUrl} seed={t.id} size={44} />
        <div className="queue-text">
          <span>{m.title}</span>
          <small>{m.artists.join(", ")}</small>
        </div>
        <small className="queue-dur">{formatDuration(trackDuration(t))}</small>
      </button>
    );
  };

  return (
    <div className="np-body">
      {current ? (
        <>
          <h3 className="queue-heading">Now playing</h3>
          {row(player.queue[player.index], player.index, true)}
          <h3 className="queue-heading">Next from: {contextName(player.contextId, playlists)}</h3>
          {upcoming.length ? upcoming.map((u) => row(u.id, u.i)) : <p className="queue-empty">Nothing else queued.</p>}
        </>
      ) : (
        <div className="np-empty">
          <Icon name="queue" size={40} />
          <p>Your queue is empty</p>
          <small>Right-click a song and choose Add to queue.</small>
        </div>
      )}
    </div>
  );
}

export function RightPanel() {
  const panel = useStore((s) => s.settings.rightPanel);
  const player = useStore((s) => s.player);
  const playlists = useStore((s) => s.library.playlists);
  if (panel === "none") return null;
  return (
    <aside className="panel right-panel">
      <header className="right-head">
        <strong>{panel === "queue" ? "Queue" : contextName(player.contextId, playlists)}</strong>
        <IconButton icon="close" label="Close" size={18} onClick={() => updateSettings({ rightPanel: "none" })} />
      </header>
      <div className="right-scroll">{panel === "queue" ? <Queue /> : <NowPlaying />}</div>
    </aside>
  );
}
