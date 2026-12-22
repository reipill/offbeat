import { effectiveMeta } from "../meta";
import { open } from "@tauri-apps/plugin-dialog";
import { openPath } from "@tauri-apps/plugin-opener";
import { useCallback, useEffect, useRef, useState } from "react";
import { connectSpotify, disconnectSpotify, installDownloadTools, refreshDlTools, setMusicDir } from "../actions";
import { applyEq, eqResponse, EQ_FREQS, EQ_LABELS, EQ_PRESETS, EQ_RANGE } from "../audiograph";
import { loadDiscover } from "../mixes";
import { api, errText, type ToolsStatus } from "../api";
import { pump, updateMetadata } from "../downloads";
import { refreshNormalize } from "../player";
import { Icon } from "../icons";
import { ask, navigate, set, toast, updateSettings, useStore } from "../store";

const navigateHome = () => navigate({ kind: "home" });
import { forgetLookups, libraryAlbums } from "../albums";
import { forgetFrozenMixes } from "../mixes";
import { refreshDiscord } from "../discord";
import { checkForUpdates, installUpdate } from "../updater";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { AudioFormat, AudioQuality, Settings } from "../types";
import { Select } from "./Select";
import { LyricsSettings } from "./LyricsSettings";
import { ColorWheel, Cover, Toggle } from "./common";
import { DevicesSettings } from "./Devices";
import { applyTexture } from "../coverTheme";
import { applyTheme } from "../theme";
import { setZoom } from "../zoom";
import { IS_MAC } from "../audiofile";

const MOD = IS_MAC ? "Cmd" : "Ctrl";
import { defaultSettings } from "../store";
import { makeDevRecap, showRecapPopupNow } from "../recap";
import type { Theme } from "../types";
import { clearAllWear, PARTS, wearTarget, wearTotal } from "../wear";
import { WearLayer } from "./Wear";
import { DustLayer } from "./Dust";
import { LIST_PLAYS, SONG_PLAYS, TIERS } from "../pressing";

const PRESETS: { name: string; theme: Theme }[] = [
  { name: "Domo", theme: { primary: "#1a0f0a", secondary: "#e8302a", accent: "#ffffff" } },
  { name: "Orange", theme: { primary: "#000000", secondary: "#ff7a1a", accent: "#ffc857" } },
  { name: "Classic green", theme: { primary: "#000000", secondary: "#1ed760", accent: "#ffffff" } },
  { name: "Midnight", theme: { primary: "#0b0f1e", secondary: "#7c8cff", accent: "#ff7ac6" } },
  { name: "Paper", theme: { primary: "#f3efe6", secondary: "#d9480f", accent: "#2b6cb0" } },
];

function Appearance() {
  const theme = useStore((s) => s.settings.theme);
  const coverTheme = useStore((s) => s.settings.coverTheme);
  const leather = useStore((s) => s.settings.leatherTexture);
  const uiScale = useStore((s) => s.settings.uiScale ?? 1);
  const wear = useStore((s) => s.settings.wear);
  const dust = useStore((s) => s.settings.dust);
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
      <Row label="Display size" hint={`Makes everything in Offbeat bigger or smaller. ${MOD} + and ${MOD} − change it anywhere; ${MOD} 0 goes back to 100%.`}>
        <div className="zoom-control">
          <StepSlider min={5} max={20} value={Math.round(uiScale * 10)} format={(v) => `${v * 10}%`} onChange={(v) => setZoom(v / 10)} />
          {uiScale !== 1 && (
            <button className="btn outline small" onClick={() => setZoom(1)}>
              Reset
            </button>
          )}
        </div>
      </Row>
      <Row label="Colors from the song cover" hint="While a song is playing, the app takes its colors from the cover. With nothing playing, your colors above come back.">
        <Toggle checked={coverTheme} onChange={(v) => updateSettings({ coverTheme: v })} label="Colors from the song cover" />
      </Row>
      <Row label="Leather binding" hint="A leather texture on the background, like a bound book. Off gives the plain look.">
        <Toggle
          checked={leather}
          onChange={(v) => {
            applyTexture(v);
            updateSettings({ leatherTexture: v });
          }}
          label="Leather binding"
        />
      </Row>
      <Row label="Cover wear" hint="Playlist and album covers get scuffed and grimy the more you play them, and can be repaired. Off hides the wear, and playing music here stops adding to it.">
        <Toggle checked={wear} onChange={(v) => updateSettings({ wear: v })} label="Cover wear" />
      </Row>
      <Row label="Cobwebs" hint="Playlists and albums you haven't played for a month start gathering cobwebs and dust bunnies. Open the playlist and move the mouse over its cover to brush them off.">
        <Toggle checked={dust} onChange={(v) => updateSettings({ dust: v })} label="Cobwebs" />
      </Row>
    </section>
  );
}

const CACHES: { kind: string; label: string; hint: string; perSong?: boolean }[] = [
  { kind: "streams", label: "Streamed songs", hint: "Low-quality Discover Weekly previews. Deleted every week.", perSong: true },
  { kind: "mixes", label: "Daily Mixes", hint: "Today's mixes, so they stay the same until tomorrow. Clearing makes a new set." },
  { kind: "lyrics", label: "Lyrics", hint: "Lyrics fetched for songs." },
  { kind: "artist", label: "Artist info", hint: "Bios and photos from TheAudioDB and Wikipedia." },
  { kind: "albums", label: "Album tracklists", hint: "Full tracklists for album pages." },
  { kind: "discover", label: "Discover Weekly", hint: "Clears weekly, no matter what." },
];
const DATA: { name: string; label: string; hint: string; confirm?: string }[] = [
  { name: "genres", label: "Artist genres and styles", hint: "Used for Daily Mixes, recaps and song files. Looked up again over time." },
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
  const [caches, setCaches] = useState<Record<string, { files: number; bytes: number }>>({});
  const [files, setFiles] = useState<Record<string, number>>({});
  const wornCount = useStore((s) => Object.values(s.library.wear ?? {}).filter((r) => PARTS.some((p) => wearTotal(r) > (r.rep[p] ?? 0))).length);
  const refresh = useCallback(() => {
    api.cacheStats().then((l) => setCaches(Object.fromEntries(l.map((c) => [c.kind, c])))).catch(() => {});
    api.dataFileSizes().then((l) => setFiles(Object.fromEntries(l))).catch(() => {});
  }, []);
  useEffect(refresh, [refresh]);

  const clearCache = async (kind: string) => {
    await api.cacheClear(kind).catch((e) => toast(errText(e), "error"));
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
    if (name === "genres") {
      await api.clearDataFile("styles").catch(() => {});
      forgetLookups("genres");
    }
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
        <div className="cache-row">
          <div className="cache-text">
            <strong>Cover wear</strong>
            <small>How often each playlist and album was played, for the worn look. {wornCount ? `${wornCount} cover${wornCount === 1 ? "" : "s"}` : "Empty"}</small>
          </div>
          <button className="btn outline small" disabled={!wornCount} onClick={() => (clearAllWear(), toast("Every cover is good as new"))}>
            Clear
          </button>
        </div>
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
  const autoUpdateOn = useStore((s) => s.settings.autoUpdate);
  const [version, setVersion] = useState("");
  const [busy, setBusy] = useState(false);
  const update = useStore((s) => s.update);
  useEffect(() => {
    getVersion().then(setVersion).catch(() => {});
  }, []);
  return (
    <section className="settings-section">
      <h2>About</h2>
      <Row label={`Offbeat ${version}`} hint={update ? (update.ready ? `Version ${update.version} is downloaded and installs when the music is paused.` : `Version ${update.version} is available.`) : "Offbeat checks GitHub for new versions every few hours."}>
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
      <Row label="Walkthrough" hint="The quick tour from your first launch.">
        <button className="btn outline small" onClick={() => (navigateHome(), set({ tutorialOpen: true }))}>
          Show again
        </button>
      </Row>
      <CheckRow
        checked={!autoUpdateOn}
        onChange={(v) => updateSettings({ autoUpdate: !v })}
        label="Disable auto-updates"
        hint="Off (default): new versions download in the background and install by themselves once the music is paused. On: Offbeat asks before updating."
      />
      <Row label="Source code" hint="github.com/reipill/offbeat">
        <button className="btn plain small" onClick={() => openUrl("https://github.com/reipill/offbeat")}>
          <Icon name="external" size={14} /> Open on GitHub
        </button>
      </Row>
    </section>
  );
}

/** A custom checkbox: a rounded box that fills with the theme color and draws its tick. */
export function Checkbox({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`checkbox ${checked ? "on" : ""}`}
      onClick={(e) => (e.preventDefault(), e.stopPropagation(), onChange(!checked))}
    >
      <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden>
        <path d="M5 12.5l4.5 4.5L19 7.5" />
      </svg>
    </button>
  );
}

function CheckRow({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  return (
    <div className={`check-line ${disabled ? "disabled" : ""}`} onClick={() => !disabled && onChange(!checked)} role="presentation">
      <Checkbox checked={checked} onChange={onChange} disabled={disabled} label={label} />
      <div className="check-line-text">
        <span>{label}</span>
        {hint && <small>{hint}</small>}
      </div>
    </div>
  );
}

/** A vertical custom slider for the equalizer (drag, scroll, arrow keys; double-click resets). */
function VSlider({ value, min, max, step, disabled, onChange, label }: { value: number; min: number; max: number; step: number; disabled?: boolean; onChange: (v: number) => void; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState(false);
  const pct = (value - min) / (max - min);
  const zero = (0 - min) / (max - min);
  const at = (clientY: number) => {
    const r = ref.current!.getBoundingClientRect();
    const p = 1 - Math.min(1, Math.max(0, (clientY - r.top) / r.height));
    return Math.round((min + p * (max - min)) / step) * step;
  };
  const set = (v: number) => {
    const c = Math.min(max, Math.max(min, Math.round(v / step) * step));
    if (c !== value) onChange(c);
  };
  return (
    <div
      ref={ref}
      className={`vslider ${drag ? "dragging" : ""} ${disabled ? "disabled" : ""}`}
      role="slider"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      tabIndex={disabled ? -1 : 0}
      onPointerDown={(e) => {
        if (disabled) return;
        (e.target as Element).setPointerCapture(e.pointerId);
        setDrag(true);
        set(at(e.clientY));
      }}
      onPointerMove={(e) => drag && set(at(e.clientY))}
      onPointerUp={() => setDrag(false)}
      onDoubleClick={() => !disabled && onChange(0)}
      onWheel={(e) => !disabled && set(value + (e.deltaY < 0 ? step : -step))}
      onKeyDown={(e) => {
        if (disabled) return;
        if (e.key === "ArrowUp" || e.key === "ArrowRight") (e.preventDefault(), set(value + step));
        if (e.key === "ArrowDown" || e.key === "ArrowLeft") (e.preventDefault(), set(value - step));
      }}
    >
      <div className="vslider-groove">
        <div className="vslider-zero" style={{ bottom: `${zero * 100}%` }} />
        <div
          className="vslider-fill"
          style={value >= 0 ? { bottom: `${zero * 100}%`, height: `${(pct - zero) * 100}%` } : { bottom: `${pct * 100}%`, height: `${(zero - pct) * 100}%` }}
        />
      </div>
      <div className="vslider-knob" style={{ bottom: `${pct * 100}%` }} />
    </div>
  );
}

/**
 * A notched slider: one tick per step, a filled groove, and a knob that shows its value in a
 * bubble while you drag. Arrow keys work too.
 */
function StepSlider({
  min,
  max,
  value,
  onChange,
  disabled,
  unit = "",
  format,
}: {
  min: number;
  max: number;
  value: number;
  onChange: (v: number) => void;
  disabled?: boolean;
  unit?: string;
  /** How a value is shown (instead of the number and unit). */
  format?: (v: number) => string;
}) {
  const show = (v: number) => (format ? format(v) : `${v}${unit}`);
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState(false);
  const steps = max - min;
  const pct = ((value - min) / steps) * 100;
  const at = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.round(min + Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * steps);
  };
  const pick = (v: number) => v !== value && onChange(Math.min(max, Math.max(min, v)));
  return (
    <div
      ref={ref}
      className={`step-slider ${drag ? "dragging" : ""} ${disabled ? "disabled" : ""}`}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      onKeyDown={(e) => {
        if (disabled) return;
        if (e.key === "ArrowRight" || e.key === "ArrowUp") (e.preventDefault(), pick(value + 1));
        if (e.key === "ArrowLeft" || e.key === "ArrowDown") (e.preventDefault(), pick(value - 1));
      }}
      onPointerDown={(e) => {
        if (disabled) return;
        (e.target as Element).setPointerCapture(e.pointerId);
        setDrag(true);
        pick(at(e.clientX));
      }}
      onPointerMove={(e) => drag && pick(at(e.clientX))}
      onPointerUp={() => setDrag(false)}
    >
      <div className="step-groove">
        <div className="step-fill" style={{ width: `${pct}%` }} />
      </div>
      <div className="step-ticks">
        {Array.from({ length: steps + 1 }, (_, i) => (
          <i key={i} className={min + i <= value ? "on" : ""} style={{ left: `${(i / steps) * 100}%` }} />
        ))}
      </div>
      <div className="step-knob" style={{ left: `${pct}%` }}>
        <span className="step-bubble">{show(value)}</span>
      </div>
      <div className="step-labels">
        <span>{show(min)}</span>
        <span>{show(max)}</span>
      </div>
    </div>
  );
}

function PlaybackSettings() {
  const s = useStore((st) => st.settings);
  return (
    <section className="settings-section">
      <h2>Playback</h2>
      <Row label="Crossfade" hint="Blends the end of each song into the start of the next.">
        <Toggle checked={s.crossfade} onChange={(v) => updateSettings({ crossfade: v })} label="Crossfade" />
      </Row>
      <div className={`settings-sub ${s.crossfade ? "" : "off"}`}>
        <Row
          label="Style"
          hint={
            s.crossfadeStyle === "dj"
              ? "Like a DJ: songs with matching tempos are beat-matched and blended; others get a quick tape slowdown and spin-up. Skipping slows the song down into the next one."
              : "A plain fade from one song into the next."
          }
        >
          <div className="seg">
            <button className={s.crossfadeStyle === "dj" ? "on" : ""} disabled={!s.crossfade} onClick={() => updateSettings({ crossfadeStyle: "dj" })}>
              DJ mix
            </button>
            <button className={s.crossfadeStyle === "smooth" ? "on" : ""} disabled={!s.crossfade} onClick={() => updateSettings({ crossfadeStyle: "smooth" })}>
              Smooth fade
            </button>
          </div>
        </Row>
        <Row label="Crossfade length" hint={`${s.crossfadeSec} second${s.crossfadeSec === 1 ? "" : "s"}`}>
          <StepSlider min={1} max={12} value={s.crossfadeSec} disabled={!s.crossfade} unit="s" onChange={(v) => updateSettings({ crossfadeSec: v })} />
        </Row>
        <CheckRow
          checked={s.crossfadeSkipAlbums}
          onChange={(v) => updateSettings({ crossfadeSkipAlbums: v })}
          label="Disable crossfade during album playback"
          hint="Albums often flow from one track into the next on purpose. Playlists and mixes still crossfade."
          disabled={!s.crossfade}
        />
      </div>
      <CheckRow
        checked={s.normalize}
        onChange={(v) => {
          updateSettings({ normalize: v });
          refreshNormalize();
        }}
        label="Normalize volume"
        hint="Plays every song at about the same loudness, so quiet and loud songs don't make you reach for the volume."
      />
      <CheckRow
        checked={s.discordEnabled}
        onChange={(v) => {
          updateSettings({ discordEnabled: v });
          refreshDiscord();
        }}
        label="Enable Discord Rich Presence"
        hint="Shows what you're listening to on your Discord profile while Discord is open."
      />
    </section>
  );
}

const CURVE_POINTS = 160;
const curveFreqs = new Float32Array(Array.from({ length: CURVE_POINTS }, (_, i) => 20 * Math.pow(20000 / 20, i / (CURVE_POINTS - 1))));

function EqCurve({ settings }: { settings: Pick<Settings, "eqEnabled" | "eqBands" | "eqPreamp"> }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth;
    const H = c.clientHeight;
    c.width = W * dpr;
    c.height = H * dpr;
    const ctx = c.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const css = getComputedStyle(document.documentElement);
    const accent = css.getPropertyValue("--accent").trim() || "#e8302a";
    const line = css.getPropertyValue("--line").trim() || "#333";
    const yOf = (db: number) => H / 2 - (db / (EQ_RANGE * 1.25)) * (H / 2);
    ctx.strokeStyle = line;
    ctx.lineWidth = 1;
    for (const db of [-12, -6, 0, 6, 12]) {
      ctx.globalAlpha = db === 0 ? 0.9 : 0.4;
      ctx.beginPath();
      ctx.moveTo(0, yOf(db));
      ctx.lineTo(W, yOf(db));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    const resp = eqResponse(settings, curveFreqs);
    const pts = Array.from(resp, (db, i) => [(i / (CURVE_POINTS - 1)) * W, yOf(settings.eqEnabled ? db : 0)] as const);
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, accent + "66");
    grad.addColorStop(1, accent + "00");
    ctx.beginPath();
    ctx.moveTo(0, H / 2);
    pts.forEach(([x, y]) => ctx.lineTo(x, y));
    ctx.lineTo(W, H / 2);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.strokeStyle = settings.eqEnabled ? accent : line;
    ctx.lineWidth = 2.5;
    ctx.lineJoin = "round";
    ctx.stroke();
  }, [settings.eqEnabled, settings.eqBands, settings.eqPreamp]);
  return <canvas ref={ref} className="eq-curve" />;
}

function EqBand({ label, value, disabled, onChange }: { label: string; value: number; disabled: boolean; onChange: (v: number) => void }) {
  return (
    <div className={`eq-band ${disabled ? "off" : ""}`}>
      <span className="eq-db">{value > 0 ? `+${value}` : value}</span>
      <VSlider value={value} min={-EQ_RANGE} max={EQ_RANGE} step={0.5} disabled={disabled} onChange={onChange} label={`${label} Hz`} />
      <span className="eq-freq">{label}</span>
    </div>
  );
}

function EqSettings() {
  const s = useStore((st) => st.settings);
  const set = (patch: Partial<Settings>) => {
    updateSettings(patch);
    applyEq({ ...s, ...patch });
  };
  const choose = (id: string) => {
    const p = EQ_PRESETS.find((x) => x.id === id);
    if (p) set({ eqPreset: id, eqBands: [...p.bands], eqPreamp: p.preamp ?? 0, eqEnabled: true });
  };
  const preset = EQ_PRESETS.find((p) => p.id === s.eqPreset);
  return (
    <section className="settings-section">
      <h2>Equalizer</h2>
      <Row label="Equalizer" hint="Shape the sound with 10 bands, or start from a preset. Double-click a slider to reset it.">
        <Toggle checked={s.eqEnabled} onChange={(v) => set({ eqEnabled: v })} label="Equalizer" />
      </Row>
      <div className="eq-presets">
        {EQ_PRESETS.map((p) => (
          <button key={p.id} className={`chip ${s.eqPreset === p.id ? "on" : ""}`} onClick={() => choose(p.id)}>
            {p.name}
          </button>
        ))}
        <span className={`chip static ${s.eqPreset === "custom" ? "on" : ""}`}>Custom</span>
      </div>
      <div className={`eq-panel ${s.eqEnabled ? "" : "off"}`}>
        <EqCurve settings={s} />
        <div className="eq-bands">
          <EqBand label="Pre" value={s.eqPreamp} disabled={!s.eqEnabled} onChange={(v) => set({ eqPreamp: v, eqPreset: "custom" })} />
          <span className="eq-sep" />
          {EQ_FREQS.map((_, i) => (
            <EqBand
              key={i}
              label={EQ_LABELS[i]}
              value={s.eqBands[i] ?? 0}
              disabled={!s.eqEnabled}
              onChange={(v) => {
                const bands = [...s.eqBands];
                bands[i] = v;
                set({ eqBands: bands, eqPreset: "custom" });
              }}
            />
          ))}
        </div>
      </div>
      <div className="settings-actions">
        <span className="settings-note inline">{s.eqEnabled ? (preset ? `Preset: ${preset.name}` : "Custom") : "Off"}</span>
        <button className="btn outline small" onClick={() => choose("flat")}>
          <Icon name="reset" size={14} /> Reset to flat
        </button>
      </div>
    </section>
  );
}

function DiscoverSettings() {
  const filter = useStore((st) => st.settings.filterAiDiscover);
  return (
    <section className="settings-section">
      <h2>Discover Weekly</h2>
      <CheckRow
        checked={filter}
        onChange={(v) => {
          updateSettings({ filterAiDiscover: v });
          loadDiscover();
        }}
        label="Filter AI songs from Discover Weekly"
        hint="Our algorithm will try its best to filter out songs made with AI from your Discover Weekly."
      />
    </section>
  );
}

/** Dev: set the wear of one cover (or all of them) by hand. Kept in memory only, never saved or synced. */
function DevWear() {
  const playlists = useStore((s) => s.library.playlists);
  const library = useStore((s) => s.library);
  const devWear = useStore((s) => s.devWear);
  const [target, setTarget] = useState("*");
  const albums = [...libraryAlbums(library).values()];
  const pl = playlists.find((p) => wearTarget(p.id, library) === target);
  const al = albums.find((a) => `a|${a.key}` === target);
  const level = devWear[target]?.g ?? 0;
  const setLevel = (v: number) => set((s) => ({ devWear: { ...s.devWear, [target]: Object.fromEntries(PARTS.map((p) => [p, v])) } }));
  return (
    <>
      <Row label="Wear amount" hint="Overrides the real wear until the app restarts. Nothing is saved or synced.">
        <div className="dev-wear">
          <Select
            label="Which cover"
            value={target}
            onChange={setTarget}
            options={[{ value: "*", label: "Every cover" }, ...playlists.map((p) => ({ value: wearTarget(p.id, library)! as string, label: p.name })), ...albums.slice(0, 200).map((a) => ({ value: `a|${a.key}`, label: `${a.name} (album)` }))]}
          />
          <div className="dev-wear-row">
            <span>None</span>
            <input type="range" min={0} max={100} value={Math.round(level * 100)} onChange={(e) => setLevel(Number(e.target.value) / 100)} />
            <span>Max</span>
          </div>
        </div>
      </Row>
      <Row label="Wear preview" hint={target === "*" ? "Pick one cover above to open it in the repair shop." : `${Math.round(level * 100)}% worn`}>
        <div className="dev-wear-preview">
          <span className="wear-wrap">
            <Cover url={pl?.coverUrl ?? al?.cover} seed={pl?.id ?? al?.key ?? "dev"} size={120} crop={pl?.coverCrop} />
            <WearLayer target={target === "*" ? "dev-preview" : target} radius={4} />
          </span>
          <button className="btn outline small" disabled={!pl && !al} onClick={() => set({ repair: { target, name: pl?.name ?? al!.name, cover: pl?.coverUrl ?? al?.cover, crop: pl?.coverCrop, seed: pl?.id ?? al!.key, liked: pl?.source.kind === "liked" } })}>
            Open repair shop
          </button>
          <button className="btn plain small" disabled={!Object.keys(devWear).length} onClick={() => set({ devWear: {} })}>
            Back to real wear
          </button>
        </div>
      </Row>
    </>
  );
}

/** Dev: cobwebs on one cover (or all of them) by hand. Brushing them off on the playlist's page works as usual, but isn't saved. */
function DevDust() {
  const library = useStore((s) => s.library);
  const devDust = useStore((s) => s.devDust);
  const [target, setTarget] = useState("*");
  const albums = [...libraryAlbums(library).values()].slice(0, 200);
  const level = devDust[target] ?? 0;
  const pl = library.playlists.find((p) => wearTarget(p.id, library) === target);
  return (
    <Row label="Cobweb amount" hint="Overrides the real cobwebs until the app restarts. Nothing is saved or synced. Setting every cover also brings back brushed-off ones.">
      <div className="dev-wear">
        <Select
          label="Which cover"
          value={target}
          onChange={setTarget}
          options={[{ value: "*", label: "Every cover" }, ...library.playlists.map((p) => ({ value: wearTarget(p.id, library)! as string, label: p.name })), ...albums.map((a) => ({ value: `a|${a.key}`, label: `${a.name} (album)` }))]}
        />
        <div className="dev-wear-row">
          <span>None</span>
          <input
            type="range"
            min={0}
            max={20}
            value={Math.round(level * 20)}
            onChange={(e) => {
              const v = Number(e.target.value) / 20;
              set((s) => ({ devDust: target === "*" ? { "*": v } : { ...s.devDust, [target]: v } }));
            }}
          />
          <span>Max</span>
        </div>
        <span className="wear-wrap" style={{ width: 160, height: 160 }}>
          <Cover url={pl?.coverUrl ?? albums.find((a) => `a|${a.key}` === target)?.cover} seed={target} size={160} crop={pl?.coverCrop} />
          <DustLayer target={target === "*" ? "dev-preview" : target} kind="playlist" id="" radius={4} />
        </span>
        <button className="btn plain small" disabled={!Object.keys(devDust).length} onClick={() => set({ devDust: {} })}>
          Back to real cobwebs
        </button>
      </div>
    </Row>
  );
}

/** Dev: how often songs and playlists were played, for the rare pressings. Kept in memory only. */
function DevPress() {
  const library = useStore((s) => s.library);
  const dev = useStore((s) => s.devPress);
  const playing = useStore((s) => s.player.queue[s.player.index]);
  const [list, setList] = useState("l|*");
  const [song, setSong] = useState("s|*");
  const row = (key: string, setKey: (v: string) => void, steps: number[], options: { value: string; label: string }[], label: string) => {
    const plays = dev[key] ?? 0;
    const tier = steps.filter((n) => plays >= n).length;
    // The slider goes from tier to tier, and through the plays in between.
    const at = [0, ...steps];
    const pos = tier >= steps.length ? steps.length : tier + (plays - at[tier]) / (at[tier + 1] - at[tier]);
    const put = (v: number) => {
      const i = Math.min(steps.length - 1, Math.floor(v));
      const n = Math.round(at[i] + (at[i + 1] - at[i]) * (v - i));
      set((s) => ({ devPress: { ...(key.endsWith("*") ? Object.fromEntries(Object.entries(s.devPress).filter(([k]) => k.startsWith("s|") !== key.startsWith("s|"))) : s.devPress), [key]: n } }));
    };
    return (
      <Row label={label} hint={key in dev ? `${plays} plays: ${tier ? TIERS[tier - 1] : "nothing yet"}` : "Using the real count."}>
        <div className="dev-wear">
          <Select label={label} value={key} onChange={setKey} options={options} />
          <div className="dev-wear-row">
            <span>0</span>
            <input type="range" min={0} max={steps.length} step={0.02} value={pos} onChange={(e) => put(Number(e.target.value))} />
            <span>{steps[steps.length - 1]}</span>
          </div>
        </div>
      </Row>
    );
  };
  const now = playing ? library.tracks[playing] : undefined;
  return (
    <>
      {row(song, setSong, SONG_PLAYS, [{ value: "s|*", label: "Every song" }, ...(now ? [{ value: `s|${now.id}`, label: `Playing: ${effectiveMeta(now).title}` }] : [])], "Song plays")}
      {row(list, setList, LIST_PLAYS, [{ value: "l|*", label: "Every playlist and album" }, ...library.playlists.map((p) => ({ value: wearTarget(p.id, library)! as string, label: p.name })), ...[...libraryAlbums(library).values()].slice(0, 200).map((a) => ({ value: `a|${a.key}`, label: `${a.name} (album)` }))], "Songs played from a playlist")}
      <Row label="Rare pressings" hint="Open the record player to see the song's vinyl change. Nothing here is saved or synced.">
        <button className="btn plain small" disabled={!Object.keys(dev).length} onClick={() => set({ devPress: {} })}>
          Back to real plays
        </button>
      </Row>
    </>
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
      <DevWear />
      <DevDust />
      <DevPress />
      <Row label="Profile guide" hint="Shows the first-visit guide again next time the profile opens.">
        <button className="btn outline small" onClick={() => (updateSettings({ profileTourDone: false }), navigate({ kind: "profile" }))}>
          Show guide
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

/** yt-dlp + Deno as one download, with a progress bar. */
function DownloadToolsCard({ tools, onDone }: { tools: ToolsStatus | null; onDone: () => void }) {
  const progress = useStore((st) => st.toolInstall);
  const ready = !!tools?.ytDlp.path && !!tools?.deno.path;
  const managed = !!tools?.ytDlp.managed || !!tools?.deno.managed;
  const busy = !!progress && !progress.error;
  const pct = progress?.stage === "unpacking" || progress?.stage === "done" ? 100 : progress?.total ? Math.min(100, (progress.received / progress.total) * 100) : 0;
  const run = async (reinstall: boolean) => {
    await installDownloadTools(reinstall);
    onDone();
  };
  return (
    <div className={`dl-tools ${ready ? "ready" : ""}`}>
      <div className="dl-tools-icon">
        <Icon name={ready ? "checkCircle" : "download"} size={22} />
      </div>
      <div className="dl-tools-body">
        <strong>{ready ? "Download tools are ready" : "Download tools"}</strong>
        <small>
          {progress?.error
            ? `Couldn't download: ${progress.error}`
            : busy
              ? `${progress!.tool === "deno" ? "Deno" : "yt-dlp"}: ${progress!.stage === "unpacking" ? "unpacking…" : progress!.total ? `${(progress!.received / 1048576).toFixed(1)} of ${(progress!.total / 1048576).toFixed(1)} MB` : "starting…"}`
              : ready
                ? "yt-dlp and Deno are installed. Songs can download and stream."
                : "yt-dlp and Deno, in one click (about 60 MB). Needed to download and stream songs."}
        </small>
        {busy && (
          <div className="setup-bar">
            <i style={{ width: `${pct}%` }} />
          </div>
        )}
      </div>
      {ready ? (
        managed && (
          <button className="btn plain small" disabled={busy} onClick={() => run(true)}>
            Reinstall
          </button>
        )
      ) : (
        <button className="btn primary small" disabled={busy} onClick={() => run(false)}>
          {busy ? <Icon name="spinner" size={14} /> : <Icon name="download" size={14} />}
          {busy ? "Downloading" : progress?.error ? "Try again" : "Download tools"}
        </button>
      )}
    </div>
  );
}

/** The Settings tab you were on, kept while the app is open. */
let lastTab = "general";

export function SettingsView() {
  const [tab, setTab] = useState(lastTab);
  const settings = useStore((s) => s.settings);
  const paths = useStore((s) => s.paths);
  const auth = useStore((s) => s.auth);
  const [tools, setTools] = useState<ToolsStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [clientId, setClientId] = useState(settings.spotifyClientId);
  const os = paths?.os;

  const refreshTools = useCallback(() => {
    refreshDlTools().then((t) => setTools(t ?? null));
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

  const tabs: { id: string; label: string; icon: string; body: React.ReactNode }[] = [
    {
      id: "general",
      label: "General",
      icon: "palette",
      body: (
        <>
          <Appearance />
      <section className="settings-section">
        <h2>Now Playing panel</h2>
        <Row label="Show artist info" hint="Shows a short bio and photo of the playing artist, from TheAudioDB (or Wikipedia when TheAudioDB doesn't have them).">
          <Toggle checked={settings.artistInfo} onChange={(v) => updateSettings({ artistInfo: v })} label="Artist info" />
        </Row>
      </section>
        </>
      ),
    },
    {
      id: "playback",
      label: "Playback",
      icon: "vinyl",
      body: (
        <>
          <PlaybackSettings />
          <EqSettings />
        </>
      ),
    },
    {
      id: "library",
      label: "Library & downloads",
      icon: "download",
      body: (
        <>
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
        <TagRewriteRow />
        <Row label="Format" hint="M4A plays everywhere and sounds best for its size. MP3 is the most compatible. Opus is smallest.">
          <Select<AudioFormat>
            label="Format"
            value={settings.format}
            onChange={(format) => updateSettings({ format })}
            options={[
              { value: "m4a", label: "M4A (AAC)" },
              { value: "mp3", label: "MP3" },
              { value: "opus", label: "Opus" },
            ]}
          />
        </Row>
        <Row
          label="Audio quality"
          hint={
            settings.quality === "best"
              ? "Keeps YouTube's best audio stream (usually around 130 to 160 kbps), about 1.1 MB per minute."
              : `About ${((Number(settings.quality) * 60) / 8 / 1024).toFixed(1)} MB per minute, ${Math.round((Number(settings.quality) * 60 * 3.5) / 8 / 1024)} MB for a 3.5-minute song. Applies to new downloads.`
          }
        >
          <Select<AudioQuality>
            label="Audio quality"
            value={settings.quality}
            onChange={(quality) => updateSettings({ quality })}
            options={[
              { value: "best", label: "Best available" },
              { value: "256", label: "256 kbps" },
              { value: "192", label: "192 kbps" },
              { value: "160", label: "160 kbps" },
              { value: "128", label: "128 kbps (smaller)" },
              { value: "96", label: "96 kbps (smallest)" },
            ]}
          />
        </Row>
        <Row label="Downloads at once">
          <Select
            label="Downloads at once"
            value={settings.concurrency}
            onChange={(concurrency) => {
              updateSettings({ concurrency });
              pump();
            }}
            options={[1, 2, 3, 4].map((n) => ({ value: n, label: String(n) }))}
          />
        </Row>
      </section>
      <section className="settings-section">
        <h2>Tools</h2>
        <p className="settings-note">
          Offbeat uses yt-dlp to find and download songs and Deno, which yt-dlp needs for YouTube. FFmpeg (for converting audio) is set up automatically when Offbeat
          starts. Everything goes into Offbeat's own folder, and yt-dlp keeps itself up to date. Tools already installed on your computer are used instead.
        </p>
        <DownloadToolsCard tools={tools} onDone={refreshTools} />
        <ToolRow name="yt-dlp" info={tools?.ytDlp} hint="Not installed. Use Download tools above.">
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
        <ToolRow name="Deno" info={tools?.deno} hint={`Not installed. Use Download tools above (or ${denoHint.charAt(0).toLowerCase()}${denoHint.slice(1)}).`} />
        <ToolRow name="FFmpeg" info={tools?.ffmpeg} hint={`Not found. Download it with the button (or ${ffmpegHint.charAt(0).toLowerCase()}${ffmpegHint.slice(1)}).`}>
          {(!tools?.ffmpeg.path || tools.ffmpeg.managed) && (
            <button className="btn outline small" disabled={!!busy} onClick={() => run("ff", () => api.installTool("ffmpeg"), "FFmpeg installed")}>
              {busy === "ff" ? <Icon name="spinner" size={14} /> : null}
              {tools?.ffmpeg.path ? "Reinstall" : "Download"}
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
        </>
      ),
    },
    {
      id: "discover",
      label: "Discover & lyrics",
      icon: "sparkle",
      body: (
        <>
          <DiscoverSettings />
          <LyricsSettings />
        </>
      ),
    },
    {
      id: "spotify",
      label: "Connected Apps",
      icon: "link",
      body: (
        <>
      <section className="settings-section">
        <h2>Spotify account</h2>
        <p className="settings-note">
          Optional. Connecting lets you sync your private playlists. It needs a free Spotify developer app (the app owner needs Premium).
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
        </>
      ),
    },
    { id: "devices", label: "Devices", icon: "sync", body: <DevicesSettings /> },
    { id: "data", label: "Saved data", icon: "folder", body: <SavedData /> },
    {
      id: "about",
      label: "About",
      icon: "note",
      body: (
        <>
          <AboutSettings />
          <DeveloperSettings />
        </>
      ),
    },
  ];
  const active = tabs.find((t) => t.id === tab) ?? tabs[0];

  return (
    <div className="view settings">
      <h1 className="settings-title">Settings</h1>
      <div className="settings-layout">
        <nav className="settings-nav">
          {tabs.map((t) => (
            <button
              key={t.id}
              className={`settings-nav-item ${t.id === active.id ? "active" : ""}`}
              onClick={() => {
                setTab(t.id);
                lastTab = t.id;
                document.querySelector(".main-scroll")?.scrollTo({ top: 0 });
              }}
            >
              <Icon name={t.icon} size={18} />
              <span>{t.label}</span>
            </button>
          ))}
        </nav>
        <div className="settings-pane" key={active.id}>
          {active.body}
        </div>
      </div>
    </div>
  );
}

/** "Update metadata": every song's details written into its file again, and tempos measured again. */
function TagRewriteRow() {
  const job = useStore((s) => s.metaJob);
  const running = !!job && job.stage !== "done";
  return (
    <Row
      label="Update metadata"
      hint="Writes each song's title, artists, album, year, genre, style and cover into its file, and measures tempos again. Updated files are sent again the next time you use Send to iPhone."
    >
      <button className="btn outline small" disabled={running} onClick={() => updateMetadata(Object.keys(useStore.getState().library.tracks), { tempos: true })}>
        {running ? (
          <>
            <Icon name="spinner" size={14} /> Updating
          </>
        ) : (
          "Update metadata"
        )}
      </button>
    </Row>
  );
}
