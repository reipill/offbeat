// Self-updating from GitHub Releases (Tauri updater). Checks shortly after launch and every few
// hours; when a newer signed release is out, a banner offers to install it and restart.
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { errText } from "./api";
import { set, toast } from "./store";

let pending: Update | null = null;
let checking = false;

export async function checkForUpdates(manual = false): Promise<"available" | "none" | "error"> {
  if (checking) return "none";
  checking = true;
  try {
    const u = await check();
    if (u) {
      pending = u;
      set({ update: { version: u.version, notes: u.body ?? "", progress: null, dismissed: false } });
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

/** Downloads and installs the update, then restarts Offbeat. */
export async function installUpdate() {
  if (!pending) return;
  let total = 0;
  let got = 0;
  try {
    set((s) => (s.update ? { update: { ...s.update, progress: 0 } } : {}));
    await pending.downloadAndInstall((ev) => {
      if (ev.event === "Started") total = ev.data.contentLength ?? 0;
      else if (ev.event === "Progress") {
        got += ev.data.chunkLength;
        const p = total ? got / total : 0;
        set((s) => (s.update ? { update: { ...s.update, progress: p } } : {}));
      } else if (ev.event === "Finished") set((s) => (s.update ? { update: { ...s.update, progress: 1 } } : {}));
    });
    await relaunch();
  } catch (e) {
    set((s) => (s.update ? { update: { ...s.update, progress: null } } : {}));
    toast(`Update failed: ${errText(e)}`, "error");
  }
}

export function initUpdater() {
  // Development builds don't update themselves (use "Check for updates" in Settings to try it).
  if (import.meta.env.DEV) return;
  window.setTimeout(() => checkForUpdates(false), 10_000);
  window.setInterval(() => checkForUpdates(false), 6 * 3600_000);
}
