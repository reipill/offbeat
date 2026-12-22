import { useLayoutEffect, useRef } from "react";

/**
 * Things in a list or grid glide to their new places when it changes, instead of jumping. Children
 * are told apart by `attr` (a data attribute); new ones fade in. `when` is what the order depends on.
 */
export function useFlip(ref: React.RefObject<HTMLElement | null>, attr: string, when: unknown) {
  const before = useRef<Map<string, { x: number; y: number }> | null>(null);
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const items = () => root.querySelectorAll<HTMLElement>(`[${attr}]`);
    // Measured from the list itself, so scrolling or the page above changing doesn't count as moving.
    const place = (el: HTMLElement) => {
      const inside = el.offsetParent === root;
      return { x: el.offsetLeft - (inside ? 0 : root.offsetLeft), y: el.offsetTop - (inside ? 0 : root.offsetTop) };
    };
    const measure = () => new Map([...items()].map((el) => [el.getAttribute(attr)!, place(el)]));
    const old = before.current;
    if (old && !still)
      for (const el of items()) {
        const was = old.get(el.getAttribute(attr)!);
        const r = place(el);
        if (!was) el.animate([{ opacity: 0, transform: "scale(0.92)" }, { opacity: 1, transform: "none" }], { duration: 200, easing: "ease-out" });
        else if (was.x !== r.x || was.y !== r.y) el.animate([{ transform: `translate(${was.x - r.x}px, ${was.y - r.y}px)` }, { transform: "none" }], { duration: 260, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
      }
    before.current = measure();
    // A new width moves everything without a change of order: that isn't animated.
    const ro = new ResizeObserver(() => (before.current = measure()));
    ro.observe(root);
    return () => ro.disconnect();
  }, [when]);
}
