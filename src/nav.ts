// "Go to what's playing": opens the playlist, album or mix the song is playing from and
// scrolls to the song. A song played on its own opens its album (or single).
import { albumKeyOf, libraryAlbums } from "./albums";
import { get, getTrack, navigate, openMenu, set } from "./store";
import { buildMenu } from "./components/TrackTable";
import { TRACK_DRAG } from "./dragTrack";
import type { View } from "./types";

export function contextView(contextId: string | null): View | null {
  if (!contextId || contextId === "search" || contextId === "queue" || contextId === "recap") return null;
  if (contextId === "all") return { kind: "all" };
  if (contextId === "recent") return { kind: "recent" };
  if (contextId.startsWith("artist:")) return { kind: "artist", name: contextId.slice(7) };
  if (contextId === "discover") return { kind: "discover" };
  if (contextId === "mood") return { kind: "mood" };
  if (contextId.startsWith("tape:")) return get().library.mixtapes?.some((m) => m.id === contextId.slice(5)) ? { kind: "mixtape", id: contextId.slice(5) } : null;
  if (contextId.startsWith("album:")) return { kind: "album", key: contextId.slice(6) };
  if (contextId.startsWith("mix:")) return { kind: "mix", index: Number(contextId.slice(4)) };
  if (!get().library.playlists.some((p) => p.id === contextId)) return null;
  return { kind: "playlist", id: contextId };
}

/** Scroll to (and briefly highlight) this song on the page being opened. */
export function focusTrack(id: string) {
  set({ focus: { id, at: Date.now() } });
}

export function goToPlaying() {
  const { player, library } = get();
  const id = player.queue[player.index];
  if (!id) return;
  let v = contextView(player.contextId);
  if (!v) {
    const t = getTrack(id);
    const key = t && library.tracks[id] ? albumKeyOf(t) : null;
    if (key && libraryAlbums(library).has(key)) v = { kind: "album", key };
    else if (library.tracks[id]) v = { kind: "all" };
    else if (id.startsWith("yt:")) v = { kind: "discover" };
  }
  if (!v) return;
  navigate(v);
  focusTrack(id);
}

/**
 * The playing song (bottom left, Now Playing panel): drag it onto a playlist to add it there,
 * right-click it for the usual song menu.
 */
export function nowPlayingDragProps(trackId: string) {
  const inLibrary = () => !!get().library.tracks[trackId];
  return {
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      if (!inLibrary()) return e.preventDefault();
      e.dataTransfer.effectAllowed = "copy";
      e.dataTransfer.setData(TRACK_DRAG, trackId);
      e.dataTransfer.setData("text/plain", trackId);
      document.body.classList.add("dragging-track");
    },
    onDragEnd: () => document.body.classList.remove("dragging-track"),
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (!inLibrary()) return;
      const { player } = get();
      openMenu(e, buildMenu([trackId], undefined, player.contextId ?? "search", [trackId]));
    },
  };
}
