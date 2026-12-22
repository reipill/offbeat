import { Select } from "./Select";
import { useState } from "react";
import { clearLyricsCache } from "../lyrics";
import { Icon } from "../icons";
import { uid } from "../meta";
import { toast, updateSettings, useStore } from "../store";
import type { LyricsSource } from "../types";
import { IconButton, Toggle } from "./common";

const EMPTY: Omit<LyricsSource, "id" | "enabled"> = { name: "", url: "", format: "lrclib", field: "lyrics" };

export function LyricsSettings() {
  const settings = useStore((s) => s.settings);
  const sources = settings.lyricsSources;
  const [draft, setDraft] = useState<typeof EMPTY | null>(null);

  const save = (list: LyricsSource[]) => updateSettings({ lyricsSources: list });
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= sources.length) return;
    const list = [...sources];
    [list[i], list[j]] = [list[j], list[i]];
    save(list);
  };

  return (
    <section className="settings-section">
      <h2>Lyrics</h2>
      <p className="settings-note">
        Lyrics are fetched when you open them and cached. Sources are tried top to bottom until one has the song.
      </p>
      <div className="settings-row">
        <div className="settings-label">
          <span>Save lyrics with downloads</span>
          <small>Writes a .lrc file next to each downloaded song and embeds the lyrics in it.</small>
        </div>
        <div className="settings-control">
          <Toggle checked={settings.saveLyrics} onChange={(v) => updateSettings({ saveLyrics: v })} label="Save lyrics" />
        </div>
      </div>
      <div className="settings-row">
        <div className="settings-label">
          <span>Search by lyrics</span>
          <small>Lets you find songs in the search bar by a line from them. Offbeat looks up lyrics for your downloaded songs in the background, using the sources below.</small>
        </div>
        <div className="settings-control">
          <Toggle checked={settings.lyricsSearch} onChange={(v) => updateSettings({ lyricsSearch: v })} label="Search by lyrics" />
        </div>
      </div>

      <div className="source-list">
        {sources.map((s, i) => (
          <div key={s.id} className={`source-row ${s.enabled ? "" : "off"}`}>
            <Toggle checked={s.enabled} onChange={(v) => save(sources.map((x) => (x.id === s.id ? { ...x, enabled: v } : x)))} label={`Use ${s.name}`} />
            <div className="source-text">
              <strong>
                {s.name}
                {s.builtIn && <span className="tag">built-in</span>}
              </strong>
              <small>{s.url}</small>
            </div>
            <IconButton icon="chevronLeft" label="Move up" size={14} className="rot90" onClick={() => move(i, -1)} disabled={i === 0} />
            <IconButton icon="chevronRight" label="Move down" size={14} className="rot90" onClick={() => move(i, 1)} disabled={i === sources.length - 1} />
            {!s.builtIn && <IconButton icon="trash" label="Remove source" size={16} onClick={() => save(sources.filter((x) => x.id !== s.id))} />}
          </div>
        ))}
      </div>

      {draft ? (
        <div className="source-form">
          <label className="field">
            <span>Name</span>
            <input className="text-input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="My lyrics server" />
          </label>
          <label className="field">
            <span>URL</span>
            <input
              className="text-input"
              value={draft.url}
              onChange={(e) => setDraft({ ...draft, url: e.target.value })}
              placeholder="https://example.com/lyrics?artist={artist}&title={title}"
            />
            <small className="field-hint">Placeholders: {"{artist} {artists} {title} {album} {durationSec}"}</small>
          </label>
          <div className="input-row">
            <label className="field" style={{ flex: 1 }}>
              <span>Response format</span>
              <Select<LyricsSource["format"]>
                label="Format"
                value={draft.format}
                onChange={(format) => setDraft({ ...draft, format })}
                options={[
                  { value: "lrclib", label: "LRCLIB-style JSON (syncedLyrics / plainLyrics)" },
                  { value: "json", label: "JSON with a lyrics field" },
                  { value: "text", label: "Plain text or LRC" },
                ]}
              />
            </label>
            {draft.format === "json" && (
              <label className="field" style={{ flex: 1 }}>
                <span>Field</span>
                <input className="text-input" value={draft.field} onChange={(e) => setDraft({ ...draft, field: e.target.value })} placeholder="lyrics or data.lyrics" />
              </label>
            )}
          </div>
          <div className="form-actions">
            <button className="btn plain" onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button
              className="btn primary"
              disabled={!draft.name.trim() || !/^https?:\/\//.test(draft.url.trim())}
              onClick={() => {
                save([...sources, { ...draft, id: uid(), enabled: true, name: draft.name.trim(), url: draft.url.trim() }]);
                setDraft(null);
              }}
            >
              Add source
            </button>
          </div>
        </div>
      ) : (
        <div className="settings-actions spread">
          <button className="btn plain small" onClick={() => clearLyricsCache().then(() => toast("Lyrics cache cleared"))}>
            <Icon name="trash" size={14} /> Clear lyrics cache
          </button>
          <button className="btn outline small" onClick={() => setDraft({ ...EMPTY })}>
            <Icon name="plus" size={14} /> Add a source
          </button>
        </div>
      )}
    </section>
  );
}
