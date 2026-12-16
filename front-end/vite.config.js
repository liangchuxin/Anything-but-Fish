import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";

// Serve MSW at the site root only when previewing. Never ship it in the live build.
function previewWorker() {
  const fileName = "mockServiceWorker.js";
  const source = readFileSync(new URL(import.meta.resolve("msw/mockServiceWorker.js")));
  return {
    name: "game-preview-worker",
    configureServer(server) {
      server.middlewares.use(`/${fileName}`, (_req, res) => {
        res.setHeader("Content-Type", "text/javascript");
        res.end(source);
      });
    },
    generateBundle() { this.emitFile({ type: "asset", fileName, source }); },
  };
}

export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const standalone = command === "serve" && mode === "development" && !env.VITE_API_BASE_URL && !env.API_PROXY_TARGET;
  const preview = env.VITE_ENABLE_MOCKS === "true" ||
    (env.VITE_ENABLE_MOCKS !== "false" && (mode === "demo" || standalone));
  return {
    plugins: [react(), preview && previewWorker()],
    define: { "import.meta.env.GAME_PREVIEW": JSON.stringify(preview) },
    server: {
      proxy: {
        "/api": { target: env.API_PROXY_TARGET || "http://127.0.0.1:8000", changeOrigin: true },
      },
    },
  };
});
