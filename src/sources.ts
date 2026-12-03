// Getting track lists from Spotify: public links (embed page) or the Web API.
import { api } from "./api";
import type { FetchedPlaylist, Source, SourceTrack } from "./types";

// ------------------------------------------------------------------ helpers

type Json = any;

/** Depth-first search through the embed page's data for the first object matching `test`. */
function findDeep(node: Json, test: (o: Json) => boolean, depth = 0): Json | undefined {
  if (!node || typeof node !== "object" || depth > 12) return undefined;
  if (!Array.isArray(node) && test(node)) return node;
  for (const v of Object.values(node)) {
    const hit = findDeep(v, test, depth + 1);
    if (hit) return hit;
  }
  return undefined;
}

function pickImage(images: Json): string | undefined {
  const list: Json[] = Array.isArray(images) ? images : images?.sources ?? images?.items ?? [];
  if (!list.length) return undefined;
  const sorted = [...list].sort((a, b) => (b.width ?? b.maxWidth ?? 0) - (a.width ?? a.maxWidth ?? 0));
  return sorted[0].url;
}

function idFromUri(uri: string): string | undefined {
  const m = /^spotify:track:([A-Za-z0-9]+)$/.exec(uri ?? "");
  return m?.[1];
}

function splitArtists(subtitle: string | undefined): string[] {
  if (!subtitle) return ["Unknown artist"];
  return subtitle
    .replace(/ /g, " ")
    .split(/,\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function artistsOf(t: Json): string[] {
  const list = t.artists?.items ?? t.artists;
  if (Array.isArray(list) && list.length) {
    return list.map((a: Json) => a.name ?? a.profile?.name).filter(Boolean);
  }
  return splitArtists(t.subtitle);
}

function durationOf(t: Json): number {
  const d = t.duration ?? t.duration_ms ?? t.durationMs;
  if (typeof d === "number") return d;
  if (typeof d?.totalMilliseconds === "number") return d.totalMilliseconds;
  return 0;
}

function yearOf(t: Json): string | undefined {
  const d = t.releaseDate?.isoString ?? t.release_date ?? t.releaseDate;
  return typeof d === "string" && d.length >= 4 ? d.slice(0, 4) : undefined;
}

const LIKELY_CAP = 100;

// ------------------------------------------------------------------ links

export async function fetchFromLink(url: string): Promise<FetchedPlaylist & { kind: string; canonicalUrl: string }> {
  const r = await api.scrapeSpotifyLink(url);
  if (r.kind === "track") {
    throw new Error("That's a link to a single song. Use \"Add song\" instead.");
  }
  const data = JSON.parse(r.nextData);
  const entity = findDeep(data, (o) => Array.isArray(o.trackList));
  if (!entity) {
    throw new Error("Couldn't find the track list on that page. Spotify may have changed its embed format.");
  }
  const cover = pickImage(entity.coverArt ?? entity.images ?? entity.visualIdentity?.image);
  const isAlbum = r.kind === "album";
  const albumName = entity.name ?? entity.title;
  const albumArtist = isAlbum ? artistsOf(entity)[0] : undefined;

  const tracks: SourceTrack[] = [];
  (entity.trackList as Json[]).forEach((t, i) => {
    const id = idFromUri(t.uri);
    if (!id) return; // skips podcast episodes and local files
    tracks.push({
      id,
      origin: "spotify",
      title: t.title ?? t.name ?? "Unknown title",
      artists: artistsOf(t),
      durationMs: durationOf(t),
      explicit: !!t.isExplicit,
      album: isAlbum ? albumName : undefined,
      albumArtist,
      coverUrl: isAlbum ? cover : undefined,
      trackNumber: isAlbum ? i + 1 : undefined,
      year: isAlbum ? yearOf(entity) : undefined,
    });
  });

  const possiblyCut = tracks.length >= LIKELY_CAP && tracks.length % LIKELY_CAP === 0;
  return {
    kind: r.kind,
    canonicalUrl: r.canonicalUrl,
    name: albumName ?? "Untitled",
    description: isAlbum ? artistsOf(entity).join(", ") : entity.description ?? "",
    owner: isAlbum ? albumArtist : entity.subtitle,
    coverUrl: cover,
    tracks,
    complete: !possiblyCut,
    warning: possiblyCut
      ? `Spotify's public link returned exactly ${tracks.length} songs, so the list may be cut off. Connect your Spotify account to sync the full playlist if you own it.`
      : undefined,
  };
}

export async function fetchTrackFromLink(url: string): Promise<SourceTrack> {
  const r = await api.scrapeSpotifyLink(url);
  if (r.kind !== "track") throw new Error("That's a playlist or album link. Use \"Add playlist\" for it.");
  const data = JSON.parse(r.nextData);
  const t = findDeep(
    data,
    (o) => typeof o.uri === "string" && o.uri === `spotify:track:${r.id}` && (o.name || o.title),
  );
  if (!t) throw new Error("Couldn't read that song's details from Spotify.");
  return {
    id: r.id,
    origin: "spotify",
    title: t.name ?? t.title,
    artists: artistsOf(t),
    durationMs: durationOf(t),
    explicit: !!t.isExplicit,
    coverUrl: pickImage(t.coverArt ?? t.album?.images ?? t.visualIdentity?.image),
    album: t.album?.name,
    year: yearOf(t),
  };
}

// ------------------------------------------------------------------ Web API

function fromApiTrack(t: Json): SourceTrack | null {
  if (!t || t.type !== "track" || t.is_local || !t.id) return null;
  return {
    id: t.id,
    origin: "spotify",
    title: t.name,
    artists: (t.artists ?? []).map((a: Json) => a.name),
    album: t.album?.name,
    albumArtist: t.album?.artists?.[0]?.name,
    durationMs: t.duration_ms ?? 0,
    coverUrl: pickImage(t.album?.images),
    trackNumber: t.track_number,
    year: t.album?.release_date?.slice(0, 4),
    explicit: !!t.explicit,
    isrc: t.external_ids?.isrc,
  };
}

async function pagedItems(firstUrl: string): Promise<Json[]> {
  const out: Json[] = [];
  let url: string | null = firstUrl;
  while (url) {
    const page: Json = await api.spotifyGet(url);
    out.push(...(page.items ?? []));
    url = page.next ?? null;
  }
  return out;
}

export interface MyPlaylist {
  id: string;
  name: string;
  image?: string;
  owner: string;
  total: number;
  readable: boolean;
  url: string;
}

export async function getMe(): Promise<{ id: string; displayName: string }> {
  const me = await api.spotifyGet("/v1/me");
  return { id: me.id, displayName: me.display_name ?? me.id };
}

export async function listMyPlaylists(): Promise<MyPlaylist[]> {
  const me = await getMe();
  const items = await pagedItems("/v1/me/playlists?limit=50");
  return items.filter(Boolean).map((p: Json) => ({
    id: p.id,
    name: p.name,
    image: pickImage(p.images),
    owner: p.owner?.display_name ?? p.owner?.id ?? "",
    total: p.items?.total ?? p.tracks?.total ?? 0,
    // Spotify only returns songs for playlists you own or collaborate on.
    readable: p.owner?.id === me.id || !!p.collaborative,
    url: p.external_urls?.spotify ?? `https://open.spotify.com/playlist/${p.id}`,
  }));
}

export async function fetchFromApi(playlistId: string): Promise<FetchedPlaylist> {
  const meta: Json = await api.spotifyGet(`/v1/playlists/${playlistId}`);
  let items: Json[];
  try {
    items = await pagedItems(`/v1/playlists/${playlistId}/items?limit=50`);
  } catch (e) {
    if (/\b(403|404)\b/.test(String(e))) {
      throw new Error(
        "Spotify only returns songs for playlists you own or collaborate on. Add this one by link instead.",
      );
    }
    throw e;
  }
  const tracks = items.map((it) => fromApiTrack(it.item ?? it.track)).filter((t): t is SourceTrack => !!t);
  return {
    name: meta.name,
    description: stripHtml(meta.description ?? ""),
    coverUrl: pickImage(meta.images),
    owner: meta.owner?.display_name,
    tracks,
    complete: true,
  };
}

function stripHtml(s: string): string {
  // DOMParser builds an inert document: no scripts run and no images load, so
  // event handlers like <img onerror> in a playlist description can't fire.
  const doc = new DOMParser().parseFromString(s, "text/html");
  return doc.body.textContent ?? "";
}

export async function fetchSource(source: Source): Promise<FetchedPlaylist> {
  switch (source.kind) {
    case "link":
      return fetchFromLink(source.url);
    case "api":
      return fetchFromApi(source.playlistId);
    case "liked":
    case "local":
      throw new Error("Local playlists don't sync.");
  }
}

/** Builds a track from a YouTube video for songs added that way. */
export function trackFromYoutube(c: { videoId: string; title: string; channel?: string; durationSec?: number; thumbnail?: string }): SourceTrack {
  let artist = (c.channel ?? "Unknown artist").replace(/ - Topic$/i, "").replace(/VEVO$/i, "").trim();
  let title = c.title;
  const dash = c.title.match(/^(.+?)\s+[-–]\s+(.+)$/);
  if (dash) {
    artist = dash[1].trim();
    title = dash[2].trim();
  }
  title = title.replace(/\s*[([](official|lyric|audio|video|music video|visualizer)[^)\]]*[)\]]/gi, "").trim();
  return {
    id: `yt:${c.videoId}`,
    origin: "youtube",
    title,
    artists: [artist],
    durationMs: Math.round((c.durationSec ?? 0) * 1000),
    coverUrl: c.thumbnail,
  };
}

export function videoIdFromUrl(input: string): string | null {
  const s = input.trim();
  const m =
    s.match(/[?&]v=([A-Za-z0-9_-]{11})/) ??
    s.match(/youtu\.be\/([A-Za-z0-9_-]{11})/) ??
    s.match(/\/shorts\/([A-Za-z0-9_-]{11})/);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{11}$/.test(s) ? s : null;
}
