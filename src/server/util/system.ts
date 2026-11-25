import { execFile, spawn } from "node:child_process";
import path from "node:path";

/** Small Windows integrations used by the desktop app. Every function is a no-op elsewhere. */

const isWin = process.platform === "win32";
const sys32 = (exe: string) => path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", exe);
const ps = sys32(path.join("WindowsPowerShell", "v1.0", "powershell.exe"));

function run(file: string, args: string[]): Promise<{ code: number; stdout: string }> {
  return new Promise(resolve => {
    try {
      execFile(file, args, { windowsHide: true, timeout: 8000 }, (err, stdout) => {
        const code = err ? ((err as { code?: number }).code ?? 1) : 0;
        resolve({ code: typeof code === "number" ? code : 1, stdout: String(stdout ?? "") });
      });
    } catch {
      resolve({ code: -1, stdout: "" });
    }
  });
}

/** Startup integration supplied by a host that runs the bridge in-process (the Electron app). */
export interface AutostartHost {
  get(): Promise<boolean | null>;
  set(enabled: boolean): Promise<boolean>;
}
let autostartHost: AutostartHost | null = null;
export function setAutostartHost(host: AutostartHost | null): void {
  autostartHost = host;
}

/** Whether "Start with Windows" is on for this exe. null = not available (dev run, non-Windows). */
export function getAutostart(appExe: string | null): Promise<boolean | null> {
  return autostartHost && appExe ? autostartHost.get() : Promise.resolve(null);
}

export function setAutostart(appExe: string | null, enabled: boolean): Promise<boolean> {
  return autostartHost && appExe ? autostartHost.set(enabled) : Promise.resolve(false);
}

export type NetworkCategory = "Private" | "Public" | "DomainAuthenticated" | "Unknown";

let profileCache: { at: number; map: Record<string, NetworkCategory> } | null = null;

/** Windows network profile (Private/Public) per interface alias, cached for 30 s. */
export async function networkCategories(): Promise<Record<string, NetworkCategory>> {
  if (!isWin) return {};
  if (profileCache && Date.now() - profileCache.at < 30_000) return profileCache.map;
  const { code, stdout } = await run(ps, [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); Get-NetConnectionProfile | Select-Object InterfaceAlias,@{n='c';e={[string]$_.NetworkCategory}} | ConvertTo-Json -Compress",
  ]);
  const map: Record<string, NetworkCategory> = {};
  if (code === 0 && stdout.trim()) {
    try {
      const parsed = JSON.parse(stdout) as unknown;
      for (const p of Array.isArray(parsed) ? parsed : [parsed]) {
        const o = p as { InterfaceAlias?: string; c?: string };
        if (o.InterfaceAlias) map[o.InterfaceAlias] = (["Private", "Public", "DomainAuthenticated"].includes(o.c ?? "") ? o.c : "Unknown") as NetworkCategory;
      }
    } catch {
      /* keep empty */
    }
  }
  profileCache = { at: Date.now(), map };
  return map;
}

/** Open a URL / folder with the default handler. Callers pass only fixed, validated targets. */
export function openWithShell(target: string): Promise<boolean> {
  if (!isWin) return Promise.resolve(false);
  return new Promise(resolve => {
    try {
      const isUrl = /^(https?:|ms-settings:)/.test(target);
      const child = spawn(
        isUrl ? sys32("rundll32.exe") : path.join(process.env.SystemRoot ?? "C:\\Windows", "explorer.exe"),
        isUrl ? ["url.dll,FileProtocolHandler", target] : [target],
        { detached: true, stdio: "ignore", windowsHide: true },
      );
      child.once("error", () => resolve(false));
      child.once("spawn", () => { child.unref(); resolve(true); });
    } catch {
      resolve(false);
    }
  });
}
