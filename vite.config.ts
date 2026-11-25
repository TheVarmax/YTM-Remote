import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const root = import.meta.dirname;
const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as { version: string };

export default defineConfig({
  root: resolve(root, "web"),
  base: "/",
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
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
});
