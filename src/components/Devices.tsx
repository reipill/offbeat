// Device sync UI: the Devices settings page, pairing dialogs, and song transfer progress.
import { useEffect, useMemo, useState } from "react";
import { devsync, refreshStatus, sendSongs, sendableSongs, sendableTracks, type SyncStatus } from "../devsync";
import { Icon } from "../icons";
import { plural, timeAgo } from "../meta";
import { cancelMetadataUpdate } from "../downloads";
import { ask, get, set, toast, useStore, type MenuItem } from "../store";
import type { Playlist } from "../types";
import { Modal, Toggle } from "./common";
import { buildPlan, iphone, iphonePlaylists, iphoneSettings, setIphone, type IphoneProgress, type IphoneResult } from "../iphone";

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
      <>
        <section className="settings-section">
          <h2>Devices</h2>
          <p className="settings-note">Device sync isn't available.</p>
        </section>
        <IphoneSection />
      </>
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

      <IphoneSection />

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
            <small>
              Device sync and song transfers between your computers{s.metered ? " · this connection is metered" : ""}. Spotify syncing and
              downloads aren't counted here.
            </small>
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

/** "Update metadata" progress (Settings, or right-click songs), in the transfer panel. */
function MetaJobCard() {
  const job = useStore((s) => s.metaJob);
  if (!job) return null;
  const pct = job.stage === "done" ? 100 : job.total ? Math.min(100, (job.done / job.total) * 100) : 0;
  const title =
    job.stage === "lookup"
      ? "Looking up genres and styles"
      : job.stage === "files"
        ? "Updating song metadata"
        : job.stage === "tempos"
          ? "Measuring tempos"
          : "Metadata updated";
  const detail =
    job.stage === "lookup"
      ? job.total ? `${job.done} of ${plural(job.total, "artist")}` : "Getting ready…"
      : job.stage === "done"
        ? job.failed ? `${job.failed} files couldn't be written` : "All done"
        : `${job.done} of ${plural(job.total, "song")}${job.failed ? ` · ${job.failed} failed` : ""}`;
  return (
    <div className={`transfer ${job.stage === "done" ? "done" : "sending"}`}>
      <div className="transfer-head">
        <strong>{title}</strong>
        {job.stage !== "done" && (
          <button className="link-btn" onClick={() => cancelMetadataUpdate()}>
            Cancel
          </button>
        )}
      </div>
      <div className="transfer-bar">
        <i style={{ width: `${pct}%` }} />
      </div>
      <small>{detail}</small>
    </div>
  );
}

export function TransferPanel() {
  const transfers = useStore((s) => s.transfers);
  const job = useStore((s) => s.metaJob);
  const list = Object.values(transfers);
  if (!list.length && !job) return null;
  return (
    <div className="transfer-panel">
      <MetaJobCard />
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

// ------------------------------------------------------------------ iPhone (foobar2000 mobile)

function fmtSize(b: number) {
  return fmtBytes(b);
}

/** iPhone section on the Devices page: foobar2000 mobile over its FTP server. */
function IphoneSection() {
  const saved = useStore((st) => st.settings.iphone);
  const library = useStore((st) => st.library);
  const cfg = { ...iphoneSettings(), ...(saved ?? {}) };
  const [address, setAddress] = useState(cfg.address);
  const [user, setUser] = useState(cfg.user);
  const [password, setPassword] = useState(cfg.password);
  const [help, setHelp] = useState(false);
  const [picking, setPicking] = useState(false);
  const [progress, setProgress] = useState<IphoneProgress | null>(null);
  const [result, setResult] = useState<IphoneResult | null>(null);
  const [busy, setBusy] = useState<"test" | "sync" | null>(null);

  useEffect(() => {
    const un = iphone.onProgress(setProgress);
    return () => {
      un.then((f) => f());
    };
  }, []);

  // What would go over now (songs that are downloaded, in the ticked playlists).
  const plan = useMemo(() => buildPlan(), [library, saved?.exclude]);
  const lists = iphonePlaylists();
  const total = library.playlists.length;

  const test = async () => {
    setBusy("test");
    try {
      await iphone.test();
      toast("Connected to foobar2000 on the iPhone");
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setBusy(null);
    }
  };

  const sync = async () => {
    setBusy("sync");
    setResult(null);
    setProgress({ stage: "connecting", done: 0, total: 0, bytes: 0, totalBytes: 0, current: "" });
    try {
      const r = await iphone.sync(buildPlan());
      setResult(r);
      setIphone({ lastSync: new Date().toISOString() });
      if (r.failed.length) toast(`${plural(r.failed.length, "file")} couldn't be sent. ${r.failed[0]}`, "error");
    } catch (e) {
      if (String(e) !== "cancelled") toast(String(e), "error");
    } finally {
      setBusy(null);
      setProgress(null);
    }
  };

  const pct = progress && progress.totalBytes ? Math.round((progress.bytes / progress.totalBytes) * 100) : 0;
  const stageText = (p: IphoneProgress) =>
    p.stage === "connecting"
      ? "Connecting to the iPhone…"
      : p.stage === "checking"
        ? "Checking what's already on the iPhone…"
        : p.stage === "sending"
          ? `Sending ${p.done + 1} of ${p.total}: ${p.current} (${fmtSize(p.bytes)} of ${fmtSize(p.totalBytes)})`
          : p.stage === "playlists"
            ? "Sending playlists…"
            : p.stage === "cleaning"
              ? "Removing what's no longer in your playlists…"
              : "Done";

  return (
    <section className="settings-section">
      <h2>iPhone</h2>
      <p className="settings-note">
        Send your playlists and downloaded songs to <strong>foobar2000</strong> on an iPhone or iPad, over your Wi-Fi. Only
        what's new or changed is sent. Playlists keep their song order and Offbeat's folders; the order of playlists on
        foobar2000's home screen is up to foobar2000.
      </p>
      <div className="settings-actions">
        <button className="btn outline small" onClick={() => setHelp(true)}>
          How to connect an iPhone to Offbeat
        </button>
      </div>
      <Row label="iPhone address" hint="Shown on foobar2000's FTP server page while it's running.">
        <input
          className="text-input"
          placeholder="192.168.1.20:2121"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          onBlur={() => address.trim() !== cfg.address && setIphone({ address: address.trim() })}
        />
      </Row>
      <Row label="User name and password" hint="Only if you set them in foobar2000. Leave empty otherwise.">
        <div className="iphone-login">
          <input className="text-input narrow" placeholder="anonymous" value={user} onChange={(e) => setUser(e.target.value)} onBlur={() => user !== cfg.user && setIphone({ user })} />
          <input
            className="text-input narrow"
            type="password"
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onBlur={() => password !== cfg.password && setIphone({ password })}
          />
        </div>
      </Row>
      <Row label="Playlists to send" hint={`${plural(plan.songs, "downloaded song")} in ${lists.length === total ? "all playlists" : plural(lists.length, "playlist")}.`}>
        <button className="btn outline small" onClick={() => setPicking(true)}>
          {lists.length === total ? `All ${total}` : `${lists.length} of ${total}`} · Choose
        </button>
      </Row>
      {progress && (
        <div className="transfer iphone-progress">
          <small>{stageText(progress)}</small>
          <div className="transfer-bar">
            <i style={{ width: `${progress.stage === "sending" ? pct : progress.stage === "connecting" || progress.stage === "checking" ? 0 : 100}%` }} />
          </div>
        </div>
      )}
      <div className="settings-actions">
        <button className="btn primary small" disabled={!cfg.address || !!busy} onClick={sync}>
          {busy === "sync" ? <Icon name="spinner" size={14} /> : <Icon name="sync" size={14} />} Send to iPhone
        </button>
        {busy === "sync" ? (
          <button className="btn outline small" onClick={() => iphone.cancel()}>
            Stop
          </button>
        ) : (
          <button className="btn outline small" disabled={!cfg.address || !!busy} onClick={test}>
            {busy === "test" && <Icon name="spinner" size={14} />} Test connection
          </button>
        )}
      </div>
      {result && (
        <p className="settings-note inline">
          Sent {plural(result.sent, "song")} ({fmtSize(result.bytes)}), {result.skipped} already there, {plural(result.playlists, "playlist")}
          {result.removed ? `, removed ${plural(result.removed, "old file")}` : ""}.
        </p>
      )}
      {!result && cfg.lastSync && !busy && <p className="settings-note inline">Last sent {timeAgo(cfg.lastSync)}.</p>}
      {help && <IphoneHelp onClose={() => setHelp(false)} />}
      {picking && <IphonePicker onClose={() => setPicking(false)} />}
    </section>
  );
}

function IphoneHelp({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="How to connect an iPhone to Offbeat" onClose={onClose} width={580} footer={<button className="btn primary" onClick={onClose}>Got it</button>}>
      <div className="iphone-help">
        <p>
          Offbeat sends your music to <strong>foobar2000</strong>, a free music player for iPhone and iPad. Your iPhone and this
          computer need to be on the same Wi-Fi.
        </p>
        <ol>
          <li>
            Install <strong>foobar2000</strong> from the App Store (by Resolute) and open it.
          </li>
          <li>
            In foobar2000, open <strong>Settings → FTP Server</strong> (on some versions it's under <strong>Tools</strong>).
          </li>
          <li>
            Turn on <strong>Allow write access</strong>, then turn on the server.
          </li>
          <li>
            foobar2000 shows an address like <code>ftp://192.168.1.20:2121</code>. Type it in <strong>iPhone address</strong> here
            (the <code>ftp://</code> part is optional).
          </li>
          <li>
            Press <strong>Send to iPhone</strong>. Keep foobar2000 open on that page, with the screen on, until it's done: the server
            stops when you leave the page or the phone locks.
          </li>
        </ol>
        <p className="settings-note">
          Your songs go into an <strong>Offbeat</strong> folder inside foobar2000's music folder: songs in <em>Songs</em>, and one
          playlist file per playlist in <em>Playlists</em>, arranged in your Offbeat folders. Open them from foobar2000's
          <strong> Browse</strong> tab. Each song is sent once, however many playlists it's in. Next time, only new songs and
          songs whose file changed are sent. The Offbeat folder on the phone is kept matching what you send: songs no
          longer in any sent playlist are removed (nothing outside that folder is touched).
        </p>
        <p className="settings-note">
          If a playlist doesn't show up as a playlist in foobar2000, you can still open its file from the Playlists folder,
          and your songs are always in the library.
        </p>
      </div>
    </Modal>
  );
}

function IphonePicker({ onClose }: { onClose: () => void }) {
  const playlists = useStore((st) => st.library.playlists);
  const exclude = new Set(useStore((st) => st.settings.iphone?.exclude) ?? []);
  const toggle = (id: string, on: boolean) => {
    const next = new Set(exclude);
    if (on) next.delete(id);
    else next.add(id);
    setIphone({ exclude: [...next] });
  };
  const all = (on: boolean) => setIphone({ exclude: on ? [] : playlists.map((p) => p.id) });
  return (
    <Modal
      title="Playlists to send to the iPhone"
      onClose={onClose}
      width={520}
      footer={
        <>
          <button className="btn plain" onClick={() => all(false)}>
            None
          </button>
          <button className="btn plain" onClick={() => all(true)}>
            All
          </button>
          <button className="btn primary" onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      <div className="iphone-pick">
        {playlists.map((p: Playlist) => (
          <label key={p.id} className="iphone-pick-row">
            <span>
              {p.name}
              <small>{plural(p.entries.length, "song")}</small>
            </span>
            <Toggle checked={!exclude.has(p.id)} onChange={(v) => toggle(p.id, v)} label={`Send ${p.name}`} />
          </label>
        ))}
      </div>
    </Modal>
  );
}
