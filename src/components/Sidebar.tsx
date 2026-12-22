import { ListBadge, PluginNav, WearLayer } from "./Plugged";
import { useState } from "react";
import {
  createFolder,
  createLocalPlaylist,
  deleteFolder,
  deletePlaylist,
  groupItems,
  importMusic,
  importPlaylistZip,
  moveItem,
  movePlaylistToFolder,
  renameFolder,
  resync,
  setPlaylistDownload,
  confirmRemoveDownloads,
  folderDescendants,
  moveFolderToFolder,
  toggleFolder,
  cancelQueued,
  desyncPlaylist,
  addToPlaylist,
} from "../actions";
import { TRACK_DRAG } from "../dragTrack";
import { libraryAlbums } from "../albums";
import { albumMenuItems } from "./Cards";
import { textMatches } from "../fuzzy";
import { playList, playListShuffled } from "../player";
import { Icon } from "../icons";
import { isSynced, playlistSubtitle, plural } from "../meta";
import { get, navigate, openMenu, set, useStore, type MenuItem } from "../store";
import type { Folder, Playlist, SavedAlbum } from "../types";
import { Cover, IconButton, moreItems } from "./common";
import { sendMenuItem } from "./Devices";
import { saveCoverImage, setDeviceSync } from "../actions";
import { plug, usePlug } from "../plugins";
import { wearTarget } from "../wear";

/** Every folder as "Parent / Child" labels, leaving out `exclude` and everything inside it. */
export function folderChoices(exclude?: string): { id: string; label: string }[] {
  const lib = get().library;
  const folders = lib.folders ?? [];
  const skip = exclude ? new Set([exclude, ...folderDescendants(lib, exclude)]) : new Set<string>();
  const pathOf = (f: Folder): string => {
    const parent = folders.find((x) => x.id === f.parentId);
    return parent ? `${pathOf(parent)} / ${f.name}` : f.name;
  };
  return folders.filter((f) => !skip.has(f.id)).map((f) => ({ id: f.id, label: pathOf(f) })).sort((a, b) => a.label.localeCompare(b.label));
}

const BUSY = new Set(["queued", "searching", "downloading", "tagging"]);

/** Error if any song failed, a clock while songs are waiting to download, else the downloaded mark. */
function PlaylistStatusIcon({ p }: { p: Playlist }) {
  const state = useStore((s) => {
    let busy = false;
    for (const e of p.entries) {
      const st = s.library.tracks[e.trackId]?.status;
      if (st === "error") return "error";
      if (st && BUSY.has(st)) busy = true;
    }
    return busy ? "busy" : "ok";
  });
  if (state === "error") return <Icon name="alert" size={13} className="err-icon inline-icon" title="Some songs failed to download" />;
  if (state === "busy") return <Icon name="clock" size={13} className="dim inline-icon" title="Songs waiting to download" />;
  return p.download ? <Icon name="downloaded" size={13} className="accent inline-icon" /> : null;
}

/** Waiting to open a playlist after one click (a second click plays it instead). */
let openTimer = 0;

export function playlistMenuItems(p: Playlist): MenuItem[] {
  const folders = get().library.folders ?? [];
  const ids = () => p.entries.map((e) => e.trackId);
  const liked = p.source.kind === "liked";
  const items: MenuItem[] = [
    { label: "Play", icon: "play", onClick: () => playList(p.id, ids()) },
    { label: "Shuffle", icon: "shuffle", onClick: () => playListShuffled(p.id, ids()) },
    { separator: true, label: "" },
    { label: "Add song", icon: "plus", onClick: () => set({ dialog: { kind: "addSong", playlistId: p.id } }) },
  ];
  if (isSynced(p)) items.push({ label: "Sync now", icon: "sync", onClick: () => resync(p.id) });
  items.push({ label: p.download ? "Stop downloading" : "Download", icon: p.download ? "downloaded" : "downloadCircle", onClick: () => setPlaylistDownload(p.id, !p.download) });
  const send = sendMenuItem(p);
  if (send) items.push(send);
  if (!liked) {
    items.push({
      label: "Move to folder",
      icon: "folder",
      submenu: [
        { label: "New folder", icon: "folderPlus", onClick: () => movePlaylistToFolder(p.id, createFolder()) },
        ...(p.folderId ? [{ label: "Remove from folder", icon: "minus", onClick: () => movePlaylistToFolder(p.id, undefined) }] : []),
        ...(folders.length ? [{ separator: true, label: "" }] : []),
        ...folderChoices().filter((f) => f.id !== p.folderId).map((f) => ({ label: f.label, onClick: () => movePlaylistToFolder(p.id, f.id) })),
      ],
    });
  }
  const more: MenuItem[] = [
    ...(plug("mixtapes") ? [{ label: "Make a mixtape", icon: "cassette", onClick: () => void plug("mixtapes")?.createMixtape(p.name, ids()) }] : []),
    { label: "Import music files", icon: "import", onClick: () => importMusic("files", p.id) },
    { label: "Export as .zip", icon: "download", onClick: () => set({ dialog: { kind: "exportPlaylist", playlistId: p.id } }) },
  ];
  if (p.coverUrl) more.push({ label: "Save cover image", icon: "image", onClick: () => saveCoverImage(p) });
  if (!liked) {
    more.push(
      isSynced(p)
        ? { label: "Stop syncing with Spotify", icon: "unlink", onClick: () => desyncPlaylist(p.id) }
        : { label: "Sync with a Spotify playlist", icon: "sync", onClick: () => set({ dialog: { kind: "syncPlaylist", playlistId: p.id } }) },
    );
  }
  if (get().sync?.inGroup) more.push({ label: p.noDeviceSync ? "Sync to my devices" : "Keep off my other devices", icon: p.noDeviceSync ? "sync" : "unlink", onClick: () => setDeviceSync(p.id, !!p.noDeviceSync) });
  more.push({ label: "Remove downloads", icon: "trash", onClick: () => confirmRemoveDownloads(ids()) });
  items.push(...moreItems(more));
  if (!liked) items.push({ separator: true, label: "" }, { label: "Delete playlist", icon: "trash", danger: true, onClick: () => deletePlaylist(p.id) });
  return items;
}

export function createMenuItems(): MenuItem[] {
  return [
    { label: "Create playlist", icon: "note", onClick: () => createLocalPlaylist() },
    { label: "Create folder", icon: "folderPlus", onClick: () => createFolder() },
    { separator: true, label: "" },
    { label: "Add a song", icon: "plus", onClick: () => set({ dialog: { kind: "addSong" } }) },
    { separator: true, label: "" },
    { label: "Import music files", icon: "import", onClick: () => importMusic("files") },
    { label: "Import a folder", icon: "folderOpen", onClick: () => importMusic("folder") },
    { label: "Import a playlist (.zip)", icon: "import", onClick: () => importPlaylistZip() },
  ];
}

type Drag = { kind: "playlist" | "folder"; id: string } | null;
type DropHint = { id: string; where: "before" | "after" | "into" } | null;

function DownloadsStatus() {
  const counts = useStore((s) => {
    let active = 0;
    let queued = 0;
    for (const t of Object.values(s.library.tracks)) {
      if (t.status === "queued") queued++;
      else if (t.status === "searching" || t.status === "downloading" || t.status === "tagging") active++;
    }
    return `${active}|${queued}`;
  });
  const [active, queued] = counts.split("|").map(Number);
  if (!active && !queued) return null;
  return (
    <div className="downloads-status">
      <Icon name="spinner" size={14} />
      <span>
        Downloading {active}
        {queued ? `, ${queued} waiting` : ""}
      </span>
      {queued > 0 && (
        <button className="link-btn" onClick={cancelQueued} title="Cancel songs that haven't started">
          Stop
        </button>
      )}
    </div>
  );
}

export function Sidebar() {
  const tapes = !!usePlug("mixtapes");
  const view = useStore((s) => s.view);
  const library = useStore((s) => s.library);
  const syncing = useStore((s) => s.syncing);
  const [filter, setFilter] = useState("");
  const [showFilter, setShowFilter] = useState(false);
  const [drag, setDrag] = useState<Drag>(null);
  const [hint, setHint] = useState<DropHint>(null);
  const [renaming, setRenaming] = useState<string | null>(null);

  const liked = library.playlists.find((p) => p.source.kind === "liked");
  const trackCount = Object.keys(library.tracks).length;
  const q = filter.trim().toLowerCase();

  const onDragOver = (e: React.DragEvent, id: string, kind: "playlist" | "folder") => {
    if (!drag && e.dataTransfer.types.includes(TRACK_DRAG)) {
      // Songs dragged from a list, or the playing one from the player: drop it on a playlist to add it.
      if (kind !== "playlist") return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "copy";
      if (hint?.id !== id || hint.where !== "into") setHint({ id, where: "into" });
      return;
    }
    if (!drag || drag.id === id) return;
    e.preventDefault();
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    let where: "before" | "after" | "into" = y < 0.5 ? "before" : "after";
    if (kind === "folder" && y > 0.25 && y < 0.75) where = "into";
    if (hint?.id !== id || hint.where !== where) setHint({ id, where });
  };
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const trackId = !drag ? e.dataTransfer.getData(TRACK_DRAG) : "";
    if (trackId && hint) {
      addToPlaylist(hint.id, trackId.split("\n"));
      setHint(null);
      return;
    }
    if (drag && hint) {
      moveItem(drag, hint.where === "into" ? { into: hint.id } : hint.where === "before" ? { before: hint.id } : { after: hint.id });
    }
    setDrag(null);
    setHint(null);
  };
  const dragProps = (kind: "playlist" | "folder", id: string) => ({
    draggable: renaming !== id,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", id);
      setDrag({ kind, id });
    },
    onDragEnd: () => (setDrag(null), setHint(null)),
    onDragLeave: (e: React.DragEvent) => {
      if (!drag && hint?.id === id && !(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setHint(null);
    },
    onDragOver: (e: React.DragEvent) => onDragOver(e, id, kind),
    onDrop,
  });
  const hintClass = (id: string) => (hint?.id === id ? `drop-${hint.where}` : "");
  // Liked Songs and All Songs stay pinned at the top: dropping on them puts the item first below them.
  const dropAtTop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const first = groupItems(get().library, undefined)[0];
    if (drag && first && first.id !== drag.id) moveItem(drag, { before: first.id });
    else if (drag && drag.kind === "playlist") movePlaylistToFolder(drag.id, undefined);
    setDrag(null);
    setHint(null);
  };

  const playlistRow = (p: Playlist, depth = 0) => {
    if (q && !p.name.toLowerCase().includes(q) && !textMatches(p.name, q)) return null;
    return (
      <button
        key={p.id}
        className={`library-item ${view.kind === "playlist" && view.id === p.id ? "active" : ""} ${hintClass(p.id)}`}
        style={depth ? { paddingLeft: 8 + depth * 16 } : undefined}
        onClick={(e) => {
          // One click opens the playlist; a double click just plays it (and stays where you are).
          window.clearTimeout(openTimer);
          if (e.detail >= 2) {
            playList(p.id, p.entries.map((x) => x.trackId));
            return;
          }
          openTimer = window.setTimeout(() => navigate({ kind: "playlist", id: p.id }), 220);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          openMenu(e, playlistMenuItems(p));
        }}
        {...dragProps("playlist", p.id)}
      >
        <span className="wear-wrap">
          <Cover url={p.coverUrl} seed={p.id} size={48} crop={p.coverCrop} />
          <WearLayer target={wearTarget(p.id, library)} radius={4} />
          <ListBadge target={wearTarget(p.id, library)} name={p.name} size={17} />
        </span>
        <div className="library-item-text">
          <span className="library-item-name">{p.name}</span>
          <span className="library-item-sub">
            <PlaylistStatusIcon p={p} />
            {playlistSubtitle(p)}
          </span>
        </div>
        {syncing[p.id] && <Icon name="spinner" size={16} className="library-item-busy" />}
      </button>
    );
  };

  const folderBlock = (f: Folder, depth = 0): React.ReactNode => {
    const children = groupItems(library, f.id);
    const shownChildren = children.map((c) => (c.kind === "folder" ? folderBlock(c.item as Folder, depth + 1) : playlistRow(c.item as Playlist, depth + 1))).filter(Boolean);
    if (q && !f.name.toLowerCase().includes(q) && !textMatches(f.name, q) && !shownChildren.length) return null;
    const open = !f.collapsed || !!q;
    return (
      <div key={f.id} className="folder-block">
        <div
          className={`library-item folder-row ${view.kind === "folder" && view.id === f.id ? "active" : ""} ${hintClass(f.id)}`}
          style={depth ? { paddingLeft: 8 + depth * 16 } : undefined}
          role="button"
          tabIndex={0}
          onClick={() => renaming !== f.id && navigate({ kind: "folder", id: f.id })}
          onDoubleClick={() => setRenaming(f.id)}
          onContextMenu={(e) => {
            e.preventDefault();
            openMenu(e, [
              { label: "Open folder", icon: "grid", onClick: () => navigate({ kind: "folder", id: f.id }) },
              { label: "Rename", icon: "pencil", onClick: () => setRenaming(f.id) },
              { label: "Create playlist in folder", icon: "note", onClick: () => createLocalPlaylist(undefined, [], f.id) },
              { label: "Create folder inside", icon: "folderPlus", onClick: () => createFolder(undefined, f.id) },
              {
                label: "Move to folder",
                icon: "folder",
                submenu: [
                  ...(f.parentId ? [{ label: "Move to top level", icon: "minus", onClick: () => moveFolderToFolder(f.id, undefined) }] : []),
                  ...folderChoices(f.id).map((c) => ({ label: c.label, onClick: () => moveFolderToFolder(f.id, c.id) })),
                ],
              },
              { separator: true, label: "" },
              { label: "Delete folder", icon: "trash", danger: true, onClick: () => deleteFolder(f.id) },
            ]);
          }}
          {...dragProps("folder", f.id)}
        >
          <div className="cover folder-cover" style={{ width: 48, height: 48, minWidth: 48, borderRadius: 4 }}>
            <Icon name={open ? "folderOpen" : "folder"} size={22} />
          </div>
          <div className="library-item-text">
            {renaming === f.id ? (
              <input
                className="inline-rename"
                autoFocus
                defaultValue={f.name}
                onClick={(e) => e.stopPropagation()}
                onBlur={(e) => (renameFolder(f.id, e.target.value), setRenaming(null))}
                onKeyDown={(e) => {
                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                  if (e.key === "Escape") setRenaming(null);
                }}
              />
            ) : (
              <span className="library-item-name">{f.name}</span>
            )}
            <span className="library-item-sub">Folder · {plural(children.length, "item")}</span>
          </div>
          <button
            className="icon-btn folder-chevron"
            title={open ? "Collapse folder" : "Expand folder"}
            onClick={(e) => (e.stopPropagation(), toggleFolder(f.id))}
          >
            <Icon name={open ? "chevronDown" : "chevronRight"} size={16} />
          </button>
        </div>
        {open && (
          <div className="folder-children">
            {shownChildren.length ? shownChildren : <div className="folder-empty">Drag playlists here</div>}
          </div>
        )}
      </div>
    );
  };

  const top = groupItems(library, undefined);
  const savedAlbums = [...(library.savedAlbums ?? [])].sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  const albumRow = (a: SavedAlbum) => (
    <button
      key={`album-${a.key}`}
      className={`library-item ${view.kind === "album" && view.key === a.key ? "active" : ""}`}
      onClick={() => navigate({ kind: "album", key: a.key })}
      onContextMenu={(e) => {
        e.preventDefault();
        const info = libraryAlbums(get().library).get(a.key);
        openMenu(e, [
          { label: "Open album", icon: "note", onClick: () => navigate({ kind: "album", key: a.key }) },
          ...albumMenuItems(info ?? { key: a.key, name: a.name, artist: a.artist, cover: a.cover, trackIds: [] }),
        ]);
      }}
    >
      <span className="wear-wrap">
        <Cover url={a.cover} seed={a.key} size={48} />
        <WearLayer target={`a|${a.key}`} radius={4} />
        <ListBadge target={`a|${a.key}`} name={a.name} size={17} />
      </span>
      <div className="library-item-text">
        <span className="library-item-name">{a.name}</span>
        <span className="library-item-sub">Album · {a.artist}</span>
      </div>
    </button>
  );

  return (
    <aside className="sidebar">
      <nav className="panel nav-panel">
        <button className={`nav-item ${view.kind === "home" ? "active" : ""}`} onClick={() => navigate({ kind: "home" })}>
          <Icon name="home" size={24} />
          <span>Home</span>
        </button>
        {tapes && <button className={`nav-item nav-plugged ${view.kind === "mixtapes" || view.kind === "mixtape" ? "active" : ""}`} onClick={() => navigate({ kind: "mixtapes" })}>
          <Icon name="cassette" size={24} />
          <span>Mixtapes</span>
        </button>}
        <PluginNav />
        <button className={`nav-item ${view.kind === "settings" ? "active" : ""}`} data-tour="settings" onClick={() => navigate({ kind: "settings" })}>
          <Icon name="gear" size={24} />
          <span>Settings</span>
        </button>
        <DownloadsStatus />
      </nav>

      <section className="panel library-panel">
        <header className="library-head">
          <button className={`library-title ${view.kind === "library" ? "active" : ""}`} onClick={() => navigate({ kind: "library" })} title="Show all playlists">
            <Icon name="library" size={24} />
            <span>Your Library</span>
          </button>
          <div className="library-actions">
            <IconButton icon="search" label="Filter playlists" onClick={() => setShowFilter((v) => !v)} active={showFilter} />
            <span data-tour="create">
              <IconButton icon="plus" label="Create or import" onClick={(e) => openMenu(e, createMenuItems())} />
            </span>
          </div>
        </header>
        {showFilter && (
          <div className="library-filter">
            <Icon name="search" size={16} />
            <input autoFocus placeholder="Search in Your Library" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </div>
        )}

        <div
          className="library-list"
          data-tour="library"
          onDragOver={(e) => drag && (e.preventDefault(), hint && setHint(null))}
          onDrop={(e) => {
            e.preventDefault();
            if (drag) moveItem(drag, { end: true });
            setDrag(null);
            setHint(null);
          }}
        >
          {liked && (!q || "liked songs".includes(q)) && (
            <button
              className={`library-item pinned-item ${view.kind === "playlist" && view.id === liked.id ? "active" : ""} ${hintClass(liked.id)}`}
              onDragOver={(e) => (drag ? (e.preventDefault(), e.stopPropagation(), hint && setHint(null)) : onDragOver(e, liked.id, "playlist"))}
              onDragLeave={(e) => !drag && hint?.id === liked.id && !(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node) && setHint(null)}
              onDrop={(e) => (drag ? dropAtTop(e) : onDrop(e))}
              onClick={() => navigate({ kind: "playlist", id: liked.id })}
              onContextMenu={(e) => (e.preventDefault(), openMenu(e, playlistMenuItems(liked)))}
            >
              <span className="wear-wrap">
                <div className="cover cover-liked" style={{ width: 48, height: 48, minWidth: 48, borderRadius: 4 }}>
                  <Icon name="heart" size={20} />
                </div>
                <WearLayer target="p|liked" radius={4} />
                <ListBadge target="p|liked" name="Liked Songs" size={17} />
              </span>
              <div className="library-item-text">
                <span className="library-item-name">Liked Songs</span>
                <span className="library-item-sub">
                  <PlaylistStatusIcon p={liked} />
                  Playlist · {plural(liked.entries.length, "song")}
                </span>
              </div>
            </button>
          )}
          {(!q || "all songs".includes(q)) && (
            <button
              className={`library-item pinned-item ${view.kind === "all" ? "active" : ""}`}
              onDragOver={(e) => drag && (e.preventDefault(), e.stopPropagation(), hint && setHint(null))}
              onDrop={(e) => dropAtTop(e)}
              onClick={() => navigate({ kind: "all" })}
            >
              <div className="cover cover-all" style={{ width: 48, height: 48, minWidth: 48, borderRadius: 4 }}>
                <Icon name="songs" size={22} />
              </div>
              <div className="library-item-text">
                <span className="library-item-name">All Songs</span>
                <span className="library-item-sub">Library · {plural(trackCount, "song")}</span>
              </div>
            </button>
          )}

          {top.map((x) => (x.kind === "folder" ? folderBlock(x.item as Folder) : playlistRow(x.item as Playlist)))}

          {savedAlbums.filter((a) => !q || `${a.name} ${a.artist}`.toLowerCase().includes(q)).map(albumRow)}

          {top.length === 0 && (
            <div className="library-empty">
              <p className="library-empty-title">Create your first playlist</p>
              <p>Make your own or import music from your computer. Right-click a playlist to sync it with a Spotify playlist.</p>
              <div className="library-empty-actions">
                <button className="btn primary small" onClick={() => createLocalPlaylist()}>
                  Create playlist
                </button>
                <button className="btn outline small" onClick={() => importMusic("files")}>
                  Import music
                </button>
              </div>
            </div>
          )}
        </div>
      </section>
    </aside>
  );
}
