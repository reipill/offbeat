// Deletes everything that running or building Offbeat leaves behind, so the next build starts clean.
//
//   npm run clean             build output and caches
//   npm run clean -- --all    also node_modules (run "npm install" afterwards)
//   npm run clean -- --dry    only shows what would be deleted
//
// Your code, git history, music, library and settings aren't touched.
import { existsSync, lstatSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const all = process.argv.includes("--all");
const dry = process.argv.includes("--dry");

if (!existsSync(join(root, "src-tauri", "tauri.conf.json"))) {
  console.error("This doesn't look like the Offbeat project. Nothing was deleted.");
  process.exit(1);
}

const inside = (dir, test) => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)).filter((f) => test.test(f)).map((f) => join(dir, f)) : []);
const targets = [
  "dist",
  "plugins/.build",
  "src-tauri/target",
  "src-tauri/gen/schemas",
  ...inside(".", /^(npm-debug.*|.+\.log|.+\.tsbuildinfo|vite\.config\.ts\.timestamp-.*|.+\.zip\.part)$/),
  ...inside("src-tauri", /\.log$/),
  ...(all ? ["node_modules"] : ["node_modules/.vite", "node_modules/.vite-temp", "node_modules/.cache", ...inside("node_modules", /^\.offbeat-w.*\.tgz$/)]),
].filter((t) => existsSync(join(root, t)));

function size(path) {
  const s = lstatSync(path);
  return s.isDirectory() ? readdirSync(path).reduce((sum, f) => sum + size(join(path, f)), 0) : s.size;
}
const show = (b) => (b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${(b / 1e6).toFixed(1)} MB`);

let total = 0;
let failed = 0;
for (const t of targets) {
  const path = join(root, t);
  const bytes = size(path);
  try {
    if (!dry) rmSync(path, { recursive: true, force: true, maxRetries: 3 });
    total += bytes;
    console.log(`${dry ? "Would delete" : "Deleted"}  ${relative(root, path)}  (${show(bytes)})`);
  } catch (e) {
    failed++;
    console.error(`Couldn't delete ${relative(root, path)}: ${e.message}`);
  }
}
if (!targets.length) console.log("Already clean.");
else console.log(`\n${dry ? "That would free" : "Freed"} ${show(total)}.`);
if (failed) {
  console.error("Close Offbeat and stop \"npm run tauri dev\", then run this again.");
  process.exit(1);
}
