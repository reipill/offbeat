// The places in the app where plugins put things. Each shows nothing while its plugin is off.
import { Component, useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import type { PluginId, Plugs } from "../pluginApi";
import { crashed, installPlugin, setPluginOn, usePlug, usePlugins, type Show } from "../plugins";
import { navigate, useStore } from "../store";
import { Icon } from "../icons";
import { IconButton } from "./common";
import { BlackVinyl } from "./Vinyl";

class Guard extends Component<{ id: string; children: ReactNode }, { broken: boolean }> {
  state = { broken: false };
  static getDerivedStateFromError = () => ({ broken: true });
  componentDidCatch(e: unknown) {
    // Several of the same kind can break at once.
    if (usePlugins.getState().live[this.props.id]) crashed(this.props.id, e);
  }
  render() {
    return this.state.broken ? null : this.props.children;
  }
}

type PropsOf<T> = NonNullable<T> extends ComponentType<infer P> ? P : never;
function slot<K extends PluginId, N extends keyof Plugs[K]>(id: K, name: N) {
  return function Slot(props: PropsOf<Plugs[K][N]>) {
    const C = usePlug(id)?.[name] as ComponentType<any> | undefined;
    return C ? (
      <Guard id={id}>
        <C {...(props as object)} />
      </Guard>
    ) : null;
  };
}

export const WearLayer = slot("cover-wear", "WearLayer");
export const RepairButton = slot("cover-wear", "RepairButton");
export const RepairView = slot("cover-wear", "RepairView");
export const DustLayer = slot("cover-wear", "DustLayer");
export const DustPage = slot("cover-wear", "DustPage");
export const SongBadge = slot("rare-pressings", "SongBadge");
export const ListBadge = slot("rare-pressings", "ListBadge");
export const PressingDialog = slot("rare-pressings", "PressingDialog");
export const LookButton = slot("rare-pressings", "LookButton");
const PressedVinyl = slot("rare-pressings", "PressedVinyl");
const Tapes = slot("mixtapes", "MixtapesView");
const Tape = slot("mixtapes", "MixtapeView");

export function Vinyl(p: { id: string | undefined; cover: string | undefined; size: number }) {
  return usePlug("rare-pressings") ? <PressedVinyl {...p} /> : <BlackVinyl size={p.size} />;
}
export function MixtapesView() {
  return usePlug("mixtapes") ? <Tapes /> : <Missing id="mixtapes" name="Mixtapes" icon="cassette" />;
}
export function MixtapeView({ id }: { id: string }) {
  return usePlug("mixtapes") ? <Tape id={id} /> : <Missing id="mixtapes" name="Mixtapes" icon="cassette" />;
}

/** A page that belongs to a plugin that's off or gone. */
function Missing({ id, name, icon }: { id: PluginId; name: string; icon: string }) {
  const have = usePlugins((s) => id in s.installed);
  const busy = usePlugins((s) => s.busy[id]);
  const [asked, setAsked] = useState(false);
  return (
    <div className="view">
      <div className="home-empty" style={{ marginTop: 90 }}>
        <Icon name={icon} size={56} />
        <h2>{name} is {have ? "switched off" : "a plugin"}</h2>
        <button className="btn primary" disabled={busy !== undefined || (asked && have)} onClick={() => (setAsked(true), have ? setPluginOn(id, true) : installPlugin(id))}>
          {busy !== undefined && <Icon name="spinner" size={16} />}
          {have ? "Switch it on" : busy !== undefined ? `Getting it… ${Math.round(busy * 100)}%` : "Get it"}
        </button>
      </div>
    </div>
  );
}

/** Settings > Developer: whatever the running plugins have for testing. */
export function PluginDevTools() {
  const live = usePlugins((s) => s.live);
  return Object.entries(live).map(([id, l]) =>
    l.plug.Dev ? (
      <Guard key={id} id={id}>
        <l.plug.Dev />
      </Guard>
    ) : null,
  );
}
export function PluginOptions({ id }: { id: string }) {
  const live = usePlugins((s) => s.live[id]);
  const own = usePlugins((s) => s.ext[id]?.settings);
  return (
    <Guard key={live?.sha256} id={id}>
      {live?.plug.Options && <live.plug.Options />}
      {own?.map((show, i) => <Shown key={i} id={id} show={show} className="plugin-own" />)}
    </Guard>
  );
}

// ------------------------------------------------------------------ custom plugins

/** An element a custom plugin fills itself. */
function Shown({ id, show, className }: { id: string; show: Show; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // A new element every time, so nothing is left from before.
    const el = document.createElement("div");
    ref.current!.replaceChildren(el);
    let end: (() => void) | void;
    try {
      end = show(el);
    } catch (e) {
      crashed(id, e);
    }
    return () => {
      try {
        if (typeof end === "function") end();
      } catch (e) {
        console.warn(`Plugin ${id}`, e);
      }
    };
  }, [id, show]);
  return <div ref={ref} className={className} />;
}

/** Pages custom plugins added, in the sidebar. */
export function PluginNav() {
  const ext = usePlugins((s) => s.ext);
  const view = useStore((s) => s.view);
  return Object.entries(ext).flatMap(([id, e]) =>
    e.pages.map((p) => (
      <button key={`${id}/${p.key}`} className={`nav-item nav-plugged ${view.kind === "plugin" && view.id === id && view.page === p.key ? "active" : ""}`} onClick={() => navigate({ kind: "plugin", id, page: p.key })}>
        <Icon name={p.icon} size={24} />
        <span>{p.title}</span>
      </button>
    )),
  );
}
export function PluginPage({ id, page }: { id: string; page: string }) {
  const p = usePlugins((s) => s.ext[id]?.pages.find((x) => x.key === page));
  if (!p)
    return (
      <div className="view">
        <div className="home-empty" style={{ marginTop: 90 }}>
          <Icon name="plugin" size={56} />
          <h2>This plugin is switched off or gone</h2>
          <button className="btn primary" onClick={() => navigate({ kind: "home" })}>
            Go Home
          </button>
        </div>
      </div>
    );
  return (
    <div className="view plugin-page">
      <Guard id={id}>{p.component ? <p.component /> : p.show ? <Shown id={id} show={p.show} /> : null}</Guard>
    </div>
  );
}
export function PluginButtons() {
  const ext = usePlugins((s) => s.ext);
  return Object.entries(ext).flatMap(([id, e]) => e.buttons.map((b, i) => <IconButton key={`${id}/${i}`} icon={b.icon} label={b.label} size={18} className="plugin-pop" onClick={b.onClick} />));
}
