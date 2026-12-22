// Settings > Plugins: everything the store has, as cards that open up. Also the question which
// features to get back, shown once to people who had them before they were plugins.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../icons";
import type { PluginInfo } from "../pluginApi";
import { installPlugin, readStore, removePlugin, setPluginOn, usePlugins } from "../plugins";
import { errText } from "../api";
import { addFromFolder, addFromGithub, refresh, startNew } from "../customPlugins";
import { get, openMenu, set, toast, useStore } from "../store";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import { Modal, Toggle } from "./common";
import { PluginOptions } from "./Plugged";

const size = (b: number) => (b >= 1e6 ? `${(b / 1e6).toFixed(b < 1e7 ? 1 : 0)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);

const link = (at: string) => (/^https?:/.test(at) ? at : `https://${at.startsWith("github.com/") ? "" : "github.com/"}${at}`);

/** Glides to its new height whenever what's inside changes. */
function useGlide<T extends HTMLElement>(...on: unknown[]) {
  const ref = useRef<T>(null);
  const last = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    // Where it is right now, also when the last glide isn't over yet.
    const from = last.current;
    el.getAnimations().forEach((a) => a.id === "glide" && a.cancel());
    const to = el.offsetHeight;
    if (from !== null && Math.abs(from - to) > 1 && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const a = el.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: 340, easing: "cubic-bezier(.2,.8,.2,1)" });
      a.id = "glide";
    }
    return () => void (last.current = el.offsetHeight);
  }, on);
  return ref;
}

function Card({ p, open, onOpen, index }: { p: PluginInfo; open: boolean; onOpen: () => void; index: number }) {
  const installed = usePlugins((s) => !!s.installed[p.id]);
  const running = usePlugins((s) => !!s.live[p.id]);
  const busy = usePlugins((s) => s.busy[p.id]);
  const off = useStore((s) => (s.settings.pluginsOff ?? []).includes(p.id));
  const ref = useGlide<HTMLElement>(open, installed, running);
  const [working, setWorking] = useState(false);
  const loading = busy !== undefined;
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <article ref={ref} className={`plugin ${open ? "open" : ""} ${installed && !off ? "on" : ""}`} style={{ ["--i" as any]: index }}>
      <div
        className="plugin-main"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={onOpen}
        onKeyDown={(e) => e.target === e.currentTarget && (e.key === "Enter" || e.key === " ") && (e.preventDefault(), e.stopPropagation(), onOpen())}
      >
        <div className="plugin-pic">
          {p.thumb ? (
            <img src={p.thumb} alt="" draggable={false} />
          ) : (
            <span className="plugin-blank" style={{ ["--hue" as any]: [...p.id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7) }}>
              <Icon name="plugin" size={44} />
            </span>
          )}
        </div>
        <div className="plugin-head">
          <h3>{p.name}</h3>
          <div className="plugin-act" onClick={stop}>
            {installed && !loading ? (
              <span className="plugin-pop" key="toggle">
                <Toggle checked={!off} onChange={(v) => setPluginOn(p.id, v)} label={p.name} />
              </span>
            ) : (
              <button key="get" className={`btn primary small plugin-get ${loading ? "busy" : ""}`} disabled={loading} onClick={() => installPlugin(p.id)}>
                {loading && <i style={{ transform: `scaleX(${busy})` }} />}
                <span>{loading ? `${Math.round(busy * 100)}%` : "Get"}</span>
              </button>
            )}
          </div>
        </div>
        <div className="plugin-tag">
          <p>
            {p.tagline}
            {p.custom && <small className="plugin-from">{p.custom.kind === "folder" ? "From your folder" : `Custom${p.author ? `, by ${p.author}` : ", from GitHub"}`}</small>}
          </p>
          <Icon name="chevronDown" size={18} className="plugin-chevron" />
        </div>
      </div>
      {open && (
        <div className="plugin-more">
          <div className="plugin-about">
            {p.about.split("\n\n").map((t, i) => (
              <p key={i}>{t}</p>
            ))}
          </div>
          {installed && running && <PluginOptions id={p.id} />}
          <div className="plugin-foot">
            <span>
              Version {p.version} · {size(p.size)}
            </span>
            <span className="plugin-gap" />
            {p.custom && (
              <>
                <button className="btn plain small" onClick={() => (p.custom!.kind === "folder" ? openPath(p.custom!.at) : openUrl(link(p.custom!.at))).catch((e) => toast(errText(e), "error"))}>
                  {p.custom.kind === "folder" ? "Open folder" : "GitHub"}
                </button>
                <button className="btn outline small" disabled={working} onClick={() => (setWorking(true), void refresh(p).finally(() => setWorking(false)))}>
                  {working && <Icon name="spinner" size={14} />}
                  {p.custom.kind === "folder" ? "Reload" : "Update"}
                </button>
              </>
            )}
            {installed && (
              <button className="btn plain small plugin-remove" disabled={loading} onClick={() => removePlugin(p.id)}>
                <Icon name="trash" size={14} /> Uninstall
              </button>
            )}
          </div>
        </div>
      )}
    </article>
  );
}

/** What the store has, and anything installed that it doesn't have (or when it can't be reached). */
function useList(): PluginInfo[] {
  const store = usePlugins((s) => s.store);
  const installed = usePlugins((s) => s.installed);
  const list = store ?? [];
  return [...list, ...Object.values(installed).filter((p) => !list.some((x) => x.id === p.id))];
}

export function PluginsSettings() {
  const list = useList();
  const store = usePlugins((s) => s.store);
  const error = usePlugins((s) => s.storeError);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState<"github" | "new" | null>(null);
  const [trying, setTrying] = useState(false);
  const read = () => {
    setTrying(true);
    readStore()
      .catch(() => {})
      .finally(() => setTrying(false));
  };
  useEffect(read, []);
  return (
    <section className="settings-section plugins">
      <div className="plugins-head">
        <h2>Plugins</h2>
        <button
          className="btn outline small"
          onClick={(e) =>
            openMenu(e, [
              { label: "From GitHub", icon: "link", onClick: () => setAdding("github") },
              { label: "From a folder", icon: "folder", onClick: () => void addFromFolder().catch((x) => toast(`Couldn't add it: ${errText(x)}`, "error")) },
              { separator: true, label: "" },
              { label: "Make a new one", icon: "sparkle", onClick: () => setAdding("new") },
            ])
          }
        >
          <Icon name="plus" size={16} /> Add
        </button>
      </div>
      <p className="settings-note">Extra features you can add and switch off again. What you made or earned with one is kept, even when it's off or uninstalled.</p>
      <div className="plugin-grid">
        {list.map((p, i) => (
          <Card key={p.id} p={p} index={i} open={open === p.id} onOpen={() => setOpen(open === p.id ? null : p.id)} />
        ))}
      </div>
      {adding && <AddDialog what={adding} onClose={() => setAdding(null)} />}
      {!store && (trying || !error) && (
        <div className="plugin-wait">
          <Icon name="spinner" size={18} /> Loading the store
        </div>
      )}
      {!store && error && !trying && (
        <div className="plugin-wait">
          <Icon name="alert" size={18} />
          <span>The store couldn't be loaded: {error}</span>
          <button className="btn outline small" onClick={read}>
            Try again
          </button>
        </div>
      )}
    </section>
  );
}

/** A link to someone's plugin, or a name for a new one. */
function AddDialog({ what, onClose }: { what: "github" | "new"; onClose: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<string | null>(null);
  const go = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (what === "github") {
        if (await addFromGithub(text)) onClose();
      } else setMade(await startNew(text));
    } catch (e) {
      setError(errText(e));
    }
    setBusy(false);
  };
  if (made)
    return (
      <Modal title={`${text.trim()} is ready`} onClose={onClose} width={480} footer={<><button className="btn plain" onClick={onClose}>Close</button><button className="btn primary" onClick={() => (openPath(made).catch((e) => toast(errText(e), "error")), onClose())}>Open the folder</button></>}>
        <p className="form-hint">It's on already, with an example of everything: a page in the sidebar, a button next to the volume, an item in the right-click menu of songs, and a setting on its card.</p>
        <p className="form-hint">Change plugin.js, then press Reload on its card. README.md in the folder explains the rest.</p>
      </Modal>
    );
  return (
    <Modal
      title={what === "github" ? "Add a plugin from GitHub" : "Make a new plugin"}
      onClose={onClose}
      width={480}
      footer={
        <>
          <button className="btn plain" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!text.trim() || busy} onClick={go}>
            {busy && <Icon name="spinner" size={16} />}
            {what === "github" ? "Continue" : "Choose where"}
          </button>
        </>
      }
    >
      <input className="text-input wide" autoFocus value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && go()} placeholder={what === "github" ? "https://github.com/someone/their-plugin" : "What it's called"} />
      <p className="form-hint">{what === "github" ? "The link to its repository, or to a folder in one." : "You get a folder with a small working plugin to change."}</p>
      {error && (
        <div className="form-error">
          <Icon name="alert" size={16} />
          <span>Couldn't {what === "github" ? "add it" : "make it"}: {error}</span>
        </div>
      )}
    </Modal>
  );
}

/** Once, after the update that made them plugins. */
export function PluginsOffer() {
  const store = usePlugins((s) => s.store) ?? [];
  const [picked, setPicked] = useState<string[]>(() => {
    const names = Object.values(get().library.tracks).map((t) => t.source.title ?? "");
    const wore = (get().settings as { wear?: boolean }).wear !== false;
    return store.map((p) => p.id).filter((id) => (id === "japanese-dictionary" ? names.some((n) => /[぀-ヿ]/.test(n)) : id === "cover-wear" ? wore : true));
  });
  const close = () => set({ dialog: null });
  return (
    <Modal
      title="Some features are plugins now"
      onClose={close}
      width={560}
      footer={
        <>
          <button className="btn plain" onClick={close}>
            None for now
          </button>
          <button
            className="btn primary"
            disabled={!picked.length}
            onClick={() => {
              picked.forEach((id) => void installPlugin(id));
              close();
            }}
          >
            Get {picked.length === store.length ? "all of them" : picked.length || ""}
          </button>
        </>
      }
    >
      <p className="form-hint">Pick the ones you want to keep using. Nothing you made or earned is gone, and you can change this any time in Settings &gt; Plugins.</p>
      <div className="plugin-picks">
        {store.map((p, i) => {
          const on = picked.includes(p.id);
          return (
            <button key={p.id} className={on ? "on" : ""} aria-pressed={on} style={{ ["--i" as any]: i }} onClick={() => setPicked(on ? picked.filter((x) => x !== p.id) : [...picked, p.id])}>
              <img src={p.thumb} alt="" draggable={false} />
              <span>
                <strong>{p.name}</strong>
                <small>{size(p.size)}</small>
              </span>
              <b>
                <Icon name="check" size={14} />
              </b>
            </button>
          );
        })}
      </div>
    </Modal>
  );
}
