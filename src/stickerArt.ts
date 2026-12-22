// Built-in stickers, drawn for Offbeat on a 100x100 grid. Each gets a white die-cut border.
// No imports here: the mini player window loads this too.

const K = "#1c1512"; // outline
const o = `stroke="${K}" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"`;
const eye = (x: number, y: number, r = 3.4) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${K}"/>`;
const smile = (x: number, y: number, w = 7) => `<path d="M${x - w} ${y}q${w} ${w} ${w * 2} 0" fill="none" ${o}/>`;

const ART: Record<string, { name: string; svg: string }> = {
  star: { name: "Happy star", svg: `<path d="M50 12l11 24 26 3-19 18 5 26-23-13-23 13 5-26-19-18 26-3z" fill="#ffc531" ${o}/>${eye(42, 50)}${eye(58, 50)}${smile(50, 57)}` },
  record: { name: "Record", svg: `<circle cx="50" cy="50" r="37" fill="#2a2524" ${o}/><g fill="none" stroke="#5b5250" stroke-width="1.6"><circle cx="50" cy="50" r="30"/><circle cx="50" cy="50" r="24"/></g><path d="M50 24a26 26 0 0 1 20 9" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="3" stroke-linecap="round"/><circle cx="50" cy="50" r="14" fill="#e8302a" ${o}/><circle cx="50" cy="50" r="2.6" fill="#fff"/>` },
  tape: { name: "Cassette", svg: `<rect x="12" y="26" width="76" height="50" rx="7" fill="#f26d3d" ${o}/><rect x="21" y="33" width="58" height="26" rx="4" fill="#fdf3df" ${o}/><circle cx="37" cy="47" r="6.5" fill="${K}"/><circle cx="63" cy="47" r="6.5" fill="${K}"/><path d="M37 43v8M33 47h8M63 43v8M59 47h8" stroke="#fdf3df" stroke-width="2"/><path d="M30 76l5-10h30l5 10z" fill="#c94f25" ${o}/>` },
  flame: { name: "Flame", svg: `<path d="M52 10c4 16 24 24 24 46 0 18-12 30-26 30S24 75 24 58c0-12 7-18 10-27 5 3 7 8 7 13 7-8 12-19 11-34z" fill="#f4502a" ${o}/><path d="M51 48c2 9 12 12 12 23 0 8-6 13-13 13s-13-5-13-13c0-9 11-12 14-23z" fill="#ffc531"/>${eye(44, 68, 2.8)}${eye(56, 68, 2.8)}` },
  bolt: { name: "Bolt", svg: `<path d="M57 9L22 55h22l-7 36 40-50H53z" fill="#ffe04a" ${o}/>` },
  heart: { name: "Patched heart", svg: `<path d="M50 85S14 63 14 38c0-13 9-21 19-21 8 0 14 5 17 11 3-6 9-11 17-11 10 0 19 8 19 21 0 25-36 47-36 47z" fill="#ef4a6b" ${o}/><path d="M58 40l16-5 5 16-16 5z" fill="#ffb3c4" ${o}/><path d="M55 47l7 0M70 31l3 6M82 44l-7 2M66 60l-2-6" stroke="${K}" stroke-width="2.4" stroke-linecap="round"/>` },
  cherry: { name: "Cherries", svg: `<path d="M34 62C36 40 48 24 68 16M66 64C66 44 66 30 68 16" fill="none" stroke="#3f7d3a" stroke-width="4.5" stroke-linecap="round"/><path d="M68 16c10-6 20-2 22 6-10 5-18 2-22-6z" fill="#5fb04f" ${o}/><circle cx="32" cy="70" r="16" fill="#d92b36" ${o}/><circle cx="66" cy="73" r="16" fill="#d92b36" ${o}/><path d="M24 64q3-5 8-5M58 67q3-5 8-5" stroke="#fff" stroke-opacity=".75" stroke-width="3" fill="none" stroke-linecap="round"/>` },
  ghost: { name: "Ghost", svg: `<path d="M22 84V46c0-18 12-32 28-32s28 14 28 32v38l-9-8-9 8-10-8-10 8-9-8z" fill="#f4f1ff" ${o}/>${eye(41, 44, 4)}${eye(59, 44, 4)}<ellipse cx="50" cy="56" rx="5" ry="6" fill="${K}"/><path d="M31 53h5M64 53h5" stroke="#ff9db5" stroke-width="4" stroke-linecap="round"/>` },
  mushroom: { name: "Mushroom", svg: `<path d="M38 54h24c-1 12 4 20 4 26 0 6-32 6-32 0 0-6 5-14 4-26z" fill="#fdf0d8" ${o}/><path d="M12 54c0-24 17-38 38-38s38 14 38 38c-12 6-64 6-76 0z" fill="#e2403a" ${o}/><circle cx="34" cy="36" r="6.5" fill="#fff"/><circle cx="60" cy="29" r="5" fill="#fff"/><circle cx="70" cy="46" r="6" fill="#fff"/>${eye(45, 67, 2.7)}${eye(55, 67, 2.7)}` },
  flower: { name: "Daisy", svg: `<g fill="#fff" ${o}>${[0, 60, 120, 180, 240, 300].map((a) => `<ellipse cx="50" cy="25" rx="12" ry="16" transform="rotate(${a} 50 50)"/>`).join("")}</g><circle cx="50" cy="50" r="15" fill="#ffc531" ${o}/>${eye(45, 48, 2.5)}${eye(55, 48, 2.5)}${smile(50, 53, 4)}` },
  cat: { name: "Cat", svg: `<path d="M18 20l18 12c9-3 19-3 28 0l18-12 1 36c0 17-15 28-33 28S17 73 17 56z" fill="#4b4452" ${o}/><ellipse cx="37" cy="54" rx="6" ry="7" fill="#f7e36a"/><ellipse cx="63" cy="54" rx="6" ry="7" fill="#f7e36a"/><path d="M37 49v10M63 49v10" stroke="${K}" stroke-width="3.4" stroke-linecap="round"/><path d="M46 65h8l-4 4z" fill="#ff9db5"/><path d="M50 69q-4 5-9 2M50 69q4 5 9 2" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/>` },
  cloud: { name: "Rain cloud", svg: `<path d="M28 62c-11 0-18-7-18-16s7-15 16-15c3-11 12-17 23-17 13 0 22 8 24 20 10 0 17 6 17 14s-7 14-17 14z" fill="#a9d3f2" ${o}/>${eye(42, 43)}${eye(58, 43)}${smile(50, 49, 5)}<path d="M32 72l-4 11M50 72l-4 13M68 72l-4 11" stroke="#3f8fd1" stroke-width="5" stroke-linecap="round"/>` },
  skull: { name: "Skull", svg: `<path d="M50 13c21 0 35 14 35 33 0 11-5 18-13 23v14H28V69c-8-5-13-12-13-23 0-19 14-33 35-33z" fill="#fff8ea" ${o}/><path d="M35 41c6-5 14 2 9 9-4 6-15 3-14-4 0-2 2-4 5-5zM65 41c-6-5-14 2-9 9 4 6 15 3 14-4 0-2-2-4-5-5z" fill="${K}"/><path d="M50 56l-4 8h8zM41 71v5M50 71v5M59 71v5" fill="${K}" ${o}/>` },
  cupcake: { name: "Cupcake", svg: `<path d="M22 54h56l-9 34H31z" fill="#ffb84d" ${o}/><path d="M37 56l3 30M50 56v30M63 56l-3 30" stroke="${K}" stroke-width="2.4"/><path d="M18 54c-3-10 4-16 11-16 0-10 9-14 15-13 3-8 14-8 17 0 8-1 14 5 12 14 8 1 12 8 9 15z" fill="#ff9ec7" ${o}/><circle cx="52" cy="15" r="7" fill="#e8302a" ${o}/>` },
  loud: { name: "LOUD", svg: `<path d="M50 8l9 15 16-9 1 18 18 1-8 16 9 14-18 4 0 18-17-7-10 14-10-14-17 7 0-18-18-4 9-14-8-16 18-1 1-18 16 9z" fill="#e8302a" ${o}/><text x="50" y="58" text-anchor="middle" font-family="Impact, 'Arial Black', sans-serif" font-weight="900" font-size="25" fill="#fff" transform="rotate(-8 50 50)">LOUD</text>` },
  sidea: { name: "Side A", svg: `<rect x="8" y="32" width="84" height="36" rx="18" fill="#2f6fd0" ${o}/><rect x="14" y="38" width="72" height="24" rx="12" fill="none" stroke="#fff" stroke-width="2" stroke-dasharray="4 4"/><text x="50" y="57" text-anchor="middle" font-family="'Arial Black', Arial, sans-serif" font-weight="900" font-size="18" fill="#fff">SIDE A</text>` },
};

export const STICKER_IDS = Object.keys(ART);
export const stickerName = (id: string) => ART[id]?.name ?? "Your sticker";

const cache = new Map<string, string>();
/** A built-in sticker as an image address: white border underneath, art on top. */
export function builtInSticker(id: string): string | undefined {
  const a = ART[id];
  if (!a) return undefined;
  let uri = cache.get(id);
  if (!uri) {
    const border = a.svg.replace(/fill="[^"]*"/g, 'fill="#fff"').replace(/stroke="[^"]*"/g, 'stroke="#fff"').replace(/stroke-width="[^"]*"/g, 'stroke-width="12"').replace(/stroke-opacity="[^"]*"/g, "").replace(/stroke-dasharray="[^"]*"/g, "");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 -4 108 108" width="216" height="216"><g stroke="#fff" stroke-width="12" stroke-linejoin="round">${border}</g>${a.svg}</svg>`;
    uri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    cache.set(id, uri);
  }
  return uri;
}
