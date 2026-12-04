// Self-updating from GitHub Releases (Tauri updater). Checks shortly after launch and every few
// hours. With auto-updates on (the default), a new version downloads quietly in the background
// and installs at a quiet moment: right away if nothing is playing, otherwise once the music has
// been paused or stopped for a little while. With auto-updates off, a banner asks first.
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { errText } from "./api";
import { get, set, toast, useStore } from "./store";

let pending: Update | null = null;
let checking = false;
let downloaded = false;
let downloading: Promise<boolean> | null = null;

function setUpdate(patch: Partial<NonNullable<ReturnType<typeof get>["update"]>>) {
  set((s) => (s.update ? { update: { ...s.update, ...patch } } : {}));
}

export async function checkForUpdates(manual = false): Promise<"available" | "none" | "error"> {
  if (checking) return "none";
  if (pending) {
    if (!manual && get().settings.autoUpdate && !downloaded && !downloading) autoUpdate();
    return "available";
  }
  checking = true;
  try {
    const u = await check();
    if (u) {
      pending = u;
      set({ update: { version: u.version, notes: u.body ?? "", progress: null, dismissed: false, auto: false, ready: false } });
      if (get().settings.autoUpdate && !manual) autoUpdate();
      return "available";
    }
    if (manual) toast("You're on the latest version.");
    return "none";
  } catch (e) {
    if (manual) toast(`Couldn't check for updates: ${errText(e)}`, "error");
    return "error";
  } finally {
    checking = false;
  }
}

/** Downloads the update (once). Progress shows only when someone asked for the update. */
function download(showProgress: boolean): Promise<boolean> {
  if (downloaded) return Promise.resolve(true);
  if (downloading) return downloading;
  const u = pending;
  if (!u) return Promise.resolve(false);
  let total = 0;
  let got = 0;
  downloading = u
    .download((ev) => {
      if (!showProgress && !get().update?.progress) return;
      if (ev.event === "Started") total = ev.data.contentLength ?? 0;
      else if (ev.event === "Progress") {
        got += ev.data.chunkLength;
        setUpdate({ progress: total ? got / total : 0 });
      } else if (ev.event === "Finished") setUpdate({ progress: 1 });
    })
    .then(() => {
      downloaded = true;
      return true;
    })
    .catch((e) => {
      if (showProgress) toast(`Update failed: ${errText(e)}`, "error");
      setUpdate({ progress: null });
      return false;
    })
    .finally(() => {
      downloading = null;
    });
  return downloading;
}

async function installNow() {
  if (!pending || !downloaded) return;
  try {
    setUpdate({ progress: 1 });
    await pending.install();
    await relaunch();
  } catch (e) {
    setUpdate({ progress: null });
    toast(`Update failed: ${errText(e)}`, "error");
  }
}

/** "Update" button: download (with progress), install and restart now. */
export async function installUpdate() {
  if (!pending) return;
  setUpdate({ progress: get().update?.progress ?? 0, dismissed: false });
  if (await download(true)) await installNow();
}

/** Auto-update: download quietly, then install when the music isn't playing. */
async function autoUpdate() {
  setUpdate({ auto: true, dismissed: true });
  if (!(await download(false))) {
    setUpdate({ dismissed: false, auto: false }); // fall back to asking
    return;
  }
  setUpdate({ ready: true, dismissed: false });
  waitForQuietMoment();
}

let quietWatch: (() => void) | null = null;
function waitForQuietMoment() {
  quietWatch?.();
  let timer: number | undefined;
  const consider = () => {
    window.clearTimeout(timer);
    const p = get().player;
    if (!get().settings.autoUpdate) return;
    // Nothing loaded: install now. Paused: give it a minute in case the music comes back.
    if (p.index < 0) timer = window.setTimeout(installNow, 3000);
    else if (!p.playing) timer = window.setTimeout(installNow, 60_000);
  };
  consider();
  quietWatch = useStore.subscribe((s, prev) => {
    if (s.player.playing !== prev.player.playing || s.player.index !== prev.player.index) consider();
  });
}

export function initUpdater() {
  // Development builds don't update themselves (use "Check for updates" in Settings to try it).
  if (import.meta.env.DEV) return;
  window.setTimeout(() => checkForUpdates(false), 10_000);
  window.setInterval(() => checkForUpdates(false), 6 * 3600_000);
}
