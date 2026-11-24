import { useCallback, useEffect, useRef, useState } from "react";
import type { AdminStatus } from "../../../src/shared/admin";

export type { AdminStatus };

export async function post<T = Record<string, unknown>>(path: string, body: unknown = {}): Promise<{ ok: boolean; data: T }> {
  try {
    const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { ok: res.ok, data: (await res.json().catch(() => ({}))) as T };
  } catch {
    return { ok: false, data: { message: "YTM Remote is not responding" } as T };
  }
}

export async function del(path: string): Promise<boolean> {
  try {
    const res = await fetch(path, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: "{}" });
    return res.ok;
  } catch {
    return false;
  }
}

/** Polls /api/admin/status. Faster while something is in progress (authorization, pairing). */
export function useStatus(): { status: AdminStatus | null; offline: boolean; refresh: () => Promise<void> } {
  const [status, setStatus] = useState<AdminStatus | null>(null);
  const [offline, setOffline] = useState(false);
  const busy = useRef(false);

  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const res = await fetch("/api/admin/status", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      setStatus((await res.json()) as AdminStatus);
      setOffline(false);
    } catch {
      setOffline(true);
    } finally {
      busy.current = false;
    }
  }, []);

  const fast = !!status && (status.auth.phase === "requesting_code" || status.auth.phase === "waiting_approval" || status.pairingRequests.length > 0);
  useEffect(() => {
    const first = setTimeout(() => void refresh(), 0);
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, fast ? 800 : 2000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [refresh, fast]);

  return { status, offline, refresh };
}

export function artUrl(url: string | null): string | null {
  return url ? `/api/art?u=${encodeURIComponent(url)}` : null;
}

export function timeAgo(ts: number | null): string {
  if (!ts) return "never";
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(ts).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
