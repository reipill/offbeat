// Sets Offbeat's version everywhere it's written, in one go.
//
//   npm run version:set 0.4.2     (an exact version)
//   npm run version:set patch     (0.4.1 -> 0.4.2; also "minor" and "major")
//
// Files: package.json, package-lock.json, src-tauri/tauri.conf.json, src-tauri/Cargo.toml,
// src-tauri/Cargo.lock. Only the version lines change; line endings are kept.
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("..", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const write = (p, s) => writeFileSync(new URL(p, root), s);

const current = JSON.parse(read("src-tauri/tauri.conf.json")).version;
const arg = process.argv[2];
if (!arg) {
  console.log(`Offbeat is at ${current}. Usage: npm run version:set <x.y.z | patch | minor | major>`);
  process.exit(0);
}
let next = arg.replace(/^v/, "");
const [ma, mi, pa] = current.split(".").map(Number);
if (arg === "patch") next = `${ma}.${mi}.${pa + 1}`;
else if (arg === "minor") next = `${ma}.${mi + 1}.0`;
else if (arg === "major") next = `${ma + 1}.0.0`;
if (!/^\d+\.\d+\.\d+$/.test(next)) {
  console.error(`"${arg}" isn't a version like 1.2.3 (or patch/minor/major).`);
  process.exit(1);
}

/** Collects every change first, so a file that can't be updated leaves all of them untouched. */
const pending = [];
function swap(path, pattern, replacement, count = 1) {
  const flags = pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g";
  const s = read(path);
  const found = s.match(new RegExp(pattern.source, flags)) ?? [];
  if (found.length < count) {
    console.error(`Couldn't find the version in ${path}. Nothing was changed.`);
    process.exit(1);
  }
  let n = 0;
  pending.push([path, s.replace(new RegExp(pattern.source, flags), (m, ...g) => (n++ < count ? replacement(m, ...g) : m))]);
}

const v = (m, pre) => `${pre}${next}"`;
swap("package.json", /("version":\s*")[^"]+"/, v);
// The project's own entries (top level and packages[""]) are the first two.
swap("package-lock.json", /("version":\s*")[^"]+"/, v, 2);
swap("src-tauri/tauri.conf.json", /("version":\s*")[^"]+"/, v);
swap("src-tauri/Cargo.toml", /^(version\s*=\s*")[^"]+"/m, v);
swap("src-tauri/Cargo.lock", /(name = "offbeat"\r?\nversion = ")[^"]+"/, v);
for (const [path, text] of pending) write(path, text);

console.log(`Offbeat ${current} -> ${next}`);
console.log(`Commit and push to main: GitHub builds every platform and publishes v${next} on its own.`);
