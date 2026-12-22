// For testing: Settings > Developer in dev mode.
import { useState } from "react";
import { libraryAlbums } from "../../src/albums";
import { Select } from "../../src/components/Select";
import { Row } from "../../src/components/SettingsRow";
import { effectiveMeta } from "../../src/meta";
import { set, useStore } from "../../src/store";
import { wearTarget } from "../../src/wear";
import { LIST_PLAYS, SONG_PLAYS, TIERS } from "./tiers";

/** Dev: how often songs and playlists were played, for the rare pressings. Kept in memory only. */
export function Dev() {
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

