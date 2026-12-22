// Its options in the store, and the tools for testing it (Settings > Developer in dev mode).
import { useState } from "react";
import { libraryAlbums } from "../../src/albums";
import { Cover, Toggle } from "../../src/components/common";
import { Select } from "../../src/components/Select";
import { Row } from "../../src/components/SettingsRow";
import { set, toast, updateSettings, useStore } from "../../src/store";
import { wearTarget, wearTotal } from "../../src/wear";
import { DustLayer } from "./Dust";
import { clearAllWear, PARTS } from "./look";
import { WearLayer } from "./Wear";

export function Options() {
  const dust = useStore((s) => s.settings.dust);
  const worn = useStore((s) => Object.values(s.library.wear ?? {}).filter((r) => PARTS.some((p) => wearTotal(r) > (r.rep[p] ?? 0))).length);
  return (
    <>
      <Row label="Cobwebs" hint="On playlists and albums you haven't played for a month.">
        <Toggle checked={dust} onChange={(v) => updateSettings({ dust: v })} label="Cobwebs" />
      </Row>
      <Row label="Repair every cover" hint={worn ? `${worn} worn ${worn === 1 ? "cover" : "covers"}` : "Nothing is worn right now."}>
        <button className="btn outline small" disabled={!worn} onClick={() => (clearAllWear(), toast("Every cover is good as new"))}>
          Repair all
        </button>
      </Row>
    </>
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

export const Dev = () => (
  <>
    <DevWear />
    <DevDust />
  </>
);
