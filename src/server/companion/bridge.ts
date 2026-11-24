import { EventEmitter } from "node:events";
import { io, type Socket } from "socket.io-client";
import type {
  BridgeStatus,
  CommandResult,
  CompanionStatus,
  PlayerSnapshot,
  Playlist,
  PlaylistsSnapshot,
} from "../../shared/protocol";
import type { Logger } from "../util/logger";
import type { SecretStore } from "../util/secretStore";
import { CommandScheduler, SchedulerError } from "./commandScheduler";
import { QUEUE_EDIT_COMMANDS, translateCommand, type ValidCommand } from "./commands";
import { normalizePlaylists, normalizeState } from "./normalize";
import { CompanionHttpError, CompanionRest, CompanionUnreachableError } from "./rest";

export type AuthPhase = "idle" | "requesting_code" | "waiting_approval" | "success" | "failed" | "cancelled";

export interface AuthFlowStatus {
  phase: AuthPhase;
  /** 4-digit code that YTMDesktop also shows in its approval window. Not a long-lived secret. */
  code: string | null;
  message: string | null;
}

export interface BridgeOptions {
  companionUrl: string;
  secretStore: SecretStore;
  logger: Logger;
  /** Minimum spacing of REST GET /state calls (YTMDesktop allows 1 per 5 s). */
  stateMinIntervalMs?: number;
  /** Minimum spacing of GET /playlists calls (YTMDesktop allows 1 per 30 s). */
  playlistsMinIntervalMs?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  scheduler?: CommandScheduler;
}

type BridgeEvents = {
  status: [BridgeStatus];
  state: [PlayerSnapshot | null];
  playlists: [PlaylistsSnapshot];
  auth: [AuthFlowStatus];
};

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/**
 * Owns the connection to YTMDesktop: token, REST, Socket.IO realtime, reconnection,
 * playlists cache and command execution. YTMDesktop is the single source of truth;
 * this class only mirrors what it reports.
 */
export class CompanionBridge extends EventEmitter<BridgeEvents> {
  private token: string | null = null;
  private readonly rest: CompanionRest;
  private readonly scheduler: CommandScheduler;
  private readonly log: Logger;
  private socket: Socket | null = null;
  private generation = 0;
  private attempt = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private resyncTimer: NodeJS.Timeout | null = null;
  private lastStateFetchAt = 0;
  private lastPlaylistsFetchAt = 0;
  private stopped = false;
  private authAbort: AbortController | null = null;
  private authPromise: Promise<void> | null = null;
  private cancelSelection: (() => void) | null = null;
  private playbackIntent = 0;

  status: BridgeStatus = { companion: "starting", detail: null, queueEditSupported: null };
  state: PlayerSnapshot | null = null;
  playlists: PlaylistsSnapshot = { items: [], fetchedAt: null, loading: false, error: null };
  auth: AuthFlowStatus = { phase: "idle", code: null, message: null };

  constructor(private readonly opts: BridgeOptions) {
    super();
    this.log = opts.logger.child("companion");
    this.rest = new CompanionRest(opts.companionUrl, () => this.token);
    this.scheduler = opts.scheduler ?? new CommandScheduler();
  }

  get hasToken(): boolean {
    return this.token !== null;
  }

  async start(): Promise<void> {
    try {
      this.token = await this.opts.secretStore.load();
    } catch (err) {
      this.log.error("Could not read stored Companion token, authorization required", err);
      this.token = null;
    }
    if (!this.token) {
      this.setStatus("auth_required", "Authorize YTM Remote in YTMDesktop from the admin page");
      return;
    }
    this.connectSoon(0);
  }

  async stop(): Promise<void> {
    this.cancelSelection?.();
    this.stopped = true;
    this.generation++;
    this.authAbort?.abort();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.resyncTimer) clearTimeout(this.resyncTimer);
    this.teardownSocket();
    this.scheduler.dispose();
  }

  // ---------------------------------------------------------------- status

  private setStatus(companion: CompanionStatus, detail: string | null = null): void {
    if (companion !== "connected") this.cancelSelection?.();
    if (this.status.companion === companion && this.status.detail === detail) return;
    this.status = { ...this.status, companion, detail };
    this.log.info(`status → ${companion}${detail ? ` (${detail})` : ""}`);
    this.emit("status", this.status);
  }

  private setQueueEditSupported(value: boolean): void {
    if (this.status.queueEditSupported === value) return;
    this.status = { ...this.status, queueEditSupported: value };
    this.emit("status", this.status);
  }

  private applyState(raw: unknown): void {
    const snapshot = normalizeState(raw);
    if (!snapshot) {
      this.log.warn("Ignoring state payload that does not match Companion API v1");
      return;
    }
    this.state = snapshot;
    this.emit("state", snapshot);
  }

  private setPlaylists(patch: Partial<PlaylistsSnapshot>): void {
    this.playlists = { ...this.playlists, ...patch };
    this.emit("playlists", this.playlists);
  }

  // ------------------------------------------------------------ connection

  private connectSoon(delayMs: number): void {
    if (this.stopped) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const gen = ++this.generation;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connectCycle(gen);
    }, delayMs);
  }

  private backoffDelay(): number {
    const base = this.opts.backoffBaseMs ?? 1000;
    const max = this.opts.backoffMaxMs ?? 30000;
    const exp = Math.min(max, base * 2 ** Math.min(this.attempt, 10));
    const jitter = exp * 0.2 * (Math.random() * 2 - 1);
    this.attempt++;
    return Math.max(base, Math.round(exp + jitter));
  }

  private scheduleRetry(status: CompanionStatus, detail: string): void {
    this.setStatus(status, detail);
    this.connectSoon(this.backoffDelay());
  }

  private async fetchState(): Promise<void> {
    const minGap = this.opts.stateMinIntervalMs ?? 5200;
    const wait = this.lastStateFetchAt + minGap - Date.now();
    if (wait > 0) await sleep(wait);
    this.lastStateFetchAt = Date.now();
    this.applyState(await this.rest.getState());
  }

  private async connectCycle(gen: number): Promise<void> {
    if (gen !== this.generation || this.stopped) return;
    if (!this.token) {
      this.setStatus("auth_required", "Authorize YTM Remote in YTMDesktop from the admin page");
      return;
    }
    this.teardownSocket();
    if (this.status.companion !== "offline") {
      this.setStatus(this.state ? "reconnecting" : "connecting");
    }

    try {
      const meta = await this.rest.metadata();
      if (!meta.apiVersions.includes("v1")) {
        this.scheduleRetry("offline", "This YTMDesktop version does not offer Companion API v1");
        return;
      }
    } catch {
      if (gen !== this.generation) return;
      this.scheduleRetry(
        "offline",
        "YTMDesktop is not running, or its Companion Server is disabled (Settings → Integrations)",
      );
      return;
    }
    if (gen !== this.generation) return;

    try {
      await this.fetchState();
    } catch (err) {
      if (gen !== this.generation) return;
      if (err instanceof CompanionHttpError && err.status === 401) return this.handleUnauthorized();
      if (err instanceof CompanionHttpError && err.status === 429) {
        this.setStatus("reconnecting", "Rate limited by YTMDesktop, retrying");
        this.connectSoon(err.retryAfterMs ?? 5000);
        return;
      }
      this.scheduleRetry("reconnecting", "Could not read player state");
      return;
    }
    if (gen !== this.generation) return;
    this.openSocket(gen);
  }

  private openSocket(gen: number): void {
    const socket = io(`${this.opts.companionUrl}/api/v1/realtime`, {
      transports: ["websocket"],
      auth: { token: this.token },
      reconnection: false, // reconnection is driven by connectCycle (single code path, no duplicate handlers)
      timeout: 8000,
      forceNew: true,
    });
    this.socket = socket;

    socket.on("connect", () => {
      if (gen !== this.generation) return;
      this.attempt = 0;
      this.setStatus("connected");
      // Close the small gap between the REST snapshot and the socket subscription.
      this.scheduleResync();
      if (this.playlists.fetchedAt === null && !this.playlists.loading) void this.refreshPlaylists();
    });
    socket.on("state-update", (payload: unknown) => {
      if (gen === this.generation) this.applyState(payload);
    });
    socket.on("playlist-created", (payload: unknown) => {
      if (gen !== this.generation) return;
      const [created] = normalizePlaylists([payload]);
      if (created && !this.playlists.items.some(p => p.id === created.id)) {
        this.setPlaylists({ items: [created, ...this.playlists.items] });
      }
    });
    socket.on("playlist-deleted", (payload: unknown) => {
      if (gen !== this.generation || typeof payload !== "string") return;
      this.setPlaylists({ items: this.playlists.items.filter(p => p.id !== payload) });
    });
    socket.on("connect_error", (err: Error) => {
      if (gen !== this.generation) return;
      this.log.warn("Realtime connection failed", { message: err.message });
      // An auth failure surfaces here as a middleware error; connectCycle re-checks via REST (401 → auth_required).
      this.scheduleRetry("reconnecting", "Realtime connection failed");
    });
    socket.on("disconnect", (reason: string) => {
      if (gen !== this.generation) return;
      this.log.warn("Realtime connection lost", { reason });
      // "io server disconnect" is what YTMDesktop does when the token is revoked.
      this.scheduleRetry("reconnecting", "Connection to YTMDesktop lost");
    });
  }

  private teardownSocket(): void {
    if (this.resyncTimer) clearTimeout(this.resyncTimer);
    this.resyncTimer = null;
    if (!this.socket) return;
    this.socket.removeAllListeners();
    this.socket.disconnect();
    this.socket = null;
  }

  private scheduleResync(): void {
    if (this.resyncTimer) clearTimeout(this.resyncTimer);
    const gen = this.generation;
    const minGap = this.opts.stateMinIntervalMs ?? 5200;
    const delay = Math.max(0, this.lastStateFetchAt + minGap - Date.now());
    this.resyncTimer = setTimeout(() => {
      this.resyncTimer = null;
      if (gen !== this.generation) return;
      this.fetchState().catch(err => {
        if (err instanceof CompanionHttpError && err.status === 401) this.handleUnauthorized();
      });
    }, delay);
  }

  /** Controlled re-sync (e.g. a phone came back from background): REST /state if allowed by the rate limit. */
  requestResync(): void {
    if (this.status.companion === "connected") this.scheduleResync();
    else if (this.token && (this.status.companion === "offline" || this.status.companion === "reconnecting")) {
      // A user is actively looking — try now instead of waiting for the full backoff.
      if (this.attempt > 2) {
        this.attempt = 2;
        this.connectSoon(250);
      }
    }
  }

  private handleUnauthorized(): void {
    this.log.warn("YTMDesktop rejected the stored token (revoked or invalid). Waiting for the user to re-authorize.");
    this.generation++;
    this.teardownSocket();
    this.token = null;
    this.opts.secretStore.clear().catch(() => undefined);
    this.scheduler.clear(new CompanionHttpError(401, "UNAUTHORIZED", "Authorization required"));
    this.setStatus("auth_required", "Access was revoked in YTMDesktop. Authorize again from the admin page.");
  }

  // ---------------------------------------------------------- authorization

  /** Start the Companion authorization flow. Only one flow runs at a time. */
  authorize(): Promise<void> {
    if (this.authPromise) return this.authPromise;
    this.authPromise = this.runAuthFlow().finally(() => {
      this.authPromise = null;
      this.authAbort = null;
    });
    return this.authPromise;
  }

  cancelAuthorization(): void {
    this.authAbort?.abort();
  }

  private setAuth(phase: AuthPhase, code: string | null, message: string | null): void {
    this.auth = { phase, code, message };
    this.emit("auth", this.auth);
  }

  private async runAuthFlow(): Promise<void> {
    const abort = new AbortController();
    this.authAbort = abort;
    if (!this.token) this.setStatus("authorizing", "Waiting for approval in YTMDesktop");
    this.setAuth("requesting_code", null, "Requesting a code from YTMDesktop…");
    try {
      const code = await this.rest.requestCode(abort.signal);
      this.setAuth("waiting_approval", code, "Check YTMDesktop and click Allow. The window shows the same code.");
      const token = await this.rest.requestToken(code, abort.signal);
      await this.opts.secretStore.save(token);
      this.token = token;
      this.attempt = 0;
      this.setAuth("success", null, "YTM Remote is authorized");
      this.log.info("Companion authorization succeeded; token stored with " + this.opts.secretStore.kind);
      this.connectSoon(0);
    } catch (err) {
      const message = describeAuthError(err, abort.signal.aborted);
      this.log.warn("Companion authorization did not complete", { reason: message });
      this.setAuth(abort.signal.aborted ? "cancelled" : "failed", null, message);
      if (!this.token) this.setStatus("auth_required", "Authorization required");
    }
  }

  /** Forget the Companion token (admin "Disconnect"). */
  async forgetToken(): Promise<void> {
    this.generation++;
    this.teardownSocket();
    this.token = null;
    await this.opts.secretStore.clear();
    this.setStatus("auth_required", "Authorization removed. Authorize again from the admin page.");
  }

  // -------------------------------------------------------------- playlists

  async refreshPlaylists(): Promise<CommandResult> {
    if (!this.token || this.status.companion !== "connected") {
      return { ok: false, error: "companion_offline", message: "YTMDesktop is not connected" };
    }
    const minGap = this.opts.playlistsMinIntervalMs ?? 30500;
    const wait = this.lastPlaylistsFetchAt + minGap - Date.now();
    if (wait > 0) {
      return { ok: false, error: "rate_limited", message: `Playlists can be refreshed again in ${Math.ceil(wait / 1000)} s` };
    }
    if (this.playlists.loading) return { ok: true };
    this.lastPlaylistsFetchAt = Date.now();
    this.setPlaylists({ loading: true, error: null });
    try {
      const items: Playlist[] = normalizePlaylists(await this.rest.getPlaylists());
      this.setPlaylists({ items, fetchedAt: Date.now(), loading: false, error: null });
      return { ok: true };
    } catch (err) {
      const message =
        err instanceof CompanionHttpError && err.code === "YOUTUBE_MUSIC_TIME_OUT"
          ? "YouTube Music did not answer in time"
          : err instanceof CompanionHttpError && err.status === 429
            ? "Rate limited by YTMDesktop, try again in 30 s"
            : "Could not load playlists";
      if (err instanceof CompanionHttpError && err.status === 401) this.handleUnauthorized();
      this.setPlaylists({ loading: false, error: message });
      return { ok: false, error: "companion_error", message };
    }
  }

  // --------------------------------------------------------------- commands

  async sendCommand(cmd: ValidCommand): Promise<CommandResult> {
    if (!this.token) return { ok: false, error: "auth_required", message: "YTM Remote is not authorized in YTMDesktop" };
    if (this.status.companion !== "connected") {
      return { ok: false, error: "companion_offline", message: "YTMDesktop is not connected" };
    }
    if (QUEUE_EDIT_COMMANDS.has(cmd.type) && this.status.queueEditSupported === false) {
      return { ok: false, error: "unsupported", message: "Queue editing needs YTMDesktop 2.1.0 or newer" };
    }
    const t = translateCommand(cmd, this.state);
    if (!t.ok) return t.result;

    const select = cmd.type === "changeVideo" || cmd.type === "playQueueIndex";
    if (select || ["play", "pause", "playPause", "next", "previous"].includes(cmd.type)) {
      this.playbackIntent++;
      this.cancelSelection?.();
    }
    const intent = this.playbackIntent;
    const generation = this.generation;
    let resumeSelection = false;
    const started = Date.now();
    try {
      await this.scheduler.enqueue(() => {
        resumeSelection = select && this.state?.trackState !== "playing" && this.state?.trackState !== "buffering";
        return this.rest.command(t.body);
      }, t.coalesceKey);
      if (select && resumeSelection && intent === this.playbackIntent && generation === this.generation) {
        this.ensureSelectionPlays(cmd, intent, generation);
      }
      if (QUEUE_EDIT_COMMANDS.has(cmd.type)) this.setQueueEditSupported(true);
      this.log.debug(`command ${cmd.type} accepted in ${Date.now() - started} ms`);
      return { ok: true };
    } catch (err) {
      return this.commandError(cmd, err);
    }
  }

  private ensureSelectionPlays(
    cmd: Extract<ValidCommand, { type: "changeVideo" | "playQueueIndex" }>,
    intent: number,
    generation: number,
  ): void {
    const current = () => !this.stopped && this.token !== null && this.status.companion === "connected" &&
      intent === this.playbackIntent && generation === this.generation;
    const matches = (state: PlayerSnapshot | null) => !!state?.video && (cmd.videoId
      ? state.video.videoId === cmd.videoId
      : cmd.type === "changeVideo" && state.playlistId === cmd.playlistId);
    const needsPlay = (state: PlayerSnapshot | null) => matches(state) && !state?.adPlaying &&
      (state?.trackState === "paused" || state?.trackState === "unknown");
    let settle: NodeJS.Timeout | undefined;
    const cancel = () => {
      clearTimeout(deadline);
      clearTimeout(settle);
      this.off("state", observe);
      if (this.cancelSelection === cancel) this.cancelSelection = null;
    };
    const observe = (state: PlayerSnapshot | null) => {
      if (!current() || (matches(state) && state?.trackState === "playing")) return cancel();
      if (!needsPlay(state)) {
        clearTimeout(settle);
        settle = undefined;
      } else if (!settle) {
        // Give Companion a moment to autoplay normally. Only issue play for the confirmed selection.
        settle = setTimeout(() => {
          cancel();
          void this.scheduler.enqueue(async () => {
            if (current() && needsPlay(this.state)) await this.rest.command({ command: "play" });
          }).catch(err => { this.commandError(cmd, err); });
        }, 450);
      }
    };
    const deadline = setTimeout(cancel, 8000);
    this.cancelSelection = cancel;
    this.on("state", observe);
    observe(this.state);
  }

  private commandError(cmd: ValidCommand, err: unknown): CommandResult {
    if (err instanceof SchedulerError) return { ok: false, error: err.code, message: err.message };
    if (err instanceof CompanionUnreachableError) {
      // Not retried: the command may or may not have been executed.
      this.requestResync();
      return { ok: false, error: "companion_offline", message: "YTMDesktop did not respond" };
    }
    if (err instanceof CompanionHttpError) {
      if (err.status === 401) {
        this.handleUnauthorized();
        return { ok: false, error: "auth_required", message: "Authorization in YTMDesktop was revoked" };
      }
      if (err.status === 429) return { ok: false, error: "rate_limited", message: "Too many commands, slow down" };
      if (err.status === 400 && err.code === "FST_ERR_VALIDATION") {
        // Older YTMDesktop versions reject commands they do not know with a schema validation error.
        if (QUEUE_EDIT_COMMANDS.has(cmd.type)) this.setQueueEditSupported(false);
        return { ok: false, error: "unsupported", message: "This command is not supported by your YTMDesktop version" };
      }
      if (err.status === 400) return { ok: false, error: "invalid", message: err.message };
      this.log.warn(`command ${cmd.type} failed`, { status: err.status, code: err.code });
      return { ok: false, error: "companion_error", message: err.message };
    }
    this.log.error(`command ${cmd.type} failed unexpectedly`, err);
    return { ok: false, error: "companion_error", message: "Unexpected error" };
  }
}

function describeAuthError(err: unknown, aborted: boolean): string {
  if (aborted) return "Authorization cancelled";
  if (err instanceof CompanionUnreachableError) return "YTMDesktop is not running or the Companion Server is disabled";
  if (err instanceof CompanionHttpError) {
    switch (err.code) {
      case "AUTHORIZATION_DISABLED":
        return 'Enable "Companion authorization" in YTMDesktop → Settings → Integrations, then try again (it switches itself off after a few minutes)';
      case "AUTHORIZATION_DENIED":
        return "Denied in YTMDesktop, or not approved within 30 seconds";
      case "AUTHORIZATION_INVALID":
        return "The code expired. Try again";
      case "AUTHORIZATION_TOO_MANY":
        return "Too many apps are asking for authorization right now. Try again later";
      case "AUTHORIZATION_TIME_OUT":
        return "YTMDesktop could not create a code. Try again";
      default:
        if (err.status === 429) return "Too many attempts. Wait a minute and try again";
        return `YTMDesktop refused the request (${err.code})`;
    }
  }
  return "Unexpected error during authorization";
}
