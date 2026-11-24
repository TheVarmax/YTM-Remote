import fs from "node:fs";
import { timingSafeEqual } from "node:crypto";
import path from "node:path";
import fastifyCookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { z } from "zod";
import type { CompanionBridge } from "../companion/bridge";
import type { Config, SettingsPatch } from "../config";
import type { DeviceStore } from "../devices/deviceStore";
import type { PairingManager } from "../devices/pairing";
import type { HistoryStore } from "../history";
import type { YtmSearch } from "../search/ytmSearch";
import type { Logger } from "../util/logger";
import { APP_VERSION } from "../version";
import { registerAdminRoutes } from "./adminRoutes";
import { ArtCache, isAllowedArtUrl } from "./artProxy";
import { createClientSocket, type ClientIo } from "./clientSocket";
import {
  contentSecurityPolicy,
  DEVICE_COOKIE,
  isAllowedHost,
  isAllowedInterface,
  isLoopbackAddress,
  isLoopbackHostname,
  originMatchesHost,
  parseHostHeader,
} from "./security";

export interface AppOptions {
  config: Config;
  bridge: CompanionBridge;
  devices: DeviceStore;
  pairing: PairingManager;
  history: HistoryStore;
  search: YtmSearch;
  logger: Logger;
  /** Directory with the built web UI (index.html, desktop.html, assets/). */
  webRoot: string;
  /** Secret used by the CLI (`--stop`) and the Windows shell to shut the bridge down. */
  controlToken: string;
  secretStoreKind: string;
  logDir: string;
  dataDir: string;
  /** Path of "YTM Remote.exe" when started by the Windows shell (enables autostart / restart). */
  appExe: string | null;
  /** Current settings (the bridge keeps them in memory; the file is the persisted copy). */
  getConfig: () => Config;
  /** Persist settings. Returns true when the change needs a restart (port). */
  updateSettings: (patch: SettingsPatch) => boolean;
  resetSettings: () => boolean;
  onShutdown: () => void;
  /** Ask the Windows shell to restart the server process (exit code 75). null when not managed. */
  onRestart: (() => void) | null;
}

export interface BridgeApp {
  app: FastifyInstance;
  io: ClientIo;
}

const COOKIE_MAX_AGE_S = 400 * 24 * 3600; // browsers cap cookie lifetime at 400 days

const PairRequestBody = z.object({ name: z.string().trim().min(1).max(40) });
const PairPollBody = z.object({ requestId: z.string().regex(/^[A-Za-z0-9_-]{32}$/) });

export async function createApp(opts: AppOptions): Promise<BridgeApp> {
  const { config, devices, pairing } = opts;
  const log = opts.logger.child("http");
  const secure = config.tls !== null;
  const hostPolicy = { port: config.port, extraHosts: config.extraHosts };
  const defaultPort = secure ? 443 : 80;

  const app = Fastify({
    logger: false,
    trustProxy: false,
    bodyLimit: 16 * 1024,
    https: config.tls ? { cert: fs.readFileSync(config.tls.certFile), key: fs.readFileSync(config.tls.keyFile) } : null,
  } as Parameters<typeof Fastify>[0]) as unknown as FastifyInstance;

  await app.register(fastifyCookie);

  // Phone realtime channel. Fastify's request handler already exists, so Socket.IO can wrap it now.
  const clientSocket = createClientSocket({
    server: app.server,
    bridge: opts.bridge,
    devices,
    history: opts.history,
    search: opts.search,
    getConfig: opts.getConfig,
    hostPolicy,
    secure,
    logger: opts.logger,
  });

  const isAdminRequest = (req: FastifyRequest) => {
    const host = parseHostHeader(req.headers.host);
    return isLoopbackAddress(req.socket.remoteAddress) && !!host && isLoopbackHostname(host.hostname);
  };
  const hasControlToken = (req: FastifyRequest) => {
    const header = req.headers["x-control-token"];
    if (typeof header !== "string") return false;
    const expected = Buffer.from(opts.controlToken);
    const received = Buffer.from(header);
    return expected.length === received.length && timingSafeEqual(expected, received);
  };
  const canAccessDesktop = (req: FastifyRequest) =>
    isAdminRequest(req) && (opts.appExe === null || hasControlToken(req));

  // ---- security gate for every request -------------------------------------------------
  app.addHook("onRequest", async (req, reply) => {
    if (!isAllowedHost(req.headers.host, hostPolicy, defaultPort)) {
      // Unknown Host header → possible DNS rebinding. Do not serve anything.
      log.warn("rejected request with unexpected Host header", { path: req.url.split("?")[0] });
      return reply.code(421).type("text/plain").send("Misdirected request");
    }
    if (!isAllowedInterface(req.socket.localAddress, opts.getConfig().preferredAddress)) {
      return reply.code(404).send({ error: "not_found" });
    }
    const urlPath = req.url.split("?")[0]!;
    const route = req.routeOptions.url;
    if (
      route === "/admin" ||
      route === "/desktop" ||
      route?.startsWith("/api/admin/")
    ) {
      if (!canAccessDesktop(req)) return reply.code(404).send({ error: "not_found" });
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      const viaControlToken =
        urlPath === "/api/admin/shutdown" && isAdminRequest(req) && hasControlToken(req);
      if (!viaControlToken && !originMatchesHost(req.headers.origin, req.headers.host, secure)) {
        return reply.code(403).send({ error: "bad_origin" });
      }
      const ct = req.headers["content-type"] ?? "";
      if (req.headers["content-length"] && req.headers["content-length"] !== "0" && !ct.startsWith("application/json")) {
        return reply.code(415).send({ error: "json_required" });
      }
    }
  });

  app.addHook("onSend", async (req, reply, payload) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header("Cross-Origin-Opener-Policy", "same-origin");
    reply.header("Cross-Origin-Resource-Policy", "same-origin");
    if (req.headers.host && isAllowedHost(req.headers.host, hostPolicy, defaultPort)) {
      reply.header("Content-Security-Policy", contentSecurityPolicy(req.headers.host.toLowerCase(), secure));
    }
    if (req.url.startsWith("/api/") && !req.url.startsWith("/api/art")) reply.header("Cache-Control", "no-store");
    return payload;
  });

  app.addHook("onResponse", async (req, reply) => {
    if (reply.statusCode >= 400) log.debug(`${req.method} ${req.url.split("?")[0]} → ${reply.statusCode}`);
  });

  app.setErrorHandler((err, _req, reply) => {
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) log.error("request failed", err);
    reply.code(status).send({ error: status >= 500 ? "internal_error" : "bad_request" });
  });

  // ---- static web UI ----------------------------------------------------------------------
  await app.register(fastifyStatic, {
    root: opts.webRoot,
    index: false,
    wildcard: true,
    allowedPath: (name, _root, req) => !/(^|\/)desktop\.html$/i.test(name) || canAccessDesktop(req),
    setHeaders: (res, filePath) => {
      if (filePath.includes(`${path.sep}assets${path.sep}`)) res.header("Cache-Control", "public, max-age=31536000, immutable");
      else res.header("Cache-Control", "no-cache");
    },
  });
  app.get("/", (_req, reply) => reply.header("Cache-Control", "no-cache").sendFile("index.html"));
  app.get("/desktop", (_req, reply) => reply.header("Cache-Control", "no-cache").sendFile("desktop.html"));
  // Old bookmark of the prototype's admin page.
  app.get("/admin", (_req, reply) => reply.redirect("/desktop"));

  // ---- phone session & pairing -------------------------------------------------------------
  const deviceFor = (req: FastifyRequest) => devices.verify(req.cookies[DEVICE_COOKIE]);
  const clientIp = (req: FastifyRequest) => (req.socket.remoteAddress ?? "unknown").replace(/^::ffff:/, "");

  app.get("/api/health", async () => ({ app: "ytm-remote", version: APP_VERSION }));

  app.get("/api/session", async req => {
    const device = deviceFor(req);
    return { paired: !!device, deviceName: device?.name ?? null, insecureTransport: !secure, version: APP_VERSION };
  });

  app.post("/api/pair/request", async (req, reply) => {
    const body = PairRequestBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "invalid", message: "Enter a name for this device" });
    const r = pairing.request(body.data.name, String(req.headers["user-agent"] ?? ""), clientIp(req));
    if (!r.ok) {
      const message =
        r.reason === "rate_limited" ? "Too many attempts from this device. Wait a few minutes." : "Too many devices are waiting for approval. Try again shortly.";
      return reply.code(429).send({ error: r.reason, message });
    }
    log.info("pairing requested", { name: body.data.name, ip: clientIp(req) });
    return { requestId: r.id, shortCode: r.shortCode, expiresAt: r.expiresAt };
  });

  app.post("/api/pair/poll", async (req, reply) => {
    const body = PairPollBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "invalid" });
    const { result, consume } = pairing.poll(body.data.requestId);
    if (consume) {
      const { device, credential } = devices.add(consume.name, consume.userAgent, consume.ip);
      log.info("new device paired", { device: device.id, name: device.name });
      reply.setCookie(DEVICE_COOKIE, credential, { httpOnly: true, sameSite: "strict", secure, path: "/", maxAge: COOKIE_MAX_AGE_S });
    }
    return result;
  });

  app.post("/api/unpair", async (req, reply) => {
    const device = deviceFor(req);
    if (device) {
      devices.revoke(device.id);
      clientSocket.disconnectDevice(device.id);
    }
    reply.clearCookie(DEVICE_COOKIE, { path: "/" });
    return { ok: true };
  });

  // ---- artwork proxy (paired phones and the local desktop UI only) --------------------------
  const art = new ArtCache();
  app.get<{ Querystring: { u?: string } }>("/api/art", async (req, reply) => {
    if (!deviceFor(req) && !isAdminRequest(req)) return reply.code(401).send({ error: "unauthorized" });
    const url = isAllowedArtUrl(String(req.query.u ?? ""));
    if (!url) return reply.code(400).send({ error: "invalid" });
    const entry = await art.get(url);
    if (!entry) return reply.code(502).send({ error: "unavailable" });
    return reply.header("Cache-Control", "private, max-age=86400").type(entry.type).send(entry.body);
  });

  // ---- admin / desktop API -----------------------------------------------------------------
  registerAdminRoutes(app, opts, clientSocket);

  app.setNotFoundHandler((_req, reply) => {
    reply.code(404).send({ error: "not_found" });
  });
  await app.ready();

  return { app, io: clientSocket.io };
}
