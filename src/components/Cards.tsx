// Cards and horizontal shelves used by Home, the library grid and folder pages.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { libraryAlbums, type AlbumInfo } from "../albums";
import { Icon } from "../icons";
import { hueOf, playlistSubtitle, plural, resolveImage } from "../meta";
import type { Mix } from "../mixes";
import { playList } from "../player";
import { get, navigate, openMenu, useStore } from "../store";
import { hslHex } from "../theme";
import type { Folder, Playlist } from "../types";
import { Cover, CroppedImage } from "./common";
import { playlistMenuItems } from "./Sidebar";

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

export function PlaylistArt({ p }: { p: Playlist }) {
  if (p.source.kind === "liked" && !p.coverUrl) {
    return (
      <div className="cover cover-liked" style={{ width: "100%", aspectRatio: "1", borderRadius: 6 }}>
        <Icon name="heart" size={48} />
      </div>
    );
  }
  return <Cover url={p.coverUrl} seed={p.id} size={0} radius={6} className="fill" crop={p.coverCrop} />;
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

export function AlbumCard({ a, sub }: { a: AlbumInfo; sub?: ReactNode }) {
  return (
    <Card
      art={<Cover url={a.cover} seed={a.key} size={0} radius={6} className="fill" />}
      title={a.name}
      sub={sub ?? `${a.year ? `${a.year} · ` : ""}${a.artist}`}
      onClick={() => navigate({ kind: "album", key: a.key })}
      onPlay={() => playList(`album:${a.key}`, a.trackIds)}
    />
  );
}

export function FolderCard({ f }: { f: Folder }) {
  const all = useStore((s) => s.library.playlists);
  const allFolders = useStore((s) => s.library.folders);
  const playlists = all.filter((p) => p.folderId === f.id);
  const subCount = (allFolders ?? []).filter((x) => x.parentId === f.id).length;
  // Each playlist's picture framed the way it's framed everywhere else (its crop).
  const covers = playlists.filter((p) => p.coverUrl).slice(0, 4);
  return (
    <Card
      art={
        covers.length >= 4 ? (
          <div className="collage">
            {covers.map((p) => (
              <div key={p.id} className="collage-cell">
                <CroppedImage url={p.coverUrl!} crop={p.coverCrop} />
              </div>
            ))}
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
