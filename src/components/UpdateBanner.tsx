import { Icon } from "../icons";
import { installUpdate } from "../updater";
import { set, useStore } from "../store";

/** "Offbeat X is available" banner, bottom-left above the player bar. */
export function UpdateBanner() {
  const u = useStore((s) => s.update);
  if (!u || u.dismissed) return null;
  const busy = u.progress != null && !u.ready;
  return (
    <div className="update-banner">
      <div className="update-icon">
        <Icon name={busy ? "spinner" : "download"} size={20} />
      </div>
      <div className="update-text">
        <strong>{u.ready ? `Offbeat ${u.version} is ready` : `Offbeat ${u.version} is available`}</strong>
        <small>
          {busy && !u.ready
            ? u.progress! >= 1
              ? "Installing… Offbeat will restart."
              : `Downloading… ${Math.round(u.progress! * 100)}%`
            : u.ready
              ? "It installs by itself once the music is paused. Your library and settings stay as they are."
              : "Install it now? Your library and settings stay as they are."}
        </small>
        {busy && (
          <div className="update-bar">
            <i style={{ width: `${Math.round((u.progress ?? 0) * 100)}%` }} />
          </div>
        )}
      </div>
      {!busy && (
        <div className="update-actions">
          <button className="btn plain small" onClick={() => set((s) => (s.update ? { update: { ...s.update, dismissed: true } } : {}))}>
            Later
          </button>
          <button className="btn primary small" onClick={installUpdate}>
            {u.ready ? "Restart now" : "Update"}
          </button>
        </div>
      )}
    </div>
  );
}
