// Album, Daily Mix, Discover Weekly, library grid and folder pages.
import { useEffect, useMemo, useState } from "react";
import { addCatalogTrack, createFolder, createLocalPlaylist, importStream, renameFolder, toggleSaveAlbum } from "../actions";
import { albumTracklist, catalogAlbum, libraryAlbumNamed, libraryAlbums, normKey, sameAlbumName, type CatalogAlbum, type CatalogTrack } from "../albums";
import { Icon } from "../icons";
import { effectiveMeta, formatDuration, formatLongDuration, plural, trackDuration } from "../meta";
import { dailyMixes, getDiscover, loadDiscover, onDiscover } from "../mixes";
import { currentTrackId, playList, toggle } from "../player";
import { get, navigate, openMenu, updateSettings, useStore } from "../store";
import type { Track } from "../types";
import { ArtistLinks } from "./ArtistView";
import { Cover, IconButton, Toggle, useCoverColor } from "./common";
import { albumMenuItems, AlbumCard, AlbumDust, AlbumPageDust, Card, DiscoverArt, FolderCard, MixArt, PlaylistCard, playlistsUnder } from "./Cards";
import { useFocusRow } from "./TrackTable";
import { Header, PlayButton } from "./PlaylistView";
import { ListBadge } from "./Pressing";
import { RepairButton, WearLayer } from "./Wear";
import { buildMenu, TrackTable } from "./TrackTable";

// ------------------------------------------------------------------ album

type AlbumRow = { kind: "have"; track: Track; num: number } | { kind: "missing"; c: CatalogTrack; num: number; track?: Track };

export function AlbumView({ albumKey }: { albumKey: string }) {
  const library = useStore((s) => s.library);
  const playingId = useStore((s) => s.player.queue[s.player.index]);
  const isPlaying = useStore((s) => s.player.playing);
  // "itunes:<id>": an album from an artist's discography, maybe with nothing downloaded yet.
  const isCatalog = albumKey.startsWith("itunes:");
  const [cat, setCat] = useState<CatalogAlbum | null | undefined>(isCatalog ? undefined : null);
  useEffect(() => {
    if (!isCatalog) return;
    let alive = true;
    catalogAlbum(albumKey.slice(7)).then((c) => alive && setCat(c));
    return () => {
      alive = false;
    };
  }, [albumKey]);
  const libAlbum = libraryAlbums(library).get(albumKey) ?? (cat ? libraryAlbumNamed(cat.info.name, cat.info.artist, library) : undefined);
  const album = libAlbum ?? cat?.info;
  const [list, setList] = useState<CatalogTrack[] | null | undefined>(undefined);
  const color = useCoverColor(album?.cover, albumKey);
  const saved = useStore((s) => !!s.library.savedAlbums?.some((a) => a.key === albumKey));
  useStore((s) => s.devWear);
  const tableRef = useFocusRow(list);

  useEffect(() => {
    if (!album) return;
    if (cat) return void setList(cat.list);
    let alive = true;
    albumTracklist(album).then((l) => alive && setList(l));
    return () => {
      alive = false;
    };
  }, [albumKey, !!album, !!cat]);

  const rows: AlbumRow[] = useMemo(() => {
    if (!album) return [];
    const have = album.trackIds.map((id) => library.tracks[id]).filter(Boolean);
    if (!list) return have.map((t, i) => ({ kind: "have", track: t, num: effectiveMeta(t).trackNumber ?? i + 1 }));
    // Pair each catalog song with the downloaded song it is: best matches first, so an exact
    // name isn't taken by an earlier, looser match. Names are compared loosely (case, spacing,
    // "(Remastered)", romanized), and a matching length or track number backs a match up.
    const score = (c: CatalogTrack, t: Track) => {
      const m = effectiveMeta(t);
      const a = normKey(c.title);
      const b = normKey(m.title);
      let s = a === b ? 100 : sameAlbumName(c.title, m.title) ? 80 : Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a)) ? 40 : 0;
      if (!s) return 0;
      if (c.durationMs && Math.abs(c.durationMs - trackDuration(t)) <= 4000) s += 15;
      if (m.trackNumber && m.trackNumber === c.trackNumber) s += 10;
      return s;
    };
    const pairs: [number, number, Track][] = [];
    list.forEach((c, ci) => have.forEach((t) => {
      const sc = score(c, t);
      if (sc) pairs.push([sc, ci, t]);
    }));
    pairs.sort((x, y) => y[0] - x[0]);
    const used = new Set<string>();
    const byIndex = new Map<number, Track>();
    for (const [, ci, t] of pairs) {
      if (used.has(t.id) || byIndex.has(ci)) continue;
      used.add(t.id);
      byIndex.set(ci, t);
    }
    const out: AlbumRow[] = list.map((c, i) => {
      const match = byIndex.get(i);
      if (match) return { kind: "have", track: match, num: i + 1 };
      // A song from this album already being downloaded (or failed).
      const pending = library.tracks[`catalog:${c.catalogId}`];
      return { kind: "missing", c, num: i + 1, track: pending };
    });
    // Songs the user has that the catalog didn't list (bonus tracks, other editions).
    for (const t of have) if (!used.has(t.id)) out.push({ kind: "have", track: t, num: out.length + 1 });
    return out;
  }, [album, list, library.tracks]);

  if (!album) {
    if (isCatalog && cat === undefined) return <div className="view-empty"><Icon name="spinner" size={20} /></div>;
    return <div className="view-empty">{isCatalog ? "Couldn't load this album." : "None of this album's songs are downloaded anymore."}</div>;
  }
  const ids = rows.filter((r) => r.kind === "have").map((r) => (r as any).track.id as string);
  const total = rows.reduce((a, r) => a + (r.kind === "have" ? trackDuration(r.track) : r.c.durationMs), 0);
  const missing = rows.filter((r) => r.kind === "missing" && !r.track) as Extract<AlbumRow, { kind: "missing" }>[];
  const contextId = `album:${album.key}`;
  const menu = () => albumMenuItems({ ...album, trackIds: ids });
  const play = (id: string) => (currentTrackId() === id ? toggle() : playList(contextId, ids, id));

  return (
    <div className="view" style={{ ["--header" as any]: color }}>
      <div onContextMenu={(e) => (e.preventDefault(), openMenu(e, menu()))}>
      <Header
        kind="Album"
        title={album.name}
        over={<AlbumPageDust albumKey={album.key} />}
        color={color}
        cover={
          <>
            <Cover url={album.cover} seed={album.key} size={208} radius={6} className="header-cover" />
            <WearLayer target={`a|${album.key}`} />
            <AlbumDust albumKey={album.key} page />
            <ListBadge target={`a|${album.key}`} kind="album" id={album.key} size={34} />
          </>
        }
        subtitle={
          <>
            <strong>
              <ArtistLinks names={[album.artist]} />
            </strong>
            {album.year && <span>{album.year}</span>}
            <span>
              {list ? `${ids.length} of ${rows.length} songs downloaded` : plural(ids.length, "song")}, {formatLongDuration(total)}
            </span>
          </>
        }
      />
      </div>
      <div className="view-body">
        <div className="action-bar">
          <PlayButton contextId={contextId} ids={ids} />
          <IconButton
            icon={saved ? "checkCircle" : "plus"}
            label={saved ? "Remove from Your Library" : "Save to Your Library"}
            active={saved}
            size={28}
            className={saved ? "saved-toggle on" : "saved-toggle"}
            onClick={() => toggleSaveAlbum(album)}
          />
          <RepairButton job={{ target: `a|${album.key}`, name: album.name, cover: album.cover, seed: album.key }} />
          <IconButton icon="more" label="More options" size={26} onClick={(e) => openMenu(e, menu())} />
          {missing.length > 0 && (
            <IconButton icon="downloadCircle" label={`Download the ${plural(missing.length, "missing song")}`} size={30} onClick={() => missing.forEach((r) => addCatalogTrack(r.c))} />
          )}
          {list === undefined && <Icon name="spinner" size={18} className="dim" />}
        </div>
        <div className="track-table album-table" ref={tableRef}>
          <div className="track-row track-head">
            <span className="col-num">#</span>
            <span className="col-title">Title</span>
            <span className="col-status" />
            <span className="col-dur">
              <Icon name="clock" size={16} />
            </span>
          </div>
          {rows.map((r) => {
            if (r.kind === "have") {
              const t = r.track;
              const m = effectiveMeta(t);
              const current = playingId === t.id;
              return (
                <div
                  key={t.id}
                  data-track-id={t.id}
                  className={`track-row ${current ? "current" : ""}`}
                  onDoubleClick={() => play(t.id)}
                  onContextMenu={(e) => (e.preventDefault(), openMenu(e, buildMenu([t.id], undefined, contextId, ids)))}
                >
                  <span className="col-num">
                    <span className="num">{current && isPlaying ? <Icon name="volume" size={16} className="accent" /> : r.num}</span>
                    <button className="row-play" onClick={() => play(t.id)} aria-label="Play">
                      <Icon name={current && isPlaying ? "pause" : "play"} size={14} />
                    </button>
                  </span>
                  <span className="col-title">
                    <span className="title-text">
                      <span className="track-name">{m.title}</span>
                      <span className="track-artist">{m.artists.join(", ")}</span>
                    </span>
                  </span>
                  <span className="col-status" />
                  <span className="col-dur">{formatDuration(trackDuration(t))}</span>
                </div>
              );
            }
            const busy = r.track && ["queued", "searching", "downloading", "tagging"].includes(r.track.status);
            const failed = r.track?.status === "error";
            return (
              <div key={r.c.catalogId} className="track-row ghost">
                <span className="col-num">
                  <span className="num">{r.num}</span>
                </span>
                <span className="col-title">
                  <span className="title-text">
                    <span className="track-name">{r.c.title}</span>
                    <span className="track-artist">{r.c.artist}</span>
                  </span>
                </span>
                <span className="col-status">
                  {busy ? (
                    <span className="status busy">
                      <Icon name="spinner" size={16} />
                      <span>Downloading</span>
                    </span>
                  ) : (
                    <button className={`status ${failed ? "err" : "dim"} ghost-dl`} title={failed ? `${r.track?.error ?? "Failed"} (click to retry)` : "Download this song"} onClick={() => addCatalogTrack(r.c)}>
                      <Icon name={failed ? "alert" : "downloadCircle"} size={18} />
                      <span>{failed ? "Retry" : "Download"}</span>
                    </button>
                  )}
                </span>
                <span className="col-dur">{formatDuration(r.c.durationMs)}</span>
              </div>
            );
          })}
        </div>
        {list === null && <p className="form-hint album-note">Couldn't find this album's full tracklist, so only your downloaded songs are shown.</p>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ daily mix

export function MixView({ index }: { index: number }) {
  const library = useStore((s) => s.library);
  const [gv, setGv] = useState(0);
  useEffect(() => {
    let alive = true;
    import("../albums").then(({ onGenres }) => onGenres(() => alive && setGv((v) => v + 1)));
    return () => {
      alive = false;
    };
  }, []);
  const mix = dailyMixes(library, gv)[index];
  const color = useCoverColor(mix?.covers[0], `mix${index}`);
  if (!mix) return <div className="view-empty">This mix isn't available. Download a few more songs.</div>;
  const rows = mix.trackIds.map((id) => library.tracks[id]).filter(Boolean).map((track) => ({ track }));
  const total = rows.reduce((a, r) => a + trackDuration(r.track), 0);
  return (
    <div className="view" style={{ ["--header" as any]: color }}>
      <Header
        kind="Made for you"
        title={mix.title}
        description={`${mix.label}. ${mix.artists.slice(0, 4).join(", ")}${mix.artists.length > 4 ? " and more" : ""}. Reshuffled every day.`}
        color={color}
        cover={
          <div className="header-cover" style={{ width: 208, height: 208 }}>
            <MixArt mix={mix} />
          </div>
        }
        subtitle={
          <span>
            {plural(rows.length, "song")}, {formatLongDuration(total)}
          </span>
        }
      />
      <div className="view-body">
        <div className="action-bar">
          <PlayButton contextId={`mix:${index}`} ids={mix.trackIds} />
          <IconButton icon="plus" label="Save as a playlist" size={26} onClick={() => createLocalPlaylist(`${mix.title} (${mix.label})`, mix.trackIds)} />
        </div>
        <TrackTable rows={rows} contextId={`mix:${index}`} />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ discover weekly

export function useDiscover() {
  const [, force] = useState(0);
  useEffect(() => onDiscover(() => force((v) => v + 1)), []);
  return getDiscover();
}

export function DiscoverView() {
  const d = useDiscover();
  const streams = useStore((s) => s.streams);
  const tracks = useStore((s) => s.library.tracks);
  const playlists = useStore((s) => s.library.playlists);
  const playingId = useStore((s) => s.player.queue[s.player.index]);
  const isPlaying = useStore((s) => s.player.playing);
  useEffect(() => {
    loadDiscover();
  }, []);
  const tableRef = useFocusRow(d.items.length);
  const ids = d.items.map((c) => `yt:${c.videoId}`);
  const play = (id: string) => (currentTrackId() === id ? toggle() : playList("discover", ids, id));
  const importMenu = (e: React.MouseEvent, id: string) =>
    openMenu(e, [
      { label: "Add to All Songs", icon: "download", onClick: () => importStream(id) },
      { label: "Add to Liked Songs", icon: "heart", onClick: () => importStream(id, "liked") },
      { separator: true, label: "" },
      ...playlists.filter((p) => p.source.kind !== "liked").map((p) => ({ label: p.name, icon: "note", onClick: () => importStream(id, p.id) })),
    ]);

  return (
    <div className="view" style={{ ["--header" as any]: "#3b2a6e" }}>
      <Header
        kind="Made for you"
        title="Discover Weekly"
        description="Downloads a low-quality preview until you import it."
        color="#3b2a6e"
        cover={
          <div className="header-cover" style={{ width: 208, height: 208 }}>
            <DiscoverArt />
          </div>
        }
        subtitle={<span>{d.loading ? "Finding new music…" : plural(d.items.length, "song")}</span>}
      />
      <div className="view-body">
        <div className="action-bar">
          <PlayButton contextId="discover" ids={ids} />
          <IconButton icon={d.loading ? "spinner" : "reset"} label="Make a new list" size={24} disabled={d.loading} onClick={() => loadDiscover(true)} />
        </div>
        {d.error && (
          <div className="banner">
            <Icon name="alert" size={16} />
            <span>{d.error}</span>
          </div>
        )}
        <div className="track-table discover-table" ref={tableRef}>
          {d.items.map((c, i) => {
            const id = `yt:${c.videoId}`;
            const t = tracks[id] ?? streams[id];
            if (!t) return null;
            const m = effectiveMeta(t);
            const current = playingId === id;
            const inLib = !!tracks[id];
            return (
              <div key={id} data-track-id={id} className={`track-row ${current ? "current" : ""}`} onDoubleClick={() => play(id)}>
                <span className="col-num">
                  <span className="num">{current && isPlaying ? <Icon name="volume" size={16} className="accent" /> : i + 1}</span>
                  <button className="row-play" onClick={() => play(id)} aria-label="Play">
                    <Icon name={current && isPlaying ? "pause" : "play"} size={14} />
                  </button>
                </span>
                <span className="col-title">
                  <Cover url={m.coverUrl} seed={id} size={40} />
                  <span className="title-text">
                    <span className="track-name">{m.title}</span>
                    <span className="track-artist">{m.artists.join(", ")}</span>
                  </span>
                </span>
                <span className="col-status">
                  {inLib ? (
                    <span className="status ok">
                      <Icon name="checkCircle" size={16} />
                      <span>In library</span>
                    </span>
                  ) : (
                    <button className="btn outline small" onClick={(e) => importMenu(e, id)}>
                      <Icon name="plus" size={16} />
                      <span>Import</span>
                    </button>
                  )}
                </span>
                <span className="col-dur">{formatDuration(trackDuration(t))}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ library & folder grids

/** "Show all playlists": the grid lists every playlist inside (any depth) instead of folders. */
function FlattenToggle() {
  const on = useStore((s) => s.settings.flattenFolders);
  const flip = () => updateSettings({ flattenFolders: !on });
  return (
    <div className="flatten-toggle" title="Show every playlist inside, including the ones in folders within folders">
      <span onClick={flip}>Show all playlists</span>
      <Toggle checked={on} onChange={flip} label="Show all playlists instead of folders" />
    </div>
  );
}

export function LibraryView() {
  const library = useStore((s) => s.library);
  const trackCount = Object.keys(library.tracks).length;
  const liked = library.playlists.find((p) => p.source.kind === "liked");
  const recentCount = useStore((s) => (s.stats.played ?? []).filter((p) => !!s.library.tracks[p.id]).length);
  const flat = useStore((s) => s.settings.flattenFolders);
  const folders = flat ? [] : (library.folders ?? []).filter((f) => !f.parentId).sort((a, b) => a.order - b.order);
  const loose = flat ? playlistsUnder(undefined, library.playlists, library.folders) : library.playlists.filter((p) => p.source.kind !== "liked" && !p.folderId);
  const albums = libraryAlbums(library);
  const savedAlbums = [...(library.savedAlbums ?? [])].sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  return (
    <div className={`view grid-page`}>
      <div className="grid-head">
        <h1 className="page-title">Your Library</h1>
        {(library.folders?.length ?? 0) > 0 && <FlattenToggle />}
      </div>
      <div className="card-grid">
        {liked && <PlaylistCard p={liked} sub={`Playlist · ${plural(liked.entries.length, "song")}`} />}
        <Card
          art={
            <div className="cover cover-all" style={{ width: "100%", aspectRatio: "1", borderRadius: 6 }}>
              <Icon name="songs" size={48} />
            </div>
          }
          title="All Songs"
          sub={`Library · ${plural(trackCount, "song")}`}
          onClick={() => navigate({ kind: "all" })}
          onPlay={() => playList("all", Object.keys(get().library.tracks))}
        />
        <Card
          art={
            <div className="cover cover-recent" style={{ width: "100%", aspectRatio: "1", borderRadius: 6 }}>
              <Icon name="clock" size={48} />
            </div>
          }
          title="Recently played"
          sub={`Library · ${plural(recentCount, "song")}`}
          onClick={() => navigate({ kind: "recent" })}
          onPlay={recentCount ? () => playList("recent", (get().stats.played ?? []).map((p) => p.id)) : undefined}
        />
        {folders.map((f) => (
          <FolderCard key={f.id} f={f} />
        ))}
        {loose.map((p) => (
          <PlaylistCard key={p.id} p={p} />
        ))}
        {savedAlbums.map((a) => {
          const info = albums.get(a.key);
          return info ? (
            <AlbumCard key={a.key} a={info} sub={`Album · ${info.artist}`} />
          ) : (
            <Card
              key={a.key}
              art={<Cover url={a.cover} seed={a.key} size={0} radius={6} className="fill" />}
              title={a.name}
              sub={`Album · ${a.artist}`}
              onClick={() => navigate({ kind: "album", key: a.key })}
              onContextMenu={(e) => (e.preventDefault(), openMenu(e, albumMenuItems({ key: a.key, name: a.name, artist: a.artist, cover: a.cover, trackIds: [] })))}
            />
          );
        })}
      </div>
    </div>
  );
}

export function FolderView({ id }: { id: string }) {
  const folder = useStore((s) => s.library.folders?.find((f) => f.id === id));
  const allFolders = useStore((s) => s.library.folders);
  const playlists = useStore((s) => s.library.playlists);
  const flat = useStore((s) => s.settings.flattenFolders);
  const [editing, setEditing] = useState(false);
  if (!folder) return <div className="view-empty">Folder not found.</div>;
  const direct = playlists.filter((p) => p.folderId === id).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const allSub = (allFolders ?? []).filter((f) => f.parentId === id).sort((a, b) => a.order - b.order);
  const inside = flat && allSub.length ? playlistsUnder(id, playlists, allFolders) : direct;
  const subfolders = flat ? [] : allSub;
  const parent = (allFolders ?? []).find((f) => f.id === folder.parentId);
  return (
    <div className={`view grid-page`}>
      <div className="kicker">
        {parent ? (
          <button className="link-text" onClick={() => navigate({ kind: "folder", id: parent.id })}>
            {parent.name}
          </button>
        ) : (
          "Folder"
        )}
      </div>
      <div className="grid-head">
      {editing ? (
        <input
          className="title-input page"
          autoFocus
          defaultValue={folder.name}
          onBlur={(e) => (renameFolder(id, e.target.value), setEditing(false))}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "Escape") setEditing(false);
          }}
        />
      ) : (
        <h1 className="page-title editable" onClick={() => setEditing(true)} title="Click to rename">
          {folder.name}
        </h1>
      )}
        {allSub.length > 0 && <FlattenToggle />}
      </div>
      <div className="page-sub">
        {allSub.length ? `${plural(allSub.length, "folder")}, ` : ""}
        {plural(direct.length, "playlist")}
        <button className="link-btn page-sub-action" onClick={() => createFolder(undefined, id)}>
          New folder inside
        </button>
      </div>
      {inside.length === 0 && subfolders.length === 0 ? (
        <div className="home-empty small">
          <Icon name="folder" size={40} />
          <p>Drag playlists onto this folder in the sidebar, or create one here.</p>
          <button className="btn primary" onClick={() => createLocalPlaylist(undefined, [], id)}>
            Create playlist
          </button>
        </div>
      ) : (
        <div className="card-grid">
          {subfolders.map((f) => (
            <FolderCard key={f.id} f={f} />
          ))}
          {inside.map((p) => (
            <PlaylistCard key={p.id} p={p} />
          ))}
        </div>
      )}
    </div>
  );
}

