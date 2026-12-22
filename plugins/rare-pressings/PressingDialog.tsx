// What a rare pressing is, how far this song or playlist is, and what comes next.
import { useEffect, useState } from "react";
import { effectiveMeta } from "../../src/meta";
import { COLOR_FROM, LIST_PLAYS, SONG_PLAYS, TIERS, tierOf, useListPlays, useSongPlays } from "./tiers";
import { patchTrack, useStore } from "../../src/store";
import { Icon } from "../../src/icons";
import { Badge, PressedVinyl } from "./Pressing";
import { Cover, Modal } from "../../src/components/common";

const count = (n: number) => n.toLocaleString("en-US");

/** What a song's record looks like at each pressing it can be kept at. */
const LOOKS = ["No color or splatter", "", "The first hint of color", "Halfway to the cover's color", "Full color, no splatter", "Full color, first specks", "A light splatter", "A full splatter", "A second color begins", "Some of the second color", "A full splatter in two colors", "Everything, and it shimmers"];

/** The slider that keeps a song's record at a pressing it has already been. */
function LookPicker({ song, tier }: { song: string; tier: number }) {
  const pick = useStore((s) => s.library.tracks[song]?.vinyl);
  // Coal is still plain black, so it isn't listed apart. The last stop follows along.
  const stops: (number | undefined)[] = [0, ...Array.from({ length: Math.max(0, tier - 1) }, (_, i) => i + 2), undefined];
  const last = stops.length - 1;
  const at = pick === undefined ? last : Math.max(0, stops.findIndex((k) => k === Math.min(pick, tier)));
  const now = stops[at];
  const choose = (i: number) => patchTrack(song, { vinyl: stops[i] });
  return (
    <div className="prs-look">
      <div className="prs-look-text" key={at}>
        <strong>{now === undefined ? "Newest" : now ? TIERS[now - 1] : "Black"}</strong>
        <span>{now === undefined ? "Keeps changing as you play it" : LOOKS[now]}</span>
      </div>
      <input type="range" className="range" min={0} max={last} step={1} value={at} aria-label="How the record looks" onChange={(e) => choose(Number(e.target.value))} />
      <div className="prs-stops">
        {stops.map((k, i) => (
          <button key={i} className={i === at ? "on" : ""} style={{ left: `calc(8px + (100% - 16px) * ${i / last})` }} title={k === undefined ? "Newest" : k ? TIERS[k - 1] : "Black"} onClick={() => choose(i)}>
            {k ? <Badge tier={k} size={18} /> : k === 0 ? <i className="prs-black" /> : <Icon name="sparkle" size={18} />}
          </button>
        ))}
      </div>
    </div>
  );
}

export function PressingDialog({ song, target, name, onClose }: { song?: string; target?: string; name: string; onClose: () => void }) {
  const songPlays = Math.floor(useSongPlays(song));
  const listPlays = useListPlays(target ?? null);
  const track = useStore((s) => (song ? s.library.tracks[song] ?? s.streams[song] : undefined));
  const plays = song ? songPlays : listPlays;
  const steps = song ? SONG_PLAYS : LIST_PLAYS;
  const tier = tierOf(plays, steps);
  const next = steps[tier];
  const from = tier ? steps[tier - 1] : 0;
  const unit = song ? "play" : "song";
  const cover = track ? effectiveMeta(track).coverUrl || undefined : undefined;
  // The record is drawn once the dialog has opened, so drawing it can't swallow the animation.
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setOpened(true), 320);
    return () => window.clearTimeout(t);
  }, []);
  return (
    <Modal title="Rare pressings" onClose={onClose} width={620}>
      <div className="prs-top">
        {song && plays > COLOR_FROM && (
          <div className="prs-disc">
            {opened && (
              <>
                <PressedVinyl id={song} cover={cover} size={264} smooth />
                <Cover url={cover} seed={song} size={42} />
              </>
            )}
          </div>
        )}
        {tier ? <Badge tier={tier} size={song && plays > COLOR_FROM ? 64 : 92} /> : <span className="prs-none" />}
        <div className="prs-what">
          <h3>{tier ? TIERS[tier - 1] : "No pressing yet"}</h3>
          <p>
            {name} · {song ? `${count(plays)} ${plays === 1 ? "play" : "plays"}` : `${count(plays)} ${plays === 1 ? "song" : "songs"} played from it`}
          </p>
          <div className="prs-bar">
            <i style={{ width: `${next ? Math.max(2, ((plays - from) / (next - from)) * 100) : 100}%` }} />
          </div>
          <div>
            {next ? (
              <>
                <span>
                  {count(next - plays)} more {unit}
                  {next - plays === 1 ? "" : "s"} to {TIERS[tier]}
                </span>
                <span>
                  {count(plays)} / {count(next)}
                </span>
              </>
            ) : (
              <span>As rare as it gets.</span>
            )}
          </div>
        </div>
      </div>
      {song && plays > COLOR_FROM && track && <LookPicker song={song} tier={tier} />}
      <div className="prs-tiers">
        {TIERS.map((t, i) => (
          <div key={t} className={`prs-tier ${i >= tier ? "locked" : ""} ${i === tier - 1 ? "now" : ""}`} style={{ ["--i" as any]: i }}>
            <Badge tier={i + 1} size={36} />
            <span>{t}</span>
            <small>{count(steps[i])}</small>
          </div>
        ))}
      </div>
    </Modal>
  );
}
