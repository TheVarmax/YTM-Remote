import os from "node:os";

/*
 * Host / Origin checks protecting against DNS rebinding and cross-site requests.
 * Only requests whose Host header names this machine (loopback, one of its LAN IPv4
 * addresses, <hostname>.local or a configured extra host) on the bridge port are served.
 */

const VIRTUAL_ADAPTER = /vethernet|virtualbox|vmware|hyper-v|wsl|docker|loopback|tailscale|zerotier|vpn|tap|tun/i;

export interface LanAddress {
  address: string;
  interfaceName: string;
  likelyPhysical: boolean;
}

let cache: { at: number; list: LanAddress[] } | null = null;

function isPrivateIPv4(ip: string): boolean {
  return /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
}

/** IPv4 LAN addresses of this machine, best candidates (physical, private) first. Cached for 5 s. */
export function lanAddresses(): LanAddress[] {
  if (cache && Date.now() - cache.at < 5000) return cache.list;
  const list: LanAddress[] = [];
  for (const [name, infos] of Object.entries(os.networkInterfaces())) {
    for (const info of infos ?? []) {
      if (info.family !== "IPv4" || info.internal) continue;
      if (info.address.startsWith("169.254.")) continue; // link-local, unusable
      list.push({ address: info.address, interfaceName: name, likelyPhysical: !VIRTUAL_ADAPTER.test(name) });
    }
  }
  const score = (a: LanAddress) => (a.likelyPhysical ? 0 : 2) + (isPrivateIPv4(a.address) ? 0 : 1);
  list.sort((a, b) => score(a) - score(b));
  cache = { at: Date.now(), list };
  return list;
}

export function mdnsHostname(): string {
  return `${os.hostname().split(".")[0]!.toLowerCase()}.local`;
}

const LOOPBACK_NAMES = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_NAMES.has(hostname.toLowerCase());
}

export function isLoopbackAddress(ip: string | undefined): boolean {
  if (!ip) return false;
  return ip === "::1" || /^127\./.test(ip) || /^::ffff:127\./.test(ip);
}

/** When an available interface is selected, keep loopback and accept phones only at its IPv4 address. */
export function isAllowedInterface(localAddress: string | undefined, preferred: string | null): boolean {
  return preferred === null || isLoopbackAddress(localAddress) ||
    localAddress?.replace(/^::ffff:/, "") === preferred ||
    !lanAddresses().some(address => address.address === preferred);
}

/** Split a Host header into hostname and port. Returns null for malformed values. */
export function parseHostHeader(host: string | undefined): { hostname: string; port: number | null } | null {
  if (!host || host.length > 300) return null;
  const m = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?$/i.exec(host.trim());
  if (!m) return null;
  return { hostname: m[1]!.toLowerCase(), port: m[2] ? Number(m[2]) : null };
}

export interface HostPolicy {
  port: number;
  extraHosts: string[];
}

export function isAllowedHost(hostHeader: string | undefined, policy: HostPolicy, defaultPort: number): boolean {
  const parsed = parseHostHeader(hostHeader);
  if (!parsed) return false;
  if ((parsed.port ?? defaultPort) !== policy.port) return false;
  const h = parsed.hostname;
  if (isLoopbackHostname(h)) return true;
  if (h === mdnsHostname()) return true;
  if (policy.extraHosts.some(x => x.toLowerCase() === h)) return true;
  return lanAddresses().some(a => a.address === h);
}

/** The Origin of a same-origin browser request must be exactly scheme://Host. */
export function originMatchesHost(origin: string | undefined, hostHeader: string | undefined, secure: boolean): boolean {
  if (!origin || !hostHeader) return false;
  const expected = `${secure ? "https" : "http"}://${hostHeader.toLowerCase()}`;
  return origin.toLowerCase() === expected;
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k && !(k in out)) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

export const DEVICE_COOKIE = "ytmr_device";

/** CSP for a request whose Host header has already been validated. */
export function contentSecurityPolicy(hostHeader: string, secure: boolean): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    // Artwork is loaded directly from Google's image CDNs.
    "img-src 'self' data: https://*.googleusercontent.com https://*.ggpht.com https://*.ytimg.com",
    // Explicit ws(s) origin: older WebKit versions do not treat ws: as 'self'.
    `connect-src 'self' ${secure ? "wss" : "ws"}://${hostHeader}`,
    "font-src 'self'",
    "manifest-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
