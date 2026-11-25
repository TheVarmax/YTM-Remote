// Bundles the Electron main process (src/electron/main.ts + the bridge it runs in-process) into dist/electron.
// --release: embed the package.json version and write a metafile for the license notices.
import { readFileSync, writeFileSync } from "node:fs";
import { build } from "esbuild";

const release = process.argv.includes("--release");
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
// The page adapter runs inside music.youtube.com; it is embedded as a string and injected at runtime.
const pageAdapter = readFileSync("src/electron/page-adapter.js", "utf8");

const result = await build({
  entryPoints: ["src/electron/main.ts"],
  outfile: "dist/electron/main.cjs",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  external: ["electron", "bufferutil", "utf-8-validate"],
  legalComments: "external",
  sourcemap: release ? false : "linked",
  metafile: release,
  logLevel: "warning",
  define: {
    __PAGE_ADAPTER__: JSON.stringify(pageAdapter),
    ...(release ? { __APP_VERSION__: JSON.stringify(version) } : {}),
  },
});
if (result.metafile) writeFileSync("dist/electron/meta.json", JSON.stringify(result.metafile));
console.log(`dist/electron/main.cjs built${release ? ` (release ${version})` : ""}`);
