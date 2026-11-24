import crypto from "node:crypto";
import { RateLimiter } from "../util/rateLimiter";

/**
 * Device pairing by approval on the PC.
 *
 * 1. The phone (opened from the QR code) asks to pair and gets a random request id (kept secret on the phone)
 *    plus a short code that is shown on both screens so the user can recognise the request.
 * 2. The YTM Remote window on the PC shows the request; the user clicks Allow or Deny.
 * 3. The phone polls with its request id; after approval it receives its device cookie exactly once.
 *
 * Approval happens only through the loopback-only admin API, so physical access to the PC is the confirmation.
 */
export const REQUEST_TTL_MS = 3 * 60 * 1000;
export const MAX_PENDING = 5;

export interface PairRequest {
  id: string;
  shortCode: string;
  name: string;
  userAgent: string;
  ip: string;
  createdAt: number;
  expiresAt: number;
  state: "pending" | "approved" | "denied";
}

export interface PublicPairRequest {
  id: string;
  shortCode: string;
  name: string;
  kind: string;
  ip: string;
  createdAt: number;
  expiresAt: number;
}

export type PollResult =
  | { state: "pending"; shortCode: string; expiresAt: number }
  | { state: "approved"; name: string }
  | { state: "denied" }
  | { state: "expired" };

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function deviceKind(userAgent: string): string {
  if (/iPad/.test(userAgent)) return "iPad";
  if (/iPhone/.test(userAgent)) return "iPhone";
  if (/Android/.test(userAgent)) return /Mobile/.test(userAgent) ? "Android phone" : "Android tablet";
  if (/Macintosh/.test(userAgent)) return "Mac or iPad";
  if (/Windows/.test(userAgent)) return "Windows PC";
  return "Unknown device";
}

export class PairingManager {
  private readonly requests = new Map<string, PairRequest>();
  private readonly ipLimiter: RateLimiter;

  constructor(private readonly now: () => number = Date.now) {
    this.ipLimiter = new RateLimiter(10, 10 * 60 * 1000, now);
  }

  private prune(): void {
    const t = this.now();
    for (const [id, r] of this.requests) {
      // Keep finished requests for a minute so the phone can still learn the outcome.
      if (r.expiresAt + 60_000 < t) this.requests.delete(id);
    }
  }

  /** Create a pairing request from a phone. */
  request(
    name: string,
    userAgent: string,
    ip: string,
  ): { ok: true; id: string; shortCode: string; expiresAt: number } | { ok: false; reason: "rate_limited" | "busy" } {
    this.prune();
    if (!this.ipLimiter.hit(ip)) return { ok: false, reason: "rate_limited" };
    const pending = [...this.requests.values()].filter(r => r.state === "pending" && r.expiresAt > this.now());
    if (pending.length >= MAX_PENDING) return { ok: false, reason: "busy" };
    const id = crypto.randomBytes(24).toString("base64url");
    const shortCode = Array.from(crypto.randomBytes(4), b => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
    const createdAt = this.now();
    const req: PairRequest = {
      id,
      shortCode,
      name: name.trim().slice(0, 40) || "Phone",
      userAgent: userAgent.slice(0, 300),
      ip,
      createdAt,
      expiresAt: createdAt + REQUEST_TTL_MS,
      state: "pending",
    };
    this.requests.set(id, req);
    return { ok: true, id, shortCode, expiresAt: req.expiresAt };
  }

  /** Pending requests for the PC UI (the admin API that exposes them is loopback-only). */
  pending(): PublicPairRequest[] {
    this.prune();
    const t = this.now();
    return [...this.requests.values()]
      .filter(r => r.state === "pending" && r.expiresAt > t)
      .map(r => ({
        id: r.id,
        shortCode: r.shortCode,
        name: r.name,
        kind: deviceKind(r.userAgent),
        ip: r.ip,
        createdAt: r.createdAt,
        expiresAt: r.expiresAt,
      }));
  }

  decide(id: string, approve: boolean): PairRequest | null {
    const r = this.requests.get(id);
    if (!r || r.state !== "pending" || r.expiresAt <= this.now()) return null;
    r.state = approve ? "approved" : "denied";
    return r;
  }

  /**
   * Phone polling. An approved request is consumed by the first poll so the
   * device credential is handed out exactly once.
   */
  poll(id: string): { result: PollResult; consume?: PairRequest } {
    const r = this.requests.get(id);
    if (!r) return { result: { state: "expired" } };
    if (r.state === "approved") {
      this.requests.delete(id);
      return { result: { state: "approved", name: r.name }, consume: r };
    }
    if (r.state === "denied") return { result: { state: "denied" } };
    if (r.expiresAt <= this.now()) return { result: { state: "expired" } };
    return { result: { state: "pending", shortCode: r.shortCode, expiresAt: r.expiresAt } };
  }
}
