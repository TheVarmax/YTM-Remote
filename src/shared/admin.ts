import type { BridgeStatus } from "./protocol";

/** Shape of GET /api/admin/status, consumed by the desktop UI in the Electron app. */
export interface AdminStatus {
  version: string;
  restartSupported: boolean;
  firewallSupported: boolean;
  server: { port: number; secure: boolean; startedAt: number };
  player: BridgeStatus;
  track: { title: string; author: string; artwork: string | null; playing: boolean } | null;
  phoneUrl: string | null;
  qrSvg: string | null;
  addresses: {
    address: string;
    interfaceName: string;
    likelyPhysical: boolean;
    category: string | null;
    url: string;
    selected: boolean;
  }[];
  mdnsUrl: string;
  pairingRequests: { id: string; shortCode: string; name: string; kind: string; ip: string; createdAt: number; expiresAt: number }[];
  devices: {
    id: string;
    name: string;
    kind: string;
    createdAt: number;
    lastSeenAt: number | null;
    lastIp: string | null;
    connected: boolean;
  }[];
  connectedCount: number;
  settings: {
    port: number;
    preferredAddress: string | null;
    searchEnabled: boolean;
    autostart: boolean | null;
    desktop: { startMinimized: boolean; closeToTray: boolean; minimizeToTray: boolean; theme: "system" | "dark" | "light" };
  };
  diagnostics: {
    dataDir: string;
    logDir: string;
    runtime: string;
    pid: number;
    uptimeSeconds: number;
  };
}
