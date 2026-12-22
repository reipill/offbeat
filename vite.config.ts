import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import fs from "node:fs";
import path from "node:path";

const host = process.env.TAURI_DEV_HOST;

/**
 * While developing, the plugins in /plugins are built and offered at /__plugins/ instead of the ones
 * on GitHub. In a real build none of their code may end up inside the app: they're downloads.
 */
function plugins(): Plugin {
  let building: Promise<unknown> | null = null;
  return {
    name: "offbeat-plugins",
    configureServer(server) {
      server.middlewares.use("/__plugins/", async (req, res, next) => {
        const name = path.basename((req.url ?? "").split("?")[0]);
        const { buildPlugins, OUT } = await import("./scripts/build-plugins.mjs");
        try {
          if (name.startsWith("index-")) await (building ??= buildPlugins({ quiet: true }).finally(() => (building = null)));
          const file = path.join(OUT, name);
          if (!fs.existsSync(file)) return next();
          res.setHeader("Content-Type", "application/octet-stream");
          res.setHeader("Content-Length", fs.statSync(file).size);
          fs.createReadStream(file).pipe(res);
        } catch (e) {
          server.config.logger.error(`Plugins couldn't be built:\n${(e as Error).message}`);
          res.statusCode = 500;
          res.end();
        }
      });
    },
    generateBundle(_, bundle) {
      const inside = Object.values(bundle)
        .flatMap((c) => (c.type === "chunk" ? Object.keys(c.modules) : []))
        .filter((m) => m.startsWith(path.resolve(__dirname, "plugins").replaceAll("\\", "/")));
      if (inside.length) this.error(`Plugin code would be shipped inside the app:\n${inside.join("\n")}`);
    },
  };
}

export default defineConfig({
  plugins: [react(), plugins()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**", "**/plugins/**"] },
  },
});
