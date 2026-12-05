// Artist page: photo and bio, the artist's songs in the library, and their discography (from
// iTunes). Albums with nothing downloaded are shown greyed out.
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useMemo, useState } from "react";
import { libraryAlbums, norm, sameAlbumName } from "../albums";
import { onReadings } from "../romaji";
import { getArtistInfo, libraryOf, resolveArtist, type ArtistIdentity, type ArtistInfo, type DiscAlbum } from "../artist";
import { Icon } from "../icons";
import { effectiveMeta, plural } from "../meta";
import { playList } from "../player";
import { lifetimeTrackMs } from "../stats";
import { navigate, openMenu, useStore } from "../store";
import { albumMenuItems } from "./Cards";
import { AlbumCard } from "./Cards";
import { Cover, useCoverColor } from "./common";
import { Header, PlayButton } from "./PlaylistView";
import { TrackTable, type Row } from "./TrackTable";

export function ArtistView({ name }: { name: string }) {
  const library = useStore((s) => s.library);
  const [who, setWho] = useState<ArtistIdentity | null | undefined>(undefined);
  const [info, setInfo] = useState<ArtistInfo | null | undefined>(undefined);
  const [allSongs, setAllSongs] = useState(false);
  const [bioOpen, setBioOpen] = useState(false);
  // Japanese readings arrive in the background; album matching uses them.
  const [, setReadings] = useState(0);
  useEffect(() => {
    const off = onReadings(() => setReadings((v) => v + 1));
    return () => void off();
  }, []);

  useEffect(() => {
    let alive = true;
    setWho(undefined);
    setInfo(undefined);
    resolveArtist(name).then((w) => alive && setWho(w)).catch(() => alive && setWho(null));
    getArtistInfo(name).then((i) => alive && setInfo(i)).catch(() => alive && setInfo(null));
    return () => {
      alive = false;
    };
  }, [name]);

  // The artist's songs here, most listened first.
  const songs = useMemo(() => {
    const { ids } = libraryOf(name);
    const ms = lifetimeTrackMs();
    return ids
      .map((id) => library.tracks[id])
      .filter(Boolean)
      .sort((a, b) => (ms[b.id] ?? 0) - (ms[a.id] ?? 0) || effectiveMeta(a).title.localeCompare(effectiveMeta(b).title));
  }, [name, library.tracks]);
  const playable = songs.filter((t) => t.status === "downloaded").map((t) => t.id);
  const rows: Row[] = (allSongs ? songs : songs.slice(0, 10)).map((track) => ({ track }));

  // Albums in the library by this artist, matched to the discography by name.
  const mine = useMemo(() => {
    const want = norm(name);
    return [...libraryAlbums(library).values()].filter((a) => norm(a.artist) === want || a.trackIds.some((id) => effectiveMeta(library.tracks[id]).artists.some((x) => norm(x) === want)));
  }, [name, library]);
  const disc = who?.albums ?? [];
  const extra = mine.filter((a) => !disc.some((d) => sameAlbumName(d.name, a.name)));
  const albums = disc.filter((d) => d.kind === "Album");
  const singles = disc.filter((d) => d.kind !== "Album");

  const image = info?.image ?? songs.map((t) => effectiveMeta(t).coverUrl).find(Boolean);
  const color = useCoverColor(image, `artist:${name}`);
  const contextId = `artist:${name}`;

  const discCard = (d: DiscAlbum) => {
    const have = mine.find((a) => sameAlbumName(a.name, d.name));
    if (have) return <AlbumCard key={d.id} a={have} sub={`${d.year ? `${d.year} · ` : ""}${d.kind}`} />;
    // Nothing downloaded: greyed out, but it opens, so songs can be downloaded from it.
    return (
      <div
        key={d.id}
        className="card unavailable"
        title="No songs from this release are downloaded yet"
        onClick={() => navigate({ kind: "album", key: `itunes:${d.id}` })}
        onContextMenu={(e) => (e.preventDefault(), openMenu(e, albumMenuItems({ key: `itunes:${d.id}`, name: d.name, artist: name, cover: d.cover, trackIds: [] })))}
      >
        <div className="card-cover">
          <Cover url={d.cover} seed={d.id} size={0} radius={6} className="fill" />
        </div>
        <div className="card-title">{d.name}</div>
        <div className="card-sub">
          {d.year ? `${d.year} · ` : ""}
          {d.kind} · not downloaded
        </div>
      </div>
    );
  };

  return (
    <div className="view artist-view" style={{ ["--header" as any]: color }}>
      <Header
        kind="Artist"
        title={who?.name && norm(who.name) === norm(name) ? who.name : name}
        color={color}
        cover={<Cover url={image} seed={`artist:${name}`} size={208} radius={999} icon="user" className="header-cover artist-photo" />}
        subtitle={
          <>
            {(who?.genre || info?.description) && <strong>{who?.genre ?? info?.description}</strong>}
            <span>{plural(songs.length, "song")} in your library</span>
          </>
        }
      />
      <div className="view-body">
        <div className="action-bar">
          <PlayButton contextId={contextId} ids={playable} onPlay={() => playList(contextId, playable)} />
          {who === undefined && <Icon name="spinner" size={18} className="dim" />}
        </div>

        {songs.length > 0 && (
          <section className="artist-section">
            <h2>Your songs</h2>
            <TrackTable rows={rows} contextId={contextId} />
            {songs.length > 10 && (
              <button className="link-btn artist-more" onClick={() => setAllSongs((v) => !v)}>
                {allSongs ? "Show less" : `Show all ${songs.length}`}
              </button>
            )}
          </section>
        )}

        {(albums.length > 0 || extra.length > 0) && (
          <section className="artist-section">
            <h2>Albums</h2>
            <div className="card-grid">
              {albums.map(discCard)}
              {extra.map((a) => (
                <AlbumCard key={a.key} a={a} />
              ))}
            </div>
          </section>
        )}
        {singles.length > 0 && (
          <section className="artist-section">
            <h2>Singles and EPs</h2>
            <div className="card-grid">{singles.map(discCard)}</div>
          </section>
        )}
        {who && !disc.length && !extra.length && <p className="settings-note">Couldn't find this artist's other releases online.</p>}

        {info && (
          <section className="artist-section">
            <h2>About</h2>
            <div className="artist-about">
              {info.image && <img src={info.image} alt="" draggable={false} />}
              <div>
                {info.description && <div className="np-artist-desc">{info.description}</div>}
                <p className={`artist-bio ${bioOpen ? "open" : ""}`} onClick={() => setBioOpen((v) => !v)}>
                  {info.extract}
                </p>
                <button className="link-btn" onClick={() => openUrl(info.url)}>
                  Read more on {info.source}
                </button>
              </div>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

/** Opens an artist's page. */
export function goToArtist(name: string) {
  navigate({ kind: "artist", name });
}

/** Artist names as links to their pages ("A, B"). Clicks don't reach the row or card underneath. */
export function ArtistLinks({ names, className }: { names: string[]; className?: string }) {
  return (
    <span className={className}>
      {names.map((n, i) => (
        <span key={`${n}${i}`}>
          {i > 0 && ", "}
          <button
            className="artist-link"
            onClick={(e) => {
              e.stopPropagation();
              goToArtist(n);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            {n}
          </button>
        </span>
      ))}
    </span>
  );
}
