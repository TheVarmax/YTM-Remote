/**
 * Same-origin artwork proxy with an in-memory cache.
 *
 * - Lets the phone read artwork pixels for the dynamic Now Playing background (canvas needs same-origin images).
 * - Caches covers so repeated renders and several phones do not refetch them.
 * Only https URLs on Google's image CDNs are fetched (no open proxy / SSRF), size and count are capped.
 */
const ALLOWED_HOST = /^(lh[3-6]\.googleusercontent\.com|yt3\.(ggpht|googleusercontent)\.com|i[0-9]?\.ytimg\.com)$/;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_ENTRIES = 300;
const MAX_TOTAL = 40 * 1024 * 1024;

interface Entry {
  body: Buffer;
  type: string;
}

export function isAllowedArtUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    return ALLOWED_HOST.test(url.hostname) ? url : null;
  } catch {
    return null;
  }
}

export class ArtCache {
  private readonly map = new Map<string, Entry>();
  private total = 0;
  private readonly inflight = new Map<string, Promise<Entry | null>>();

  async get(url: URL): Promise<Entry | null> {
    const key = url.toString();
    const hit = this.map.get(key);
    if (hit) {
      // refresh LRU position
      this.map.delete(key);
      this.map.set(key, hit);
      return hit;
    }
    const running = this.inflight.get(key);
    if (running) return running;
    const p = this.fetch(url).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private async fetch(url: URL): Promise<Entry | null> {
    try {
      const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(8000) });
      const type = res.headers.get("content-type") ?? "";
      if (!res.ok || !/^image\/(jpeg|png|webp|gif|avif)/.test(type)) return null;
      const len = Number(res.headers.get("content-length") ?? 0);
      if (len > MAX_BYTES) return null;
      const body = Buffer.from(await res.arrayBuffer());
      if (body.length > MAX_BYTES) return null;
      const entry = { body, type: type.split(";")[0]! };
      this.store(url.toString(), entry);
      return entry;
    } catch {
      return null;
    }
  }

  private store(key: string, entry: Entry): void {
    this.map.set(key, entry);
    this.total += entry.body.length;
    while (this.map.size > MAX_ENTRIES || this.total > MAX_TOTAL) {
      const oldest = this.map.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.total -= this.map.get(oldest)!.body.length;
      this.map.delete(oldest);
    }
  }
}
