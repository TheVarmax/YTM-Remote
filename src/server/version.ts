import fs from "node:fs";
import path from "node:path";

declare const __APP_VERSION__: string | undefined;

/**
 * Application version. Single source of truth: package.json "version".
 * Release builds inject it at bundle time (esbuild `define`); dev runs read package.json.
 */
export const APP_VERSION: string = (() => {
  if (typeof __APP_VERSION__ === "string") return __APP_VERSION__;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8")) as { version?: string };
    return pkg.version ? `${pkg.version}-dev` : "0.0.0-dev";
  } catch {
    return "0.0.0-dev";
  }
})();
