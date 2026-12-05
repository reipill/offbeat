import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import fs from "node:fs";
import path from "node:path";

const host = process.env.TAURI_DEV_HOST;

/**
 * The Japanese dictionary for romaji search (see src/romaji.ts) is served at /jdict/. Files are
 * named "<name>.dat.gz.bin" so the dev server and the webview don't unpack them on their own.
 */
function japaneseDictionary(): Plugin {
  const dir = path.resolve(__dirname, "node_modules/@patdx/kuromoji/dict");
  return {
    name: "offbeat-japanese-dictionary",
    configureServer(server) {
      server.middlewares.use("/jdict/", (req, res, next) => {
        const name = decodeURIComponent((req.url ?? "").split("?")[0].replace(/^\//, "")).replace(/\.bin$/, "");
        const file = path.join(dir, path.basename(name));
        if (!name.endsWith(".dat.gz") || !fs.existsSync(file)) return next();
        res.setHeader("Content-Type", "application/octet-stream");
        fs.createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const f of fs.readdirSync(dir)) {
        if (f.endsWith(".dat.gz")) this.emitFile({ type: "asset", fileName: `jdict/${f}.bin`, source: fs.readFileSync(path.join(dir, f)) });
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), japaneseDictionary()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
});
