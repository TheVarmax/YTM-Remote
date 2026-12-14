import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";

type Action = "check" | "repair" | "remove";
type Result = "configured" | "missing" | "blocked" | "failed" | "busy";
let busy = false;

export function firewallScript(exe: string, action: Action, port: number): string {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid port");
  const id = createHash("sha256").update(exe.toLowerCase()).digest("hex").slice(0, 20);
  // Only the executable path is variable text. Decode it as data, never PowerShell source.
  return `
$ErrorActionPreference = 'Stop'
$exe = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${Buffer.from(exe, "utf16le").toString("base64")}'))
$name = 'YTM Remote - Private LAN - ${id}'
$policy = New-Object -ComObject HNetCfg.FwPolicy2
$rules = $policy.Rules
$port = '${port >= 8765 && port <= 8774 ? "8765-8774" : port}'
$action = '${action}'
if ($action -eq 'check') {
  $found = $false
  foreach ($r in $rules) {
    if (!$r.Enabled -or $r.Direction -ne 1 -or !($r.Profiles -band 2) -or $r.ApplicationName -ne $exe) { continue }
    if ($r.Action -eq 0 -and $r.Protocol -in 6,256) { exit 3 }
    if ($r.Name -eq $name -and $r.Action -eq 1 -and $r.Protocol -eq 6 -and $r.Profiles -eq 2 -and
        $r.RemoteAddresses -eq 'LocalSubnet' -and $r.LocalPorts -eq $port) { $found = $true }
  }
  if (!$found) { exit 2 }
  exit 0
}
if ($action -eq 'remove') {
  $rules.Remove($name)
  exit 0
}
$r = New-Object -ComObject HNetCfg.FWRule
$r.Name = $name
$r.ApplicationName = $exe
$r.Direction = 1
$r.Protocol = 6
$r.LocalPorts = $port
$r.RemoteAddresses = 'LocalSubnet'
$r.Profiles = 2
$r.Action = 1
$r.Enabled = $true
$rules.Remove($name)
$rules.Add($r)
exit 0
`;
}

export async function firewall(action: Action, port: number): Promise<Result> {
  if (process.platform !== "win32" || path.basename(process.execPath) !== "YTM Remote.exe") return "failed";
  if (busy) return "busy";
  busy = true;
  try {
    const ps = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const script = firewallScript(process.execPath, action, port);
    const command = action === "check" ? script :
      `$ErrorActionPreference='Stop'; $p=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, "utf16le").toString("base64")}'; exit $p.ExitCode`;
    return await new Promise<Result>(resolve => {
      execFile(ps, ["-NoProfile", "-NonInteractive", "-Command", command],
        { windowsHide: true, cwd: path.dirname(ps), timeout: 120000 }, err => {
          if (!err) resolve("configured");
          else if (action === "check" && err.code === 2) resolve("missing");
          else if (action === "check" && err.code === 3) resolve("blocked");
          else resolve("failed");
        });
    });
  } finally {
    busy = false;
  }
}
