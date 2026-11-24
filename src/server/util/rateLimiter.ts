/** Simple in-memory sliding-window limiter keyed by e.g. IP address or device id. */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Records a hit and returns true when the key is still within the limit. */
  hit(key: string): boolean {
    const now = this.now();
    const list = (this.hits.get(key) ?? []).filter(t => now - t < this.windowMs);
    if (list.length >= this.max) {
      this.hits.set(key, list);
      return false;
    }
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 5000) this.prune(now);
    return true;
  }

  /** True if the key is currently blocked, without recording a hit. */
  blocked(key: string): boolean {
    const now = this.now();
    return (this.hits.get(key) ?? []).filter(t => now - t < this.windowMs).length >= this.max;
  }

  private prune(now: number): void {
    for (const [k, list] of this.hits) {
      if (list.every(t => now - t >= this.windowMs)) this.hits.delete(k);
    }
  }
}
