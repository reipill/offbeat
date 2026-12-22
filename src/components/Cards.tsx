// Cards and horizontal shelves used by Home, the library grid and folder pages.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { albumTracklist, catalogAlbum, libraryAlbums, normKey, sameAlbumName, type AlbumInfo } from "../albums";
import { addCatalogTrack, isAlbumSaved, toggleSaveAlbum } from "../actions";
import { sendTracksMenuItem } from "./Devices";
import { Icon } from "../icons";
import { effectiveMeta, hueOf, playlistSubtitle, plural, resolveImage } from "../meta";
import type { Mix } from "../mixes";
import { addToQueue, playList, playListShuffled } from "../player";
import { get, navigate, openMenu, set, toast, useStore, type MenuItem } from "../store";
import { hslHex } from "../theme";
import type { Folder, Playlist } from "../types";
import { Cover, CroppedImage, moreItems } from "./common";
import { ArtistLinks } from "./ArtistView";
import { playlistMenuItems } from "./Sidebar";
import { wearTarget } from "../wear";
import { createMixtape } from "../mixtapes";
import { WearLayer } from "./Wear";
import { DustLayer, DustPage } from "./Dust";
import { ListBadge } from "./Pressing";

export function Card({
  art,
  title,
  sub,
  onClick,
  onPlay,
  onContextMenu,
  round,
}: {
  art: ReactNode;
  title: string;
  sub?: ReactNode;
  onClick: () => void;
  onPlay?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  round?: boolean;
}) {
  return (
    <div className={`card ${round ? "round" : ""}`} onClick={onClick} onContextMenu={onContextMenu}>
      <div className="card-cover">
        {art}
        {onPlay && (
          <button
            className="card-play"
            aria-label={`Play ${title}`}
            title={`Play ${title}`}
            onClick={(e) => {
              e.stopPropagation();
              onPlay();
            }}
          >
            <Icon name="play" size={22} />
          </button>
        )}
      </div>
      <div className="card-title">{title}</div>
      {sub && <div className="card-sub">{sub}</div>}
    </div>
  );
}

/** What decides how dusty a playlist is. */
export const playlistDust = (p: Playlist) => ({ target: wearTarget(p.id), kind: "playlist" as const, id: p.id, born: p.createdAt });
/** Only albums saved to Your Library gather dust before they've ever been played. */
export function AlbumDust({ albumKey, page = false }: { albumKey: string; page?: boolean }) {
  const born = useStore((s) => s.library.savedAlbums?.find((a) => a.key === albumKey)?.savedAt);
  return <DustLayer target={`a|${albumKey}`} kind="album" id={albumKey} born={born} brush={page} />;
}

/** The cobwebs on an album page's header. */
export function AlbumPageDust({ albumKey }: { albumKey: string }) {
  const born = useStore((s) => s.library.savedAlbums?.find((a) => a.key === albumKey)?.savedAt);
  return <DustPage target={`a|${albumKey}`} kind="album" id={albumKey} born={born} />;
}

export function PlaylistArt({ p }: { p: Playlist }) {
  if (p.source.kind === "liked" && !p.coverUrl) {
    return (
      <>
        <div className="cover cover-liked" style={{ width: "100%", aspectRatio: "1", borderRadius: 6 }}>
          <Icon name="heart" size={48} />
        </div>
        <WearLayer target={wearTarget(p.id)} />
        <DustLayer {...playlistDust(p)} />
        <ListBadge target={wearTarget(p.id)} kind="playlist" id={p.id} />
      </>
    );
  }
  return (
    <>
      <Cover url={p.coverUrl} seed={p.id} size={0} radius={6} className="fill" crop={p.coverCrop} />
      <WearLayer target={wearTarget(p.id)} />
      <DustLayer {...playlistDust(p)} />
      <ListBadge target={wearTarget(p.id)} kind="playlist" id={p.id} />
    </>
  );
}

export function PlaylistCard({ p, sub }: { p: Playlist; sub?: ReactNode }) {
  return (
    <Card
      art={<PlaylistArt p={p} />}
      title={p.name}
      sub={sub ?? playlistSubtitle(p)}
      onClick={() => navigate({ kind: "playlist", id: p.id })}
      onPlay={() => playList(p.id, p.entries.map((x) => x.trackId))}
      onContextMenu={(e) => (e.preventDefault(), openMenu(e, playlistMenuItems(p)))}
    />
  );
}

/** Right-click menu for an album (cards, the album page's "…" button and its header). */
export function albumMenuItems(a: AlbumInfo): MenuItem[] {
  const ctx = `album:${a.key}`;
  const saved = isAlbumSaved(a.key);
  const items: MenuItem[] = [];
  const songs = a.trackIds.length > 0;
  if (songs) {
    items.push({ label: "Play", icon: "play", onClick: () => playList(ctx, a.trackIds) });
    items.push({ label: "Shuffle", icon: "shuffle", onClick: () => playListShuffled(ctx, a.trackIds) });
    items.push({ label: "Add to queue", icon: "queue", onClick: () => addToQueue(a.trackIds) });
    items.push({ separator: true, label: "" });
  }
  items.push({ label: saved ? "Remove from Your Library" : "Save to Your Library", icon: saved ? "checkCircle" : "plus", onClick: () => toggleSaveAlbum(a) });
  items.push({ label: "Go to artist", icon: "user", onClick: () => navigate({ kind: "artist", name: a.artist }) });
  const send = songs ? sendTracksMenuItem(a.trackIds) : null;
  if (send) items.push(send);
  items.push(
    ...moreItems([
      { label: "Download whole album", icon: "downloadCircle", onClick: () => downloadWholeAlbum(a) },
      ...(songs
        ? [
            { label: "Make a mixtape", icon: "cassette", onClick: () => createMixtape(a.name, a.trackIds) },
            { label: "Export as .zip", icon: "download", onClick: () => set({ dialog: { kind: "exportAlbum", albumKey: a.key } }) },
          ]
        : []),
    ]),
  );
  return items;
}

/** Downloads every song on the album that isn't in the library yet (from its full tracklist). */
export async function downloadWholeAlbum(a: AlbumInfo) {
  const list = a.key.startsWith("itunes:") ? (await catalogAlbum(a.key.slice(7)))?.list : await albumTracklist(a);
  if (!list?.length) {
    toast("Couldn't find this album's tracklist online.", "error");
    return;
  }
  const lib = get().library;
  // Songs already here (names compared loosely, like on the album page) aren't downloaded again.
  const have = a.trackIds.map((id) => effectiveMeta(lib.tracks[id]).title);
  const todo = list.filter(
    (c) => !have.some((t) => normKey(t) === normKey(c.title) || sameAlbumName(t, c.title)) && lib.tracks[`catalog:${c.catalogId}`]?.status !== "downloaded",
  );
  if (!todo.length) {
    toast("You already have every song on this album.");
    return;
  }
  todo.forEach((c) => addCatalogTrack(c));
  toast(`Downloading ${todo.length} song${todo.length === 1 ? "" : "s"} from "${a.name}"`);
}

export function AlbumCard({ a, sub }: { a: AlbumInfo; sub?: ReactNode }) {
  return (
    <Card
      onContextMenu={(e) => (e.preventDefault(), openMenu(e, albumMenuItems(a)))}
      art={
        <>
          <Cover url={a.cover} seed={a.key} size={0} radius={6} className="fill" />
          <WearLayer target={`a|${a.key}`} />
          <AlbumDust albumKey={a.key} />
          <ListBadge target={`a|${a.key}`} kind="album" id={a.key} />
        </>
      }
      title={a.name}
      sub={
        sub ?? (
          <>
            {a.year ? `${a.year} · ` : ""}
            <ArtistLinks names={[a.artist]} />
          </>
        )
      }
      onClick={() => navigate({ kind: "album", key: a.key })}
      onPlay={() => playList(`album:${a.key}`, a.trackIds)}
    />
  );
}

/**
 * Every playlist inside a folder, at any depth (the folder's own first, then each subfolder's in
 * sidebar order). With no folder: every playlist in the library except Liked Songs.
 */
export function playlistsUnder(folderId: string | undefined, playlists: Playlist[], folders: Folder[] | undefined): Playlist[] {
  const byOrder = <T extends { order?: number }>(a: T, b: T) => (a.order ?? 0) - (b.order ?? 0);
  const out: Playlist[] = [];
  const seen = new Set<string>();
  const walk = (id: string | undefined) => {
    if (id !== undefined && seen.has(id)) return; // a broken parent loop: don't go round forever
    if (id !== undefined) seen.add(id);
    out.push(...playlists.filter((p) => p.source.kind !== "liked" && (p.folderId ?? undefined) === id).sort(byOrder));
    for (const sub of (folders ?? []).filter((x) => (x.parentId ?? undefined) === id).sort(byOrder)) walk(sub.id);
  };
  walk(folderId);
  return out;
}

export function FolderCard({ f }: { f: Folder }) {
  const all = useStore((s) => s.library.playlists);
  const allFolders = useStore((s) => s.library.folders);
  const playlists = all.filter((p) => p.folderId === f.id);
  const subCount = (allFolders ?? []).filter((x) => x.parentId === f.id).length;
  // The first four playlists inside (subfolders' too), each framed the way it's framed everywhere
  // else; missing spots are plain gray. An empty folder keeps the folder icon.
  const shown = playlistsUnder(f.id, all, allFolders).slice(0, 4);
  return (
    <Card
      art={
        shown.length ? (
          <div className="collage">
            {[0, 1, 2, 3].map((i) => {
              const p = shown[i];
              if (!p) return <div key={`empty${i}`} className="collage-cell empty" />;
              return (
                <div key={p.id} className="collage-cell">
                  {p.coverUrl ? <CroppedImage url={p.coverUrl} crop={p.coverCrop} /> : <Cover seed={p.id} size={0} radius={0} className="fill" />}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="cover folder-cover" style={{ width: "100%", aspectRatio: "1", borderRadius: 6 }}>
            <Icon name="folder" size={56} />
          </div>
        )
      }
      title={f.name}
      sub={`Folder · ${subCount ? `${plural(subCount, "folder")}, ` : ""}${plural(playlists.length, "playlist")}`}
      onClick={() => navigate({ kind: "folder", id: f.id })}
    />
  );
}

/** Spotify-style generated art for Daily Mixes. */
export function MixArt({ mix }: { mix: Mix }) {
  const hue = hueOf(mix.label + mix.index);
  const bg = hslHex(hue, 0.5, 0.42);
  const band = hslHex((hue + 160) % 360, 0.85, 0.62);
  return (
    <div className="mix-art" style={{ background: bg }}>
      {mix.covers[0] ? <img src={resolveImage(mix.covers[0])} alt="" draggable={false} /> : <Icon name="note" size={56} />}
      <span className="mix-badge" style={{ background: band }}>
        Daily Mix
      </span>
      <span className="mix-num" style={{ background: band }}>
        {String(mix.index + 1).padStart(2, "0")}
      </span>
    </div>
  );
}

export function DiscoverArt() {
  return (
    <div className="discover-art">
      <span className="dw-shape s1" />
      <span className="dw-shape s2" />
      <span className="dw-shape s3" />
      <span className="dw-text">
        Discover
        <br />
        Weekly
      </span>
    </div>
  );
}

/** A titled horizontal row that shows as many cards as fit, with "Show all". */
export function Shelf({ title, kicker, onShowAll, children }: { title: string; kicker?: string; onShowAll?: () => void; children: ReactNode[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(6);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setFit(Math.max(2, Math.floor((el.clientWidth + 8) / 188))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const items = children.filter(Boolean);
  if (!items.length) return null;
  return (
    <section className="shelf">
      <div className="shelf-head">
        <div>
          {kicker && <div className="shelf-kicker">{kicker}</div>}
          <h2 className={onShowAll ? "clickable" : ""} onClick={onShowAll}>
            {title}
          </h2>
        </div>
        {onShowAll && items.length > fit && (
          <button className="link-btn" onClick={onShowAll}>
            Show all
          </button>
        )}
      </div>
      <div className="shelf-row" ref={ref} style={{ gridTemplateColumns: `repeat(${fit}, minmax(0, 1fr))` }}>
        {items.slice(0, fit)}
      </div>
    </section>
  );
}

export function albumByKey(key: string): AlbumInfo | undefined {
  return libraryAlbums(get().library).get(key);
}
