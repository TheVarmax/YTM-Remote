import fs from "node:fs";
import path from "node:path";
import { build } from "vite";

/** The HTTP integration tests serve the built web UI; build it once if it is missing. */
export default async function setup(): Promise<void> {
  if (fs.existsSync(path.resolve("dist/web/index.html"))) return;
  await build({ configFile: path.resolve("vite.config.ts"), logLevel: "warn" });
}
