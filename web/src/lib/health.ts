import type { AppState } from "./store";

export interface Health {
  label: string;
  tone: "ok" | "warn" | "bad";
  /** True when the displayed player state may be outdated (controls are disabled). */
  stale: boolean;
  /** Short explanation shown when something is wrong. */
  hint: string | null;
}

export function health(s: AppState): Health {
  if (s.conn === "connecting" || s.conn === "idle") return { label: "Connecting", tone: "warn", stale: true, hint: null };
  if (s.conn === "reconnecting") return { label: "Reconnecting", tone: "warn", stale: true, hint: "Reconnecting to your PC…" };
  if (s.conn === "disconnected")
    return { label: "Offline", tone: "bad", stale: true, hint: "Can't reach your PC. Check the Wi-Fi and that YTM Remote is running." };
  switch (s.status?.companion) {
    case "connected":
      return { label: "Connected", tone: "ok", stale: false, hint: null };
    case "offline":
      return { label: "YouTube Music closed", tone: "bad", stale: true, hint: "Open YouTube Music Desktop on your PC." };
    case "auth_required":
    case "authorizing":
      return { label: "Needs permission", tone: "bad", stale: true, hint: "Open YTM Remote on your PC to allow access to YouTube Music Desktop." };
    default:
      return { label: "Connecting", tone: "warn", stale: true, hint: null };
  }
}
