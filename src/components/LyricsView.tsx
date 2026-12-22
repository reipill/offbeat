import { useEffect, useMemo, useRef, useState } from "react";
import { errText } from "../api";
import { Icon } from "../icons";
import { getLyrics, saveLyricsFile } from "../lyrics";
import { effectiveMeta, hueOf } from "../meta";
import { seek } from "../player";
import { getTrack, navigate, patchTrack, set, useStore, useTrack } from "../store";
import type { Lyrics, Track } from "../types";

export function useLyrics(track: Track | undefined) {
  const [state, setState] = useState<{ id?: string; lyrics?: Lyrics | null; loading: boolean; error?: string }>({ loading: false });
  const load = (refresh = false) => {
    if (!track) return;
    setState({ id: track.id, loading: true });
    getLyrics(track, refresh)
      .then((lyrics) => setState({ id: track.id, lyrics, loading: false }))
      .catch((e) => setState({ id: track.id, loading: false, error: errText(e) }));
  };
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track?.id, track?.lyricsPick]);
  const current = state.id === track?.id ? state : { loading: !!track };
  return { ...current, reload: () => load(true) };
}

/**
 * The line being sung. `offset` is the song's lyrics offset in seconds: positive shows each
 * line later, negative earlier.
 */
export function activeLine(lyrics: Lyrics | null | undefined, position: number, offset = 0): number {
  position -= offset;
  const lines = lyrics?.synced;
  if (!lines) return -1;
  let idx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].time <= position + 0.25) idx = i;
    else break;
  }
  return idx;
}

export function LyricsView() {
  const trackId = useStore((s) => s.player.queue[s.player.index]);
  const track = useTrack(trackId);
  const tracks = useStore((s) => s.library.tracks);
  const position = useStore((s) => s.player.position);
  const { lyrics, loading, error, reload } = useLyrics(track);
  const offset = track?.lyricsOffset ?? 0;
  const current = activeLine(lyrics, position, offset);
  const lineRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [userScrolled, setUserScrolled] = useState(false);
  const placed = useRef(false);
  /** The line that was on when the page opened: the lines rise in outward from it. */
  const first = useRef<number | null>(null);
  if (first.current === null && lyrics?.synced) first.current = Math.max(0, current);
  const hue = useMemo(() => (track ? hueOf(track.id) : 200), [track]);

  useEffect(() => {
    if (userScrolled || current < 0) return;
    const line = lineRefs.current[current];
    const sheet = line?.closest<HTMLElement>(".lyrics-sheet");
    if (!line || !sheet) return;
    // Only the sheet scrolls (scrollIntoView would also move the page while the sheet slides in).
    const a = line.getBoundingClientRect();
    const b = sheet.getBoundingClientRect();
    const top = sheet.scrollTop + a.top - b.top - (sheet.clientHeight - a.height) / 2;
    sheet.scrollTo({ top, behavior: placed.current ? "smooth" : "auto" });
    placed.current = true;
  }, [current, userScrolled, lyrics]);
  useEffect(() => {
    if (!userScrolled) return;
    const t = window.setTimeout(() => setUserScrolled(false), 4000);
    return () => window.clearTimeout(t);
  }, [userScrolled]);

  if (!track) {
    return (
      <div className="lyrics-view empty" style={{ ["--hue" as any]: 200 }}>
        <p>Play a song to see its lyrics.</p>
      </div>
    );
  }
  const m = effectiveMeta(track);

  return (
    <div className="lyrics-view" style={{ ["--hue" as any]: hue }} onWheel={() => setUserScrolled(true)}>
      <div className="lyrics-head">
        <span>
          {m.title} · {m.artists.join(", ")}
        </span>
        <div className="lyrics-tools">
          {track.filePath && lyrics && !lyrics.instrumental && (
            <button className="btn ghost small" onClick={() => saveLyricsFile(track)} title="Write a .lrc file next to the song">
              <Icon name="download" size={14} /> Save lyrics file
            </button>
          )}
          {track.id in tracks && (
            <button className="btn ghost small" onClick={() => set({ dialog: { kind: "lyrics", trackId: track.id } })} title="Wrong lyrics, or a translation? Pick others">
              <Icon name="search" size={14} /> Different lyrics
            </button>
          )}
          <button className="btn ghost small" onClick={reload} title="Look the lyrics up again">
            <Icon name="sync" size={14} /> Refresh
          </button>
        </div>
      </div>

      {loading ? (
        <div className="lyrics-message">
          <Icon name="spinner" size={28} />
        </div>
      ) : error ? (
        <div className="lyrics-message">
          <h2>Couldn't load lyrics</h2>
          <p>{error}</p>
          <button className="btn outline" onClick={reload}>
            Try again
          </button>
        </div>
      ) : !lyrics ? (
        <div className="lyrics-message">
          <h2>No lyrics found</h2>
          <p>None of your lyrics sources have this song. You can add more sources in Settings.</p>
          {track.id in tracks && (
            <button className="btn primary" onClick={() => set({ dialog: { kind: "lyrics", trackId: track.id } })}>
              Search for lyrics
            </button>
          )}
          <button className="btn outline" onClick={() => navigate({ kind: "settings" })}>
            Lyrics settings
          </button>
        </div>
      ) : lyrics.instrumental ? (
        <div className="lyrics-message">
          <h2>Instrumental</h2>
          <p>This song has no lyrics.</p>
        </div>
      ) : lyrics.synced ? (
        <div className="lyrics-lines synced">
          {lyrics.synced.map((l, i) => (
            <div
              key={i}
              ref={(el) => {
                lineRefs.current[i] = el;
              }}
              style={{ ["--d" as any]: Math.min(9, Math.abs(i - (first.current ?? 0))) }}
              className={`lyric-line ${i === current ? "current" : i < current ? "past" : ""}`}
              onClick={() => {
                seek(Math.max(0, l.time + offset));
                setUserScrolled(false);
              }}
            >
              {l.text || "• • •"}
            </div>
          ))}
        </div>
      ) : (
        <div className="lyrics-lines">
          <p className="lyrics-note">These lyrics aren't synced to the song yet.</p>
          {(lyrics.plain ?? "").split("\n").map((l, i) => (
            <div key={i} className="lyric-line plain">
              {l || " "}
            </div>
          ))}
        </div>
      )}
      {lyrics && <div className="lyrics-credit">Lyrics provided by {lyrics.source}</div>}
      {lyrics?.synced && (
        <div className="lyrics-offset-dock">
          <LyricsOffset trackId={track.id} />
        </div>
      )}
    </div>
  );
}

const OFFSET_MAX = 12;

/**
 * Per-song "Lyrics offset" for timed lyrics: ‹ 0.0s ›. The arrows move it by 0.1 s (up to ±12 s;
 * holding one keeps going, faster after a moment),
 * the middle button puts it back to 0.0 s.
 */
export function LyricsOffset({ trackId, className }: { trackId: string; className?: string }) {
  const value = useStore((s) => s.library.tracks[trackId]?.lyricsOffset ?? 0);
  const inLibrary = useStore((s) => !!s.library.tracks[trackId]);
  const held = useRef<number | undefined>(undefined);
  const release = () => window.clearTimeout(held.current);
  useEffect(() => release, []);
  if (!inLibrary) return null;
  const setTo = (v: number) => {
    const r = Math.round(Math.max(-OFFSET_MAX, Math.min(OFFSET_MAX, v)) * 10) / 10;
    patchTrack(trackId, { lyricsOffset: r || undefined });
  };
  const hold = (dir: 1 | -1) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    release();
    let n = 0;
    const step = () => {
      const cur = getTrack(trackId)?.lyricsOffset ?? 0;
      setTo(cur + dir * (n > 14 ? 0.5 : 0.1));
      held.current = window.setTimeout(step, n++ ? 90 : 380);
    };
    step();
    window.addEventListener("pointerup", release, { once: true });
    window.addEventListener("pointercancel", release, { once: true });
  };
  // Keyboards click without a pointer.
  const byKey = (dir: 1 | -1) => (e: React.MouseEvent) => e.detail === 0 && setTo(value + dir * 0.1);
  const label = `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(1)}s`;
  return (
    <div className={`lyrics-offset ${className ?? ""}`} title="Lyrics offset: move the lyrics earlier or later for this song">
      <span className="lyrics-offset-label">Lyrics offset</span>
      <div className="lyrics-offset-ctl">
        <button onPointerDown={hold(-1)} onClick={byKey(-1)} disabled={value <= -OFFSET_MAX} aria-label="Show lyrics 0.1 seconds earlier" title="Earlier">
          <Icon name="chevronLeft" size={16} />
        </button>
        <button className={`lyrics-offset-value ${value ? "set" : ""}`} onClick={() => setTo(0)} title="Reset to 0.0s">
          {label}
        </button>
        <button onPointerDown={hold(1)} onClick={byKey(1)} disabled={value >= OFFSET_MAX} aria-label="Show lyrics 0.1 seconds later" title="Later">
          <Icon name="chevronRight" size={16} />
        </button>
      </div>
    </div>
  );
}
