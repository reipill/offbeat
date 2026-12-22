import { WearLayer } from "./Plugged";
import { ArtistLinks } from "./ArtistView";
import { useEffect, useMemo, useRef, useState } from "react";
import { createLocalPlaylist, importMusic, installDownloadTools, syncEverything } from "../actions";
import { libraryAlbums, onGenres, type AlbumInfo } from "../albums";
import { Icon } from "../icons";
import { effectiveMeta, plural } from "../meta";
import { dailyMixes, loadDiscover, type Mix } from "../mixes";
import { playList, playSingle } from "../player";
import { deleteRecap, officialRecap, recapSeason } from "../recap";
import { lifetimeTrackMs } from "../stats";
import { navigate, openMenu, set, useStore } from "../store";
import type { Recap, RecentItem } from "../types";
import { AlbumCard, Card, DiscoverArt, MixArt, PlaylistArt, PlaylistCard, Shelf } from "./Cards";
import { Cover, IconButton, useCoverColor } from "./common";
import { useDiscover } from "./Collections";
import { CupcakeButton } from "./CupcakeButton";

function useGenreVersion() {
  const [v, setV] = useState(0);
  useEffect(() => onGenres(() => setV((x) => x + 1)), []);
  return v;
}

// ------------------------------------------------------------------ hero

function AlbumHero({ album }: { album: AlbumInfo }) {
  const color = useCoverColor(album.cover, album.key);
  return (
    <div className="hero" style={{ ["--hero" as any]: color }}>
      <div className="hero-art" onClick={() => navigate({ kind: "album", key: album.key })}>
        <Cover url={album.cover} seed={album.key} size={0} radius={0} className="fill" />
      </div>
      <div className="hero-body">
        <div className="hero-kicker">
          <Cover url={album.cover} seed={album.key} size={44} />
          <div>
            <strong>{album.artist}</strong>
            <span>Album{album.year ? ` · ${album.year}` : ""}</span>
          </div>
        </div>
        <h2 className="hero-title" onClick={() => navigate({ kind: "album", key: album.key })}>
          {album.name}
        </h2>
        <div className="hero-actions">
          <button className="btn primary pill" onClick={() => playList(`album:${album.key}`, album.trackIds)}>
            Listen now
          </button>
          <IconButton
            icon="more"
            label="More options"
            onClick={(e) => openMenu(e, [{ label: "Go to album", icon: "note", onClick: () => navigate({ kind: "album", key: album.key }) }])}
          />
        </div>
      </div>
    </div>
  );
}

function RecapHero({ recap }: { recap: Recap }) {
  return (
    <div className="hero recap-hero">
      <div className="hero-art recap-hero-art" onClick={() => set({ recapOpen: recap })}>
        <span className="rr-shape a" />
        <span className="rr-shape b" />
        <span className="rr-shape c" />
        <div className="rr-year">{recap.year}</div>
      </div>
      <div className="hero-body">
        <div className="hero-kicker">
          <div>
            <strong>Your {recap.year} Recap</strong>
            <span>Announcement</span>
          </div>
        </div>
        <h2 className="hero-title" onClick={() => set({ recapOpen: recap })}>
          Your year in music is here
        </h2>
        <div className="hero-actions">
          <button className="btn primary pill" onClick={() => set({ recapOpen: recap })}>
            View recap
          </button>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ cards from history

function MixCard({ mix }: { mix: Mix }) {
  return (
    <Card
      art={<MixArt mix={mix} />}
      title={mix.title}
      sub={mix.artists.slice(0, 3).join(", ") + (mix.artists.length > 3 ? " and more" : "")}
      onClick={() => navigate({ kind: "mix", index: mix.index })}
      onPlay={() => playList(`mix:${mix.index}`, mix.trackIds)}
    />
  );
}

function DiscoverCard() {
  const d = useDiscover();
  return (
    <Card
      art={<DiscoverArt />}
      title="Discover Weekly"
      sub={d.loading ? "Finding new music…" : d.items.length ? "New music picked from what you listen to" : "New music, refreshed every Monday"}
      onClick={() => navigate({ kind: "discover" })}
      onPlay={d.items.length ? () => playList("discover", d.items.map((c) => `yt:${c.videoId}`)) : undefined}
    />
  );
}

function useRecentCard() {
  const library = useStore((s) => s.library);
  const albums = libraryAlbums(library);
  const mixes = dailyMixes(library);
  return (r: RecentItem) => {
    switch (r.kind) {
      case "playlist": {
        const p = library.playlists.find((x) => x.id === r.id);
        return p ? <PlaylistCard key={`p${p.id}`} p={p} /> : null;
      }
      case "album": {
        const a = albums.get(r.id);
        return a ? <AlbumCard
            key={`a${a.key}`}
            a={a}
            sub={
              a.trackIds.length === 1 ? (
                <>
                  Single · <ArtistLinks names={[a.artist]} />
                </>
              ) : undefined
            }
          /> : null;
      }
      case "mix": {
        const m = mixes[Number(r.id)];
        return m ? <MixCard key={`m${m.index}`} mix={m} /> : null;
      }
      case "discover":
        return <DiscoverCard key="discover" />;
      case "all":
        return (
          <Card
            key="all"
            art={
              <div className="cover cover-all" style={{ width: "100%", aspectRatio: "1", borderRadius: 6 }}>
                <Icon name="songs" size={48} />
              </div>
            }
            title="All Songs"
            sub="Library"
            onClick={() => navigate({ kind: "all" })}
          />
        );
      case "track": {
        const t = library.tracks[r.id];
        if (!t || t.status !== "downloaded") return null;
        const m = effectiveMeta(t);
        return (
          <Card
            key={`t${t.id}`}
            art={<Cover url={m.coverUrl} seed={t.id} size={0} radius={6} className="fill" />}
            title={m.title}
            sub={`Song · ${m.artists.join(", ")}`}
            onClick={() => playSingle(t.id)}
            onPlay={() => playSingle(t.id)}
          />
        );
      }
    }
  };
}

// ------------------------------------------------------------------ shortcuts (the 2x4 grid)

function Shortcut({ art, title, onClick, onPlay }: { art: React.ReactNode; title: string; onClick: () => void; onPlay?: () => void }) {
  return (
    <div className="shortcut" onClick={onClick}>
      <div className="shortcut-art">{art}</div>
      <span className="shortcut-title">{title}</span>
      {onPlay && (
        <button className="shortcut-play" title={`Play ${title}`} onClick={(e) => (e.stopPropagation(), onPlay())}>
          <Icon name="play" size={18} />
        </button>
      )}
    </div>
  );
}

function Shortcuts() {
  const library = useStore((s) => s.library);
  const recent = useStore((s) => s.stats.recent);
  const albums = libraryAlbums(library);
  const items: React.ReactNode[] = [];
  const seen = new Set<string>();
  const push = (key: string, node: React.ReactNode) => {
    if (seen.has(key) || items.length >= 8) return;
    seen.add(key);
    items.push(node);
  };
  for (const r of recent) {
    if (r.kind === "playlist") {
      const p = library.playlists.find((x) => x.id === r.id);
      if (p) push(p.id, <Shortcut key={p.id} art={<PlaylistArt p={p} />} title={p.name} onClick={() => navigate({ kind: "playlist", id: p.id })} onPlay={() => playList(p.id, p.entries.map((e) => e.trackId))} />);
    } else if (r.kind === "album") {
      const a = albums.get(r.id);
      if (a) push(a.key, <Shortcut key={a.key} art={<><Cover url={a.cover} seed={a.key} size={0} radius={0} className="fill" /><WearLayer target={`a|${a.key}`} radius={0} /></>} title={a.name} onClick={() => navigate({ kind: "album", key: a.key })} onPlay={() => playList(`album:${a.key}`, a.trackIds)} />);
    }
  }
  for (const p of library.playlists) {
    push(p.id, <Shortcut key={p.id} art={<PlaylistArt p={p} />} title={p.name} onClick={() => navigate({ kind: "playlist", id: p.id })} onPlay={() => playList(p.id, p.entries.map((e) => e.trackId))} />);
  }
  if (items.length < 2) return null;
  return <div className="shortcuts">{items}</div>;
}

/** How many the "Show all" pages show. */
const MOST = 60;

/** Albums by how much you listened to their songs. */
function useEnjoyed(): AlbumInfo[] {
  const library = useStore((s) => s.library);
  const recent = useStore((s) => s.stats.recent);
  const albums = libraryAlbums(library);
  return useMemo(() => {
    const ms = lifetimeTrackMs();
    return [...albums.values()]
      .map((a) => ({ a, score: a.trackIds.reduce((s, id) => s + (ms[id] ?? 0), 0) + a.trackIds.length * 1000 }))
      .filter((x) => x.a.trackIds.length >= 1)
      .sort((x, y) => y.score - x.score)
      .slice(0, MOST)
      .map((x) => x.a);
  }, [albums, recent.length]);
}

/** Playlists and albums you haven't played in a while: ones you used to play a lot first, then ones
 *  you haven't played in a long time (or at all). */
function useJumpBack(): RecentItem[] {
  const library = useStore((s) => s.library);
  const recent = useStore((s) => s.stats.recent);
  const { playlists, tracks } = library;
  const albums = libraryAlbums(library);
  return useMemo(() => {
    const cutoff = Date.now() - 4 * 86400000;
    const lastPlayed = new Map(recent.filter((r) => r.kind === "playlist" || r.kind === "album").map((r) => [`${r.kind}:${r.id}`, r]));
    const items: { kind: "playlist" | "album"; id: string; score: number }[] = [];
    for (const p of playlists) {
      if (!p.entries.some((e) => tracks[e.trackId]?.status === "downloaded")) continue;
      const r = lastPlayed.get(`playlist:${p.id}`);
      const at = r ? new Date(r.at).getTime() : new Date(p.createdAt).getTime();
      if (at > cutoff) continue;
      items.push({ kind: "playlist", id: p.id, score: (r?.total ?? r?.count ?? 0) * 10 + (cutoff - at) / 86400000 });
    }
    for (const a of albums.values()) {
      if (a.trackIds.length < 2) continue;
      const r = lastPlayed.get(`album:${a.key}`);
      const added = Math.min(...a.trackIds.map((id) => new Date(tracks[id]?.addedAt ?? Date.now()).getTime()));
      const at = r ? new Date(r.at).getTime() : added;
      if (at > cutoff) continue;
      items.push({ kind: "album", id: a.key, score: (r?.total ?? r?.count ?? 0) * 10 + (cutoff - at) / 86400000 });
    }
    return items
      .sort((x, y) => y.score - x.score)
      .slice(0, MOST)
      .map((x) => ({ kind: x.kind, id: x.id, at: "", count: 0 }) as RecentItem);
  }, [recent, playlists, albums]);
}

const EnjoyedCard = (a: AlbumInfo) => (
  <AlbumCard
    key={a.key}
    a={a}
    sub={
      <>
        <ArtistLinks names={[a.artist]} /> · {plural(a.trackIds.length, "song")} downloaded
      </>
    }
  />
);
const madeForYou = (mixes: Mix[]) => [<DiscoverCard key="dw" />, ...mixes.map((m) => <MixCard key={m.index} mix={m} />)];

const SHELVES = { made: "Made For You", enjoyed: "Albums featuring songs you enjoy", jump: "Jump back in" };
/** All of one row of Home. */
export function ShelfView({ id }: { id: keyof typeof SHELVES }) {
  const library = useStore((s) => s.library);
  const gv = useGenreVersion();
  const recentCard = useRecentCard();
  const enjoyed = useEnjoyed();
  const jumpBack = useJumpBack();
  return (
    <div className="view shelf-view">
      <h1>{SHELVES[id]}</h1>
      <div className="card-grid">{id === "made" ? madeForYou(dailyMixes(library, gv)) : id === "enjoyed" ? enjoyed.map(EnjoyedCard) : jumpBack.map(recentCard)}</div>
    </div>
  );
}

// ------------------------------------------------------------------ home

export function HomeView() {
  const library = useStore((s) => s.library);
  const recent = useStore((s) => s.stats.recent);
  const recaps = useStore((s) => s.recaps);
  const syncing = useStore((s) => Object.values(s.syncing).some(Boolean) || !!s.sync?.syncing);
  const inGroup = useStore((s) => !!s.sync?.inGroup);
  const gv = useGenreVersion();
  const recentCard = useRecentCard();
  const playlists = library.playlists;
  const tracks = library.tracks;
  const active = Object.values(tracks).filter((t) => ["queued", "searching", "downloading", "tagging"].includes(t.status)).length;
  const failed = Object.values(tracks).filter((t) => t.status === "error").length;
  const hasSynced = playlists.some((p) => p.source.kind === "link" || p.source.kind === "api");
  const albums = libraryAlbums(library);
  const mixes = dailyMixes(library, gv);

  useEffect(() => {
    if (Object.values(tracks).some((t) => t.status === "downloaded")) loadDiscover();
  }, []);

  // Hero: the recap while it's out, otherwise a random album. Picked once per visit to Home,
  // so songs finishing downloads don't keep swapping it.
  const season = recapSeason();
  const seasonRecap = season != null ? officialRecap(season) : undefined;
  const heroKey = useRef<string | null>(null);
  if (!heroKey.current || !albums.has(heroKey.current)) {
    const list = [...albums.values()].filter((a) => a.cover);
    heroKey.current = list.length ? list[Math.floor(Math.random() * list.length)].key : null;
  }
  const heroAlbum = heroKey.current ? albums.get(heroKey.current) : undefined;

  const recentlyPlayed = recent.slice(0, 12).map(recentCard).filter(Boolean);

  const enjoyed = useEnjoyed();
  const jumpBack = useJumpBack();
  const dlTools = useStore((s) => s.dlTools);
  const toolInstall = useStore((s) => s.toolInstall);

  const myPlaylists = playlists.filter((p) => p.source.kind !== "liked");
  const sortedRecaps = [...recaps].sort((a, b) => b.year - a.year || b.createdAt.localeCompare(a.createdAt));

  return (
    <div className="view home">
      <div className="home-toolbar">
        <CupcakeButton />
        {(active > 0 || failed > 0) && (
          <div className="home-status">
            {active > 0 && (
              <span>
                <Icon name="spinner" size={16} /> {active} downloading
              </span>
            )}
            {failed > 0 && (
              <span className="err">
                <Icon name="alert" size={16} /> {failed} failed
              </span>
            )}
          </div>
        )}
        <div className="home-actions">
          {(hasSynced || inGroup) && (
            <IconButton
              icon={syncing ? "spinner" : "sync"}
              label={inGroup && hasSynced ? "Sync Spotify playlists and your devices" : inGroup ? "Sync your devices" : "Sync all playlists"}
              size={22}
              onClick={syncEverything}
              disabled={syncing}
            />
          )}
          <span data-tour="import">
            <IconButton icon="import" label="Import music from your computer" size={22} onClick={() => importMusic("files")} />
          </span>
          <button className="btn primary" data-tour="create-playlist" onClick={() => createLocalPlaylist()}>
            <Icon name="note" size={18} />
            <span>Create playlist</span>
          </button>
        </div>
      </div>

      {dlTools && (!dlTools.ytDlp || !dlTools.deno) && (
        <div className="tools-banner">
          <Icon name="download" size={20} />
          <div>
            <strong>Get the download tools</strong>
            <small>
              {toolInstall?.error
                ? `Couldn't download: ${toolInstall.error}`
                : toolInstall
                  ? `Downloading ${toolInstall.tool === "deno" ? "Deno" : "yt-dlp"}${toolInstall.total ? ` · ${Math.round((toolInstall.received / toolInstall.total) * 100)}%` : "…"}`
                  : "Offbeat uses yt-dlp and Deno (free, about 60 MB) to download and stream songs. One click, nothing to set up."}
            </small>
          </div>
          <button className="btn primary small" disabled={!!toolInstall && !toolInstall.error} onClick={() => installDownloadTools()}>
            {toolInstall && !toolInstall.error ? <Icon name="spinner" size={14} /> : null}
            {toolInstall?.error ? "Try again" : toolInstall ? "Downloading" : "Download"}
          </button>
        </div>
      )}

      {seasonRecap ? <RecapHero recap={seasonRecap} /> : heroAlbum ? <AlbumHero album={heroAlbum} /> : null}

      {playlists.length <= 1 && Object.keys(tracks).length === 0 ? (
        <div className="home-empty">
          <Icon name="note" size={48} />
          <h2>Nothing here yet</h2>
          <p>Import music from your computer or create a playlist. Right-click a playlist in Your Library to sync it with a Spotify playlist.</p>
          <div className="form-actions center">
            <button className="btn outline" onClick={() => importMusic("files")}>
              Import music
            </button>
            <button className="btn primary" onClick={() => createLocalPlaylist()}>
              Create playlist
            </button>
          </div>
        </div>
      ) : (
        <>
          <Shortcuts />
          <Shelf title={SHELVES.made} onShowAll={() => navigate({ kind: "shelf", id: "made" })}>
            {madeForYou(mixes)}
          </Shelf>
          <Shelf title="Your playlists" onShowAll={() => navigate({ kind: "library" })}>
            {myPlaylists.map((p) => (
              <PlaylistCard key={p.id} p={p} />
            ))}
          </Shelf>
          <Shelf title="Recently played" onShowAll={() => navigate({ kind: "recent" })}>{recentlyPlayed}</Shelf>
          <Shelf title={SHELVES.enjoyed} onShowAll={() => navigate({ kind: "shelf", id: "enjoyed" })}>
            {enjoyed.map(EnjoyedCard)}
          </Shelf>
          <Shelf title={SHELVES.jump} onShowAll={() => navigate({ kind: "shelf", id: "jump" })}>{jumpBack.map(recentCard).filter(Boolean)}</Shelf>
          <Shelf title="Your Recaps">
            {sortedRecaps.map((r) => (
              <Card
                key={r.id}
                art={
                  <div className="recap-card-art">
                    <span className="rr-shape a" />
                    <span className="rr-shape b" />
                    <div className="rr-year">{r.year}</div>
                    {r.dev && <span className="dev-badge">Dev</span>}
                  </div>
                }
                title={`${r.year} Recap`}
                sub={r.dev ? `Preview made ${new Date(r.createdAt).toLocaleDateString()}` : `${Math.round(r.totalMs / 60000).toLocaleString()} minutes`}
                onClick={() => set({ recapOpen: r })}
                onContextMenu={
                  r.dev
                    ? (e) => (e.preventDefault(), openMenu(e, [{ label: "Delete recap", icon: "trash", danger: true, onClick: () => deleteRecap(r.id) }]))
                    : undefined
                }
              />
            ))}
          </Shelf>
          {sortedRecaps.some((r) => r.dev) && <p className="form-hint home-foot">Right-click a Dev recap to delete it.</p>}
        </>
      )}
    </div>
  );
}

