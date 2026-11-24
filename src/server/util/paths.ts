import os from "node:os";
import path from "node:path";

/** Directory for persistent data (config, devices, encrypted Companion token). */
export function dataDir(): string {
  if (process.env.YTMR_DATA_DIR) return process.env.YTMR_DATA_DIR;
  const base = process.env.APPDATA ?? path.join(os.homedir(), ".config");
  return path.join(base, "YTMRemote");
}

/** Directory for logs and runtime files (pid / control file). */
export function runtimeDir(): string {
  if (process.env.YTMR_DATA_DIR) return path.join(process.env.YTMR_DATA_DIR, "runtime");
  const base = process.env.LOCALAPPDATA ?? path.join(os.homedir(), ".local", "state");
  return path.join(base, "YTMRemote");
}
