import { PressingDialog } from "./Plugged";
import { PluginsOffer } from "./PluginStore";
import { VideoClipsDialog } from "./VideoClips";
import { LyricsPicker } from "./LyricsPicker";
import { VideoDialog } from "./SongVideo";
import { fillGenres, genreOf, libraryAlbums, onGenres, styleOf } from "../albums";
import { useEffect, useMemo, useState } from "react";
import { chooseMatch, findBySource, saveOverrides, syncPlaylistWith, type SyncTarget } from "../actions";
import { api, errText } from "../api";
import { Icon } from "../icons";
import { baseMeta, cleanDescription, effectiveMeta, formatDuration } from "../meta";
import { listMyPlaylists, videoIdFromUrl, type MyPlaylist } from "../sources";
import { get, navigate, patchTrack, set, toast, useStore } from "../store";
import type { MatchCandidate, Meta } from "../types";
import { ColorWheel, Cover, CropEditor, CroppedImage, Modal, usePlaylistColor, coverColor } from "./common";
import type { Crop } from "../types";
import { Spotlight } from "./Spotlight";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { updatePlaylist } from "../actions";
import { officialRecap, makeDevRecap } from "../recap";
import { headerShade } from "../theme";
import { queueTempo } from "../analysis";
import { PairDeviceDialog } from "./Devices";
import { MultiEditDialog } from "./MultiEdit";

const close = () => set({ dialog: null });

export function Dialogs() {
  const dialog = useStore((s) => s.dialog);
  if (!dialog) return null;
  switch (dialog.kind) {
    case "syncPlaylist":
      return <SyncPlaylistDialog playlistId={dialog.playlistId} />;
    case "addSong":
      return <Spotlight playlistId={dialog.playlistId} />;
    case "editPlaylist":
      return <EditPlaylistDialog playlistId={dialog.playlistId} />;
    case "recapReady":
      return <RecapReadyDialog year={dialog.year} />;
    case "exportPlaylist":
      return <ExportPlaylistDialog playlistId={dialog.playlistId} />;
    case "exportAlbum":
      return <ExportPlaylistDialog albumKey={dialog.albumKey} />;
    case "edit":
      return <EditTrackDialog trackId={dialog.trackId} />;
    case "match":
      return <MatchDialog trackId={dialog.trackId} />;
    case "lyrics":
      return <LyricsPicker trackId={dialog.trackId} onClose={close} />;
    case "plugins":
      return <PluginsOffer />;
    case "pressing":
      return <PressingDialog {...dialog} onClose={close} />;
    case "video":
      return <VideoDialog trackId={dialog.trackId} onClose={close} />;
    case "videoClips":
      return <VideoClipsDialog trackId={dialog.trackId} onClose={close} />;
    case "pairDevice":
      return <PairDeviceDialog />;
    case "multiEdit":
      return <MultiEditDialog trackIds={dialog.trackIds} />;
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

// ------------------------------------------------------------------ sync a playlist

/** Links a playlist to one of the user's Spotify playlists, or to any playlist by link. */
function SyncPlaylistDialog({ playlistId }: { playlistId?: string }) {
  const auth = useStore((s) => s.auth);
  const target = useStore((s) => s.library.playlists.find((p) => p.id === playlistId));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mine, setMine] = useState<MyPlaylist[] | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [url, setUrl] = useState("");

  useEffect(() => {
    if (!auth.connected || mine) return;
    listMyPlaylists()
      .then(setMine)
      .catch((e) => setError(errText(e)));
  }, [auth.connected, mine]);

  const go = async (key: string, t: SyncTarget) => {
    setBusy(key);
    setError(null);
    try {
      await syncPlaylistWith(playlistId, t);
      close();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal title="Sync a Playlist" onClose={close} width={560}>
      <p className="form-hint sync-intro">
        {target ? (
          <>
            Pick a Spotify playlist for <strong>{target.name}</strong>. Its songs are added and kept in step whenever you sync. Songs already in{" "}
            {target.name} stay.
          </>
        ) : (
          "Pick a Spotify playlist. It's added as a new playlist and kept in step whenever you sync."
        )}
      </p>
      <div className="sync-tab-label">
        <Icon name="user" size={16} /> From my Spotify
      </div>
      {!auth.connected ? (
        <div className="sync-connect">
          <p className="form-hint">Connect your Spotify account in Settings to pick from your own playlists.</p>
          <button
            className="btn primary small"
            onClick={() => {
              close();
              navigate({ kind: "settings" });
            }}
          >
            Open Settings
          </button>
        </div>
      ) : (
        <div className="pick-list sync-list">
          {!mine && !error && (
            <div className="pick-loading">
              <Icon name="spinner" size={18} /> Loading your playlists
            </div>
          )}
          {mine?.map((p) => {
            const other = findBySource({ kind: "api", playlistId: p.id }) ?? findBySource({ kind: "link", url: p.url, entity: "playlist" });
            const here = !!other && other.id === playlistId;
            return (
              <button key={p.id} className="pick-item" disabled={!!busy || !!other} onClick={() => go(p.id, { kind: "account", playlist: p })}>
                <Cover url={p.image} seed={p.id} size={44} />
                <div className="pick-text">
                  <strong>{p.name}</strong>
                  <small>
                    {here
                      ? "Synced with this playlist"
                      : other
                        ? `Already synced with "${other.name}"`
                        : p.readable
                          ? `${p.total} songs`
                          : `By ${p.owner}. Synced by link, since Spotify only shares songs from playlists you own.`}
                  </small>
                </div>
                {busy === p.id ? <Icon name="spinner" size={16} /> : other ? <Icon name="checkCircle" size={18} className="accent" /> : <Icon name="sync" size={18} />}
              </button>
            );
          })}
        </div>
      )}
      <ErrorLine text={error} />
      <div className="sync-foot">
        {linkOpen ? (
          <form
            className="capsule-input"
            onSubmit={(e) => {
              e.preventDefault();
              if (url.trim()) go("link", { kind: "link", url: url.trim() });
            }}
          >
            <Icon name="link" size={16} />
            <input autoFocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Paste a Spotify playlist or album link" spellCheck={false} />
            <button type="submit" className="capsule-go" disabled={!url.trim() || !!busy} title="Sync">
              <Icon name={busy === "link" ? "spinner" : "chevronRight"} size={18} />
            </button>
          </form>
        ) : (
          <button className="sync-link-btn" onClick={() => setLinkOpen(true)}>
            Add from Spotify Link
          </button>
        )}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ edit metadata

type FieldKey = "title" | "artists" | "album" | "albumArtist" | "trackNumber" | "year" | "genre" | "style" | "coverUrl";
const FIELDS: { key: FieldKey; label: string; hint?: string }[] = [
  { key: "title", label: "Title" },
  { key: "artists", label: "Artists", hint: "Separate multiple artists with ;" },
  { key: "album", label: "Album" },
  { key: "albumArtist", label: "Album artist" },
  { key: "trackNumber", label: "Track number" },
  { key: "year", label: "Year" },
  { key: "genre", label: "Genre", hint: "Leave empty to use the artist's genre (looked up online)." },
  { key: "style", label: "Style", hint: "A narrower genre (foobar2000 has a Style view). Leave empty to use the artist's." },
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
  const [bpmText, setBpmText] = useState(track?.bpm ? String(Math.round(track.bpm)) : "");
  // Worked out fresh each time: the artist's genre and style can arrive while the dialog is open.
  const base = track ? baseMeta(track) : null;
  const [lookedUp, setLookedUp] = useState(false);
  const [values, setValues] = useState<Record<FieldKey, string>>(() => {
    const m = track ? effectiveMeta(track) : null;
    return Object.fromEntries(FIELDS.map((f) => [f.key, m ? toText(m, f.key) : ""])) as Record<FieldKey, string>;
  });
  // Look up the artist's genre and style if they aren't known yet; the empty fields fill in when
  // they arrive (a field you've typed in is left alone).
  useEffect(() => {
    const fill = () => {
      const t = useStore.getState().library.tracks[trackId];
      if (!t) return;
      const b = baseMeta(t);
      setValues((v) => ({ ...v, genre: v.genre || b.genre || "", style: v.style || b.style || "" }));
    };
    const off = onGenres(fill);
    const artist = track ? effectiveMeta(track).artists[0] : undefined;
    if (artist && (!genreOf(artist) || !styleOf(artist))) fillGenres(1, [artist]).catch(() => {}).finally(() => (fill(), setLookedUp(true)));
    else setLookedUp(true);
    return off;
  }, [trackId]);
  if (!track || !base) return null;

  const isEdited = (k: FieldKey) => values[k] !== toText(base, k);
  const save = async () => {
    const overrides: Partial<Meta> = {};
    for (const f of FIELDS) if (isEdited(f.key)) (overrides as any)[f.key] = fromText(f.key, values[f.key]);
    close();
    const typed = Number.parseFloat(bpmText);
    const oldBpm = track.bpm ? String(Math.round(track.bpm)) : "";
    if (bpmText.trim() !== oldBpm) {
      if (typed >= 30 && typed <= 300) {
        patchTrack(trackId, { bpm: typed, bpmManual: true, bpmNone: undefined });
        if (track.filePath) api.writeBpm(track.filePath, Math.round(typed)).catch(() => {});
      } else if (!bpmText.trim()) {
        // Cleared: measure it again automatically.
        patchTrack(trackId, { bpm: undefined, bpmManual: undefined, bpmNone: undefined });
        queueTempo([trackId], true);
      }
    }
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
        <div className="edit-side">
          <Cover url={values.coverUrl || undefined} seed={track.id} size={160} radius={6} />
          <label className="field bpm-field">
            <span>
              Tempo (BPM)
              {track.bpmManual && <em className="edited-dot">edited</em>}
            </span>
            <input
              className="text-input"
              inputMode="decimal"
              value={bpmText}
              placeholder={track.bpmNone ? "No steady beat" : track.status === "downloaded" ? "Measuring…" : "After download"}
              onChange={(e) => setBpmText(e.target.value.replace(/[^0-9.]/g, ""))}
            />
            <small className="field-hint">Found automatically. Type one to override, or clear it to measure again.</small>
          </label>
        </div>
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
                  placeholder={toText(base, f.key) || ((f.key === "genre" || f.key === "style") && !lookedUp ? "Looking up…" : "Empty")}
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
  const [mode, setMode] = useState<"auto" | "custom" | "banner">(p?.banner ? "banner" : p?.color ? "custom" : "auto");
  const [banner, setBanner] = useState<string | undefined>(p?.banner);
  const [coverCrop, setCoverCrop] = useState<Crop | undefined>(p?.coverCrop);
  const [bannerCrop, setBannerCrop] = useState<Crop | undefined>(p?.bannerCrop);
  const [cropping, setCropping] = useState<"cover" | "banner" | null>(null);
  const [album, setAlbum] = useState<string | undefined>(p?.photoAlbum);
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
      setCoverCrop(undefined);
      setCropping("cover");
    } catch (e) {
      setError(errText(e));
    }
  };

  const chooseAlbum = async () => {
    const picked = await openDialog({ directory: true, multiple: false, title: "Choose a folder of pictures", defaultPath: album });
    if (typeof picked === "string") setAlbum(picked);
  };

  const chooseBanner = async () => {
    setError(null);
    const picked = await openDialog({ multiple: false, title: "Choose a banner image", filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp"] }] });
    if (!picked || Array.isArray(picked)) return;
    try {
      const saved = await api.saveCover(picked);
      setBanner(`local:${saved}`);
      setBannerCrop(undefined);
      setCropping("banner");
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
      banner: mode === "banner" && banner ? banner : null,
      coverCrop: cover ? coverCrop ?? null : null,
      bannerCrop: mode === "banner" && banner ? bannerCrop ?? null : null,
      photoAlbum: album ?? null,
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
        <div className="edit-pl-side">
        <div
          className={`edit-pl-cover ${mode === "banner" && banner ? "with-banner" : ""}`}
          style={
            mode === "banner" && banner
              ? undefined
              : { background: `linear-gradient(160deg, ${preview}, #121212)` }
          }
        >
          {mode === "banner" && banner && <CroppedImage url={banner} crop={bannerCrop} className="edit-pl-banner-img" />}
          <button className="edit-pl-img" onClick={chooseImage} title="Choose image">
            {isLiked && !cover ? (
              <div className="cover cover-liked" style={{ width: 180, height: 180, borderRadius: 6 }}>
                <Icon name="heart" size={64} />
              </div>
            ) : (
              <Cover url={cover} seed={p.id} size={180} radius={6} crop={coverCrop} />
            )}
            <span className="edit-pl-img-over">
              <Icon name="pencil" size={36} />
              <span>Choose image</span>
            </span>
          </button>
        </div>
          <div className="edit-pl-links">
            {cover && (
              <button className="link-btn" onClick={() => setCropping("cover")}>
                Adjust image
              </button>
            )}
            {cover && p.custom?.cover && cover === p.coverUrl && (
              <button className="link-btn" onClick={() => setCover(undefined)}>
                Remove custom image
              </button>
            )}
          </div>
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
              <button className={mode === "banner" ? "on" : ""} onClick={() => setMode("banner")}>
                Banner
              </button>
            </div>
          </div>
          {mode === "custom" ? (
            <ColorWheel value={color} onChange={setColor} size={168} />
          ) : mode === "banner" ? (
            <div className="banner-pick">
              <button className="banner-drop" onClick={() => (banner ? setCropping("banner") : chooseBanner())} title={banner ? "Adjust image" : "Choose image"}>
                {banner && <CroppedImage url={banner} crop={bannerCrop} />}
                {!banner && (
                  <>
                    <Icon name="import" size={22} />
                    <span>Choose a banner image</span>
                  </>
                )}
              </button>
              <p className="form-hint">
                A wide image works best (around 1600 × 500). GIFs play. It replaces the background at the top of the playlist.
                {banner && (
                  <>
                    {" "}
                    <button className="link-btn" onClick={() => setCropping("banner")}>
                      Adjust
                    </button>{" "}
                    <button className="link-btn" onClick={chooseBanner}>
                      Change
                    </button>{" "}
                    <button className="link-btn" onClick={() => setBanner(undefined)}>
                      Remove
                    </button>
                  </>
                )}
              </p>
            </div>
          ) : (
            <p className="form-hint">The color follows the cover, and changes when the cover does.</p>
          )}
          <div className="field">
            <span>Photo album</span>
            {album ? (
              <div className="photo-album-pick">
                <Icon name="image" size={18} />
                <span className="path" title={album}>
                  <bdi>{album}</bdi>
                </span>
                <button className="link-btn" onClick={chooseAlbum}>
                  Change
                </button>
                <button className="link-btn" onClick={() => setAlbum(undefined)}>
                  Remove
                </button>
              </div>
            ) : (
              <button className="btn outline small photo-album-add" onClick={chooseAlbum}>
                <Icon name="image" size={16} /> Add photo album
              </button>
            )}
            <small className="field-hint">A folder of pictures (GIFs too) to flip through while this playlist plays. Offbeat shows them from the folder; nothing is copied.</small>
          </div>
          <ErrorLine text={error} />
        </div>
      </div>
      {cropping === "cover" && cover && (
        <CropEditor url={cover} aspect={1} value={coverCrop} onCancel={() => setCropping(null)} onDone={(c) => (setCoverCrop(c), setCropping(null))} />
      )}
      {cropping === "banner" && banner && (
        <CropEditor url={banner} aspect={16 / 5} value={bannerCrop} onCancel={() => setCropping(null)} onDone={(c) => (setBannerCrop(c), setCropping(null))} />
      )}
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

/** Export a playlist, or an album's downloaded songs, as a .zip. */
function ExportPlaylistDialog({ playlistId, albumKey }: { playlistId?: string; albumKey?: string }) {
  const tracks = useStore((s) => s.library.tracks);
  const library = useStore((s) => s.library);
  const p = useMemo(() => {
    if (playlistId) return library.playlists.find((x) => x.id === playlistId);
    const a = albumKey ? libraryAlbums(library).get(albumKey) : undefined;
    return a ? { name: a.name, description: a.artist, coverUrl: a.cover, entries: a.trackIds.map((trackId) => ({ trackId })) } : undefined;
  }, [playlistId, albumKey, library]);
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
