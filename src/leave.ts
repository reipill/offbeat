// Closing animations for menus, dialogs, tooltips and other popups.
//
// React takes a closed popup off the page at once. This puts the very same element back for a
// moment, out of reach of the mouse, plays its closing animation (`.popup-leaving` in features.css) and
// then removes it for good. Every popup listed here gets it, without code of its own.

const POPUPS =
  ".modal-backdrop, .spot-backdrop, .menu, .select-list, .sleep-pop, .crop-editor, .video-view, .tooltip.show, .toast, .update-banner, .transfer-panel, .nav-plugged, .profile-drawer.over";

/** Where lists inside popups are scrolled to: an element forgets this when it's taken off the page. */
const scrolls = new WeakMap<Element, number>();

function leave(el: HTMLElement, parent: Node, before: Node | null) {
  if (el.style.visibility === "hidden") return; // never got to be seen
  el.classList.add("popup-leaving");
  el.inert = true;
  el.querySelectorAll<HTMLMediaElement>("audio, video").forEach((m) => m.pause());
  parent.insertBefore(el, before?.parentNode === parent ? before : null);
  for (const n of [el, ...el.querySelectorAll("*")]) {
    const top = scrolls.get(n);
    if (top) n.scrollTop = top;
  }
  if (el.matches(".toast")) el.style.setProperty("--h", `${el.offsetHeight + 8}px`);
  const done = () => el.remove();
  el.addEventListener("animationend", (e) => e.target === el && done());
  window.setTimeout(done, 400);
}

export function animateLeaving() {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  document.addEventListener("scroll", (e) => e.target instanceof Element && scrolls.set(e.target, e.target.scrollTop), { capture: true, passive: true });
  new MutationObserver((changes) => {
    for (const c of changes) {
      if (!c.removedNodes.length || !c.target.isConnected) continue;
      for (const n of c.removedNodes) {
        if (n instanceof HTMLElement && !n.isConnected && n.matches(POPUPS) && !n.matches(".popup-leaving")) leave(n, c.target, c.nextSibling);
      }
    }
  }).observe(document.body, { childList: true, subtree: true });
}
