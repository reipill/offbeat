import { openUrl } from "@tauri-apps/plugin-opener";
import { useMemo, useState } from "react";
import { downloadMissing, resync, setPlaylistDownload } from "../actions";
import { Icon } from "../icons";
import { cleanDescription, effectiveMeta, formatLongDuration, isSynced, plural, sourceUrl, timeAgo, trackDuration } from "../meta";
import { playList, toggle } from "../player";
import { openMenu, set, usePlayer, useStore } from "../store";
import type { Playlist } from "../types";
import { Cover, CroppedImage, IconButton, usePlaylistColor } from "./common";
import type { Crop } from "../types";
import { playlistMenuItems } from "./Sidebar";
import { TrackTable, type Row } from "./TrackTable";
import { textMatches } from "../fuzzy";
import { openPhotoAlbum } from "./PhotoAlbum";
import { RepairButton, WearLayer } from "./Wear";
import { wearTarget } from "../wear";
import { playlistDust } from "./Cards";
import { DustLayer, DustPage } from "./Dust";
import { ListBadge } from "./Pressing";

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

function matches(r: Row, q: string) {
  if (!q) return true;
  const m = effectiveMeta(r.track);
  const text = [m.title, m.album, ...m.artists].join(" ");
  return text.toLowerCase().includes(q.toLowerCase()) || textMatches(text, q);
}

export function Header({
  kind,
  badge,
  title,
  subtitle,
  description,
  cover,
  color,
  onEdit,
  banner,
  bannerCrop,
  over,
}: {
  banner?: string;
  bannerCrop?: Crop;
  kind: string;
  badge?: React.ReactNode;
  title: string;
  subtitle: React.ReactNode;
  description?: string;
  cover: React.ReactNode;
  color: string;
  onEdit?: () => void;
  /** Something over the whole header (cobwebs). */
  over?: React.ReactNode;
}) {
  return (
    <header className={`view-header ${banner ? "has-banner" : ""}`} style={{ ["--header" as any]: color }}>
      {banner && (
        <div className="header-banner">
          <CroppedImage url={banner} crop={bannerCrop} />
        </div>
      )}
      {over}
      <div className={`header-cover-wrap ${onEdit ? "editable" : ""}`} onClick={onEdit}>
        {cover}
        {onEdit && (
          <span className="header-cover-edit">
            <Icon name="pencil" size={40} />
            <span>Edit details</span>
          </span>
        )}
      </div>
      <div className="view-header-text">
        <span className="view-kind">
          {kind}
          {badge}
        </span>
        <h1 className={`view-title ${title.length > 28 ? "long" : ""} ${onEdit ? "editable" : ""}`} onClick={onEdit} title={onEdit ? "Edit details" : undefined}>
          {title}
        </h1>
        {description && <p className="view-desc">{description}</p>}
        <div className="view-meta">{subtitle}</div>
      </div>
    </header>
  );
}

export function PlayButton({ contextId, ids, onPlay }: { contextId: string; ids: string[]; onPlay?: () => void }) {
  const player = usePlayer();
  const activeHere = player.contextId === contextId && player.index >= 0;
  return (
    <button
      className="big-play"
      aria-label={activeHere && player.playing ? "Pause" : "Play"}
      title={activeHere && player.playing ? "Pause" : "Play"}
      onClick={() => (activeHere ? toggle() : onPlay ? onPlay() : playList(contextId, ids))}
    >
      <Icon name={activeHere && player.playing ? "pause" : "play"} size={24} />
    </button>
  );
}

function ActionBar({ rows, contextId, playlist }: { rows: Row[]; contextId: string; playlist?: Playlist }) {
  const syncing = useStore((s) => (playlist ? s.syncing[playlist.id] : false));
  useStore((s) => s.devWear);
  const ids = rows.map((r) => r.track.id);
  const missing = rows.filter((r) => ["pending", "error"].includes(r.track.status)).length;

  return (
    <div className="action-bar">
      <PlayButton contextId={contextId} ids={ids} />
      {playlist && (
        <IconButton
          icon={playlist.download ? "downloaded" : "downloadCircle"}
          label={playlist.download ? "Stop downloading this playlist" : "Download this playlist"}
          active={!!playlist.download}
          size={30}
          className="download-toggle"
          onClick={() => setPlaylistDownload(playlist.id, !playlist.download)}
        />
      )}
      {playlist && isSynced(playlist) && (
        <IconButton
          icon={syncing ? "spinner" : "sync"}
          label={syncing ? "Syncing" : `Re-sync (last synced ${timeAgo(playlist.lastSynced)})`}
          size={26}
          disabled={syncing}
          onClick={() => resync(playlist.id)}
        />
      )}
      {playlist?.photoAlbum && (
        <IconButton icon="photos" label="Photo album" size={26} onClick={() => openPhotoAlbum(playlist.id)} />
      )}
      {playlist && <RepairButton job={{ target: wearTarget(playlist.id), name: playlist.name, cover: playlist.coverUrl, crop: playlist.coverCrop, seed: playlist.id, liked: playlist.source.kind === "liked" }} />}
      <IconButton icon="plus" label="Add a song" size={26} onClick={() => set({ dialog: { kind: "addSong", playlistId: playlist?.id } })} />
      {missing > 0 && (!playlist || playlist.download) && (
        <button className="btn outline" onClick={() => downloadMissing(ids)}>
          <Icon name="download" size={18} />
          <span>Retry {missing} not downloaded</span>
        </button>
      )}
      {playlist && (
        <IconButton
          icon="more"
          label="More options"
          size={24}
          onClick={(e) => {
            const url = sourceUrl(playlist);
            openMenu(e, [
              { label: "Edit details", icon: "pencil", onClick: () => set({ dialog: { kind: "editPlaylist", playlistId: playlist.id } }) },
              ...(url ? [{ label: "Open on Spotify", icon: "external", onClick: () => openUrl(url) }] : []),
              ...playlistMenuItems(playlist),
            ]);
          }}
        />
      )}
    </div>
  );
}

export function Filter({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="table-filter">
      <Icon name="search" size={16} />
      <input placeholder="Search in this list" value={value} onChange={(e) => onChange(e.target.value)} />
      {value && <IconButton icon="close" label="Clear" size={14} onClick={() => onChange("")} />}
    </div>
  );
}

export function PlaylistView({ id }: { id: string }) {
  const playlist = useStore((s) => s.library.playlists.find((p) => p.id === id));
  const tracks = useStore((s) => s.library.tracks);
  const [q, setQ] = useState("");
  const color = usePlaylistColor(playlist);

  const rows: Row[] = useMemo(
    () =>
      playlist
        ? playlist.entries.flatMap((entry) => (tracks[entry.trackId] ? [{ track: tracks[entry.trackId], entry }] : []))
        : [],
    [playlist, tracks],
  );
  if (!playlist) return <div className="view-empty">Playlist not found.</div>;

  const total = rows.reduce((a, r) => a + trackDuration(r.track), 0);
  const downloaded = rows.filter((r) => r.track.status === "downloaded").length;
  const ignored = rows.filter((r) => r.entry?.ignored).length;
  const shown = rows.filter((r) => matches(r, q));
  const edit = () => set({ dialog: { kind: "editPlaylist", playlistId: playlist.id } });

  return (
    <div className="view" style={{ ["--header" as any]: color }}>
      <Header
        kind={playlist.source.kind === "link" && playlist.source.entity === "album" ? "Album" : "Playlist"}
        title={playlist.name}
        description={cleanDescription(playlist.description)}
        color={color}
        onEdit={edit}
        over={<DustPage {...playlistDust(playlist)} />}
        banner={playlist.banner}
        bannerCrop={playlist.bannerCrop}
        badge={
          isSynced(playlist) ? (
            <span className="synced-badge" title={playlist.source.kind === "api" ? "Synced from your Spotify account" : "Synced from Spotify"}>
              <Icon name="sync" size={12} />
            </span>
          ) : undefined
        }
        cover={
          <>
            {playlist.source.kind === "liked" && !playlist.coverUrl ? (
              <div className="cover cover-liked header-cover">
                <Icon name="heart" size={72} />
              </div>
            ) : (
              <Cover url={playlist.coverUrl} seed={playlist.id} size={208} radius={6} className="header-cover" crop={playlist.coverCrop} />
            )}
            <WearLayer target={wearTarget(playlist.id)} />
            <DustLayer {...playlistDust(playlist)} brush />
            <ListBadge target={wearTarget(playlist.id)} kind="playlist" id={playlist.id} size={34} />
          </>
        }
        subtitle={
          <>
            {playlist.owner && <strong>{playlist.owner}</strong>}
            <span>
              {plural(rows.length, "song")}, {formatLongDuration(total)}
            </span>
            <span>{downloaded} downloaded</span>
            {ignored > 0 && <span>{ignored} ignored</span>}
            {isSynced(playlist) && <span>Synced {timeAgo(playlist.lastSynced)}</span>}
          </>
        }
      />
      <div className="view-body">
        <ActionBar rows={rows} contextId={playlist.id} playlist={playlist} />
        {playlist.lastSyncWarning && (
          <div className="banner">
            <Icon name="alert" size={16} />
            <span>{playlist.lastSyncWarning}</span>
          </div>
        )}
        <Filter value={q} onChange={setQ} />
        <TrackTable movable={!q} rows={shown} playlist={playlist} contextId={playlist.id} />
      </div>
    </div>
  );
}

export function AllSongsView() {
  const tracks = useStore((s) => s.library.tracks);
  const playlists = useStore((s) => s.library.playlists);
  const [q, setQ] = useState("");
  const rows: Row[] = useMemo(
    () =>
      Object.values(tracks)
        .map((track) => ({ track, title: effectiveMeta(track).title }))
        .sort((a, b) => collator.compare(a.title, b.title))
        .map(({ track }) => ({ track })),
    [tracks],
  );
  const loose = useMemo(() => {
    const inPlaylist = new Set(playlists.flatMap((p) => p.entries.map((e) => e.trackId)));
    return rows.filter((r) => !inPlaylist.has(r.track.id)).length;
  }, [rows, playlists]);
  const total = rows.reduce((a, r) => a + trackDuration(r.track), 0);
  const shown = useMemo(() => (q ? rows.filter((r) => matches(r, q)) : rows), [rows, q]);

  return (
    <div className="view" style={{ ["--header" as any]: "#2d4a6b" }}>
      <Header
        kind="Library"
        title="All Songs"
        color="#2d4a6b"
        cover={
          <div className="cover cover-all header-cover">
            <Icon name="songs" size={72} />
          </div>
        }
        subtitle={
          <>
            <span>
              {plural(rows.length, "song")}, {formatLongDuration(total)}
            </span>
            {loose > 0 && <span>{loose} not in any playlist</span>}
          </>
        }
      />
      <div className="view-body">
        <ActionBar rows={rows} contextId="all" />
        <Filter value={q} onChange={setQ} />
        <TrackTable rows={shown} contextId="all" />
      </div>
    </div>
  );
}

/** The last songs played (newest first), from any playlist, album or search. */
export function RecentView() {
  const played = useStore((s) => s.stats.played);
  const tracks = useStore((s) => s.library.tracks);
  const [q, setQ] = useState("");
  const rows: Row[] = useMemo(
    () => (played ?? []).map((p) => tracks[p.id]).filter((t): t is NonNullable<typeof t> => !!t).map((track) => ({ track })),
    [played, tracks],
  );
  const shown = useMemo(() => (q ? rows.filter((r) => matches(r, q)) : rows), [rows, q]);
  return (
    <div className="view" style={{ ["--header" as any]: "#4a3a6b" }}>
      <Header
        kind="Library"
        title="Recently played"
        color="#4a3a6b"
        cover={
          <div className="cover cover-recent header-cover">
            <Icon name="clock" size={72} />
          </div>
        }
        subtitle={<span>The last {plural(rows.length, "song")} you played</span>}
      />
      <div className="view-body">
        {rows.length ? (
          <>
            <ActionBar rows={rows} contextId="recent" />
            <Filter value={q} onChange={setQ} />
            <TrackTable rows={shown} contextId="recent" />
          </>
        ) : (
          <div className="home-empty small">
            <Icon name="clock" size={40} />
            <p>Songs you play show up here.</p>
          </div>
        )}
      </div>
    </div>
  );
}
