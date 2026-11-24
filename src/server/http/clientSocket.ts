import type { Server as HttpServer } from "node:http";
import type { Server as HttpsServer } from "node:https";
import { Server, type Socket } from "socket.io";
import { ALBUM_ID_RE, PLAYLIST_ID_RE } from "../../shared/protocol";
import type {
  ClientToServerEvents,
  CommandResult,
  Features,
  HelloPayload,
  PlayerSnapshot,
  ServerToClientEvents,
} from "../../shared/protocol";
import type { CompanionBridge } from "../companion/bridge";
import { CommandEnvelopeSchema } from "../companion/commands";
import type { Config } from "../config";
import type { DeviceStore } from "../devices/deviceStore";
import type { HistoryStore } from "../history";
import type { YtmSearch } from "../search/ytmSearch";
import type { Logger } from "../util/logger";
import { RateLimiter } from "../util/rateLimiter";
import { DEVICE_COOKIE, isAllowedHost, isAllowedInterface, originMatchesHost, parseCookies, type HostPolicy } from "./security";

type SocketData = { deviceId: string };
export type ClientIo = Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;
type ClientSocket = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;

export interface ClientSocketOptions {
  server: HttpServer | HttpsServer;
  bridge: CompanionBridge;
  devices: DeviceStore;
  history: HistoryStore;
  search: YtmSearch;
  getConfig: () => Config;
  hostPolicy: HostPolicy;
  secure: boolean;
  logger: Logger;
}

export interface ClientSocketHandle {
  io: ClientIo;
  disconnectDevice: (id: string) => void;
  connectedDeviceIds: () => Promise<string[]>;
  broadcastFeatures: () => void;
  applyInterface: () => void;
}

/**
 * Socket.IO endpoint for paired phones. WebSocket transport only, so every handshake carries
 * an Origin header that we can verify; the device cookie is checked before the connection is accepted.
 */
export function createClientSocket(opts: ClientSocketOptions): ClientSocketHandle {
  const { bridge, devices, logger } = opts;
  const log = logger.child("clients");

  const io: ClientIo = new Server(opts.server, {
    path: "/socket.io",
    serveClient: false,
    transports: ["websocket"],
    pingInterval: 15000,
    pingTimeout: 10000,
    maxHttpBufferSize: 16 * 1024,
    allowRequest: (req, callback) => {
      const host = req.headers.host;
      const ok =
        isAllowedInterface(req.socket.localAddress, opts.getConfig().preferredAddress) &&
        isAllowedHost(host, opts.hostPolicy, opts.secure ? 443 : 80) && originMatchesHost(req.headers.origin, host, opts.secure);
      callback(ok ? null : "Forbidden", ok);
    },
  });

  io.use((socket, next) => {
    const cookies = parseCookies(socket.handshake.headers.cookie);
    const device = devices.verify(cookies[DEVICE_COOKIE]);
    if (!device) return next(new Error("unauthorized"));
    socket.data.deviceId = device.id;
    devices.touch(device.id, (socket.handshake.address ?? "").replace(/^::ffff:/, "") || null);
    next();
  });

  const commandLimiter = new RateLimiter(40, 10000);
  const searchLimiter = new RateLimiter(20, 60000);
  const seenIds = new Map<string, number>();
  const rememberId = (id: string): boolean => {
    if (seenIds.has(id)) return false;
    seenIds.set(id, Date.now());
    if (seenIds.size > 2000) {
      // Map keeps insertion order — drop the oldest entries.
      for (const key of seenIds.keys()) {
        seenIds.delete(key);
        if (seenIds.size <= 1500) break;
      }
    }
    return true;
  };

  const features = (): Features => ({ search: opts.getConfig().searchEnabled });
  const hello = (): HelloPayload => ({
    status: bridge.status,
    state: bridge.state,
    playlists: bridge.playlists,
    history: opts.history.list(),
    features: features(),
    serverTime: Date.now(),
    insecureTransport: !opts.secure,
  });

  const stillAuthorized = (socket: ClientSocket): boolean => {
    const exists = devices.list().some(d => d.id === socket.data.deviceId) &&
      isAllowedInterface(socket.request.socket.localAddress, opts.getConfig().preferredAddress);
    if (!exists) socket.disconnect(true);
    return exists;
  };

  io.on("connection", socket => {
    void socket.join(`device:${socket.data.deviceId}`);
    log.info("phone connected", { device: socket.data.deviceId });
    socket.emit("hello", hello());

    socket.on("command", async (envelope, ack) => {
      const reply = typeof ack === "function" ? ack : () => undefined;
      if (!stillAuthorized(socket)) return;
      if (!commandLimiter.hit(socket.data.deviceId)) {
        reply({ ok: false, error: "rate_limited", message: "Too many commands" });
        return;
      }
      const parsed = CommandEnvelopeSchema.safeParse(envelope);
      if (!parsed.success) {
        reply({ ok: false, error: "invalid", message: "Invalid command" });
        return;
      }
      if (!rememberId(parsed.data.id)) {
        reply({ ok: false, error: "duplicate", message: "Command already received" });
        return;
      }
      let result: CommandResult;
      try {
        result = await bridge.sendCommand(parsed.data.command);
      } catch (err) {
        log.error("command handler failed", err);
        result = { ok: false, error: "companion_error", message: "Unexpected error" };
      }
      reply(result);
    });

    socket.on("resync", ack => {
      if (!stillAuthorized(socket)) return;
      bridge.requestResync();
      if (typeof ack === "function") ack(hello());
    });

    socket.on("refreshPlaylists", async ack => {
      if (!stillAuthorized(socket)) return;
      const result = await bridge.refreshPlaylists();
      if (typeof ack === "function") ack(result);
    });

    socket.on("search", async (query, ack) => {
      const reply = typeof ack === "function" ? ack : () => undefined;
      if (!stillAuthorized(socket)) return;
      if (!opts.getConfig().searchEnabled) {
        reply({ ok: false, message: "Music search is turned off. Turn it on in YTM Remote on your PC (Settings)." });
        return;
      }
      if (typeof query !== "string" || !query.trim() || query.length > 150) {
        reply({ ok: false, message: "Type something to search" });
        return;
      }
      if (!searchLimiter.hit(socket.data.deviceId)) {
        reply({ ok: false, message: "Too many searches. Wait a moment." });
        return;
      }
      try {
        reply({ ok: true, data: await opts.search.search(query) });
      } catch (err) {
        log.warn("search failed", { message: err instanceof Error ? err.message : String(err) });
        reply({ ok: false, message: "Search is unavailable right now. Check the PC's internet connection." });
      }
    });

    socket.on("browseAlbum", async (albumId, ack) => {
      if (typeof ack !== "function" || !stillAuthorized(socket)) return;
      if (!opts.getConfig().searchEnabled) {
        ack({ ok: false, message: "Music search is off. Turn it on in YTM Remote on your PC." });
        return;
      }
      if (typeof albumId !== "string" || !ALBUM_ID_RE.test(albumId)) {
        ack({ ok: false, message: "This album is unavailable." });
        return;
      }
      if (!searchLimiter.hit(socket.data.deviceId)) {
        ack({ ok: false, message: "Too many requests. Wait a moment." });
        return;
      }
      try {
        ack({ ok: true, data: await opts.search.browseAlbum(albumId) });
      } catch (err) {
        log.warn("album lookup failed", { message: err instanceof Error ? err.message : String(err) });
        ack({ ok: false, message: "Couldn't load the album tracks. Try again in a moment." });
      }
    });

    socket.on("browsePlaylist", async (playlistId, ack) => {
      if (typeof ack !== "function" || !stillAuthorized(socket)) return;
      if (!opts.getConfig().searchEnabled) {
        ack({ ok: false, message: "Track lists need Music search. Turn it on in YTM Remote on your PC." });
        return;
      }
      if (typeof playlistId !== "string" || !PLAYLIST_ID_RE.test(playlistId)) {
        ack({ ok: false, message: "This playlist is unavailable." });
        return;
      }
      if (!searchLimiter.hit(socket.data.deviceId)) {
        ack({ ok: false, message: "Too many requests. Wait a moment." });
        return;
      }
      try {
        ack({ ok: true, data: await opts.search.browsePlaylist(playlistId) });
      } catch (err) {
        log.warn("playlist lookup failed", { message: err instanceof Error ? err.message : String(err) });
        ack({ ok: false, message: "YouTube Music doesn't share the tracks of this playlist (private playlists and Liked music stay in your account). You can still play it." });
      }
    });

    socket.on("disconnect", reason => log.debug("phone disconnected", { device: socket.data.deviceId, reason }));
  });

  // State updates can arrive many times per second while playing; forward at most every 150 ms (trailing).
  let pendingState: PlayerSnapshot | null | undefined;
  let stateTimer: NodeJS.Timeout | null = null;
  bridge.on("state", state => {
    pendingState = state;
    if (stateTimer) return;
    stateTimer = setTimeout(() => {
      stateTimer = null;
      if (pendingState !== undefined) io.emit("state", pendingState);
      pendingState = undefined;
    }, 150);
  });
  bridge.on("status", status => io.emit("status", status));
  bridge.on("playlists", playlists => io.emit("playlists", playlists));
  opts.history.on("change", entries => io.emit("history", entries));

  return {
    io,
    disconnectDevice: id => {
      io.to(`device:${id}`).emit("revoked");
      io.in(`device:${id}`).disconnectSockets(true);
    },
    connectedDeviceIds: async () => [...new Set((await io.fetchSockets()).map(s => s.data.deviceId))],
    broadcastFeatures: () => io.emit("features", features()),
    applyInterface: () => {
      const { preferredAddress } = opts.getConfig();
      for (const socket of io.sockets.sockets.values()) {
        if (!isAllowedInterface(socket.request.socket.localAddress, preferredAddress)) socket.disconnect(true);
      }
    },
  };
}
