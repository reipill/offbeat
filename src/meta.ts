import { convertFileSrc } from "@tauri-apps/api/core";
import type { Meta, Playlist, Track } from "./types";
import { genreOf, styleOf } from "./albums";

/** Image URLs: http(s) as-is; "local:<path>" (covers from imported files) via the asset protocol. */
export function resolveImage(url?: string): string | undefined {
  if (!url) return undefined;
  return url.startsWith("local:") ? convertFileSrc(url.slice(6)) : url;
}

/** What Spotify/YouTube says, before user edits. */
export function baseMeta(t: Track): Meta {
  const s = t.source;
  return {
    title: s.title,
    artists: s.artists,
    album: s.album || t.fallback.album || "",
    albumArtist: s.albumArtist || t.fallback.albumArtist || s.artists[0] || "",
    trackNumber: s.trackNumber ?? t.fallback.trackNumber ?? null,
    year: s.year || t.fallback.year || "",
    coverUrl: s.coverUrl || t.fallback.coverUrl || "",
    // Unless the song has its own, its artist's genre and style (looked up online).
    genre: t.fallback.genre || genreOf(s.artists[0]) || genreOf(s.albumArtist) || "",
    style: t.fallback.style || styleOf(s.artists[0]) || styleOf(s.albumArtist) || "",
  };
}

/** What the app shows and writes into the file: user edits win. */
export function effectiveMeta(t: Track): Meta {
  const b = baseMeta(t);
  const o = t.overrides;
  return {
    title: o.title ?? b.title,
    artists: o.artists ?? b.artists,
    album: o.album ?? b.album,
    albumArtist: o.albumArtist ?? b.albumArtist,
    trackNumber: o.trackNumber !== undefined ? o.trackNumber : b.trackNumber,
    year: o.year ?? b.year,
    coverUrl: o.coverUrl ?? b.coverUrl,
    genre: o.genre ?? b.genre,
    style: o.style ?? b.style,
  };
}

/** How long the song really is: the audio file's length once known, else the song info's. */
export function trackDuration(t: Track): number {
  return t.fileDurationMs || t.source.durationMs || 0;
}

export function formatDuration(ms: number): string {
  if (!ms || ms < 0) return "--:--";
  const total = Math.round(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function formatLongDuration(ms: number): string {
  const mins = Math.round(ms / 60000);
  if (mins < 60) return `${mins} min`;
  return `${Math.floor(mins / 60)} hr ${mins % 60} min`;
}

export function timeAgo(iso?: string): string {
  if (!iso) return "never";
  const sec = (Date.now() - new Date(iso).getTime()) / 1000;
  if (sec < 60) return "just now";
  if (sec < 3600) return `${Math.floor(sec / 60)} min ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} hr ago`;
  return new Date(iso).toLocaleDateString();
}

export function fileStem(t: Track): string {
  const base = `${t.source.artists[0] ?? "Unknown"} - ${t.source.title} [${t.id.replace(":", "-")}]`;
  return base
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[. ]+$/, "")
    .slice(0, 160);
}

export function sourceLabel(p: Playlist): string {
  switch (p.source.kind) {
    case "local":
      return "Your playlist";
    case "link":
      return p.source.entity === "album" ? "Album · from link" : "Synced from link";
    case "api":
      return "Synced from your Spotify";
    case "liked":
      return "Your liked songs";
  }
}

export function isSynced(p: Playlist): boolean {
  return p.source.kind === "link" || p.source.kind === "api";
}

export function sourceUrl(p: Playlist): string | undefined {
  if (p.source.kind === "link") return p.source.url;
  if (p.source.kind === "api") return p.source.url ?? `https://open.spotify.com/playlist/${p.source.playlistId}`;
  return undefined;
}

/** Stable hue from a string, for header gradients and placeholder covers. */
export function hueOf(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % 360;
}

export function uid(): string {
  return crypto.randomUUID();
}

export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** A playlist description as plain text (Spotify descriptions can contain HTML links and entities). */
export function cleanDescription(s: string | undefined): string {
  if (!s) return "";
  // Parsed as an inert document: nothing in it runs or loads (only entities like &amp; decode).
  const doc = new DOMParser().parseFromString(s.replace(/<[^>]*>/g, " "), "text/html");
  return (doc.body.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** The short line under a playlist's name: its description, or "Playlist · N songs". */
export function playlistSubtitle(p: Playlist): string {
  const d = cleanDescription(p.description);
  if (d && p.source.kind !== "liked") return d;
  const kind = p.source.kind === "link" && p.source.entity === "album" ? "Album" : "Playlist";
  return `${kind} · ${plural(p.entries.length, "song")}`;
}
