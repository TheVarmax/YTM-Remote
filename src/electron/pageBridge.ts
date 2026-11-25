import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { z } from "zod";
import { translateCommand } from "./player/commands";
import { normalizeState } from "./player/normalize";
import { parseLibraryPlaylists } from "../server/library/parse";
import type { PlayerBridge, PlayerEvents } from "../server/playerBridge";
import { parseAlbumResponse, parsePlaylistResponse } from "../server/search/ytmSearch";
import { ALBUM_ID_RE, PLAYLIST_ID_RE, type AlbumDetails, type BridgeStatus, type ClientCommand, type CommandResult, type PlayerSnapshot, type PlaylistsSnapshot } from "../shared/protocol";
import type { Logger } from "../server/util/logger";

declare const __PAGE_ADAPTER__: string;

/**
 * Player backend for the YTM Remote app: drives the YouTube Music page in the app's own window
 * through the injected page adapter (src/electron/page-adapter.js).
 * Everything the page returns is validated here; the page is not trusted.
 */

const POLL_MS = 500;
/** A page call that takes longer is abandoned, so one stuck command never blocks the queue. */
const PAGE_TIMEOUT_MS = 12_000;
const PLAYLISTS_MIN_INTERVAL_MS = 15_000;
const PROGRESS_DRIFT_S = 0.3;
const PROGRESS_SYNC_MS = 2_000;

const Snapshot = z.object({
  ready: z.boolean(),
  signedIn: z.boolean().nullable().catch(null),
  state: z.unknown().optional(),
});
const ExecResult = z.object({
  ok: z.boolean(),
  staleQueue: z.boolean().optional(),
  message: z.string().max(300).optional(),
}).catch({ ok: false, message: "Invalid page reply" });

export class PageBridge extends EventEmitter<PlayerEvents> implements PlayerBridge {
  status: BridgeStatus = { phase: "loading", detail: "Loading YouTube Music." };
  state: PlayerSnapshot | null = null;
  playlists: PlaylistsSnapshot = { items: [], fetchedAt: null, loading: false, error: null };

  private readonly log: Logger;
  private timer: NodeJS.Timeout | null = null;
  private polling = false;
  private stopped = false;
  private queue: Promise<unknown> = Promise.resolve();
  private lastPlaylistsAt = 0;
  private sessionRevision = 0;
  private lastPublishedState: PlayerSnapshot | null = null;

  constructor(private readonly contents: () => WebContents | null, logger: Logger) {
    super();
    this.log = logger.child("page");
  }

  start(): Promise<void> {
    this.stopped = false;
    this.timer = setInterval(() => void this.poll(), POLL_MS);
    void this.poll();
    return Promise.resolve();
  }

  stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    return Promise.resolve();
  }

  /** Run code in the page with the adapter installed (re-installed after every page load). */
  private async run(expression: string): Promise<unknown> {
    const wc = this.contents();
    if (!wc || wc.isDestroyed() || !wc.getURL().startsWith("https://music.youtube.com/")) throw new Error("page not available");
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("page call timed out")), PAGE_TIMEOUT_MS);
    });
    try {
      return await Promise.race([
        wc.executeJavaScript(`(() => { if (!window.__ytmr) { ${__PAGE_ADAPTER__} } return ${expression}; })()`, true),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private setStatus(phase: BridgeStatus["phase"], detail: string | null): void {
    if (this.status.phase === phase && this.status.detail === detail) return;
    this.status = { phase, detail };
    if (phase === "sign_in_required") {
      this.sessionRevision++;
      this.lastPlaylistsAt = 0;
      this.applyState(null);
      this.playlists = { items: [], fetchedAt: null, loading: false, error: null };
      this.emit("playlists", this.playlists);
    }
    this.log.info(`player status: ${phase}`);
    this.emit("status", this.status);
  }

  private async poll(): Promise<void> {
    if (this.polling || this.stopped) return;
    this.polling = true;
    try {
      const url = this.contents()?.getURL() ?? "";
      const parsed = url.startsWith("https://accounts.google.com/") ? null
        : Snapshot.safeParse(await this.run("window.__ytmr.snapshot()"));
      if (this.stopped) return;
      if (parsed === null || (parsed.success && parsed.data.signedIn === false)) {
        this.setStatus("sign_in_required", "Sign in to YouTube Music in YTM Remote on your PC.");
        return;
      }
      const state = parsed.success && parsed.data.ready ? normalizeState(parsed.data.state) : null;
      if (!state || !parsed.success || parsed.data.signedIn !== true) {
        this.setStatus("loading", "Loading YouTube Music.");
        return;
      }
      this.applyState(state);
      this.setStatus("ready", null);
      if (this.playlists.fetchedAt === null && !this.playlists.loading) void this.refreshPlaylists();
    } catch {
      if (!this.stopped) this.setStatus("loading", "Loading YouTube Music.");
    } finally {
      this.polling = false;
    }
  }

  private applyState(next: PlayerSnapshot | null): void {
    const prev = this.lastPublishedState;
    this.state = next;
    if (next && prev) {
      const age = next.receivedAt - prev.receivedAt;
      const advancing = prev.trackState === "playing" && !prev.adPlaying;
      const expected = prev.progress + (advancing ? age / 1000 : 0);
      const strip = (s: PlayerSnapshot) => JSON.stringify({ ...s, progress: 0, receivedAt: 0 });
      if ((!advancing || age < PROGRESS_SYNC_MS) && Math.abs(next.progress - expected) < PROGRESS_DRIFT_S &&
          strip(prev) === strip(next)) return;
    }
    if (next === prev) return;
    this.lastPublishedState = next;
    this.emit("state", next);
  }

  requestResync(): void {
    void this.poll();
  }

  sendCommand(cmd: ClientCommand): Promise<CommandResult> {
    const run = this.queue.then(() => this.execute(cmd));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async execute(cmd: ClientCommand): Promise<CommandResult> {
    if (this.stopped || this.status.phase !== "ready") {
      return { ok: false, error: "player_unavailable", message: this.status.detail ?? "YouTube Music is not ready in YTM Remote" };
    }
    const translated = translateCommand(cmd, this.state);
    if (!translated.ok) return translated.result;
    try {
      const result = ExecResult.parse(await this.run(`window.__ytmr.exec(${JSON.stringify(translated.body)})`));
      setTimeout(() => void this.poll(), 150);
      if (!result.ok && result.staleQueue) {
        return { ok: false, error: "stale_queue", message: "The queue changed, refresh and try again" };
      }
      return result.ok ? { ok: true } : { ok: false, error: "player_error", message: result.message ?? "The command failed" };
    } catch {
      this.log.warn(`player command ${cmd.type} failed`);
      return { ok: false, error: "player_error", message: "YouTube Music could not complete the command" };
    }
  }

  private async browse(browseId: string): Promise<unknown> {
    if (this.stopped || this.status.phase !== "ready") throw new Error("player unavailable");
    const revision = this.sessionRevision;
    const raw = await this.run(`window.__ytmr.browse(${JSON.stringify(browseId)})`);
    if (this.stopped || revision !== this.sessionRevision) throw new Error("session changed");
    if (typeof raw !== "string" || raw.length > 20_000_000) throw new Error("invalid browse response");
    return JSON.parse(raw);
  }

  async browseAlbum(albumId: string): Promise<AlbumDetails> {
    if (!ALBUM_ID_RE.test(albumId)) throw new Error("invalid album ID");
    return parseAlbumResponse(await this.browse(albumId));
  }

  async browsePlaylist(playlistId: string): Promise<AlbumDetails> {
    if (!PLAYLIST_ID_RE.test(playlistId)) throw new Error("invalid playlist ID");
    return parsePlaylistResponse(await this.browse(`VL${playlistId}`), playlistId);
  }

  /** Library playlists (private ones included), read by the page with the signed-in session. */
  async refreshPlaylists(): Promise<CommandResult> {
    if (this.stopped || this.status.phase !== "ready") {
      return { ok: false, error: "player_unavailable", message: this.status.detail ?? "YouTube Music is not ready" };
    }
    if (Date.now() - this.lastPlaylistsAt < PLAYLISTS_MIN_INTERVAL_MS) return { ok: true };
    const revision = this.sessionRevision;
    this.lastPlaylistsAt = Date.now();
    this.playlists = { ...this.playlists, loading: true, error: null };
    this.emit("playlists", this.playlists);
    try {
      const items = parseLibraryPlaylists(await this.browse("FEmusic_liked_playlists"));
      this.playlists = { items, fetchedAt: Date.now(), loading: false, error: null };
      this.emit("playlists", this.playlists);
      return { ok: true };
    } catch {
      if (!this.stopped && revision === this.sessionRevision) {
        this.log.warn("library playlists failed");
        this.playlists = { ...this.playlists, loading: false, error: "Could not load your playlists" };
        this.emit("playlists", this.playlists);
      }
      return { ok: false, error: "player_error", message: "Could not load your playlists" };
    }
  }
}
