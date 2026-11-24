import { APP_VERSION } from "../version";
/**
 * Minimal REST client for YTMDesktop Companion Server API v1.
 * Verified against YTMDesktop 2.1.0: the token goes into the Authorization header as-is
 * (no "Bearer" prefix), successful commands return 204 with an empty body.
 */

export const APP_ID = "ytmremote";
export const APP_NAME = "YTM Remote";
/** Companion requires a semver appVersion; development runs report e.g. 2.0.0-dev. */
const COMPANION_APP_VERSION = APP_VERSION.replace(/-dev$/, "");

export class CompanionUnreachableError extends Error {
  constructor(message = "Companion Server is not reachable") {
    super(message);
    this.name = "CompanionUnreachableError";
  }
}

export class CompanionHttpError extends Error {
  constructor(
    readonly status: number,
    /** Companion / Fastify error code, e.g. AUTHORIZATION_DENIED, FST_ERR_VALIDATION, UNAUTHORIZED. */
    readonly code: string,
    message: string,
    /** For 429: how long to wait before the next request. */
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = "CompanionHttpError";
  }
}

export type CommandBody = { command: string; data?: unknown };

function parseRetryAfter(headers: Headers): number | null {
  const ra = headers.get("retry-after");
  if (ra && /^\d+(\.\d+)?$/.test(ra)) return Math.ceil(Number(ra) * 1000);
  const reset = headers.get("x-ratelimit-reset");
  if (reset && /^\d+(\.\d+)?$/.test(reset)) return Math.ceil(Number(reset) * 1000);
  return null;
}

export class CompanionRest {
  constructor(
    private readonly baseUrl: string,
    private readonly getToken: () => string | null,
  ) {}

  private async request(
    method: "GET" | "POST",
    path: string,
    opts: { body?: unknown; auth?: boolean; timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<unknown> {
    const headers: Record<string, string> = {};
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    if (opts.auth !== false) {
      const token = this.getToken();
      if (!token) throw new CompanionHttpError(401, "UNAUTHORIZED", "No Companion token");
      headers["Authorization"] = token;
    }
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? 5000);
    const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout;
    let res: Response;
    try {
      res = await fetch(this.baseUrl + path, {
        method,
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal,
      });
    } catch (err) {
      if (opts.signal?.aborted) throw new CompanionHttpError(0, "ABORTED", "Request cancelled");
      const reason = err instanceof Error && err.name === "TimeoutError" ? "timed out" : "connection failed";
      throw new CompanionUnreachableError(`Companion Server ${reason}`);
    }

    if (res.status === 204) return undefined;
    const text = await res.text().catch(() => "");
    let json: unknown = undefined;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
    }
    if (res.ok) return json;

    const obj = (json && typeof json === "object" ? json : {}) as Record<string, unknown>;
    const code =
      typeof obj.code === "string" ? obj.code : typeof obj.error === "string" ? obj.error : `HTTP_${res.status}`;
    const message = typeof obj.message === "string" ? obj.message : `Companion Server responded ${res.status}`;
    throw new CompanionHttpError(res.status, code, message, res.status === 429 ? (parseRetryAfter(res.headers) ?? 1000) : null);
  }

  /** `GET /metadata` — outside /api/v1, no token needed. */
  async metadata(): Promise<{ apiVersions: string[] }> {
    const json = (await this.request("GET", "/metadata", { auth: false, timeoutMs: 3000 })) as { apiVersions?: unknown };
    const versions = Array.isArray(json?.apiVersions) ? json.apiVersions.filter((v): v is string => typeof v === "string") : [];
    return { apiVersions: versions };
  }

  getState(): Promise<unknown> {
    return this.request("GET", "/api/v1/state");
  }

  getPlaylists(): Promise<unknown> {
    // YTMDesktop calls YouTube Music for this, it can be slow.
    return this.request("GET", "/api/v1/playlists", { timeoutMs: 20000 });
  }

  async command(body: CommandBody): Promise<void> {
    await this.request("POST", "/api/v1/command", { body, timeoutMs: 5000 });
  }

  async requestCode(signal?: AbortSignal): Promise<string> {
    const json = (await this.request("POST", "/api/v1/auth/requestcode", {
      auth: false,
      body: { appId: APP_ID, appName: APP_NAME, appVersion: COMPANION_APP_VERSION },
      timeoutMs: 10000,
      signal,
    })) as { code?: unknown };
    if (typeof json?.code !== "string") throw new CompanionHttpError(500, "BAD_RESPONSE", "No code in response");
    return json.code;
  }

  /** Blocks until the user approves/denies in YTMDesktop (YTMDesktop gives up after 30 s). */
  async requestToken(code: string, signal?: AbortSignal): Promise<string> {
    const json = (await this.request("POST", "/api/v1/auth/request", {
      auth: false,
      body: { appId: APP_ID, code },
      timeoutMs: 60000,
      signal,
    })) as { token?: unknown };
    if (typeof json?.token !== "string") throw new CompanionHttpError(500, "BAD_RESPONSE", "No token in response");
    return json.token;
  }
}
