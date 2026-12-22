// The way into the mood page. Apart from the page itself, which is only loaded when it's opened.
import { useEffect } from "react";
import { navigate } from "../store";

/** The comic lettering on the mood page, fetched ahead of time so it's there when the page opens. */
export const FONT = '40px "Bangers"';
export const loadMoodFont = () => document.fonts.load(FONT);

/** The cupcake on Home, drawn like the other icons. Hover: it hops, the frosting wobbles and sprinkles pop. */
export function CupcakeButton() {
  useEffect(() => void loadMoodFont().catch(() => {}), []);
  return (
    <button className="icon-btn cupcake-btn" onClick={() => navigate({ kind: "mood", ask: true })} title="How are you feeling?" aria-label="How are you feeling?">
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path className="cc-sprinkles" d="M3 5.500l1.400 1M20.800 4.800l-1.200 1.300M1.500 10h1.400M22.500 9.500h-1.400" />
        <g className="cc-body">
          <path d="M5.500 14l1.700 7h9.600l1.700-7M10 14.500l.5 6M14 14.500l-.5 6" />
          <g className="cc-top">
            <path d="M5.200 14a2.700 2.700 0 0 1-.2-5.300c.1-2.500 2-3.900 4-3.500M15 5.200c2-.4 3.900 1 4 3.500a2.700 2.700 0 0 1-.2 5.300zM5.200 14h13.600" />
            <circle className="cc-cherry" cx="12" cy="4.700" r="2.200" />
          </g>
        </g>
      </svg>
    </button>
  );
}
