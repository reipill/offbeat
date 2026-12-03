// Launch setup: downloads FFmpeg into the app's own folder if it isn't on the computer, so nobody
// has to install anything by hand. (yt-dlp and Deno are a one-click download in Settings.)
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import { api, errText } from "../api";
import { Icon } from "../icons";
import { set, useStore } from "../store";

export const TOOL_LABELS: Record<string, { name: string; what: string }> = {
  "yt-dlp": { name: "yt-dlp", what: "finds and downloads songs" },
  ffmpeg: { name: "FFmpeg", what: "converts audio" },
  deno: { name: "Deno", what: "lets yt-dlp read YouTube" },
};

type Row = { state: "waiting" | "downloading" | "unpacking" | "done" | "error"; received: number; total: number | null; error?: string };

function mb(n: number) {
  return `${(n / 1048576).toFixed(1)} MB`;
}

export function ToolSetup() {
  const missing = useStore((s) => s.toolsMissing) ?? [];
  const [rows, setRows] = useState<Record<string, Row>>(() => Object.fromEntries(missing.map((t) => [t, { state: "waiting", received: 0, total: null }])));
  const [running, setRunning] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    const un = listen<{ tool: string; received: number; total: number | null; stage: string; error?: string }>("tools-progress", (e) => {
      const p = e.payload;
      setRows((r) => ({ ...r, [p.tool]: { state: p.stage as Row["state"], received: p.received || r[p.tool]?.received || 0, total: p.total ?? r[p.tool]?.total ?? null, error: p.error } }));
    });
    return () => {
      un.then((f) => f());
    };
  }, []);

  const runAll = async () => {
    setRunning(true);
    let failed = false;
    for (const tool of missing) {
      if (rows[tool]?.state === "done") continue;
      setRows((r) => ({ ...r, [tool]: { state: "downloading", received: 0, total: null } }));
      try {
        await api.installTool(tool);
        setRows((r) => ({ ...r, [tool]: { ...r[tool], state: "done" } }));
      } catch (e) {
        failed = true;
        setRows((r) => ({ ...r, [tool]: { ...r[tool], state: "error", error: errText(e) } }));
      }
    }
    setRunning(false);
    if (!failed) window.setTimeout(() => set({ toolsMissing: [] }), 700);
  };

  useEffect(() => {
    if (started.current || !missing.length) return;
    started.current = true;
    runAll();
  }, []);

  const anyError = Object.values(rows).some((r) => r.state === "error");
  return (
    <div className="setup">
      <div className="setup-card">
        <img src="/icon.png" alt="" width={72} height={72} className="setup-icon" />
        <h1>Getting Offbeat ready</h1>
        <p>Downloading FFmpeg, a free tool Offbeat uses to convert audio. This happens once and takes a few seconds.</p>
        <div className="setup-rows">
          {missing.map((t) => {
            const r = rows[t] ?? { state: "waiting", received: 0, total: null };
            const pct = r.state === "done" || r.state === "unpacking" ? 100 : r.total ? Math.min(100, (r.received / r.total) * 100) : 0;
            return (
              <div key={t} className={`setup-row ${r.state}`}>
                <div className="setup-row-icon">
                  {r.state === "done" ? <Icon name="checkCircle" size={20} /> : r.state === "error" ? <Icon name="alert" size={20} /> : r.state === "waiting" ? <Icon name="clock" size={20} /> : <Icon name="spinner" size={20} />}
                </div>
                <div className="setup-row-body">
                  <div className="setup-row-head">
                    <strong>{TOOL_LABELS[t]?.name ?? t}</strong>
                    <small>
                      {r.state === "downloading" && r.total ? `${mb(r.received)} of ${mb(r.total)}` : r.state === "unpacking" ? "Unpacking…" : r.state === "done" ? "Ready" : r.state === "error" ? "Failed" : TOOL_LABELS[t]?.what}
                    </small>
                  </div>
                  <div className="setup-bar">
                    <i style={{ width: `${pct}%` }} />
                  </div>
                  {r.error && <small className="setup-error">{r.error}</small>}
                </div>
              </div>
            );
          })}
        </div>
        {anyError && !running && (
          <div className="form-actions center">
            <button className="btn plain" onClick={() => set({ toolsMissing: [] })}>
              Continue without
            </button>
            <button className="btn primary" onClick={runAll}>
              Try again
            </button>
          </div>
        )}
        {anyError && !running && <small className="setup-note">You can also install them later from Settings → Tools.</small>}
      </div>
    </div>
  );
}
