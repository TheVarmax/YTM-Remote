import { CompanionHttpError } from "./rest";

/**
 * Serialises commands to YTMDesktop and paces them to its rate limit
 * (2 commands per second per token in YTMDesktop 2.1.0).
 *
 * - Commands run strictly in order, one at a time.
 * - Jobs with the same `coalesceKey` (setVolume, seekTo) replace a still-pending job,
 *   so the latest value is always the one that gets sent.
 * - A 429 response means YTMDesktop did NOT execute the command, so it is retried once
 *   after the advertised delay. Any other failure is reported, never retried.
 */
export class SchedulerError extends Error {
  constructor(readonly code: "busy" | "superseded", message: string) {
    super(message);
  }
}

interface Job {
  run: () => Promise<void>;
  coalesceKey: string | null;
  enqueuedAt: number;
  retried: boolean;
  resolve: () => void;
  reject: (err: unknown) => void;
}

export interface SchedulerOptions {
  maxPerWindow?: number;
  windowMs?: number;
  maxQueue?: number;
  maxWaitMs?: number;
  now?: () => number;
}

export class CommandScheduler {
  private readonly queue: Job[] = [];
  private readonly sentAt: number[] = [];
  private running = false;
  private pausedUntil = 0;
  private timer: NodeJS.Timeout | null = null;
  private readonly maxPerWindow: number;
  private readonly windowMs: number;
  private readonly maxQueue: number;
  private readonly maxWaitMs: number;
  private readonly now: () => number;

  constructor(opts: SchedulerOptions = {}) {
    this.maxPerWindow = opts.maxPerWindow ?? 2;
    this.windowMs = opts.windowMs ?? 1050; // small margin over YTMDesktop's 1000 ms window
    this.maxQueue = opts.maxQueue ?? 8;
    this.maxWaitMs = opts.maxWaitMs ?? 4000;
    this.now = opts.now ?? Date.now;
  }

  get pending(): number {
    return this.queue.length;
  }

  enqueue(run: () => Promise<void>, coalesceKey: string | null = null): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (coalesceKey) {
        const idx = this.queue.findIndex(j => j.coalesceKey === coalesceKey);
        if (idx >= 0) {
          const [old] = this.queue.splice(idx, 1);
          old!.reject(new SchedulerError("superseded", "Replaced by a newer value"));
        }
      }
      if (this.queue.length >= this.maxQueue) {
        reject(new SchedulerError("busy", "Too many commands in flight, try again"));
        return;
      }
      this.queue.push({ run, coalesceKey, enqueuedAt: this.now(), retried: false, resolve, reject });
      this.pump();
    });
  }

  /** Drop everything that has not been sent yet (e.g. when YTMDesktop goes offline). */
  clear(reason: Error): void {
    for (const job of this.queue.splice(0)) job.reject(reason);
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.clear(new SchedulerError("busy", "Bridge is shutting down"));
  }

  private delayUntilSlot(): number {
    const now = this.now();
    while (this.sentAt.length && now - this.sentAt[0]! >= this.windowMs) this.sentAt.shift();
    let wait = Math.max(0, this.pausedUntil - now);
    if (this.sentAt.length >= this.maxPerWindow) {
      wait = Math.max(wait, this.sentAt[0]! + this.windowMs - now);
    }
    return wait;
  }

  private pump(): void {
    if (this.running || this.timer || this.queue.length === 0) return;
    const wait = this.delayUntilSlot();
    if (wait > 0) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.pump();
      }, wait);
      return;
    }
    void this.runNext();
  }

  private async runNext(): Promise<void> {
    const job = this.queue.shift();
    if (!job) return;
    if (this.now() - job.enqueuedAt > this.maxWaitMs) {
      job.reject(new SchedulerError("busy", "Command expired before it could be sent"));
      this.pump();
      return;
    }
    this.running = true;
    this.sentAt.push(this.now());
    try {
      await job.run();
      job.resolve();
    } catch (err) {
      if (err instanceof CompanionHttpError && err.status === 429 && !job.retried) {
        job.retried = true;
        this.pausedUntil = this.now() + (err.retryAfterMs ?? 1000);
        this.queue.unshift(job);
      } else {
        if (err instanceof CompanionHttpError && err.status === 429) {
          this.pausedUntil = this.now() + (err.retryAfterMs ?? 1000);
        }
        job.reject(err);
      }
    } finally {
      this.running = false;
      this.pump();
    }
  }
}
