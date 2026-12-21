// Writes latest.json, the file installed copies of Offbeat read to find updates.
//
//   node scripts/updater-json.mjs <tag> <owner/repo> <folder with the release's .sig files>
//
// Run by the Release workflow once every platform has uploaded. (Letting each build job update
// latest.json itself races: jobs delete each other's copy and fail with "Not Found".)
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [tag, repo, sigDir] = process.argv.slice(2);
if (!tag || !repo || !sigDir) {
  console.error("Usage: node scripts/updater-json.mjs <tag> <owner/repo> <sig folder>");
  process.exit(1);
}

// Updater platform keys for each kind of download. The first key is also the platform's
// default, used when the updater doesn't know how the app was installed.
const kinds = [
  [/-setup\.exe$/, ["windows-x86_64", "windows-x86_64-nsis"]],
  [/\.msi$/, ["windows-x86_64-msi"]],
  [/(aarch64|arm64).*\.app\.tar\.gz$/, ["darwin-aarch64", "darwin-aarch64-app"]],
  [/(x64|x86_64).*\.app\.tar\.gz$/, ["darwin-x86_64", "darwin-x86_64-app"]],
  [/\.AppImage$/, ["linux-x86_64", "linux-x86_64-appimage"]],
  [/\.deb$/, ["linux-x86_64-deb"]],
  [/\.rpm$/, ["linux-x86_64-rpm"]],
];

const platforms = {};
for (const sig of readdirSync(sigDir).filter((f) => f.endsWith(".sig")).sort()) {
  const file = sig.slice(0, -".sig".length);
  const keys = kinds.find(([re]) => re.test(file))?.[1];
  if (!keys) continue;
  const entry = {
    signature: readFileSync(join(sigDir, sig), "utf8").trim(),
    url: `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(file)}`,
  };
  for (const key of keys) platforms[key] ??= entry;
}

const required = ["windows-x86_64", "darwin-aarch64", "darwin-x86_64", "linux-x86_64"];
const missing = required.filter((k) => !platforms[k]);
if (missing.length) {
  console.error(`No signed download for: ${missing.join(", ")}. Not writing latest.json.`);
  process.exit(1);
}

console.log(
  JSON.stringify(
    { version: tag.replace(/^v/, ""), notes: `Offbeat ${tag}`, pub_date: new Date().toISOString(), platforms },
    null,
    2,
  ),
);
