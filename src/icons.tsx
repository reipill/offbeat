// App-drawn icon set (24x24 grid). Stroke icons use currentColor.
import type { CSSProperties, ReactNode } from "react";

type Def = { d: string; fill?: boolean; extra?: ReactNode };

const defs: Record<string, Def> = {
  home: { d: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" },
  library: { d: "M4 3v18M9 3v18M14 4l6 16.5" },
  plus: { d: "M12 5v14M5 12h14" },
  image: { d: "M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM4 16l4.5-4.5 3.5 3.5 2.5-2.5L20 18M15.5 9.5a1.5 1.5 0 1 0 0-.01" },
  photos: { d: "M7 7V5a1 1 0 0 1 1-1h11a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-2M4 8h12a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM3 17l4-4 3 3 2-2 5 5" },
  plugin: { d: "M9 4.5a2 2 0 1 1 4 0V6h4a1 1 0 0 1 1 1v4h1.500a2 2 0 1 1 0 4H18v4a1 1 0 0 1-1 1h-4v-1.500a2 2 0 1 0-4 0V20H5a1 1 0 0 1-1-1v-4h1.500a2 2 0 1 0 0-4H4V7a1 1 0 0 1 1-1h4z" },
  unlink: { d: "M9.5 14.5 7 17a3.5 3.5 0 0 1-5-5l2.5-2.5M14.5 9.5 17 7a3.5 3.5 0 0 1 5 5l-2.5 2.5M8 4l1 2.5M4 8l2.5 1M16 20l-1-2.5M20 16l-2.5-1" },
  sliders: { d: "M5 4v6M5 14v6M12 4v2M12 10v10M19 4v10M19 18v2M3 12h4M10 8h4M17 16h4" },
  sparkle: { d: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.7 2.3L22 19l-2.3.7L19 22l-.7-2.3L16 19l2.3-.7z" },
  search: { d: "M10.5 17.5a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM15.5 15.5 21 21" },
  play: { d: "M7 4.6v14.8a1 1 0 0 0 1.52.85l12-7.4a1 1 0 0 0 0-1.7l-12-7.4A1 1 0 0 0 7 4.6z", fill: true },
  pause: { d: "M7 4h3a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zm7 0h3a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z", fill: true },
  next: { d: "M5 5.6v12.8a1 1 0 0 0 1.55.83L15.5 13v6.5a.5.5 0 0 0 .5.5h1.5a.5.5 0 0 0 .5-.5v-15a.5.5 0 0 0-.5-.5H16a.5.5 0 0 0-.5.5V11L6.55 4.77A1 1 0 0 0 5 5.6z", fill: true },
  prev: { d: "M19 5.6v12.8a1 1 0 0 1-1.55.83L8.5 13v6.5a.5.5 0 0 1-.5.5H6.5a.5.5 0 0 1-.5-.5v-15a.5.5 0 0 1 .5-.5H8a.5.5 0 0 1 .5.5V11l8.95-6.23A1 1 0 0 1 19 5.6z", fill: true },
  shuffle: { d: "M16 4h4v4M4 19 20 4M20 16v4h-4M14.5 14.5 20 20M4 5l5 5" },
  shuffleSmart: {
    d: "M16 4h4v4M4 19 20 4M20 16v4h-4M14.5 14.5 20 20M4 5l5 5",
    extra: <path className="twinkle" d="M12.500 0.500c.5 2.600 1.100 3.200 3.500 3.700-2.400.5-3 1.100-3.500 3.700-.5-2.600-1.100-3.200-3.500-3.700 2.400-.5 3-1.100 3.500-3.700z" fill="currentColor" stroke="none" />,
  },
  snooze: { d: "M4 8h7l-7 9h7M14 4h6l-6 7h6" },
  repeat: { d: "M17 3l3 3-3 3M4 11.5V9a3 3 0 0 1 3-3h13M7 21l-3-3 3-3M20 12.5V15a3 3 0 0 1-3 3H4" },
  repeatOne: {
    d: "M17 3l3 3-3 3M4 11.5V9a3 3 0 0 1 3-3h13M7 21l-3-3 3-3M20 12.5V15a3 3 0 0 1-3 3H4",
    extra: <path d="M11 10.5l1.2-.8V14.5" strokeWidth={1.6} />,
  },
  volume: { d: "M11 5 6.5 9H3.5v6h3L11 19zM15.5 9a4.5 4.5 0 0 1 0 6M18.5 6a8.5 8.5 0 0 1 0 12" },
  volumeLow: { d: "M11 5 6.5 9H3.5v6h3L11 19zM15.5 9a4.5 4.5 0 0 1 0 6" },
  volumeMute: { d: "M11 5 6.5 9H3.5v6h3L11 19zM16 9.5l5 5M21 9.5l-5 5" },
  clock: { d: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7.5V12l3 2" },
  sync: { d: "M20 12a8 8 0 0 1-14.3 4.9M4 12a8 8 0 0 1 14.3-4.9M18.5 3v4.5H14M5.5 21v-4.5H10" },
  download: { d: "M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14" },
  downloadCircle: { d: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7.5v8M8.8 12.5l3.2 3.2 3.2-3.2" },
  check: { d: "M5 12.5l4.5 4.5L19 7.5" },
  checkCircle: { d: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8 12.3l2.8 2.8L16.2 9.6" },
  alert: { d: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7.5v5.5M12 16.4v.1" },
  lock: { d: "M7 11V8a5 5 0 0 1 10 0v3M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1z" },
  unlock: { d: "M7 11V8a5 5 0 0 1 9.6-2M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1z" },
  videoOff: { d: "M10 6h5a1 1 0 0 1 1 1v5M16 14.500V17a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h1.500M16 11l5-3v8l-2.500-1.500M3 3l18 18" },
  crop: { d: "M7 2v15h15M2 7h15v15" },
  pencil: { d: "M4 20h4L19 9a2.1 2.1 0 0 0-4-4L4 16zM13.5 6.5l4 4" },
  more: {
    d: "",
    extra: (
      <g fill="currentColor" stroke="none">
        <circle cx="5" cy="12" r="1.7" />
        <circle cx="12" cy="12" r="1.7" />
        <circle cx="19" cy="12" r="1.7" />
      </g>
    ),
  },
  gear: {
    d: "M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4zM19.4 13.5l1.6 1.2-2 3.4-1.9-.7a7.5 7.5 0 0 1-2.2 1.3L14.6 21h-4l-.3-2a7.5 7.5 0 0 1-2.3-1.3l-1.9.7-2-3.4 1.6-1.2a7.6 7.6 0 0 1 0-2.6L4.1 10l2-3.4 1.9.7a7.5 7.5 0 0 1 2.3-1.3l.3-2h4l.3 2a7.5 7.5 0 0 1 2.2 1.3l1.9-.7 2 3.4-1.6 1.2a7.6 7.6 0 0 1 0 2.6z",
  },
  note: { d: "M9 18V5.5l11-2V16M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z" },
  link: { d: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" },
  trash: { d: "M4 7h16M9.5 7V4.5h5V7M6 7l1 13h10l1-13M10 11v5M14 11v5" },
  close: { d: "M6 6l12 12M18 6 6 18" },
  folder: { d: "M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" },
  mic: { d: "M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM6 11a6 6 0 0 0 12 0M12 17v4M9 21h6" },
  queue: { d: "M4 6h12M4 11h12M4 16h7M15 14.5v6l5-3z" },
  panel: { d: "M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM14 4v16M16.5 8h2M16.5 11h2" },
  fullscreen: { d: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" },
  fullscreenExit: { d: "M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" },
  folderOpen: { d: "M3 7.5V6a1.5 1.5 0 0 1 1.5-1.5H9l2 2h8.5A1.5 1.5 0 0 1 21 8v1M3.2 19.5 5 10.5A1.5 1.5 0 0 1 6.5 9.5H21l-2 9.2a1.5 1.5 0 0 1-1.5 1.3H4.6a1.5 1.5 0 0 1-1.4-.5z" },
  import: { d: "M12 3v11M7.5 9.5 12 14l4.5-4.5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" },
  downloaded: {
    d: "",
    extra: (
      <>
        <circle cx="12" cy="12" r="9.5" fill="currentColor" stroke="none" />
        <path d="M12 7.5v8M8.8 12.5l3.2 3.2 3.2-3.2" stroke="#000" strokeWidth={2.1} />
      </>
    ),
  },
  chevronDown: { d: "M5 9l7 7 7-7" },
  folderPlus: { d: "M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5zM12 10.5v5M9.5 13h5" },
  stop: { d: "M7 7h10v10H7z" },
  heartOutline: { d: "M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 7.5 2.8C19.5 15.4 12 20 12 20z" },
  heart: { d: "M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 7.5 2.8C19.5 15.4 12 20 12 20z", fill: true },
  chevronLeft: { d: "M15 5l-7 7 7 7" },
  chevronRight: { d: "M9 5l7 7-7 7" },
  user: { d: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 21a7.5 7.5 0 0 1 15 0" },
  songs: { d: "M3 6h12M3 11h12M3 16h7M19 5v11.5M19 16.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z" },
  video: { d: "M4 6h11a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1zM16 10.5l5-3v9l-5-3z" },
  external: { d: "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" },
  copy: { d: "M9 9h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1zM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" },
  reset: { d: "M4 12a8 8 0 1 0 2.4-5.7M4 4v4.5h4.5" },
  minus: { d: "M5 12h14" },
  vinyl: {
    d: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 14.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4zM12 6.5a5.5 5.5 0 0 0-5.5 5.5",
  },
  palette: {
    d: "M12 21a9 9 0 1 1 9-9c0 2.5-2 3.5-4 3.5h-1.6a1.6 1.6 0 0 0-1.1 2.7A1.6 1.6 0 0 1 12 21z",
    extra: (
      <g fill="currentColor" stroke="none">
        <circle cx="7.5" cy="11" r="1.3" />
        <circle cx="10" cy="7" r="1.3" />
        <circle cx="14.5" cy="7" r="1.3" />
      </g>
    ),
  },
  moon: { d: "M20 14.5A8.500 8.500 0 0 1 9.500 4a8.500 8.500 0 1 0 10.500 10.500z" },
  pip: { d: "M3 5h18v14H3zM12.500 12h6v4.500h-6z" },
  cassette: { d: "M4.500 5h15a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM10 10.700a1.900 1.900 0 1 1-3.800 0 1.900 1.900 0 0 1 3.800 0zM17.800 10.700a1.900 1.900 0 1 1-3.800 0 1.900 1.900 0 0 1 3.800 0zM7 19l1.300-3h7.400l1.300 3" },
  sticker: { d: "M20 12.500V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h6.500zM20 12.500h-5a2.500 2.500 0 0 0-2.500 2.500v5M8.500 9.500v.1M14 9.500v.1M8.500 12.500q1.200 1.600 3 1.500" },
  brush: { d: "M20 4 10.500 13.500M20 4l-7 11-2.500-1.500L9 11zM9.500 13c-3-.5-4.500 1.200-4.700 3.500-.1 1.500-.8 2.700-1.800 3.500 4 .8 8-.5 8.300-4.500" },
  chevronUp: { d: "M5 15l7-7 7 7" },
  grid: { d: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" },
  wand: { d: "M5 19 15 9M14 4l.6 1.8L16.5 6.5l-1.9.7L14 9l-.6-1.8-1.9-.7 1.9-.7zM19 10l.4 1.1 1.1.4-1.1.4L19 13l-.4-1.1-1.1-.4 1.1-.4z" },
};

export function Icon({
  name,
  size = 20,
  className,
  style,
  title,
}: {
  name: keyof typeof defs | string;
  size?: number;
  className?: string;
  style?: CSSProperties;
  title?: string;
}) {
  if (name === "spinner") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" className={`icon spin ${className ?? ""}`} style={style} aria-hidden={!title}>
        {title && <title>{title}</title>}
        <circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" strokeOpacity={0.25} strokeWidth={2.2} />
        <path d="M12 3.5a8.5 8.5 0 0 1 8.5 8.5" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" />
      </svg>
    );
  }
  const def = defs[name] ?? defs.note;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={`icon ${className ?? ""}`}
      style={style}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={!title}
    >
      {title && <title>{title}</title>}
      {def.d && <path d={def.d} fill={def.fill ? "currentColor" : "none"} stroke={def.fill ? "none" : "currentColor"} />}
      {def.extra}
    </svg>
  );
}

/** Every icon there is (for custom plugins). */
export const ICONS = Object.keys(defs);
