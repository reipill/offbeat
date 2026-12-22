import { SongBadge } from "./Plugged";
import { libraryAlbums } from "../albums";
import { watchVideo } from "../musicVideo";
import { showsVideo } from "../sound";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useRef, useState } from "react";
import { isLiked, toggleLike } from "../actions";
import { getArtistInfo, type ArtistInfo } from "../artist";
import { Icon } from "../icons";
import { effectiveMeta, formatDuration, resolveImage, timeAgo, trackDuration } from "../meta";
import { addToQueue, getAudio, jumpTo, playList, seek } from "../player";
import { NowPlayingVideo } from "./SongVideo";
import { get, getTrack, navigate, openMenu, updateSettings, useCurrentTrack, usePlayer, useStore } from "../store";
import { Cover, IconButton } from "./common";
import { activeLine, useLyrics } from "./LyricsView";
import { goToPlaying, nowPlayingDragProps } from "../nav";
import { ArtistLinks, goToArtist } from "./ArtistView";

function contextName(contextId: string | null, playlists: { id: string; name: string }[]): string {
  if (!contextId) return "Now playing";
  if (contextId === "all") return "All Songs";
  if (contextId === "queue") return "Queue";
  if (contextId === "search") return "Search";
  if (contextId === "recap") return "Your Recap";
  if (contextId === "recent") return "Recently played";
  if (contextId.startsWith("artist:")) return contextId.slice(7);
  if (contextId === "discover") return "Discover Weekly";
  if (contextId === "mood") return get().mood?.text || "Your mood";
  if (contextId.startsWith("tape:")) return get().library.mixtapes?.find((m) => m.id === contextId.slice(5))?.name ?? "Mixtape";
  if (contextId.startsWith("mix:")) return `Daily Mix ${String(Number(contextId.slice(4)) + 1).padStart(2, "0")}`;
  if (contextId.startsWith("album:")) {
    const key = contextId.slice(6);
    const { library } = get();
    return library.savedAlbums?.find((a) => a.key === key)?.name ?? libraryAlbums(library).get(key)?.name ?? "Album";
  }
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
        <button className="np-artist-name artist-link" onClick={() => goToArtist(name)} title="Go to artist page">
          {info.name}
        </button>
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
  const player = usePlayer();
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
        {showsVideo(track) ? (
          <NowPlayingVideo t={track} />
        ) : track.video ? (
          <div className="np-hidden-video">
            <span className="press-wrap wide">
            <Cover url={m.coverUrl} seed={track.id} size={0} radius={8} className="np-cover" />
            <SongBadge id={track.id} size={30} />
          </span>
            <button className="np-video-expand" onClick={() => watchVideo(track, true)} title="Watch the music video" aria-label="Watch the music video">
              <Icon name="video" size={18} />
            </button>
          </div>
        ) : (
          <span className="press-wrap wide">
            <Cover url={m.coverUrl} seed={track.id} size={0} radius={8} className="np-cover" />
            <SongBadge id={track.id} size={30} />
          </span>
        )}
      </div>
      <div className="np-title-row">
        <div className="np-titles">
          <button className="np-title link-title" onClick={goToPlaying} {...nowPlayingDragProps(track.id)}>
            {m.title}
          </button>
          <ArtistLinks names={m.artists} className="np-artist-line" />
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

/** The queue panel: what's up next, and a "Recently played" tab. */
function QueuePanel() {
  const [tab, setTab] = useState<"queue" | "recent">("queue");
  return (
    <>
      {/* The highlight slides between the tabs, and the list slides in from that side. */}
      <div className="seg-tabs queue-tabs" data-tab={tab}>
        <span className="queue-tabs-pill" aria-hidden />
        <button className={tab === "queue" ? "on" : ""} onClick={() => setTab("queue")}>
          Queue
        </button>
        <button className={tab === "recent" ? "on" : ""} onClick={() => setTab("recent")}>
          Recently played
        </button>
      </div>
      <div key={tab} className={`queue-tab-body from-${tab === "queue" ? "left" : "right"}`}>
        {tab === "queue" ? <Queue /> : <RecentlyPlayed />}
      </div>
    </>
  );
}

/** The last songs played (newest first). Clicking one plays the list from there. */
function RecentlyPlayed() {
  const played = useStore((s) => s.stats.played);
  const tracks = useStore((s) => s.library.tracks);
  const currentId = useStore((s) => s.player.queue[s.player.index]);
  const list = (played ?? []).filter((p) => tracks[p.id]);
  if (!list.length) {
    return (
      <div className="np-empty">
        <Icon name="clock" size={40} />
        <p>Nothing played yet</p>
        <small>Songs you play show up here.</small>
      </div>
    );
  }
  const ids = list.map((p) => p.id);
  return (
    <div className="np-body">
      {list.map((p) => {
        const t = tracks[p.id];
        const m = effectiveMeta(t);
        return (
          <button
            key={p.id}
            className={`queue-item ${p.id === currentId ? "current" : ""}`}
            onClick={() => playList("recent", ids, p.id)}
            onContextMenu={(e) => {
              e.preventDefault();
              openMenu(e, [
                { label: "Play now", icon: "play", onClick: () => playList("recent", ids, p.id) },
                { label: "Add to queue", icon: "queue", onClick: () => addToQueue([p.id]) },
              ]);
            }}
          >
            <Cover url={m.coverUrl} seed={t.id} size={44} />
            <div className="queue-text">
              <span>{m.title}</span>
              <small>{m.artists.join(", ")}</small>
            </div>
            <small className="queue-dur">{timeAgo(p.at)}</small>
          </button>
        );
      })}
    </div>
  );
}

function Queue() {
  const player = usePlayer();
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
  const player = usePlayer();
  const playlists = useStore((s) => s.library.playlists);
  if (panel === "none") return null;
  return (
    <aside className="panel right-panel">
      <header className="right-head">
        {panel === "queue" ? (
          <strong>Queue</strong>
        ) : (
          // Where the song is playing from: opens that playlist, album or page.
          <button className="right-head-context" onClick={goToPlaying} disabled={player.index < 0}>
            {contextName(player.contextId, playlists)}
          </button>
        )}
        <IconButton icon="close" label="Close" size={18} onClick={() => updateSettings({ rightPanel: "none" })} />
      </header>
      <div className="right-scroll">{panel === "queue" ? <QueuePanel /> : <NowPlaying />}</div>
    </aside>
  );
}
