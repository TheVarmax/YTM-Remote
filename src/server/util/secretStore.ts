import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { hasWindowsHost, requestWindowsHost } from "./windowsHost";

/** Storage for the Companion Server token. The token never leaves the Windows machine. */
export interface SecretStore {
  readonly kind: string;
  load(): Promise<string | null>;
  save(secret: string): Promise<void>;
  clear(): Promise<void>;
}

const ENTROPY_B64 = Buffer.from("YTMRemote.companion-token.v1").toString("base64");

async function managedDpapi(operation: "protect" | "unprotect", data: string): Promise<string> {
  const result = await requestWindowsHost(operation, data);
  if (!result) throw new Error("Windows shell could not access DPAPI");
  return result;
}

/**
 * Windows DPAPI (CurrentUser scope) via the built-in Windows PowerShell 5.1,
 * which ships System.Security.Cryptography.ProtectedData. No native Node modules needed.
 * Data is exchanged over stdin/stdout only — never on the command line.
 */
function runDpapi(mode: "protect" | "unprotect", inputB64: string): Promise<string> {
  const op = mode === "protect" ? "Protect" : "Unprotect";
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.Security",
    "$inp = [Console]::In.ReadToEnd().Trim()",
    "$bytes = [Convert]::FromBase64String($inp)",
    `$ent = [Convert]::FromBase64String('${ENTROPY_B64}')`,
    `$out = [System.Security.Cryptography.ProtectedData]::${op}($bytes, $ent, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)`,
    "[Console]::Out.Write([Convert]::ToBase64String($out))",
  ].join("; ");
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const exe = path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return new Promise((resolve, reject) => {
    const child = spawn(exe, ["-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", d => (stdout += d));
    child.stderr.on("data", d => (stderr += d));
    child.on("error", reject);
    child.on("close", code => {
      if (code === 0 && stdout.trim()) resolve(stdout.trim());
      // stderr can only contain PowerShell error text; it never includes the secret itself.
      else reject(new Error(`DPAPI ${op} failed (exit ${code}): ${stderr.split("\n")[0]?.slice(0, 200) ?? ""}`));
    });
    child.stdin.end(inputB64);
  });
}

export class DpapiSecretStore implements SecretStore {
  readonly kind = "Windows DPAPI";
  constructor(private readonly file: string, private readonly dpapi = runDpapi) {}

  async load(): Promise<string | null> {
    let blob: string;
    try {
      blob = fs.readFileSync(this.file, "utf8").trim();
    } catch {
      return null;
    }
    if (!blob) return null;
    const plainB64 = await this.dpapi("unprotect", blob);
    return Buffer.from(plainB64, "base64").toString("utf8");
  }

  async save(secret: string): Promise<void> {
    const blob = await this.dpapi("protect", Buffer.from(secret, "utf8").toString("base64"));
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, blob, { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  async clear(): Promise<void> {
    fs.rmSync(this.file, { force: true });
  }
}

/** Fallback for non-Windows development machines: file readable only by the current user. */
export class PlainFileSecretStore implements SecretStore {
  readonly kind = "file (0600, non-Windows fallback)";
  constructor(private readonly file: string) {}
  async load(): Promise<string | null> {
    try {
      return fs.readFileSync(this.file, "utf8").trim() || null;
    } catch {
      return null;
    }
  }
  async save(secret: string): Promise<void> {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, secret, { mode: 0o600 });
  }
  async clear(): Promise<void> {
    fs.rmSync(this.file, { force: true });
  }
}

export class MemorySecretStore implements SecretStore {
  readonly kind = "memory";
  constructor(private value: string | null = null) {}
  async load() { return this.value; }
  async save(secret: string) { this.value = secret; }
  async clear() { this.value = null; }
}

export function createSecretStore(dir: string): SecretStore {
  return process.platform === "win32"
    ? new DpapiSecretStore(
        path.join(dir, "companion-token.dpapi"),
        hasWindowsHost() ? managedDpapi : runDpapi,
      )
    : new PlainFileSecretStore(path.join(dir, "companion-token.txt"));
}
