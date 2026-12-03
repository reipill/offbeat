// Custom window title bar in the app's colors (the system one shows a tiny, blurry icon).
// On Windows/Linux it has its own minimize/maximize/close buttons; on macOS the system's
// traffic-light buttons sit on the left inside it.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import { useStore } from "../store";

export function Titlebar() {
  const os = useStore((s) => s.paths?.os);
  const [maximized, setMaximized] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const mac = os === "macos";

  useEffect(() => {
    const w = getCurrentWindow();
    let unlisten: (() => void) | undefined;
    const check = () => {
      w.isMaximized().then(setMaximized).catch(() => {});
      // In full screen macOS hides its window buttons, so the space kept for them goes too.
      w.isFullscreen().then(setFullscreen).catch(() => {});
    };
    check();
    w.onResized(check)
      .then((u) => (unlisten = u))
      .catch(() => {});
    return () => unlisten?.();
  }, []);

  const w = () => getCurrentWindow();
  return (
    <div className={`titlebar ${mac ? "mac" : ""} ${fullscreen ? "fullscreen" : ""}`} data-tauri-drag-region>
      <div className="titlebar-brand" data-tauri-drag-region>
        <img src="/icon.png" alt="" width={18} height={18} draggable={false} data-tauri-drag-region />
        <span data-tauri-drag-region>Offbeat</span>
      </div>
      {!mac && (
        <div className="titlebar-buttons">
          <button className="tb-btn" title="Minimize" onClick={() => w().minimize()}>
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
              <path d="M0 5.5h10" stroke="currentColor" strokeWidth="1.1" />
            </svg>
          </button>
          <button className="tb-btn" title={maximized ? "Restore" : "Maximize"} onClick={() => w().toggleMaximize()}>
            {maximized ? (
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                <path d="M2.5 2.5V.5h7v7h-2M.5 2.5h7v7h-7z" fill="none" stroke="currentColor" strokeWidth="1.1" />
              </svg>
            ) : (
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                <rect x=".5" y=".5" width="9" height="9" fill="none" stroke="currentColor" strokeWidth="1.1" />
              </svg>
            )}
          </button>
          <button className="tb-btn close" title="Close" onClick={() => w().close()}>
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
              <path d="M.5.5l9 9M9.5.5l-9 9" stroke="currentColor" strokeWidth="1.1" />
            </svg>
          </button>
        </div>
      )}
    </div>
  );
}
