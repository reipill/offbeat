// One-way sync: Spotify -> local playlist. Pure functions, no side effects.
import type { FetchedPlaylist, Library, Playlist, PlaylistEntry, SourceTrack, Track } from "./types";

export interface SyncPlan {
  playlistId: string;
  fetched: FetchedPlaylist;
  added: SourceTrack[];
  /** Track ids that will leave this playlist. */
  removed: string[];
  protectedCount: number;
  needsConfirm: boolean;
  reasons: string[];
  /** Spotify ids that were mapped to the id this library already uses for the same song. */
  aliased: string[];
}

/** Ignored and hand-added entries are never removed or modified by sync. */
export const isProtected = (e: PlaylistEntry) => e.ignored || e.manual;

export function newTrack(st: SourceTrack): Track {
  return {
    id: st.id,
    source: st,
    fallback: {},
    overrides: {},
    status: "pending",
    addedAt: new Date().toISOString(),
  };
}

function dedupe(tracks: SourceTrack[]): SourceTrack[] {
  const seen = new Set<string>();
  return tracks.filter((t) => (seen.has(t.id) ? false : (seen.add(t.id), true)));
}

export function planSync(pl: Playlist, fetched: FetchedPlaylist, aliases: Record<string, string> = {}): SyncPlan {
  // A song this library keeps under another id (same recording, different Spotify id).
  const aliased: string[] = [];
  const mapped = fetched.tracks.map((t) => {
    let id = t.id;
    for (let i = 0; i < 8 && aliases[id]; i++) id = aliases[id];
    if (id === t.id) return t;
    aliased.push(id);
    return { ...t, id };
  });
  const incoming = dedupe(mapped);
  const incomingIds = new Set(incoming.map((t) => t.id));
  const current = new Map(pl.entries.map((e) => [e.trackId, e]));

  const added = incoming.filter((t) => !current.has(t.id));
  const removed = pl.entries.filter((e) => !isProtected(e) && !incomingIds.has(e.trackId)).map((e) => e.trackId);
  const syncedCount = pl.entries.filter((e) => !isProtected(e)).length;

  const reasons: string[] = [];
  if (removed.length > 0 && !fetched.complete && fetched.warning) reasons.push(fetched.warning);
  if (syncedCount > 0 && incoming.length === 0) {
    reasons.push("Spotify returned an empty playlist. If that's a mistake, every synced song would be removed.");
  } else {
    const ratio = removed.length / Math.max(syncedCount, 1);
    if (removed.length >= 10 || (removed.length >= 3 && ratio > 0.25) || (removed.length >= 2 && ratio > 0.5)) {
      reasons.push(`This sync would remove ${removed.length} of ${syncedCount} synced songs.`);
    }
  }
  return {
    playlistId: pl.id,
    fetched: { ...fetched, tracks: incoming },
    added,
    removed,
    protectedCount: pl.entries.length - syncedCount,
    needsConfirm: !!pl.lastSynced && reasons.length > 0,
    reasons,
    aliased,
  };
}

/** Returns the updated library plus the ids that left this playlist. */
export function applySync(lib: Library, plan: SyncPlan): Library {
  const pl = lib.playlists.find((p) => p.id === plan.playlistId);
  if (!pl) return lib;
  const now = new Date().toISOString();
  const tracks = { ...lib.tracks };
  const old = pl.entries;
  const oldById = new Map(old.map((e) => [e.trackId, e]));
  const ignoredSomewhere = new Set(
    lib.playlists.flatMap((p) => p.entries.filter((e) => e.ignored).map((e) => e.trackId)),
  );

  const next: PlaylistEntry[] = [];
  for (const st of plan.fetched.tracks) {
    const prev = oldById.get(st.id);
    if (prev?.ignored) {
      next.push(prev); // don't touch it at all
      continue;
    }
    const existing = tracks[st.id];
    if (!existing) {
      tracks[st.id] = newTrack(st);
    } else if (!ignoredSomewhere.has(st.id) && !plan.aliased.includes(st.id)) {
      // Refresh Spotify's metadata but keep anything Spotify didn't send this time
      // (link scrapes don't include album info). User overrides live separately.
      const merged = { ...existing.source };
      for (const [k, v] of Object.entries(st)) if (v !== undefined && v !== "") (merged as any)[k] = v;
      tracks[st.id] = { ...existing, source: merged };
    }
    next.push(prev ? { ...prev, manual: false } : { trackId: st.id, ignored: false, manual: false, addedAt: now });
  }

  // Protected entries Spotify no longer has: keep them where they were.
  const inNext = new Set(next.map((e) => e.trackId));
  old.forEach((e, i) => {
    if (!isProtected(e) || inNext.has(e.trackId)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const idx = next.findIndex((n) => n.trackId === old[j].trackId);
      if (idx >= 0) {
        at = idx + 1;
        break;
      }
    }
    next.splice(at, 0, e);
    inNext.add(e.trackId);
  });

  const f = plan.fetched;
  const updated: Playlist = {
    ...pl,
    name: pl.custom?.name ? pl.name : f.name || pl.name,
    description: pl.custom?.description ? pl.description : f.description ?? pl.description,
    coverUrl: pl.custom?.cover ? pl.coverUrl : f.coverUrl ?? pl.coverUrl,
    owner: f.owner ?? pl.owner,
    entries: next,
    lastSynced: now,
    lastSyncWarning: f.complete ? undefined : f.warning,
  };
  return { ...lib, tracks, playlists: lib.playlists.map((p) => (p.id === pl.id ? updated : p)) };
}

/** Of the given ids, the ones no playlist references any more. */
export function findOrphans(lib: Library, candidateIds: string[]): string[] {
  const used = new Set(lib.playlists.flatMap((p) => p.entries.map((e) => e.trackId)));
  return [...new Set(candidateIds)].filter((id) => !used.has(id) && lib.tracks[id]);
}
