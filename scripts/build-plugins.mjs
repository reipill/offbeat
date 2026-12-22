// Builds the plugins in /plugins into files Offbeat can download.
//
//   npm run plugins             into plugins/.build
//
// Used by "npm run tauri dev" (which offers them in Settings > Plugins right away) and by the
// GitHub workflow that publishes them. See plugins/README.md.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(root, "plugins");
export const OUT = join(dir, ".build");
const slash = (p) => p.replaceAll("\\", "/");

/** The app's own modules a plugin may use: the ones src/pluginHost.ts hands out. */
function hostModules() {
  const text = readFileSync(join(root, "src/pluginHost.ts"), "utf8");
  return new Set([...text.slice(text.indexOf("HOST:")).matchAll(/^ {2}"?([@\w/-]+)"?: \w+,$/gm)].map((m) => m[1]));
}

/** Points imports of the app's modules, React and Tauri at the running app instead of copying them in. */
function fromHost(host, needs) {
  return {
    name: "from-offbeat",
    setup(b) {
      b.onResolve({ filter: /.*/ }, (a) => {
        if (a.kind === "entry-point") return;
        const own = a.path.startsWith(".");
        const full = own ? slash(relative(root, resolve(a.resolveDir, a.path))) : a.path;
        if (own && !full.startsWith("src/")) return;
        const name = full.replace(/\.tsx?$/, "");
        if (host.has(name)) return { path: name, namespace: "offbeat" };
        // Types disappear, and anything else has to be shared on purpose.
        if (own) return { errors: [{ text: `Plugins can't use ${name} yet. Add it to src/pluginHost.ts.` }] };
      });
      b.onLoad({ filter: /.*/, namespace: "offbeat" }, (a) => ({ contents: `module.exports = globalThis.__offbeat[${JSON.stringify(a.path)}];`, loader: "js" }));
    },
  };
}

/** Which names of the app's modules a plugin's files import, so the app can check they still exist. */
function neededBy(files, host) {
  const needs = {};
  for (const f of files) {
    for (const m of readFileSync(f, "utf8").matchAll(/^import (?!type )([^;]*?) from "([^"]+)";/gm)) {
      const name = m[2].startsWith(".") ? slash(relative(root, resolve(dirname(f), m[2]))) : m[2];
      if (!host.has(name)) continue;
      const list = /\{([^}]*)\}/.exec(m[1])?.[1] ?? "";
      for (const n of list.split(",").map((x) => x.trim())) if (n && !n.startsWith("type ")) (needs[name] ??= new Set()).add(n.split(" as ")[0].trim());
    }
  }
  return Object.fromEntries(Object.entries(needs).sort().map(([k, v]) => [k, [...v].sort()]));
}

/** One file holding all of a plugin's files (see src-tauri/src/plugins.rs). */
function pack(files) {
  const head = Buffer.from(JSON.stringify(files.map((f) => ({ name: f.name, size: f.data.length }))));
  const len = Buffer.alloc(4);
  len.writeUInt32LE(head.length);
  return Buffer.concat([Buffer.from("OBP1"), len, head, ...files.map((f) => f.data)]);
}

export async function buildPlugins({ quiet = false } = {}) {
  const host = hostModules();
  const api = Number(/PLUGIN_API = (\d+)/.exec(readFileSync(join(root, "src/pluginApi.ts"), "utf8"))[1]);
  const common = { bundle: true, write: false, minify: true, target: ["es2021", "safari15"], logLevel: "silent", define: { "process.env.NODE_ENV": '"production"' }, legalComments: "none" };
  const list = [];
  const made = [];
  for (const id of readdirSync(dir).filter((d) => existsSync(join(dir, d, "plugin.json"))).sort()) {
    const here = join(dir, id);
    const { extra = [], worker, ...info } = JSON.parse(readFileSync(join(here, "plugin.json"), "utf8"));
    if (info.id !== id) throw new Error(`plugins/${id}/plugin.json says its id is "${info.id}"`);
    const main = await build({ ...common, entryPoints: [join(here, "index.ts")], format: "esm", jsx: "automatic", plugins: [fromHost(host)] });
    const files = [{ name: "plugin.js", data: Buffer.from(main.outputFiles[0].contents) }];
    if (existsSync(join(here, "style.css"))) {
      const css = await build({ ...common, entryPoints: [join(here, "style.css")], loader: { ".webp": "dataurl", ".png": "dataurl" } });
      files.push({ name: "style.css", data: Buffer.from(css.outputFiles[0].contents) });
    }
    if (worker) {
      const w = await build({ ...common, entryPoints: [join(here, worker)], format: "iife" });
      files.push({ name: "worker.js", data: Buffer.from(w.outputFiles[0].contents) });
    }
    for (const g of extra) {
      // "folder/*.ending"
      const at = join(root, dirname(g));
      const found = existsSync(at) ? readdirSync(at).filter((f) => f.endsWith(basename(g).slice(1))).sort().map((f) => join(at, f)) : [];
      if (!found.length) throw new Error(`${id}: nothing found at ${g}. Run "npm install" first.`);
      for (const f of found) files.push({ name: basename(f), data: readFileSync(f) });
    }
    const code = readdirSync(here).filter((f) => /\.tsx?$/.test(f) && f !== worker);
    const bytes = pack(files);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    // A new name for every build, so a list never points at a file that changed under it.
    const file = `${id}-${info.version}-${sha256.slice(0, 8)}.obp`;
    const thumb = `data:image/webp;base64,${readFileSync(join(here, "thumb.webp")).toString("base64")}`;
    list.push({ ...info, api, size: bytes.length, sha256, file, thumb, needs: neededBy(code.map((f) => join(here, f)), host) });
    made.push({ file, bytes });
    if (!quiet) console.log(`${info.name} ${info.version}  ${(bytes.length / 1e3).toFixed(0)} KB`);
  }
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  for (const m of made) writeFileSync(join(OUT, m.file), m.bytes);
  const data = JSON.stringify({ plugins: list });
  // The list alone, to be signed; and the file the app reads, with the signature once there is one.
  writeFileSync(join(OUT, "list.json"), data);
  writeFileSync(join(OUT, `index-${api}.json`), JSON.stringify({ data, sig: "" }));
  return { api, list };
}

/** After signing list.json: puts its signature into the file the app reads. */
export function addSignature() {
  const index = readdirSync(OUT).find((f) => /^index-\d+\.json$/.test(f));
  const { data } = JSON.parse(readFileSync(join(OUT, index), "utf8"));
  const sig = readFileSync(join(OUT, "list.json.sig"), "utf8").trim();
  writeFileSync(join(OUT, index), JSON.stringify({ data, sig }));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.argv.includes("--signed")) addSignature();
  else await buildPlugins();
}
