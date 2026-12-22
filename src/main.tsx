import React from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "./styles.css";
import "./features.css";
import { animateLeaving } from "./leave";

// The mini player is a second window on the same page. It loads only its own small part: the app
// itself (library, listening history, player) must run once, in the main window.
const isMini = (() => {
  try {
    return getCurrentWindow().label === "mini";
  } catch {
    return false;
  }
})();
if (isMini) document.documentElement.classList.add("mini-window");

const Root = React.lazy(() => (isMini ? import("./components/MiniApp") : import("./App")));

animateLeaving();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <React.Suspense fallback={null}>
      <Root />
    </React.Suspense>
  </React.StrictMode>,
);
