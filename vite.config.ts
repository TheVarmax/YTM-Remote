import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

const root = import.meta.dirname;
const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as { version: string };

export default defineConfig(({ mode }) => {
  // Same .env as the bridge (see .env.example). Only YTMR_* keys are read here.
  const env = loadEnv(mode, root, "YTMR_");
  const bridge = `http://127.0.0.1:${env.YTMR_PORT || "8765"}`;

  // Dev only: the browser talks to Vite (HMR); API and Socket.IO are proxied to the running bridge.
  // Host and Origin are rewritten to the bridge's own loopback origin so its DNS-rebinding/CSRF
  // checks keep working unchanged. Vite listens on loopback only — never expose it to the LAN.
  const proxyTarget = { target: bridge, changeOrigin: true, headers: { origin: bridge } };

  return {
    root: resolve(root, "web"),
    envDir: root,
    base: "/",
    plugins: [react()],
    define: { __APP_VERSION__: JSON.stringify(pkg.version) },
    server: {
      host: "127.0.0.1",
      port: Number(env.YTMR_WEB_DEV_PORT || 5173),
      strictPort: true,
      proxy: {
        "/api": proxyTarget,
        "/socket.io": { ...proxyTarget, ws: true },
      },
    },
    build: {
      outDir: resolve(root, "dist/web"),
      emptyOutDir: true,
      license: true,
      target: ["safari16", "chrome110"],
      rollupOptions: {
        input: {
          index: resolve(root, "web/index.html"),
          desktop: resolve(root, "web/desktop.html"),
        },
      },
    },
  };
});
