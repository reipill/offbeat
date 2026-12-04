// Device sync UI: the Devices settings page, pairing dialogs, and song transfer progress.
import { useEffect, useState } from "react";
import { devsync, refreshStatus, sendSongs, sendableSongs, sendableTracks, type SyncStatus } from "../devsync";
import { Icon } from "../icons";
import { timeAgo } from "../meta";
import { ask, get, set, toast, useStore, type MenuItem } from "../store";
import type { Playlist } from "../types";
import { Modal, Toggle } from "./common";

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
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

const fmtBytes = (b: number) =>
  b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : b >= 1e3 ? `${Math.round(b / 1e3)} KB` : `${b} B`;

function modeText(s: SyncStatus): string {
  if (s.config.paused) return "Paused on this device";
  if (s.mode === "off") return "Off";
  if (s.mode === "lan") {
    if (s.config.lanOnly) return "Local network only";
    if (s.capReached) return "Local network only (monthly limit reached)";
    if (s.metered && s.config.pauseOnMetered) return "Local network only (metered connection)";
    return "Local network only";
  }
  return "On (local network and internet)";
}

export function DevicesSettings() {
  const s = useStore((st) => st.sync);
  const [name, setName] = useState(s?.config.deviceName ?? "");
  const [cap, setCap] = useState(s?.config.monthlyCapMb?.toString() ?? "");
  useEffect(() => {
    refreshStatus();
  }, []);
  useEffect(() => {
    if (s) {
      setName(s.config.deviceName);
      setCap(s.config.monthlyCapMb?.toString() ?? "");
    }
  }, [s?.config.deviceName, s?.config.monthlyCapMb]);
  if (!s) {
    return (
      <section className="settings-section">
        <h2>Devices</h2>
        <p className="settings-note">Device sync isn't available.</p>
      </section>
    );
  }
  const setCfg = (patch: Parameters<typeof devsync.setConfig>[0]) => devsync.setConfig(patch).catch((e) => toast(String(e), "error"));

  const remove = async (id: string, devName: string) => {
    const choice = await ask({
      title: `Remove ${devName}?`,
      body: `${devName} stops syncing with your other devices. Its playlists and songs stay on it. Its listening can stay in your recaps or be taken out.`,
      buttons: [
        { label: "Cancel", value: "cancel", variant: "plain" },
        { label: "Remove, keep its listening", value: "keep", variant: "danger" },
        { label: "Remove and its listening", value: "hide", variant: "danger" },
      ],
    });
    if (choice === "cancel") return;
    devsync.removeDevice(id, choice === "hide").catch((e) => toast(String(e), "error"));
  };

  const leave = async () => {
    const choice = await ask({
      title: "Stop syncing this device?",
      body: "This device leaves your group and forgets what it synced. Your playlists, songs and listening stay on it. You can pair it again later.",
      buttons: [
        { label: "Cancel", value: "cancel", variant: "plain" },
        { label: "Leave group", value: "leave", variant: "danger" },
      ],
    });
    if (choice === "leave") devsync.leave().catch((e) => toast(String(e), "error"));
  };

  return (
    <>
      <section className="settings-section">
        <h2>Devices</h2>
        <p className="settings-note">
          Sync your playlists, folders, banners and listening (for Recap) between your own computers. Songs aren't
          synced: they show as not downloaded until you download them, or send them from another device on the same network.
        </p>
        <Row label="This device's name" hint="Shown on your other devices.">
            <input className="text-input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() !== s.config.deviceName && setCfg({ deviceName: name })} />
        </Row>
        {s.inGroup ? (
          <>
            <div className="device-list">
              {s.members.map((m) => (
                <div key={m.id} className="device-row">
                  <Icon name="panel" size={20} />
                  <div className="device-text">
                    <strong>
                      {m.name}
                      {m.me && <span className="pill">This device</span>}
                      {!m.me && m.nearby && <span className="pill">On this network</span>}
                    </strong>
                    {!m.me && <small>{m.lastSync ? `Last synced ${timeAgo(new Date(m.lastSync).toISOString())}` : "Not synced yet"}</small>}
                  </div>
                  {!m.me && (
                    <button className="btn outline small" onClick={() => remove(m.id, m.name)}>
                      Remove
                    </button>
                  )}
                </div>
              ))}
            </div>
            <div className="settings-actions">
              <button className="btn primary small" onClick={() => set({ dialog: { kind: "pairDevice" } })}>
                <Icon name="plus" size={14} /> Add a device
              </button>
              <button className="btn outline small" onClick={() => devsync.syncNow()} disabled={s.mode === "off"}>
                {s.syncing ? <Icon name="spinner" size={14} /> : <Icon name="sync" size={14} />} Sync now
              </button>
              <button className="btn outline small" onClick={leave}>
                Leave group
              </button>
            </div>
            <p className="settings-note inline">Status: {modeText(s)}{s.lastError ? ` · ${s.lastError}` : ""}</p>
          </>
        ) : (
          <div className="settings-actions">
            <button className="btn primary" onClick={() => set({ dialog: { kind: "pairDevice" } })}>
              <Icon name="plus" size={16} /> Pair with another device
            </button>
          </div>
        )}
      </section>

      <section className="settings-section">
        <h2>Sync and data use</h2>
        <p className="settings-note">
          Offbeat only connects when something changed (at most every 30 seconds), when it starts, or when another device
          connects. Nothing is checked on a timer, and only what the other device is missing is sent. While Offbeat is open and
          in a group, a small connection upkeep runs so your devices can reach each other. When Offbeat is closed, it uses no data.
        </p>
        <Row label="Sync on this device" hint="Turn off to stop syncing here without leaving the group.">
          <Toggle checked={!s.config.paused} onChange={(v) => setCfg({ paused: !v })} label="Sync on this device" />
        </Row>
        <Row label="Local network only" hint="Never use the internet. Devices sync only when they're on the same network.">
          <Toggle checked={s.config.lanOnly} onChange={(v) => setCfg({ lanOnly: v })} label="Local network only" />
        </Row>
        <Row label="Pause on metered connections" hint="Phone hotspots and capped plans: only the local network is used.">
          <Toggle checked={s.config.pauseOnMetered} onChange={(v) => setCfg({ pauseOnMetered: v })} label="Pause on metered connections" />
        </Row>
        <div className="settings-row">
          <div className="settings-label">
            <span>Monthly internet limit</span>
            <small>After this much, only the local network is used until next month. Leave empty for no limit.</small>
          </div>
          <div className="settings-control">
            <input
              className="text-input narrow"
              inputMode="numeric"
              placeholder="No limit"
              value={cap}
              onChange={(e) => setCap(e.target.value.replace(/[^0-9]/g, ""))}
              onBlur={() => setCfg({ monthlyCapMb: cap ? Math.max(1, parseInt(cap, 10)) : null })}
            />
            <span className="dim"> MB</span>
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-label">
            <span>Used this month</span>
            <small>Counted by Offbeat for syncs and song transfers{s.metered ? " · this connection is metered" : ""}.</small>
          </div>
          <div className="settings-control usage-numbers">
            <span>Internet: {fmtBytes(s.usage.internetBytes)}</span>
            <span className="dim">Local network: {fmtBytes(s.usage.localBytes)}</span>
          </div>
        </div>
      </section>
    </>
  );
}

// ------------------------------------------------------------------ pairing

export function PairDeviceDialog() {
  const s = useStore((st) => st.sync);
  const [tab, setTab] = useState<"add" | "join">(s?.inGroup ? "add" : "join");
  const [myId, setMyId] = useState<string | null>(null);
  const [nearby, setNearby] = useState<{ id: string; name: string }[] | null>(null);
  const [target, setTarget] = useState("");
  const [code, setCode] = useState<{ code: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const close = () => set({ dialog: null });

  // "Add a device": this device listens for requests while the tab is open.
  useEffect(() => {
    if (tab !== "add") return;
    let alive = true;
    devsync.openPairing().then((id) => alive && setMyId(id)).catch((e) => setError(String(e)));
    return () => {
      alive = false;
      devsync.closePairing().catch(() => {});
    };
  }, [tab]);

  // "Join": look for devices with their "Add a device" screen open on this network.
  useEffect(() => {
    if (tab !== "join") return;
    devsync.scanning(true).catch(() => {});
    let alive = true;
    const scan = async () => {
      const list = await devsync.nearby().catch(() => []);
      if (alive) setNearby(list);
    };
    const first = window.setTimeout(scan, 1500);
    const t = window.setInterval(scan, 5000);
    return () => {
      alive = false;
      window.clearTimeout(first);
      window.clearInterval(t);
      devsync.scanning(false).catch(() => {});
    };
  }, [tab]);

  useEffect(() => {
    const onResult = (e: Event) => {
      const r = (e as CustomEvent).detail as { ok: boolean; name?: string; error?: string };
      if (r.ok) close();
      else {
        setCode(null);
        setError(r.error ?? "Pairing didn't work.");
      }
    };
    window.addEventListener("offbeat-pair-result", onResult);
    return () => window.removeEventListener("offbeat-pair-result", onResult);
  }, []);

  const request = async (id: string, name: string) => {
    setError(null);
    try {
      const c = await devsync.requestPair(id);
      setCode({ code: c, name });
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <Modal title="Pair a device" onClose={close} width={560}>
      <div className="seg-tabs">
        <button className={tab === "add" ? "on" : ""} onClick={() => (setTab("add"), setError(null), setCode(null))}>
          Add a device to this one
        </button>
        <button className={tab === "join" ? "on" : ""} onClick={() => (setTab("join"), setError(null))}>
          Join another device
        </button>
      </div>
      {tab === "add" ? (
        <div className="pair-body">
          <p>
            On your other device, open <strong>Settings → Devices → Pair with another device</strong> and choose <strong>Join</strong>.
            It shows a code; type it here when asked.
          </p>
          <div className="pair-wait">
            <Icon name="spinner" size={18} /> Waiting for a device (this screen accepts requests for 5 minutes)
          </div>
          <details className="pair-internet">
            <summary>Not on the same network?</summary>
            <p className="settings-note">Copy this device code to the other device and paste it under "Join another device".</p>
            <div className="code-copy">
              <code>{myId ?? "…"}</code>
              <button className="btn outline small" disabled={!myId} onClick={() => myId && navigator.clipboard.writeText(myId).then(() => toast("Copied"))}>
                <Icon name="copy" size={14} /> Copy
              </button>
            </div>
          </details>
        </div>
      ) : code ? (
        <div className="pair-body center">
          <p>Type this code on <strong>{code.name}</strong>:</p>
          <div className="pair-code">{code.code.slice(0, 3)} {code.code.slice(3)}</div>
          <p className="settings-note">The code never leaves this screen; the devices check it without sending it.</p>
        </div>
      ) : (
        <div className="pair-body">
          <p>Devices on this network with their "Add a device" screen open:</p>
          <div className="device-list">
            {nearby === null && (
              <div className="pair-wait">
                <Icon name="spinner" size={18} /> Looking…
              </div>
            )}
            {nearby?.length === 0 && <p className="settings-note">None yet. Open "Add a device to this one" on the other device.</p>}
            {nearby?.map((d) => (
              <button key={d.id} className="device-row clickable" onClick={() => request(d.id, d.name)}>
                <Icon name="panel" size={20} />
                <div className="device-text">
                  <strong>{d.name}</strong>
                  <small>Click to pair</small>
                </div>
                <Icon name="chevronRight" size={16} />
              </button>
            ))}
          </div>
          <details className="pair-internet">
            <summary>Pair over the internet</summary>
            <p className="settings-note">Paste the device code shown on the other device's "Add a device" screen.</p>
            <div className="code-copy">
              <input className="text-input" placeholder="Device code" value={target} onChange={(e) => setTarget(e.target.value.trim())} />
              <button className="btn primary small" disabled={target.length !== 64} onClick={() => request(target, "the other device")}>
                Pair
              </button>
            </div>
          </details>
        </div>
      )}
      {error && (
        <div className="form-error">
          <Icon name="alert" size={16} />
          <span>{error}</span>
        </div>
      )}
    </Modal>
  );
}

/** Shown on the device that's already set up when another asks to join. */
export function PairRequestDialog() {
  const req = useStore((s) => s.pairRequest);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setCode("");
    setBusy(false);
  }, [req?.request]);
  if (!req) return null;
  const answer = async (c: string | null) => {
    setBusy(true);
    try {
      await devsync.answerPair(req.request, c);
      if (c === null) set({ pairRequest: null });
    } catch (e) {
      toast(String(e), "error");
      setBusy(false);
    }
  };
  const digits = code.replace(/\D/g, "");
  return (
    <Modal
      title={`${req.name} wants to sync`}
      onClose={() => answer(null)}
      width={440}
      footer={
        <>
          <button className="btn plain" onClick={() => answer(null)}>
            Decline
          </button>
          <button className="btn primary" disabled={digits.length !== 6 || busy} onClick={() => answer(digits)}>
            {busy ? <Icon name="spinner" size={16} /> : null} Pair
          </button>
        </>
      }
    >
      <p>Enter the 6-digit code shown on {req.name}. Only pair devices that are yours.</p>
      <input
        className="text-input pair-code-input"
        autoFocus
        inputMode="numeric"
        maxLength={7}
        placeholder="000 000"
        value={code}
        onChange={(e) => setCode(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && digits.length === 6 && answer(digits)}
      />
    </Modal>
  );
}

// ------------------------------------------------------------------ sending songs

/** "Send songs to device" for a playlist's menu (only devices seen on this network). */
export function sendMenuItem(p: Playlist): MenuItem | null {
  const s = get().sync;
  if (!s?.inGroup) return null;
  const others = s.members.filter((m) => !m.me);
  const count = sendableSongs(p).length;
  const near = others.filter((m) => m.nearby);
  return {
    label: "Send songs to device",
    icon: "download",
    disabled: !count,
    hint: !count ? "No downloaded songs" : undefined,
    submenu: near.length
      ? near.map((m) => ({ label: m.name, onClick: () => sendSongs(m.id, p) }))
      : [{ label: "No devices on this network", disabled: true }],
  };
}

/** "Send to device" for selected songs (downloaded ones go; only devices on this network). */
export function sendTracksMenuItem(ids: string[]): MenuItem | null {
  const s = get().sync;
  if (!s?.inGroup) return null;
  const count = sendableTracks(ids).length;
  const near = s.members.filter((m) => !m.me && m.nearby);
  return {
    label: ids.length > 1 && count ? `Send ${count} song${count === 1 ? "" : "s"} to device` : "Send to device",
    icon: "download",
    disabled: !count,
    hint: !count ? (ids.length > 1 ? "None of these are downloaded" : "Not downloaded") : undefined,
    submenu: near.length
      ? near.map((m) => ({ label: m.name, onClick: () => sendSongs(m.id, ids) }))
      : [{ label: "No devices on this network", disabled: true }],
  };
}

export function TransferPanel() {
  const transfers = useStore((s) => s.transfers);
  const list = Object.values(transfers);
  if (!list.length) return null;
  return (
    <div className="transfer-panel">
      {list.map((t) => {
        const pct = t.totalBytes ? Math.min(100, (t.doneBytes / t.totalBytes) * 100) : 0;
        const title =
          t.state === "waiting"
            ? `Waiting for ${t.device} to accept…`
            : t.state === "done"
              ? t.direction === "out" ? `Sent to ${t.device}` : `Received from ${t.device}`
              : t.state === "failed"
                ? "Transfer stopped"
                : t.direction === "out" ? `Sending to ${t.device}` : `Receiving from ${t.device}`;
        return (
          <div key={`${t.direction}${t.transfer}`} className={`transfer ${t.state}`}>
            <div className="transfer-head">
              <strong>{title}</strong>
              {(t.state === "sending" || t.state === "waiting") && t.direction === "out" && (
                <button className="link-btn" onClick={() => devsync.cancelTransfer(t.transfer)}>
                  Cancel
                </button>
              )}
            </div>
            <div className="transfer-bar">
              <i style={{ width: `${pct}%` }} />
            </div>
            <small>
              {t.doneSongs} of {t.totalSongs} songs · {fmtBytes(t.doneBytes)} of {fmtBytes(t.totalBytes)}
              {t.current ? ` · ${t.current}` : ""}
            </small>
          </div>
        );
      })}
    </div>
  );
}
