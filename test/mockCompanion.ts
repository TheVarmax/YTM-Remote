/**
 * Test double for the YTMDesktop Companion Server (API v1), modelled on YTMDesktop 2.1.0:
 * raw-token Authorization header, 204 for commands, Fastify-style error bodies,
 * per-route rate limits with 429 + retry-after, Socket.IO namespace /api/v1/realtime.
 * Used only by tests — never shipped or used by the production bridge.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Server } from "socket.io";

export interface MockOptions {
  /** Simulate a pre-2.1.0 YTMDesktop that rejects queueAdd/Remove/Move with FST_ERR_VALIDATION. */
  legacy?: boolean;
  commandLimitPerSec?: number;
  stateLimitMs?: number;
}

type Body = { command?: string; data?: unknown; appId?: string; code?: string };

export function sampleState() {
  return {
    player: {
      trackState: 1,
      videoProgress: 42.5,
      volume: 55,
      muted: false,
      adPlaying: false,
      queue: {
        autoplay: true,
        items: [
          { thumbnails: [{ url: "https://lh3.googleusercontent.com/a=w60-h60", width: 60, height: 60 }], title: "First", author: "A", duration: "3:00", selected: false, videoId: "aaaaaaaaaaa", counterparts: null },
          { thumbnails: [], title: "Second", author: "B", duration: "4:00", selected: true, videoId: "bbbbbbbbbbb", counterparts: null },
          null,
          { thumbnails: [], title: "Fourth", author: "D", duration: "2:30", selected: false, videoId: "ddddddddddd", counterparts: null },
        ],
        automixItems: [{ thumbnails: [], title: "Mix", author: "M", duration: "3:33", selected: false, videoId: "mmmmmmmmmmm", counterparts: null }],
        isGenerating: false,
        isInfinite: false,
        repeatMode: 0,
        selectedItemIndex: 1,
        shuffleEnabled: false,
      },
    },
    video: {
      author: "B",
      channelId: "c",
      title: "Second",
      album: "Album B",
      albumId: "MPREb_mockalbum01",
      likeStatus: 1,
      thumbnails: [{ url: "https://lh3.googleusercontent.com/b=w120-h120", width: 120, height: 120 }],
      durationSeconds: 240,
      id: "bbbbbbbbbbb",
      isLive: false,
      videoType: 0,
      metadataFilled: true,
    },
    playlistId: "PLxyz",
  };
}

export class MockCompanion {
  port = 0;
  url = "";
  authEnabled = true;
  /** What the "user" does with the next authorization window. */
  approval: "approve" | "deny" = "approve";
  approvalDelayMs = 50;
  readonly validTokens = new Set<string>();
  readonly commands: { command: string; data?: unknown }[] = [];
  state = sampleState();
  emptyPlayer = false;
  playlists = [
    { id: "PL1", title: "Chill" },
    { id: "PL2", title: "Workout" },
  ];
  stateRequests = 0;
  private codes = new Map<string, string>();
  private cmdTimes: number[] = [];
  private lastState = 0;
  private server: http.Server | null = null;
  private io: Server | null = null;
  private tokenSeq = 0;

  constructor(private readonly opts: MockOptions = {}) {}

  async start(port = 0): Promise<void> {
    this.server = http.createServer((req, res) => void this.handle(req, res));
    this.io = new Server(this.server, { transports: ["websocket"] });
    this.io.of("/api/v1/realtime").use((socket, next) => {
      const token = socket.handshake.auth?.token as string | undefined;
      if (token && this.validTokens.has(token)) next();
      else next(new Error("Authentication not provided or invalid"));
    });
    await new Promise<void>(r => this.server!.listen(port, "127.0.0.1", () => r()));
    this.port = (this.server.address() as AddressInfo).port;
    this.url = `http://127.0.0.1:${this.port}`;
  }

  async stop(): Promise<void> {
    this.io?.close();
    this.server?.closeAllConnections();
    await new Promise<void>(r => (this.server ? this.server.close(() => r()) : r()));
    this.server = null;
    this.io = null;
  }

  issueToken(): string {
    const t = `tok${++this.tokenSeq}-${"x".repeat(40)}`;
    this.validTokens.add(t);
    return t;
  }

  async revokeAll(): Promise<void> {
    this.validTokens.clear();
    const sockets = await this.io!.of("/api/v1/realtime").fetchSockets();
    for (const s of sockets) s.disconnect(true);
  }

  emitState(): void {
    this.io?.of("/api/v1/realtime").emit("state-update", this.state);
  }

  emit(event: string, payload: unknown): void {
    this.io?.of("/api/v1/realtime").emit(event, payload);
  }

  private send(res: http.ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}) {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  }

  private err(res: http.ServerResponse, status: number, code: string, message = code, headers: Record<string, string> = {}) {
    this.send(res, status, { statusCode: status, code, error: http.STATUS_CODES[status], message }, headers);
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    let body: Body;
    try {
      body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString()) as Body) : {};
    } catch {
      return this.err(res, 400, "FST_ERR_CTP_INVALID_JSON_BODY");
    }
    const authed = () => {
      const t = req.headers.authorization;
      if (!t || !this.validTokens.has(t)) {
        this.send(res, 401, { error: "UNAUTHORIZED" });
        return false;
      }
      return true;
    };

    const route = `${req.method} ${req.url}`;
    switch (route) {
      case "GET /metadata":
        return this.send(res, 200, { apiVersions: ["v1"] });
      case "POST /api/v1/auth/requestcode": {
        if (!this.authEnabled) return this.err(res, 403, "AUTHORIZATION_DISABLED");
        const code = String(1000 + this.codes.size);
        this.codes.set(code, body.appId ?? "");
        return this.send(res, 200, { code });
      }
      case "POST /api/v1/auth/request": {
        if (!this.authEnabled) return this.err(res, 403, "AUTHORIZATION_DISABLED");
        if (!body.code || this.codes.get(body.code) !== body.appId) return this.err(res, 400, "AUTHORIZATION_INVALID");
        this.codes.delete(body.code);
        await new Promise(r => setTimeout(r, this.approvalDelayMs));
        if (this.approval === "deny") return this.err(res, 403, "AUTHORIZATION_DENIED");
        this.authEnabled = false; // YTMDesktop switches authorization off after a success
        return this.send(res, 200, { token: this.issueToken() });
      }
      case "GET /api/v1/state": {
        if (!authed()) return;
        const limit = this.opts.stateLimitMs ?? 0;
        if (limit && Date.now() - this.lastState < limit) {
          return this.err(res, 429, "FST_ERR_RATE_LIMIT", "Rate limit exceeded", { "retry-after": "1" });
        }
        this.lastState = Date.now();
        this.stateRequests++;
        return this.send(res, 200, this.emptyPlayer ? { ...this.state, video: null } : this.state);
      }
      case "GET /api/v1/playlists":
        if (!authed()) return;
        return this.send(res, 200, this.playlists);
      case "POST /api/v1/command": {
        const queueCmd = ["queueAdd", "queueRemove", "queueMove"].includes(body.command ?? "");
        // Like the real server: schema validation runs before authentication.
        if (this.opts.legacy && queueCmd) return this.err(res, 400, "FST_ERR_VALIDATION", "body must match a schema in anyOf");
        if (!authed()) return;
        const now = Date.now();
        this.cmdTimes = this.cmdTimes.filter(t => now - t < 1000);
        if (this.cmdTimes.length >= (this.opts.commandLimitPerSec ?? 2)) {
          return this.err(res, 429, "FST_ERR_RATE_LIMIT", "Rate limit exceeded", { "retry-after": "1", "x-ratelimit-reset": "1" });
        }
        this.cmdTimes.push(now);
        this.commands.push({ command: body.command!, data: body.data });
        this.apply(body);
        res.writeHead(204);
        res.end();
        return;
      }
      default:
        return this.err(res, 404, "FST_ERR_NOT_FOUND");
    }
  }

  private apply(body: Body): void {
    const p = this.state.player;
    if (body.command === "playPause") p.trackState = p.trackState === 1 ? 0 : 1;
    if (body.command === "play") p.trackState = 1;
    if (body.command === "pause") p.trackState = 0;
    if (body.command === "changeVideo" || body.command === "playQueueIndex" || body.command === "next" || body.command === "previous") {
      const all = [...p.queue.items, ...p.queue.automixItems];
      const selected = all.findIndex(item => item?.selected);
      const index = body.command === "playQueueIndex" ? body.data as number
        : body.command === "next" ? selected + 1
        : body.command === "previous" ? selected - 1
        : -1;
      const target = body.command === "changeVideo" ? body.data as { videoId?: string; playlistId?: string } : all[index];
      if (target?.videoId) this.state.video.id = target.videoId;
      if (target && "playlistId" in target && target.playlistId) this.state.playlistId = target.playlistId;
      // Like YTMDesktop: a queue entry becomes the selected one and its metadata is the current video.
      if (target && "title" in target) {
        all.forEach(item => { if (item) item.selected = item === target; });
        Object.assign(this.state.video, { title: target.title, author: target.author, thumbnails: target.thumbnails });
        p.videoProgress = 0;
      }
      this.emptyPlayer = false;
    }
    if (body.command === "setVolume") p.volume = body.data as number;
    if (body.command === "mute") p.muted = true;
    if (body.command === "unmute") p.muted = false;
    setTimeout(() => this.emitState(), 5);
  }
}
