// "Find different lyrics": browse what LRCLIB has for a song and pick the right ones, for example
// when a translation was found instead of the original.
import { useEffect, useMemo, useState } from "react";
import { errText } from "../api";
import { Icon } from "../icons";
import { browseLyrics, lyricsQuery, parseLrc, pickLyrics, type LyricsHit } from "../lyrics";
import { effectiveMeta, formatDuration } from "../meta";
import { toast, useStore } from "../store";
import { Modal } from "./common";

/** What the lyrics are written in, going by their letters. */
function writtenIn(text: string): string {
  const share = (re: RegExp) => (text.match(re)?.length ?? 0) / Math.max(1, text.replace(/[^\p{L}]/gu, "").length);
  const latin = share(/[A-Za-z\u00c0-\u024f]/g);
  const kana = share(/[\u3040-\u30ff]/g);
  const han = share(/[\u3400-\u9fff]/g);
  const other: [string, number][] = [
    ["Japanese", kana > 0.03 ? kana + han : 0],
    ["Chinese", kana > 0.03 ? 0 : han],
    ["Korean", share(/[\uac00-\ud7af]/g)],
    ["Cyrillic", share(/[\u0400-\u052f]/g)],
    ["Greek", share(/[\u0370-\u03ff]/g)],
    ["Arabic", share(/[\u0600-\u06ff]/g)],
    ["Hebrew", share(/[\u0590-\u05ff]/g)],
    ["Hindi", share(/[\u0900-\u097f]/g)],
    ["Thai", share(/[\u0e00-\u0e7f]/g)],
  ];
  const [name, most] = other.sort((a, b) => b[1] - a[1])[0];
  if (most < 0.04) return "Latin letters";
  return latin > 0.35 ? `${name} + Latin letters` : name;
}

export function LyricsPicker({ trackId, onClose }: { trackId: string; onClose: () => void }) {
  const track = useStore((s) => s.library.tracks[trackId]);
  const [query, setQuery] = useState(track ? lyricsQuery(track) : "");
  const [hits, setHits] = useState<LyricsHit[] | null>(null);
  const [shown, setShown] = useState<LyricsHit | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const search = async () => {
    if (!track || !query.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const found = await browseLyrics(query.trim(), track);
      setHits(found);
      setShown(found.find((h) => h.id === track.lyricsPick) ?? found[0] ?? null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void search();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const lines = useMemo(() => (shown ? (shown.plainLyrics || parseLrc(shown.syncedLyrics ?? "")?.map((l) => l.text).join("\n") || "").split("\n") : []), [shown]);
  if (!track) return null;
  const m = effectiveMeta(track);
  const want = (track.fileDurationMs || track.source.durationMs || 0) / 1000;
  const choose = async (id: number | null) => {
    setSaving(true);
    try {
      await pickLyrics(trackId, id);
      toast(id === null ? "Back to finding lyrics automatically" : "Lyrics changed");
      onClose();
    } catch (e) {
      setError(errText(e));
      setSaving(false);
    }
  };
  return (
    <Modal
      title="Find different lyrics"
      onClose={onClose}
      width={900}
      footer={
        <>
          {track.lyricsPick && (
            <button className="btn plain" disabled={saving} onClick={() => choose(null)}>
              Back to automatic
            </button>
          )}
          <button className="btn plain" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!shown || saving || shown.id === track.lyricsPick} onClick={() => shown && choose(shown.id)}>
            {shown && shown.id === track.lyricsPick ? "In use" : "Use these lyrics"}
          </button>
        </>
      }
    >
      <p className="form-hint">
        For <strong>{m.title}</strong> by {m.artists.join(", ")} ({formatDuration(want * 1000)}). Your choice also goes to your other devices.
      </p>
      <form className="input-row" onSubmit={(e) => (e.preventDefault(), void search())}>
        <input className="text-input" value={query} placeholder="Title, artist or a line from the song" onChange={(e) => setQuery(e.target.value)} />
        <button className="btn outline" disabled={busy}>
          <Icon name={busy ? "spinner" : "search"} size={16} />
          <span>Search</span>
        </button>
      </form>
      {error && (
        <div className="form-error">
          <Icon name="alert" size={16} /> {error}
        </div>
      )}
      {hits && !hits.length && <p className="form-hint">Nothing found. Try only the title, or the title in its original language.</p>}
      {!!hits?.length && (
        <div className="lyrics-pick">
          <div className="lyrics-pick-list">
            {hits.map((h) => {
              const diff = want && h.duration ? Math.round(h.duration - want) : null;
              return (
                <button key={h.id} className={`lyrics-hit ${shown?.id === h.id ? "on" : ""}`} onClick={() => setShown(h)} onDoubleClick={() => choose(h.id)}>
                  <strong>{h.trackName}</strong>
                  <small>
                    {h.artistName}
                    {h.albumName ? ` · ${h.albumName}` : ""}
                  </small>
                  <span className="lyrics-hit-tags">
                    <span className="tag">{writtenIn(h.plainLyrics || h.syncedLyrics || "")}</span>
                    <span className="tag">{h.syncedLyrics ? "timed" : "not timed"}</span>
                    {diff !== null && <span className="tag">{Math.abs(diff) <= 2 ? "same length" : `${diff > 0 ? "+" : ""}${diff}s`}</span>}
                    {h.id === track.lyricsPick && <span className="tag">in use</span>}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="lyrics-pick-text" key={shown?.id}>
            {lines.map((l, i) => (
              <p key={i}>{l || "\u00a0"}</p>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}
