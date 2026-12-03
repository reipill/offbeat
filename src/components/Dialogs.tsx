import { useEffect, useMemo, useState } from "react";
import {
  addPlaylistFromAccount,
  addPlaylistFromLink,
  chooseMatch,
  findBySource,
  saveOverrides,
} from "../actions";
import { api, errText } from "../api";
import { Icon } from "../icons";
import { baseMeta, cleanDescription, effectiveMeta, formatDuration } from "../meta";
import { listMyPlaylists, videoIdFromUrl, type MyPlaylist } from "../sources";
import { get, navigate, set, toast, useStore } from "../store";
import type { MatchCandidate, Meta } from "../types";
import { ColorWheel, Cover, Modal, usePlaylistColor, coverColor } from "./common";
import { Spotlight } from "./Spotlight";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { updatePlaylist } from "../actions";
import { officialRecap, makeDevRecap } from "../recap";
import { headerShade } from "../theme";

const close = () => set({ dialog: null });

export function Dialogs() {
  const dialog = useStore((s) => s.dialog);
  if (!dialog) return null;
  switch (dialog.kind) {
    case "addPlaylist":
      return <AddPlaylistDialog />;
    case "addSong":
      return <Spotlight playlistId={dialog.playlistId} />;
    case "editPlaylist":
      return <EditPlaylistDialog playlistId={dialog.playlistId} />;
    case "recapReady":
      return <RecapReadyDialog year={dialog.year} />;
    case "exportPlaylist":
      return <ExportPlaylistDialog playlistId={dialog.playlistId} />;
    case "edit":
      return <EditTrackDialog trackId={dialog.trackId} />;
    case "match":
      return <MatchDialog trackId={dialog.trackId} />;
  }
}

function ErrorLine({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <div className="form-error">
      <Icon name="alert" size={16} />
      <span>{text}</span>
    </div>
  );
}

// ------------------------------------------------------------------ add playlist

function AddPlaylistDialog() {
  const auth = useStore((s) => s.auth);
  const [tab, setTab] = useState<"link" | "account">("link");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mine, setMine] = useState<MyPlaylist[] | null>(null);
  const [download, setDownload] = useState(false);

  useEffect(() => {
    if (tab !== "account" || !auth.connected || mine) return;
    listMyPlaylists()
      .then(setMine)
      .catch((e) => setError(errText(e)));
  }, [tab, auth.connected, mine]);

  const [addedIds, setAddedIds] = useState<Set<string>>(new Set());
  const go = async (key: string, fn: () => Promise<void>, keepOpen = false) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      if (keepOpen) setAddedIds((s) => new Set(s).add(key));
      else close();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal title="Add a playlist" onClose={close} width={560}>
      <div className="tabs">
        <button className={`tab ${tab === "link" ? "active" : ""}`} onClick={() => setTab("link")}>
          <Icon name="link" size={16} /> From a link
        </button>
        <button className={`tab ${tab === "account" ? "active" : ""}`} onClick={() => setTab("account")}>
          <Icon name="user" size={16} /> From your Spotify
        </button>
      </div>

      <label className="check-row">
        <input type="checkbox" checked={download} onChange={(e) => setDownload(e.target.checked)} />
        <span>Download the songs now</span>
        <small>Off: the playlist is added without downloading. Turn on Download on the playlist any time.</small>
      </label>

      {tab === "link" ? (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            if (url.trim()) go("link", () => addPlaylistFromLink(url, download));
          }}
        >
          <label className="field">
            <span>Spotify playlist or album link</span>
            <input autoFocus className="text-input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://open.spotify.com/playlist/..." />
          </label>
          <p className="form-hint">Works with any public playlist or album, no login needed. Private playlists need your Spotify account.</p>
          <ErrorLine text={error} />
          <div className="form-actions">
            <button type="button" className="btn plain" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="btn primary" disabled={!url.trim() || !!busy}>
              {busy ? <Icon name="spinner" size={16} /> : null}
              {busy ? "Reading playlist" : "Add"}
            </button>
          </div>
        </form>
      ) : !auth.connected ? (
        <div className="form">
          <p className="form-hint">Connect your Spotify account in Settings to pick from your own playlists.</p>
          <div className="form-actions">
            <button
              className="btn primary"
              onClick={() => {
                close();
                navigate({ kind: "settings" });
              }}
            >
              Open Settings
            </button>
          </div>
        </div>
      ) : (
        <div className="pick-list">
          <ErrorLine text={error} />
          {!mine && !error && (
            <div className="pick-loading">
              <Icon name="spinner" size={18} /> Loading your playlists
            </div>
          )}
          {mine?.map((p) => {
            const added = addedIds.has(p.id) || !!findBySource({ kind: "api", playlistId: p.id }) || !!findBySource({ kind: "link", url: p.url, entity: "playlist" });
            return (
              <button
                key={p.id}
                className="pick-item"
                disabled={!!busy || added}
                onClick={() => go(p.id, () => (p.readable ? addPlaylistFromAccount(p, download, true) : addPlaylistFromLink(p.url, download, true)), true)}
              >
                <Cover url={p.image} seed={p.id} size={44} />
                <div className="pick-text">
                  <strong>{p.name}</strong>
                  <small>
                    {added
                      ? "Already added"
                      : p.readable
                        ? `${p.total} songs`
                        : `By ${p.owner}. Spotify won't share songs from playlists you don't own, so this will be added by link.`}
                  </small>
                </div>
                {busy === p.id ? <Icon name="spinner" size={16} /> : added ? <Icon name="checkCircle" size={18} className="accent" /> : <Icon name="plus" size={18} />}
              </button>
            );
          })}
        </div>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ edit metadata

type FieldKey = "title" | "artists" | "album" | "albumArtist" | "trackNumber" | "year" | "coverUrl";
const FIELDS: { key: FieldKey; label: string; hint?: string }[] = [
  { key: "title", label: "Title" },
  { key: "artists", label: "Artists", hint: "Separate multiple artists with ;" },
  { key: "album", label: "Album" },
  { key: "albumArtist", label: "Album artist" },
  { key: "trackNumber", label: "Track number" },
  { key: "year", label: "Year" },
  { key: "coverUrl", label: "Cover image URL" },
];

function toText(m: Meta, k: FieldKey): string {
  const v = m[k];
  if (k === "artists") return (v as string[]).join("; ");
  if (k === "trackNumber") return v == null ? "" : String(v);
  return (v as string) ?? "";
}

function fromText(k: FieldKey, s: string): Meta[FieldKey] {
  if (k === "artists") return s.split(";").map((x) => x.trim()).filter(Boolean);
  if (k === "trackNumber") return s.trim() ? Number.parseInt(s, 10) || null : null;
  return s.trim();
}

function EditTrackDialog({ trackId }: { trackId: string }) {
  const track = useStore((s) => s.library.tracks[trackId]);
  const base = useMemo(() => (track ? baseMeta(track) : null), [track]);
  const [values, setValues] = useState<Record<FieldKey, string>>(() => {
    const m = track ? effectiveMeta(track) : null;
    return Object.fromEntries(FIELDS.map((f) => [f.key, m ? toText(m, f.key) : ""])) as Record<FieldKey, string>;
  });
  if (!track || !base) return null;

  const isEdited = (k: FieldKey) => values[k] !== toText(base, k);
  const save = async () => {
    const overrides: Partial<Meta> = {};
    for (const f of FIELDS) if (isEdited(f.key)) (overrides as any)[f.key] = fromText(f.key, values[f.key]);
    close();
    await saveOverrides(trackId, overrides);
  };

  return (
    <Modal
      title="Edit details"
      onClose={close}
      width={620}
      footer={
        <>
          <button
            className="btn plain"
            onClick={() => setValues(Object.fromEntries(FIELDS.map((f) => [f.key, toText(base, f.key)])) as Record<FieldKey, string>)}
          >
            <Icon name="reset" size={16} /> Reset all to {track.source.origin === "spotify" ? "Spotify" : "original"} data
          </button>
          <span className="spacer" />
          <button className="btn plain" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" onClick={save}>
            Save
          </button>
        </>
      }
    >
      <div className="edit-layout">
        <Cover url={values.coverUrl || undefined} seed={track.id} size={160} radius={6} />
        <div className="edit-fields">
          {FIELDS.map((f) => (
            <label key={f.key} className="field">
              <span>
                {f.label}
                {isEdited(f.key) && <em className="edited-dot">edited</em>}
              </span>
              <div className="input-row">
                <input
                  className="text-input"
                  value={values[f.key]}
                  placeholder={toText(base, f.key) || "Empty"}
                  onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
                />
                {isEdited(f.key) && (
                  <button
                    type="button"
                    className="icon-btn"
                    title="Reset this field"
                    onClick={() => setValues({ ...values, [f.key]: toText(base, f.key) })}
                  >
                    <Icon name="reset" size={16} />
                  </button>
                )}
              </div>
              {f.hint && <small className="field-hint">{f.hint}</small>}
            </label>
          ))}
          <p className="form-hint">Edits are kept when the playlist syncs. Downloaded files are re-tagged when you save.</p>
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ match picker

function MatchDialog({ trackId }: { trackId: string }) {
  const track = useStore((s) => s.library.tracks[trackId]);
  const meta = track ? effectiveMeta(track) : null;
  const [search, setSearch] = useState(meta ? `${meta.artists.join(", ")} - ${meta.title}` : "");
  const [results, setResults] = useState<MatchCandidate[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState("");

  const doSearch = async (q: string) => {
    if (!track || !meta) return;
    setBusy(true);
    setError(null);
    try {
      setResults(
        await api.searchMatches(
          { search: q, title: meta.title, artists: meta.artists, durationMs: track.source.durationMs || null },
          get().settings.ytDlpPath,
          12,
        ),
      );
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    doSearch(search);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!track || !meta) return null;

  const want = track.source.durationMs / 1000;
  const pick = (c: MatchCandidate) => {
    chooseMatch(trackId, c);
    close();
  };

  return (
    <Modal title="Find a different match" onClose={close} width={680}>
      <p className="form-hint">
        Looking for <strong>{meta.title}</strong> by {meta.artists.join(", ")} ({formatDuration(track.source.durationMs)}).
        {track.match && (
          <>
            {" "}
            Current: <em>{track.match.title}</em>
          </>
        )}
      </p>
      <form
        className="input-row"
        onSubmit={(e) => {
          e.preventDefault();
          doSearch(search);
        }}
      >
        <input className="text-input" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button className="btn outline" disabled={busy}>
          {busy ? <Icon name="spinner" size={16} /> : <Icon name="search" size={16} />}
          <span>Search</span>
        </button>
      </form>
      <ErrorLine text={error} />
      <div className="pick-list results">
        {results?.map((c) => {
          const diff = c.durationSec && want ? Math.round(c.durationSec - want) : null;
          const current = track.match?.videoId === c.videoId;
          return (
            <button key={c.videoId} className={`pick-item ${current ? "current" : ""}`} onClick={() => pick(c)}>
              <Cover url={c.thumbnail} seed={c.videoId} size={44} icon="video" />
              <div className="pick-text">
                <strong>{c.title}</strong>
                <small>
                  {c.channel ?? "Unknown channel"} · {c.durationSec ? formatDuration(c.durationSec * 1000) : "--:--"}
                  {diff !== null && (
                    <span className={Math.abs(diff) <= 3 ? "good" : Math.abs(diff) > 15 ? "bad" : ""}>
                      {" "}
                      ({diff === 0 ? "exact length" : `${diff > 0 ? "+" : ""}${diff}s`})
                    </span>
                  )}
                </small>
              </div>
              {current ? <span className="tag">current</span> : <Icon name="download" size={18} />}
            </button>
          );
        })}
      </div>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          const id = videoIdFromUrl(link);
          if (!id) return setError("That isn't a YouTube link.");
          pick({ videoId: id, title: link.trim(), score: 0 });
        }}
      >
        <label className="field">
          <span>Or paste a YouTube link</span>
          <div className="input-row">
            <input className="text-input" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://www.youtube.com/watch?v=..." />
            <button className="btn outline" disabled={!link.trim()}>
              Use link
            </button>
          </div>
        </label>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ edit playlist

function EditPlaylistDialog({ playlistId }: { playlistId: string }) {
  const p = useStore((s) => s.library.playlists.find((x) => x.id === playlistId));
  const [name, setName] = useState(p?.name ?? "");
  const [desc, setDesc] = useState(p?.description ?? "");
  const [cover, setCover] = useState<string | undefined>(p?.coverUrl);
  const [mode, setMode] = useState<"auto" | "custom">(p?.color ? "custom" : "auto");
  const [color, setColor] = useState(p?.color ?? "#3a6ea5");
  const [coverAuto, setCoverAuto] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = usePlaylistColor(p);

  useEffect(() => {
    let alive = true;
    setCoverAuto(null);
    coverColor(cover).then((c) => alive && setCoverAuto(c ? headerShade(c) : null));
    return () => {
      alive = false;
    };
  }, [cover]);

  if (!p) return null;
  const isLiked = p.source.kind === "liked";
  const preview = mode === "custom" ? color : coverAuto ?? current;

  const chooseImage = async () => {
    setError(null);
    const picked = await openDialog({ multiple: false, title: "Choose a cover image", filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp"] }] });
    if (!picked || Array.isArray(picked)) return;
    try {
      const saved = await api.saveCover(picked);
      setCover(`local:${saved}`);
    } catch (e) {
      setError(errText(e));
    }
  };

  const save = () => {
    updatePlaylist(p.id, {
      name: isLiked ? undefined : name,
      description: desc,
      coverUrl: cover !== p.coverUrl ? cover ?? null : undefined,
      color: mode === "custom" ? color : null,
    });
    close();
  };

  return (
    <Modal
      title="Edit details"
      onClose={close}
      width={640}
      footer={
        <>
          <button className="btn plain" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" onClick={save}>
            Save
          </button>
        </>
      }
    >
      <div className="edit-pl">
        <div className="edit-pl-cover" style={{ background: `linear-gradient(160deg, ${preview}, #121212)` }}>
          <button className="edit-pl-img" onClick={chooseImage} title="Choose image">
            {isLiked && !cover ? (
              <div className="cover cover-liked" style={{ width: 180, height: 180, borderRadius: 6 }}>
                <Icon name="heart" size={64} />
              </div>
            ) : (
              <Cover url={cover} seed={p.id} size={180} radius={6} />
            )}
            <span className="edit-pl-img-over">
              <Icon name="pencil" size={36} />
              <span>Choose image</span>
            </span>
          </button>
          {cover && p.custom?.cover && cover === p.coverUrl && (
            <button className="link-btn" onClick={() => setCover(undefined)}>
              Remove custom image
            </button>
          )}
        </div>
        <div className="edit-pl-fields">
          <label className="field">
            <span>Name</span>
            <input className="text-input" value={name} disabled={isLiked} onChange={(e) => setName(e.target.value)} autoFocus={!isLiked} />
          </label>
          <label className="field">
            <span>Description</span>
            <textarea className="text-input" rows={3} value={desc} placeholder="Add an optional description" onChange={(e) => setDesc(e.target.value)} />
          </label>
          {(p.source.kind === "link" || p.source.kind === "api") && (
            <p className="form-hint">Fields you change here stop updating from Spotify when the playlist syncs.</p>
          )}
          <div className="field">
            <span>Background color</span>
            <div className="seg">
              <button className={mode === "auto" ? "on" : ""} onClick={() => setMode("auto")}>
                Match cover
              </button>
              <button className={mode === "custom" ? "on" : ""} onClick={() => setMode("custom")}>
                Custom
              </button>
            </div>
          </div>
          {mode === "custom" ? (
            <ColorWheel value={color} onChange={setColor} size={168} />
          ) : (
            <p className="form-hint">The color follows the cover, and changes when the cover does.</p>
          )}
          <ErrorLine text={error} />
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ recap popup

function RecapReadyDialog({ year }: { year: number }) {
  const recap = useStore((s) => s.recaps.find((r) => r.year === year && !r.dev));
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="recap-ready">
        <div className="recap-ready-art">
          <span className="rr-shape a" />
          <span className="rr-shape b" />
          <span className="rr-shape c" />
          <div className="rr-year">{year}</div>
        </div>
        <h2>Your {year} Recap is here</h2>
        <p>Your year in music: top songs, artists, minutes and more.</p>
        <div className="form-actions center">
          <button className="btn plain" onClick={close}>
            Later
          </button>
          <button
            className="btn primary large"
            onClick={() => {
              close();
              const r = recap ?? officialRecap(year);
              if (r) set({ recapOpen: r });
              else makeDevRecap();
            }}
          >
            View last year's recap
          </button>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ export playlist

const FORMATS: { id: "mp3" | "m4a" | "opus"; label: string; rates: number[] }[] = [
  { id: "mp3", label: "MP3", rates: [320, 256, 192, 160, 128, 96] },
  { id: "m4a", label: "M4A (AAC)", rates: [256, 192, 160, 128, 96] },
  { id: "opus", label: "Opus", rates: [160, 128, 96, 64] },
];

function ExportPlaylistDialog({ playlistId }: { playlistId: string }) {
  const p = useStore((s) => s.library.playlists.find((x) => x.id === playlistId));
  const tracks = useStore((s) => s.library.tracks);
  const ffmpegPath = useStore((s) => s.settings.ffmpegPath);
  const [mode, setMode] = useState<"original" | "convert">("original");
  const [format, setFormat] = useState<"mp3" | "m4a" | "opus">("mp3");
  const [kbps, setKbps] = useState<number | null>(null);
  const [rates, setRates] = useState<(number | null)[] | null>(null);
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const songs = useMemo(
    () => (p ? p.entries.map((e) => tracks[e.trackId]).filter((t) => t && t.status === "downloaded" && t.filePath) : []),
    [p, tracks],
  );
  const missing = (p?.entries.length ?? 0) - songs.length;

  useEffect(() => {
    let alive = true;
    api
      .audioBitrates(songs.map((t) => t.filePath!))
      .then((r) => alive && setRates(r))
      .catch(() => alive && setRates([]));
    return () => {
      alive = false;
    };
  }, [songs.length]);

  // Converting can't add quality back: bitrates above the best song's own bitrate aren't offered.
  const known = (rates ?? []).filter((r): r is number => r != null);
  const maxSource = known.length ? Math.max(...known) : null;
  const fmt = FORMATS.find((f) => f.id === format)!;
  const allowed = fmt.rates.filter((r) => maxSource == null || r <= maxSource + 8);
  const options = allowed.length ? allowed : [fmt.rates[fmt.rates.length - 1]];
  const chosen = kbps != null && options.includes(kbps) ? kbps : options[0];

  useEffect(() => {
    let un: (() => void) | undefined;
    import("@tauri-apps/api/event").then(({ listen }) => listen<{ done: number; total: number }>("export-progress", (e) => setBusy(e.payload)).then((u) => (un = u)));
    return () => un?.();
  }, []);

  if (!p) return null;
  const run = async () => {
    setError(null);
    setBusy({ done: 0, total: songs.length });
    try {
      const path = await api.exportPlaylistZip({
        name: p.name,
        description: cleanDescription(p.description),
        cover: p.coverUrl ?? null,
        songs: songs.map((t, i) => {
          const m = effectiveMeta(t);
          return {
            path: t.filePath!,
            sourceKbps: rates?.[i] ?? null,
            meta: { title: m.title, artists: m.artists, album: m.album || null, albumArtist: m.albumArtist || null, trackNumber: m.trackNumber, year: m.year || null, durationMs: t.source.durationMs || null },
          };
        }),
        format: mode === "original" ? "original" : format,
        kbps: mode === "original" ? null : chosen,
        ffmpeg: ffmpegPath || null,
      });
      close();
      toast(`Exported "${p.name}" to your Downloads folder`);
      revealItemInDir(path).catch(() => {});
    } catch (e) {
      setError(errText(e));
      setBusy(null);
    }
  };

  return (
    <Modal
      title={`Export "${p.name}"`}
      onClose={() => !busy && close()}
      width={540}
      footer={
        <>
          <button className="btn plain" onClick={close} disabled={!!busy}>
            Cancel
          </button>
          <button className="btn primary" onClick={run} disabled={!!busy || songs.length === 0}>
            {busy ? <Icon name="spinner" size={16} /> : <Icon name="download" size={16} />}
            {busy ? `Exporting ${busy.done}/${busy.total}` : "Export .zip"}
          </button>
        </>
      }
    >
      <p className="form-hint">
        Saves a .zip to your Downloads folder with the cover, the songs in order, the name and the description. Another copy of Offbeat can import it from the + menu in the sidebar, and
        any computer can open it.
        {missing > 0 && ` ${missing} song${missing === 1 ? " isn't" : "s aren't"} downloaded and will be left out.`}
      </p>
      <div className="export-modes">
        <label className={`export-mode ${mode === "original" ? "on" : ""}`}>
          <input type="radio" checked={mode === "original"} onChange={() => setMode("original")} />
          <div>
            <strong>Keep the original files</strong>
            <small>Fastest, no quality change. Files stay in the format they were downloaded or imported in.</small>
          </div>
        </label>
        <label className={`export-mode ${mode === "convert" ? "on" : ""}`}>
          <input type="radio" checked={mode === "convert"} onChange={() => setMode("convert")} />
          <div>
            <strong>Convert</strong>
            <small>Re-encode every song to one format. Needs FFmpeg.</small>
          </div>
        </label>
      </div>
      {mode === "convert" && (
        <div className="export-convert">
          <div className="field">
            <span>Format</span>
            <div className="seg">
              {FORMATS.map((f) => (
                <button key={f.id} className={format === f.id ? "on" : ""} onClick={() => setFormat(f.id)}>
                  {f.label}
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <span>Bitrate</span>
            <div className="seg">
              {options.map((r) => (
                <button key={r} className={chosen === r ? "on" : ""} onClick={() => setKbps(r)}>
                  {r} kbps
                </button>
              ))}
            </div>
          </div>
          <p className="form-hint">
            {rates == null
              ? "Checking your songs' bitrates…"
              : maxSource != null
                ? `Your songs are at most about ${maxSource} kbps, so higher bitrates aren't offered. Any song below the bitrate you pick keeps its own bitrate.`
                : "Couldn't read the songs' bitrates; each song is still kept at or below its own quality."}
          </p>
        </div>
      )}
      <ErrorLine text={error} />
    </Modal>
  );
}
