import { open } from "@tauri-apps/plugin-dialog";
import { openPath } from "@tauri-apps/plugin-opener";
import { useCallback, useEffect, useState } from "react";
import { connectSpotify, disconnectSpotify, setMusicDir } from "../actions";
import { api, errText, type ToolsStatus } from "../api";
import { pump } from "../downloads";
import { Icon } from "../icons";
import { ask, set, toast, updateSettings, useStore } from "../store";
import { forgetAnalysis } from "../analysis";
import { forgetLookups } from "../albums";
import { forgetFrozenMixes } from "../mixes";
import { DEFAULT_DISCORD_APP_ID, refreshDiscord } from "../discord";
import { checkForUpdates, installUpdate } from "../updater";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { AudioFormat, AudioQuality } from "../types";
import { LyricsSettings } from "./LyricsSettings";
import { ColorWheel, Toggle } from "./common";
import { applyTheme } from "../theme";
import { defaultSettings } from "../store";
import { makeDevRecap, showRecapPopupNow } from "../recap";
import type { Theme } from "../types";

const PRESETS: { name: string; theme: Theme }[] = [
  { name: "Domo", theme: { primary: "#1a0f0a", secondary: "#e8302a", accent: "#ffffff" } },
  { name: "Orange", theme: { primary: "#000000", secondary: "#ff7a1a", accent: "#ffc857" } },
  { name: "Classic green", theme: { primary: "#000000", secondary: "#1ed760", accent: "#ffffff" } },
  { name: "Midnight", theme: { primary: "#0b0f1e", secondary: "#7c8cff", accent: "#ff7ac6" } },
  { name: "Paper", theme: { primary: "#f3efe6", secondary: "#d9480f", accent: "#2b6cb0" } },
];

function Appearance() {
  const theme = useStore((s) => s.settings.theme);
  const [editing, setEditing] = useState<keyof Theme | null>(null);
  const change = (patch: Partial<Theme>) => {
    const next = { ...theme, ...patch };
    applyTheme(next);
    updateSettings({ theme: next });
  };
  const slots: { key: keyof Theme; label: string; hint: string }[] = [
    { key: "primary", label: "Primary", hint: "Background. Panels are shaded from it." },
    { key: "secondary", label: "Secondary", hint: "Play buttons, active items, sliders." },
    { key: "accent", label: "Accent", hint: "Labels, highlights and small touches." },
  ];
  return (
    <section className="settings-section">
      <h2>Appearance</h2>
      <div className="theme-presets">
        {PRESETS.map((p) => (
          <button key={p.name} className="theme-preset" onClick={() => change(p.theme)} title={`Use ${p.name}`}>
            <span className="theme-preset-swatch" style={{ background: p.theme.primary }}>
              <i style={{ background: p.theme.secondary }} />
              <i style={{ background: p.theme.accent }} />
            </span>
            <span>{p.name}</span>
          </button>
        ))}
      </div>
      <div className="theme-slots">
        {slots.map((sl) => (
          <div key={sl.key} className={`theme-slot ${editing === sl.key ? "open" : ""}`}>
            <button className="theme-slot-head" onClick={() => setEditing(editing === sl.key ? null : sl.key)}>
              <span className="color-swatch big" style={{ background: theme[sl.key] }} />
              <span className="theme-slot-text">
                <strong>{sl.label}</strong>
                <small>{sl.hint}</small>
              </span>
              <code>{theme[sl.key]}</code>
              <Icon name={editing === sl.key ? "chevronDown" : "chevronRight"} size={16} />
            </button>
            {editing === sl.key && (
              <div className="theme-slot-body">
                <ColorWheel value={theme[sl.key]} onChange={(hex) => change({ [sl.key]: hex })} size={180} />
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="settings-actions">
        <button className="btn outline small" onClick={() => change(defaultSettings.theme)}>
          <Icon name="reset" size={14} /> Reset colors
        </button>
      </div>
    </section>
  );
}

const CACHES: { kind: string; label: string; hint: string; perSong?: boolean }[] = [
  { kind: "analysis", label: "Tempo and loudness", hint: "BPM and the visualizer's loudness data.", perSong: true },
  { kind: "streams", label: "Streamed songs", hint: "Low-quality Discover Weekly previews. Deleted every week.", perSong: true },
  { kind: "mixes", label: "Daily Mixes", hint: "Today's mixes, so they stay the same until tomorrow. Clearing makes a new set." },
  { kind: "lyrics", label: "Lyrics", hint: "Lyrics fetched for songs." },
  { kind: "artist", label: "Artist info", hint: "Bios and photos from Wikipedia." },
  { kind: "albums", label: "Album tracklists", hint: "Full tracklists for album pages." },
  { kind: "discover", label: "Discover Weekly", hint: "This week's list. A new one is made when needed." },
];
const DATA: { name: string; label: string; hint: string; confirm?: string }[] = [
  { name: "genres", label: "Artist genres", hint: "Used for Daily Mixes and recaps. Looked up again over time." },
  { name: "bpms", label: "Tempo list", hint: "Song tempos used for mood mixes." },
  { name: "stats", label: "Listening history", hint: "Minutes per song, recently played. Recaps are built from this.", confirm: "This deletes your listening history. Recently played, Jump back in and future recaps start over. Recaps you already have are kept." },
  { name: "recaps", label: "Saved recaps", hint: "Every recap, including past years.", confirm: "This deletes every saved recap, including past years. It can't be undone." },
];

function size(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Everything the app saves on its own, with sizes and a way to clear each one. */
function SavedData() {
  const days = useStore((s) => s.settings.cacheDays);
  const [caches, setCaches] = useState<Record<string, { files: number; bytes: number }>>({});
  const [files, setFiles] = useState<Record<string, number>>({});
  const refresh = useCallback(() => {
    api.cacheStats().then((l) => setCaches(Object.fromEntries(l.map((c) => [c.kind, c])))).catch(() => {});
    api.dataFileSizes().then((l) => setFiles(Object.fromEntries(l))).catch(() => {});
  }, []);
  useEffect(refresh, [refresh]);

  const clearCache = async (kind: string) => {
    await api.cacheClear(kind).catch((e) => toast(errText(e), "error"));
    if (kind === "analysis") forgetAnalysis();
    if (kind === "albums") forgetLookups("albums");
    if (kind === "mixes") forgetFrozenMixes();
    refresh();
  };
  const clearFile = async (name: string, confirmText?: string) => {
    if (confirmText) {
      const ok = await ask({ title: "Are you sure?", body: confirmText, buttons: [{ label: "Cancel", value: "cancel", variant: "plain" }, { label: "Delete", value: "delete", variant: "danger" }] });
      if (ok !== "delete") return;
    }
    await api.clearDataFile(name).catch((e) => toast(errText(e), "error"));
    if (name === "stats") set({ stats: { version: 1, years: {}, recent: [] } });
    if (name === "recaps") set({ recaps: [] });
    if (name === "genres") forgetLookups("genres");
    if (name === "bpms") forgetAnalysis();
    refresh();
  };
  const clearAll = async () => {
    for (const c of CACHES) await clearCache(c.kind);
    for (const d of DATA.filter((x) => !x.confirm)) await clearFile(d.name);
    toast("Cache cleared");
  };
  const total = CACHES.reduce((a, c) => a + (caches[c.kind]?.bytes ?? 0), 0) + DATA.filter((d) => !d.confirm).reduce((a, d) => a + (files[d.name] ?? 0), 0);

  return (
    <section className="settings-section">
      <h2>Saved data and cache</h2>
      <p className="settings-note">Things Offbeat saves by itself to be faster. All of it can be cleared and is rebuilt when needed. Your library, playlists, settings and music files aren't affected.</p>
      <Row label="Remove unused song data after" hint="Tempo data and streamed songs you haven't played in this long are deleted automatically (Discover Weekly previews are deleted every week regardless).">
        <select value={days} onChange={(e) => updateSettings({ cacheDays: Number(e.target.value) })}>
          {[14, 30, 60, 90, 180, 365].map((d) => (
            <option key={d} value={d}>
              {d} days
            </option>
          ))}
        </select>
      </Row>
      <div className="cache-list">
        {CACHES.map((c) => (
          <div key={c.kind} className="cache-row">
            <div className="cache-text">
              <strong>{c.label}</strong>
              <small>
                {c.hint} {caches[c.kind] ? `${size(caches[c.kind].bytes)} · ${caches[c.kind].files.toLocaleString()} item${caches[c.kind].files === 1 ? "" : "s"}` : "Empty"}
              </small>
            </div>
            <button className="btn outline small" disabled={!caches[c.kind]?.files} onClick={() => clearCache(c.kind)}>
              Clear
            </button>
          </div>
        ))}
        {DATA.map((d) => (
          <div key={d.name} className="cache-row">
            <div className="cache-text">
              <strong>{d.label}</strong>
              <small>
                {d.hint} {files[d.name] ? size(files[d.name]) : "Empty"}
              </small>
            </div>
            <button className={`btn small ${d.confirm ? "danger-outline" : "outline"}`} disabled={!files[d.name]} onClick={() => clearFile(d.name, d.confirm)}>
              {d.confirm ? "Delete" : "Clear"}
            </button>
          </div>
        ))}
      </div>
      <div className="settings-actions">
        <button className="btn outline small" disabled={!total} onClick={clearAll}>
          <Icon name="trash" size={14} /> Clear all cache ({size(total)})
        </button>
      </div>
    </section>
  );
}

function AboutSettings() {
  const [version, setVersion] = useState("");
  const [busy, setBusy] = useState(false);
  const update = useStore((s) => s.update);
  useEffect(() => {
    getVersion().then(setVersion).catch(() => {});
  }, []);
  return (
    <section className="settings-section">
      <h2>About</h2>
      <Row label={`Offbeat ${version}`} hint={update ? `Version ${update.version} is available.` : "Offbeat checks for new versions on GitHub and offers to install them."}>
        {update ? (
          <button className="btn primary small" onClick={() => (set((s) => (s.update ? { update: { ...s.update, dismissed: false } } : {})), installUpdate())}>
            Update to {update.version}
          </button>
        ) : (
          <button
            className="btn outline small"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await checkForUpdates(true);
              setBusy(false);
            }}
          >
            {busy ? <Icon name="spinner" size={14} /> : null}
            Check for updates
          </button>
        )}
      </Row>
      <Row label="Source code" hint="github.com/reipill/offbeat">
        <button className="btn plain small" onClick={() => openUrl("https://github.com/reipill/offbeat")}>
          <Icon name="external" size={14} /> Open on GitHub
        </button>
      </Row>
    </section>
  );
}

function DiscordSettings() {
  const enabled = useStore((s) => s.settings.discordEnabled);
  const appId = useStore((s) => s.settings.discordAppId);
  const [draft, setDraft] = useState(appId);
  const builtIn = !!DEFAULT_DISCORD_APP_ID;
  return (
    <section className="settings-section">
      <h2>Discord</h2>
      <Row label="Show what you're listening to" hint="Shows the song, artist, album art and a progress bar on your Discord profile while Discord is open.">
        <Toggle
          checked={enabled}
          onChange={(v) => {
            updateSettings({ discordEnabled: v });
            refreshDiscord();
          }}
          label="Discord Rich Presence"
        />
      </Row>
      <Row
        label="Discord Application ID"
        hint={
          builtIn
            ? "Optional. This build already has one; enter another to use your own app's name and images."
            : "Needed once: create an application at discord.com/developers/applications (its name is what appears after \"Listening to\"), then paste its Application ID here."
        }
      >
        <input
          className="text-input"
          value={draft}
          placeholder={builtIn ? "Built in" : "e.g. 1234567890123456789"}
          onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, ""))}
          onBlur={() => {
            if (draft !== appId) {
              updateSettings({ discordAppId: draft });
              refreshDiscord();
            }
          }}
        />
      </Row>
      <p className="settings-note">
        Album art shows for songs with an online cover. To show the Offbeat icon for the rest, upload it in your Discord application under Rich Presence → Art Assets with the name
        <code> offbeat</code> (optionally also <code>play</code> and <code>pause</code> badges).
      </p>
    </section>
  );
}

/** Only in development builds (npm run tauri dev); left out of release builds. */
function DeveloperSettings() {
  if (!import.meta.env.DEV) return null;
  return (
    <section className="settings-section dev">
      <h2>Developer</h2>
      <p className="settings-note">Only shown in dev mode. These options are not in built versions of the app.</p>
      <Row label="Recap preview" hint="Makes a recap of this year so far and opens it. Preview recaps can be deleted from Home (right-click).">
        <button className="btn outline small" onClick={() => makeDevRecap()}>
          Generate recap now
        </button>
      </Row>
      <Row label="Recap popup" hint="Shows the Dec 31 'View last year's recap' popup.">
        <button className="btn outline small" onClick={() => showRecapPopupNow()}>
          Show popup
        </button>
      </Row>
    </section>
  );
}

export async function pickMusicDir(current?: string) {
  const dir = await open({ directory: true, multiple: false, defaultPath: current || undefined, title: "Choose where to save music" });
  if (typeof dir === "string") setMusicDir(dir);
}

function Row({ label, hint, children }: { label: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="settings-row">
      <div className="settings-label">
        <span>{label}</span>
        {hint && <small>{hint}</small>}
      </div>
      <div className="settings-control">{children}</div>
    </div>
  );
}

function ToolRow({ name, info, hint, children }: { name: string; info?: { path?: string; version?: string }; hint: React.ReactNode; children?: React.ReactNode }) {
  const ok = !!info?.path;
  return (
    <div className="tool-row">
      <span className={`tool-dot ${ok ? "ok" : "missing"}`}>
        <Icon name={ok ? "checkCircle" : "alert"} size={18} />
      </span>
      <div className="tool-text">
        <strong>{name}</strong>
        <small>{ok ? `${info?.version ?? "Installed"} · ${info?.path}` : hint}</small>
      </div>
      <div className="tool-actions">{children}</div>
    </div>
  );
}

export function SettingsView() {
  const settings = useStore((s) => s.settings);
  const paths = useStore((s) => s.paths);
  const auth = useStore((s) => s.auth);
  const [tools, setTools] = useState<ToolsStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [clientId, setClientId] = useState(settings.spotifyClientId);
  const os = paths?.os;

  const refreshTools = useCallback(() => {
    api.toolsStatus(settings.ytDlpPath, settings.ffmpegPath).then(setTools).catch(() => setTools(null));
  }, [settings.ytDlpPath, settings.ffmpegPath]);
  useEffect(refreshTools, [refreshTools]);

  const run = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key);
    try {
      await fn();
      if (ok) toast(ok);
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setBusy(null);
      refreshTools();
    }
  };

  const ffmpegHint =
    os === "windows" ? "Install with: winget install Gyan.FFmpeg" : os === "macos" ? "Install with: brew install ffmpeg" : "Install with your package manager (e.g. apt install ffmpeg)";
  const denoHint =
    os === "windows" ? "Install with: winget install DenoLand.Deno" : os === "macos" ? "Install with: brew install deno" : "Install from deno.com";

  return (
    <div className="view settings">
      <h1 className="settings-title">Settings</h1>

      <Appearance />

      <section className="settings-section">
        <h2>Storage</h2>
        <Row label="Music folder" hint="Where downloaded songs are saved.">
          <div className="path-box">
            <span className="path" title={settings.musicDir}><bdi>{settings.musicDir || "Not set"}</bdi></span>
            <button className="btn outline small" onClick={() => pickMusicDir(settings.musicDir || paths?.suggestedMusicDir)}>
              Change
            </button>
            {settings.musicDir && (
              <button className="btn plain small" onClick={() => openPath(settings.musicDir)}>
                Open
              </button>
            )}
          </div>
        </Row>
        <Row label="App data" hint="Library, settings and Spotify login. Copy this folder to move your library to another computer.">
          <div className="path-box">
            <span className="path" title={paths?.dataDir}><bdi>{paths?.dataDir}</bdi></span>
            {paths && (
              <button className="btn plain small" onClick={() => openPath(paths.dataDir)}>
                Open
              </button>
            )}
          </div>
        </Row>
      </section>

      <section className="settings-section">
        <h2>Downloads</h2>
        <p className="settings-note">Songs only download for playlists whose Download toggle is on, or when you download a song yourself.</p>
        <Row label="Format" hint="M4A plays everywhere and sounds best for its size. MP3 is the most compatible. Opus is smallest.">
          <select value={settings.format} onChange={(e) => updateSettings({ format: e.target.value as AudioFormat })}>
            <option value="m4a">M4A (AAC)</option>
            <option value="mp3">MP3</option>
            <option value="opus">Opus</option>
          </select>
        </Row>
        <Row
          label="Audio quality"
          hint={
            settings.quality === "best"
              ? "Keeps YouTube's best audio stream (usually around 130 to 160 kbps), about 1.1 MB per minute."
              : `About ${((Number(settings.quality) * 60) / 8 / 1024).toFixed(1)} MB per minute, ${Math.round((Number(settings.quality) * 60 * 3.5) / 8 / 1024)} MB for a 3.5-minute song. Applies to new downloads.`
          }
        >
          <select value={settings.quality} onChange={(e) => updateSettings({ quality: e.target.value as AudioQuality })}>
            <option value="best">Best available</option>
            <option value="256">256 kbps</option>
            <option value="192">192 kbps</option>
            <option value="160">160 kbps</option>
            <option value="128">128 kbps (smaller)</option>
            <option value="96">96 kbps (smallest)</option>
          </select>
        </Row>
        <Row label="Downloads at once">
          <select
            value={settings.concurrency}
            onChange={(e) => {
              updateSettings({ concurrency: Number(e.target.value) });
              pump();
            }}
          >
            {[1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </Row>
      </section>

      <DiscordSettings />

      <SavedData />

      <LyricsSettings />

      <section className="settings-section">
        <h2>Now Playing panel</h2>
        <Row label="Show artist info" hint="Fetches a short bio and photo from Wikipedia for the playing artist.">
          <Toggle checked={settings.artistInfo} onChange={(v) => updateSettings({ artistInfo: v })} label="Artist info" />
        </Row>
      </section>

      <section className="settings-section">
        <h2>Tools</h2>
        <p className="settings-note">
          Offbeat uses yt-dlp to find and download audio, FFmpeg to convert it, and Deno, which yt-dlp needs for YouTube. They're downloaded into Offbeat's own folder
          automatically, and yt-dlp keeps itself up to date. Ones already installed on your computer are used instead.
        </p>
        <ToolRow name="yt-dlp" info={tools?.ytDlp} hint="Not found. Download it with the button.">
          <button className="btn outline small" disabled={!!busy} onClick={() => run("yt", () => api.installTool("yt-dlp"), "yt-dlp installed")}>
            {busy === "yt" ? <Icon name="spinner" size={14} /> : null}
            {tools?.ytDlp.path ? "Reinstall" : "Download"}
          </button>
          {tools?.ytDlp.path && (
            <button
              className="btn plain small"
              disabled={!!busy}
              onClick={() => run("ytu", async () => toast(await api.updateYtDlp(settings.ytDlpPath)))}
            >
              {busy === "ytu" ? <Icon name="spinner" size={14} /> : null}
              Update
            </button>
          )}
        </ToolRow>
        <ToolRow name="FFmpeg" info={tools?.ffmpeg} hint={`Not found. Download it with the button (or ${ffmpegHint.charAt(0).toLowerCase()}${ffmpegHint.slice(1)}).`}>
          {(!tools?.ffmpeg.path || tools.ffmpeg.managed) && (
            <button className="btn outline small" disabled={!!busy} onClick={() => run("ff", () => api.installTool("ffmpeg"), "FFmpeg installed")}>
              {busy === "ff" ? <Icon name="spinner" size={14} /> : null}
              {tools?.ffmpeg.path ? "Reinstall" : "Download"}
            </button>
          )}
        </ToolRow>
        <ToolRow name="Deno" info={tools?.deno} hint={`Not found. Download it with the button (or ${denoHint.charAt(0).toLowerCase()}${denoHint.slice(1)}).`}>
          {(!tools?.deno.path || tools.deno.managed) && (
            <button className="btn outline small" disabled={!!busy} onClick={() => run("de", () => api.installTool("deno"), "Deno installed")}>
              {busy === "de" ? <Icon name="spinner" size={14} /> : null}
              {tools?.deno.path ? "Reinstall" : "Download"}
            </button>
          )}
        </ToolRow>
        <details className="advanced">
          <summary>Custom tool paths</summary>
          <Row label="yt-dlp path" hint="Leave empty to find it automatically.">
            <input className="text-input" value={settings.ytDlpPath} onChange={(e) => updateSettings({ ytDlpPath: e.target.value })} placeholder="Automatic" />
          </Row>
          <Row label="FFmpeg path">
            <input className="text-input" value={settings.ffmpegPath} onChange={(e) => updateSettings({ ffmpegPath: e.target.value })} placeholder="Automatic" />
          </Row>
        </details>
      </section>

      <section className="settings-section">
        <h2>Spotify account</h2>
        <p className="settings-note">
          Optional. Playlist links work without it. Connecting lets you sync your private playlists. It needs a free Spotify developer app (the app owner needs Premium).
        </p>
        {auth.connected ? (
          <div className="account-box">
            <Icon name="user" size={22} />
            <div>
              <strong>{auth.displayName ?? "Connected"}</strong>
              <small>Client ID {auth.clientId?.slice(0, 6)}…</small>
            </div>
            <button className="btn outline small" onClick={() => run("logout", disconnectSpotify, "Disconnected")}>
              Disconnect
            </button>
          </div>
        ) : (
          <>
            <Row label="Client ID" hint="From your app's page on developer.spotify.com.">
              <input className="text-input" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="32-character Client ID" />
            </Row>
            <Row label="Redirect URI" hint="Add exactly this to your Spotify app's settings.">
              <div className="path-box">
                <code className="path">{auth.redirectUri}</code>
                <button
                  className="btn plain small"
                  onClick={() => navigator.clipboard.writeText(auth.redirectUri).then(() => toast("Copied"))}
                >
                  <Icon name="copy" size={14} /> Copy
                </button>
              </div>
            </Row>
            <div className="settings-actions">
              <button
                className="btn primary"
                disabled={!clientId.trim() || !!busy}
                onClick={() => run("connect", () => connectSpotify(clientId))}
              >
                {busy === "connect" ? <Icon name="spinner" size={16} /> : null}
                {busy === "connect" ? "Waiting for browser login" : "Connect Spotify"}
              </button>
            </div>
          </>
        )}
      </section>

      <AboutSettings />

      <DeveloperSettings />
    </div>
  );
}
