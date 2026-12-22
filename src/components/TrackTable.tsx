import { pluginSongMenu } from "../plugins";
import { SongBadge } from "./Plugged";
import { useFlip } from "../flip";
import { TRACK_DRAG } from "../dragTrack";
import { notNowItems } from "../notNow";
import { isSnoozed, snoozeLeft } from "../snooze";
import { chooseVideoSound, importVideo, removeVideo, watchVideo } from "../musicVideo";
import { showsVideo, usesVideoSound } from "../sound";
import { ArtistLinks, goToArtist } from "./ArtistView";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

const ROW_H = 56;
const OVERSCAN = 12;
const VIRTUALIZE_AFTER = 80;
import {
  addToPlaylist,
  canRemoveEntry,
  moveInPlaylist,
  createLocalPlaylist,
  deleteSongsEverywhere,
  downloadMissing,
  confirmRemoveDownloads,
  isLiked,
  redownload,
  toggleLike,
  removeFromPlaylist,
  toggleIgnore,
} from "../actions";
import { Icon } from "../icons";
import { effectiveMeta, formatDuration, isSynced, trackDuration } from "../meta";
import { addToQueue, currentTrackId, playList, toggle } from "../player";
import { get, navigate, openMenu, set, toast, useStore, type MenuItem } from "../store";
import { albumKeyOf, libraryAlbums } from "../albums";
import type { Playlist, PlaylistEntry, Track } from "../types";
import { Cover, IconButton, moreItems } from "./common";
import { sendTracksMenuItem } from "./Devices";

export interface Row {
  track: Track;
  entry?: PlaylistEntry;
}

function StatusCell({ t }: { t: Track }) {
  switch (t.status) {
    case "downloaded":
      if (t.source.origin === "local") {
        return (
          <span className="status ok" title="Imported from your computer">
            <Icon name="import" size={16} />
          </span>
        );
      }
      return t.error ? (
        <span className="status warn" title={t.error}>
          <Icon name="checkCircle" size={16} />
        </span>
      ) : (
        <span className="status ok" title="Downloaded">
          <Icon name="checkCircle" size={16} />
        </span>
      );
    case "queued":
      return (
        <span className="status dim" title="Waiting to download">
          <Icon name="clock" size={16} />
          <span>Queued</span>
        </span>
      );
    case "searching":
    case "downloading":
    case "tagging":
      return (
        <span className="status busy">
          <Icon name="spinner" size={16} />
          <span>{t.status === "searching" ? "Matching" : t.status === "tagging" ? "Tagging" : "Downloading"}</span>
        </span>
      );
    case "error":
      return (
        <button className="status err" title={`${t.error ?? "Failed"} (click to retry)`} onClick={(e) => (e.stopPropagation(), redownload([t.id]))}>
          <Icon name="alert" size={16} />
          <span>Failed</span>
        </button>
      );
    default:
      return (
        <button className="status dim" title="Download" onClick={(e) => (e.stopPropagation(), downloadMissing([t.id]))}>
          <Icon name="downloadCircle" size={16} />
        </button>
      );
  }
}

export function buildMenu(ids: string[], playlist: Playlist | undefined, contextId: string, allIds: string[]): MenuItem[] {
  const { library } = get();
  const single = ids.length === 1 ? library.tracks[ids[0]] : undefined;
  const others = library.playlists.filter((p) => p.id !== playlist?.id);
  /** Rarely needed: shown under "More". */
  const more: MenuItem[] = [];
  const items: MenuItem[] = [
    {
      label: "Play",
      icon: "play",
      disabled: single ? single.status !== "downloaded" : false,
      onClick: () => playList(contextId, ids.length > 1 ? ids : allIds, ids[0]),
    },
    { label: "Add to queue", icon: "queue", onClick: () => addToQueue(ids) },
    {
      label: "Add to playlist",
      icon: "plus",
      submenu: [
        { label: "New playlist", icon: "plus", onClick: () => createLocalPlaylist(undefined, ids) },
        ...(others.length ? [{ separator: true, label: "" }] : []),
        ...others.map((p) => ({ label: p.name, onClick: () => addToPlaylist(p.id, ids) })),
      ],
    },
  ];
  const allLiked = ids.every((id) => isLiked(library, id));
  items.push({
    label: allLiked ? "Remove from Liked Songs" : "Save to Liked Songs",
    icon: "heart",
    onClick: () => toggleLike(ids),
  });
  if (!single && ids.length > 1) {
    items.push({ label: `Edit details of ${ids.length} songs`, icon: "pencil", onClick: () => set({ dialog: { kind: "multiEdit", trackIds: ids } }) });
  }
  if (single) {
    // Go to the song's artist (a choice when it has several) and album.
    const sm = effectiveMeta(single);
    const artists = [...new Set(sm.artists.filter(Boolean))];
    if (artists.length === 1) items.push({ label: "Go to artist", icon: "user", onClick: () => goToArtist(artists[0]) });
    else if (artists.length > 1) items.push({ label: "Go to artist", icon: "user", submenu: artists.map((a) => ({ label: a, onClick: () => goToArtist(a) })) });
    const albumKey = albumKeyOf(single);
    if (albumKey && libraryAlbums(library).has(albumKey)) {
      items.push({ label: "Go to album", icon: "vinyl", onClick: () => navigate({ kind: "album", key: albumKey }) });
    }
    items.push({ label: "Edit details", icon: "pencil", onClick: () => set({ dialog: { kind: "edit", trackId: single.id } }) });
    more.push({ label: "Find different lyrics", icon: "mic", onClick: () => set({ dialog: { kind: "lyrics", trackId: single.id } }) });
    if (single.source.origin !== "local") {
      more.push({ label: "Find a different match", icon: "wand", onClick: () => set({ dialog: { kind: "match", trackId: single.id } }) });
    }
  }
  if (single?.filePath) {
    const job = get().videoJobs[single.id];
    items.push({
      label: "Music video",
      icon: "video",
      submenu: job
        ? [{ label: job === "downloading" ? "Downloading…" : "Converting…", icon: "spinner", disabled: true }]
        : [
            { label: single.video ? "Download a different one" : "Download music video", icon: "download", onClick: () => set({ dialog: { kind: "video", trackId: single.id } }) },
            { label: "Import a video file", icon: "import", onClick: () => importVideo(single) },
            ...(single.video
              ? [
                  ...(showsVideo(single) && single.videoAudio
                    ? [usesVideoSound(single) ? { label: "Play the song's sound", icon: "note", onClick: () => chooseVideoSound(single, "song") } : { label: "Play the video's sound", icon: "volume", onClick: () => chooseVideoSound(single, "video") }]
                    : []),
                  ...(showsVideo(single) ? [{ label: "Choose which parts play", icon: "crop", onClick: () => set({ dialog: { kind: "videoClips" as const, trackId: single.id } }) }] : []),
                  { label: single.videoOff ? "Watch the video" : "Don't show the video", icon: single.videoOff ? "video" : "videoOff", onClick: () => watchVideo(single, !!single.videoOff) },
                  { label: "Show in folder", icon: "folder", onClick: () => void revealItemInDir(single.video!).catch((e) => toast(String(e), "error")) },
                  { label: "Remove music video", icon: "trash", danger: true, onClick: () => void removeVideo(single) },
                ]
              : []),
          ],
    });
  }
  if (playlist && isSynced(playlist)) {
    const entries = playlist.entries.filter((e) => ids.includes(e.trackId));
    const allIgnored = entries.length > 0 && entries.every((e) => e.ignored);
    more.push({
      label: allIgnored ? "Stop ignoring during sync" : "Ignore during sync",
      icon: allIgnored ? "unlock" : "lock",
      onClick: () => entries.filter((e) => e.ignored === allIgnored).forEach((e) => toggleIgnore(playlist.id, e.trackId)),
    });
  }
  const anyLocal = ids.some((id) => library.tracks[id]?.source.origin === "local");
  if (!anyLocal) {
    // Getting it is worth a place of its own; getting it again isn't.
    (ids.every((id) => library.tracks[id]?.status === "downloaded") ? more : items).push({
      label: ids.every((id) => library.tracks[id]?.status === "downloaded") ? "Re-download" : "Download",
      icon: "download",
      onClick: () => redownload(ids),
    });
    if (ids.some((id) => library.tracks[id]?.filePath)) {
      more.push({ label: "Remove download", icon: "minus", onClick: () => confirmRemoveDownloads(ids) });
    }
  }
  const send = sendTracksMenuItem(ids);
  if (send) items.push(send);
  if (single?.filePath) {
    more.push({
      label: "Show in folder",
      icon: "folder",
      onClick: () => revealItemInDir(single.filePath!).catch((e) => toast(String(e), "error")),
    });
  }
  items.push(...pluginSongMenu(ids), ...moreItems(more), { separator: true, label: "" });
  if (playlist) {
    const removable = ids.filter((id) => canRemoveEntry(playlist, id));
    items.push({
      label: "Remove from playlist",
      icon: "minus",
      disabled: removable.length === 0,
      hint: removable.length === 0 ? "Part of a synced playlist. Ignore it first to remove it." : undefined,
      onClick: () => removeFromPlaylist(playlist.id, removable),
    });
  }
  items.push({ label: "Not now", icon: "snooze", danger: true, submenu: notNowItems(ids) });
  items.push({ label: ids.length > 1 ? "Delete songs" : "Delete song", icon: "trash", danger: true, onClick: () => deleteSongsEverywhere(ids) });
  return items;
}

/**
 * When "go to what's playing" asked for a song, scrolls this table to it and highlights it
 * briefly. `ready` changes when the rows load (album tracklists come in later).
 */
export function useFocusRow(ready?: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const focus = useStore((s) => s.focus);
  useEffect(() => {
    if (!focus || Date.now() - focus.at > 4000) return;
    const el = ref.current?.querySelector<HTMLElement>(`[data-track-id="${CSS.escape(focus.id)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.classList.remove("flash");
    void el.offsetWidth;
    el.classList.add("flash");
    set({ focus: null });
  }, [focus, ready]);
  return ref;
}

/** `movable`: songs can be dragged to another place in the playlist (not while the list is filtered). */
export function TrackTable({ rows, playlist, contextId, movable = false }: { rows: Row[]; playlist?: Playlist; contextId: string; movable?: boolean }) {
  const playingId = useStore((s) => s.player.queue[s.player.index]);
  const likedIds = useStore((s) => s.library.playlists.find((p) => p.id === "liked")?.entries);
  const liked = useMemo(() => new Set((likedIds ?? []).map((e) => e.trackId)), [likedIds]);
  const isPlaying = useStore((s) => s.player.playing);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<number | null>(null);
  const allIds = useMemo(() => rows.map((r) => r.track.id), [rows]);
  const synced = !!playlist && isSynced(playlist);
  const tableRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // Only the rows on screen (plus a margin) are rendered, so long lists like All Songs open instantly.
  const virtual = rows.length > VIRTUALIZE_AFTER;
  const [range, setRange] = useState<[number, number]>([0, Math.min(rows.length, 40)]);
  const [flashId, setFlashId] = useState<string | null>(null);
  const focus = useStore((s) => s.focus);

  // Dragging songs: within the playlist to move them, or onto a playlist in the sidebar to add them.
  const [dragging, setDragging] = useState<string[] | null>(null);
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null);
  const canMove = movable && !!playlist && !synced;
  useStore((s) => s.settings.snoozed); // redrawn when a song is set aside or brought back
  useFlip(bodyRef, "data-track-id", virtual ? null : allIds);
  const onDragOver = (e: React.DragEvent) => {
    if (!dragging || !canMove) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const row = (e.target as HTMLElement).closest<HTMLElement>("[data-track-id]");
    if (row) {
      const r = row.getBoundingClientRect();
      const next = { id: row.dataset.trackId!, after: e.clientY > r.top + r.height / 2 };
      if (drop?.id !== next.id || drop.after !== next.after) setDrop(next);
    }
    // Near the top or bottom the list scrolls along.
    const s = scrollerOf();
    if (s) {
      const r = s.getBoundingClientRect();
      if (e.clientY < r.top + 90) s.scrollTop -= 14;
      else if (e.clientY > r.bottom - 60) s.scrollTop += 14;
    }
  };
  const onDrop = (e: React.DragEvent) => {
    if (!dragging || !drop || !canMove) return;
    e.preventDefault();
    const i = allIds.indexOf(drop.id) + (drop.after ? 1 : 0);
    moveInPlaylist(playlist!.id, dragging, allIds[i] ?? null);
    setDragging(null);
    setDrop(null);
  };

  const scrollerOf = () => tableRef.current?.closest<HTMLElement>(".main-scroll") ?? null;
  const bodyTopIn = (scroller: HTMLElement) =>
    bodyRef.current!.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;

  useLayoutEffect(() => {
    if (!virtual) return;
    const scroller = scrollerOf();
    if (!scroller || !bodyRef.current) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const top = bodyTopIn(scroller);
      const first = Math.max(0, Math.floor((scroller.scrollTop - top) / ROW_H) - OVERSCAN);
      const last = Math.min(rows.length, Math.ceil((scroller.scrollTop - top + scroller.clientHeight) / ROW_H) + OVERSCAN);
      setRange((r) => (r[0] === first && r[1] === last ? r : [first, Math.max(first, last)]));
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    const ro = new ResizeObserver(onScroll);
    ro.observe(scroller);
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [virtual, rows.length]);

  // "Go to what's playing": scroll to the song (it may not be rendered yet) and highlight it.
  useEffect(() => {
    if (!focus || Date.now() - focus.at > 4000) return;
    const idx = rows.findIndex((r) => r.track.id === focus.id);
    const scroller = scrollerOf();
    if (idx < 0 || !scroller || !bodyRef.current) return;
    scroller.scrollTo({ top: bodyTopIn(scroller) + idx * ROW_H - scroller.clientHeight / 2 + ROW_H / 2, behavior: "smooth" });
    setFlashId(focus.id);
    set({ focus: null });
    const t = window.setTimeout(() => setFlashId(null), 1900);
    return () => window.clearTimeout(t);
  }, [focus, rows]);

  const select = (e: React.MouseEvent, i: number) => {
    const id = rows[i].track.id;
    if (e.shiftKey && anchor !== null) {
      const [a, b] = [Math.min(anchor, i), Math.max(anchor, i)];
      setSelected(new Set(rows.slice(a, b + 1).map((r) => r.track.id)));
    } else if (e.ctrlKey || e.metaKey) {
      const next = new Set(selected);
      next.has(id) ? next.delete(id) : next.add(id);
      setSelected(next);
      setAnchor(i);
    } else {
      setSelected(new Set([id]));
      setAnchor(i);
    }
  };

  // Ctrl/Cmd+A selects every song in the list, Escape clears the selection.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (e.target as HTMLElement)?.isContentEditable) return;
      const st = get();
      if (st.dialog || st.prompt || st.menu || st.recordOpen || st.recapOpen) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setSelected(new Set(allIds));
        setAnchor(0);
      } else if (e.key === "Escape" && selected.size) {
        setSelected(new Set());
        setAnchor(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [allIds, selected.size]);

  // Songs that left the list drop out of the selection.
  useEffect(() => {
    if (!selected.size) return;
    const present = new Set(allIds);
    if ([...selected].some((id) => !present.has(id))) setSelected(new Set([...selected].filter((id) => present.has(id))));
  }, [allIds]);

  const selectedIds = allIds.filter((id) => selected.has(id));

  const play = (id: string) => {
    const t = get().library.tracks[id];
    if (t?.status !== "downloaded") {
      toast("That song isn't downloaded yet.");
      return;
    }
    if (currentTrackId() === id) toggle();
    else playList(contextId, allIds, id);
  };

  if (rows.length === 0) {
    return <div className="table-empty">No songs here yet.</div>;
  }

  return (
    <div className="track-table" role="grid" ref={tableRef}>
      {selectedIds.length > 1 && <SelectionBar ids={selectedIds} playlist={playlist} contextId={contextId} allIds={allIds} onClear={() => setSelected(new Set())} />}
      <div className="track-row track-head">
        <span className="col-num">#</span>
        <span className="col-title">Title</span>
        <span className="col-album">Album</span>
        <span className="col-status">Status</span>
        <span className="col-dur">
          <Icon name="clock" size={16} />
        </span>
        <span className="col-actions" />
      </div>
      <div
        ref={bodyRef}
        onDragOver={onDragOver}
        onDrop={onDrop}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDrop(null)}
        style={virtual ? { paddingTop: range[0] * ROW_H, paddingBottom: Math.max(0, rows.length - range[1]) * ROW_H } : undefined}
      >
      {(virtual ? rows.slice(range[0], range[1]) : rows).map(({ track: t, entry }, j) => {
        const i = virtual ? range[0] + j : j;
        const m = effectiveMeta(t);
        const current = playingId === t.id;
        const sel = selected.has(t.id);
        const resting = isSnoozed(t.id);
        return (
          <div
            key={t.id}
            data-track-id={t.id}
            className={`track-row ${sel ? "selected" : ""} ${current ? "current" : ""} ${entry?.ignored ? "ignored" : ""} ${t.status !== "downloaded" ? "not-downloaded" : ""} ${flashId === t.id ? "flash" : ""} ${dragging?.includes(t.id) ? "dragging" : ""} ${drop?.id === t.id ? (drop.after ? "drop-after" : "drop-before") : ""} ${resting ? "resting" : ""}`}
            draggable
            onDragStart={(e) => {
              const ids = selected.has(t.id) ? selectedIds : [t.id];
              e.dataTransfer.effectAllowed = "copyMove";
              e.dataTransfer.setData(TRACK_DRAG, ids.join("\n"));
              e.dataTransfer.setData("text/plain", ids.join("\n"));
              setDragging(ids);
            }}
            onDragEnd={() => (setDragging(null), setDrop(null))}
            onClick={(e) => select(e, i)}
            onDoubleClick={() => play(t.id)}
            onContextMenu={(e) => {
              e.preventDefault();
              let ids = [...selected];
              if (!selected.has(t.id)) {
                ids = [t.id];
                setSelected(new Set(ids));
                setAnchor(i);
              }
              openMenu(e, buildMenu(ids, playlist, contextId, allIds));
            }}
          >
            <span className="col-num">
              <span className="num">{current && isPlaying ? <Icon name="volume" size={16} className="accent" /> : i + 1}</span>
              <button className="row-play" onClick={(e) => (e.stopPropagation(), play(t.id))} aria-label="Play">
                <Icon name={current && isPlaying ? "pause" : "play"} size={14} />
              </button>
            </span>
            <span className="col-title">
              <span className="press-wrap">
                <Cover url={m.coverUrl} seed={t.id} size={40} />
                {/* Not in daily mixes and Discover Weekly, which nobody keeps. */}
                {!/^(mix:|discover)/.test(contextId) && <SongBadge id={t.id} size={15} from={4} />}
              </span>
              <span className="title-text">
                <span className="track-name">
                  {m.title}
                  {Object.keys(t.overrides).length > 0 && (
                    <span className="tag" title="You edited this song's details">
                      edited
                    </span>
                  )}
                  {resting && (
                    <span className="tag" title={`Skipped for now: ${snoozeLeft(t.id)}`}>
                      not now
                    </span>
                  )}
                  {synced && entry?.manual && (
                    <span className="tag" title="Added by you; sync keeps it">
                      added
                    </span>
                  )}
                </span>
                <span className="track-artist">
                  {t.source.explicit && <span className="explicit">E</span>}
                  <ArtistLinks names={m.artists} />
                </span>
              </span>
            </span>
            <span className="col-album">
              {m.album && t.status === "downloaded" ? (
                <button
                  className="link-text"
                  onClick={(e) => {
                    e.stopPropagation();
                    const key = albumKeyOf(t);
                    if (key) navigate({ kind: "album", key });
                  }}
                >
                  {m.album}
                </button>
              ) : (
                m.album
              )}
            </span>
            <span className="col-status">
              <StatusCell t={t} />
            </span>
            <span className="col-dur">{formatDuration(trackDuration(t))}</span>
            <span className="col-actions">
              <button
                className={`icon-btn heart-btn ${liked.has(t.id) ? "liked" : "hover-only"}`}
                title={liked.has(t.id) ? "Remove from Liked Songs" : "Save to Liked Songs"}
                aria-label={liked.has(t.id) ? "Remove from Liked Songs" : "Save to Liked Songs"}
                onClick={(e) => (e.stopPropagation(), toggleLike([t.id]))}
              >
                <Icon name={liked.has(t.id) ? "heart" : "heartOutline"} size={16} />
              </button>
              {synced && entry && (
                <IconButton
                  icon={entry.ignored ? "lock" : "unlock"}
                  label={entry.ignored ? "Ignored during sync (click to stop ignoring)" : "Ignore during sync"}
                  active={entry.ignored}
                  className={entry.ignored ? "pinned" : "hover-only"}
                  size={16}
                  onClick={(e) => (e.stopPropagation(), toggleIgnore(playlist!.id, t.id))}
                />
              )}
              <IconButton
                icon="more"
                label="More options"
                className="hover-only"
                size={18}
                onClick={(e) => {
                  e.stopPropagation();
                  const ids = selected.has(t.id) ? [...selected] : [t.id];
                  openMenu(e, buildMenu(ids, playlist, contextId, allIds));
                }}
              />
            </span>
          </div>
        );
      })}
      </div>
    </div>
  );
}

/** Shown while several songs are selected: the common actions, plus everything else under "More". */
function SelectionBar({ ids, playlist, contextId, allIds, onClear }: { ids: string[]; playlist?: Playlist; contextId: string; allIds: string[]; onClear: () => void }) {
  const library = useStore((s) => s.library);
  const allLiked = ids.every((id) => isLiked(library, id));
  const removable = playlist ? ids.filter((id) => canRemoveEntry(playlist, id)) : [];
  const notDownloaded = ids.filter((id) => library.tracks[id] && library.tracks[id].status !== "downloaded" && library.tracks[id].source.origin !== "local");
  const others = library.playlists.filter((p) => p.id !== playlist?.id && p.source.kind !== "liked");
  return (
    <div className="selection-bar" onClick={(e) => e.stopPropagation()}>
      <strong>{ids.length} selected</strong>
      <button className="btn outline small" onClick={() => toggleLike(ids)}>
        <Icon name={allLiked ? "heart" : "heartOutline"} size={14} /> {allLiked ? "Unlike" : "Like"}
      </button>
      <button
        className="btn outline small"
        onClick={(e) =>
          openMenu(e, [
            { label: "New playlist", icon: "plus", onClick: () => createLocalPlaylist(undefined, ids) },
            ...(others.length ? [{ separator: true, label: "" }] : []),
            ...others.map((p) => ({ label: p.name, onClick: () => addToPlaylist(p.id, ids) })),
          ])
        }
      >
        <Icon name="plus" size={14} /> Add to playlist
      </button>
      <button className="btn outline small" onClick={() => set({ dialog: { kind: "multiEdit", trackIds: ids } })}>
        <Icon name="pencil" size={14} /> Edit
      </button>
      {notDownloaded.length > 0 && (
        <button className="btn outline small" onClick={() => downloadMissing(notDownloaded)}>
          <Icon name="download" size={14} /> Download {notDownloaded.length}
        </button>
      )}
      {playlist && removable.length > 0 && (
        <button className="btn outline small" onClick={() => removeFromPlaylist(playlist.id, removable)}>
          <Icon name="minus" size={14} /> Remove from playlist
        </button>
      )}
      <button className="btn plain small" onClick={(e) => openMenu(e, buildMenu(ids, playlist, contextId, allIds))}>
        <Icon name="more" size={14} /> More
      </button>
      <span className="selection-spacer" />
      <button className="link-btn" onClick={onClear} title="Clear selection (Esc)">
        Clear
      </button>
    </div>
  );
}
