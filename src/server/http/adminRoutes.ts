import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import QRCode from "qrcode";
import { z } from "zod";
import type { AdminStatus } from "../../shared/admin";
import { SettingsPatchSchema } from "../config";
import { deviceKind } from "../devices/pairing";
import { getAutostart, networkCategories, openWithShell, setAutostart } from "../util/system";
import { APP_VERSION } from "../version";
import type { AppOptions } from "./app";
import type { ClientSocketHandle } from "./clientSocket";
import { lanAddresses, mdnsHostname } from "./security";

const startedAt = Date.now();

const SettingsBody = SettingsPatchSchema.extend({ autostart: z.boolean().optional() }).strict();
const OpenBody = z.object({ target: z.enum(["phone", "logs", "data", "network-settings"]) });
const DecideBody = z.object({ approve: z.boolean() });
const DEVICE_ID = /^[a-f0-9]{16}$/;

/** Loopback-only API for the desktop window (YTM Remote.exe) and local diagnostics. */
export function registerAdminRoutes(app: FastifyInstance, opts: AppOptions, clients: ClientSocketHandle): void {
  const { bridge, devices, pairing } = opts;
  const scheme = opts.config.tls ? "https" : "http";
  const preferredLan = (cfg = opts.getConfig(), lan = lanAddresses()) =>
    lan.find(address => address.address === cfg.preferredAddress) ?? lan[0] ?? null;
  const phoneAddress = (address: ReturnType<typeof preferredLan>) =>
    address ? `${scheme}://${address.address}:${opts.config.port}/` : null;
  const log = opts.logger.child("admin");
  const qrCache = new Map<string, string>();
  const qrSvg = async (url: string) => {
    let svg = qrCache.get(url);
    if (!svg) {
      svg = await QRCode.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
      qrCache.set(url, svg);
    }
    return svg;
  };

  app.get("/api/admin/shell", async () => ({
    pid: process.pid,
    companion: bridge.status.companion,
    phoneUrl: phoneAddress(preferredLan()),
    desktop: opts.getConfig().desktop,
  }));
  app.get("/api/admin/status", async (): Promise<AdminStatus> => {
    const cfg = opts.getConfig();
    const runningPort = opts.config.port;
    const proto = opts.config.tls ? "https" : "http";
    const categories = await networkCategories();
    const lan = lanAddresses();
    const preferred = preferredLan(cfg, lan);
    const connected = new Set(await clients.connectedDeviceIds());
    const phoneUrl = phoneAddress(preferred);
    const s = bridge.state;
    return {
      version: APP_VERSION,
      managed: opts.appExe !== null,
      server: { port: runningPort, secure: opts.config.tls !== null, startedAt },
      companion: bridge.status,
      hasToken: bridge.hasToken,
      auth: bridge.auth,
      track: s?.video
        ? { title: s.video.title, author: s.video.author, artwork: s.video.artwork, playing: s.trackState === "playing" }
        : null,
      phoneUrl,
      qrSvg: phoneUrl ? await qrSvg(phoneUrl) : null,
      addresses: lan.map(a => ({
        address: a.address,
        interfaceName: a.interfaceName,
        likelyPhysical: a.likelyPhysical,
        category: categories[a.interfaceName] ?? null,
        url: `${proto}://${a.address}:${runningPort}/`,
        selected: a === preferred,
      })),
      mdnsUrl: `${proto}://${mdnsHostname()}:${runningPort}/`,
      pairingRequests: pairing.pending(),
      devices: devices.list().map(d => ({
        id: d.id,
        name: d.name,
        kind: deviceKind(d.userAgent),
        createdAt: d.createdAt,
        lastSeenAt: d.lastSeenAt,
        lastIp: d.lastIp,
        connected: connected.has(d.id),
      })),
      connectedCount: connected.size,
      settings: {
        port: cfg.port,
        preferredAddress: cfg.preferredAddress,
        searchEnabled: cfg.searchEnabled,
        autostart: await getAutostart(opts.appExe),
        desktop: cfg.desktop,
      },
      diagnostics: {
        dataDir: opts.dataDir,
        logDir: opts.logDir,
        secretStore: opts.secretStoreKind,
        companionUrl: opts.config.companionUrl,
        runtime: `Node.js ${process.version}`,
        pid: process.pid,
        uptimeSeconds: Math.round(process.uptime()),
      },
    };
  });

  // -- YTMDesktop authorization
  app.post("/api/admin/authorize", async () => {
    void bridge.authorize();
    return { ok: true };
  });
  app.post("/api/admin/authorize/cancel", async () => {
    bridge.cancelAuthorization();
    return { ok: true };
  });
  app.post("/api/admin/forget-token", async () => {
    await bridge.forgetToken();
    return { ok: true };
  });

  // -- phones
  app.post<{ Params: { id: string } }>("/api/admin/pairing/:id", async (req, reply) => {
    const body = DecideBody.safeParse(req.body);
    if (!body.success || !/^[A-Za-z0-9_-]{32}$/.test(req.params.id)) return reply.code(400).send({ error: "invalid" });
    const r = pairing.decide(req.params.id, body.data.approve);
    if (!r) return reply.code(410).send({ error: "expired", message: "This request has expired" });
    log.info(`pairing ${body.data.approve ? "approved" : "denied"}`, { name: r.name });
    return { ok: true };
  });
  app.delete<{ Params: { id: string } }>("/api/admin/devices/:id", async (req, reply) => {
    if (!DEVICE_ID.test(req.params.id)) return reply.code(400).send({ error: "invalid" });
    const removed = devices.revoke(req.params.id);
    clients.disconnectDevice(req.params.id);
    log.info("device access revoked", { device: req.params.id });
    return { ok: removed };
  });
  app.post("/api/admin/devices/revoke-all", async () => {
    for (const d of devices.list()) {
      devices.revoke(d.id);
      clients.disconnectDevice(d.id);
    }
    log.info("all device access revoked");
    return { ok: true };
  });
  app.post("/api/admin/history/clear", async () => {
    opts.history.clear();
    return { ok: true };
  });

  // -- settings
  app.post("/api/admin/settings", async (req, reply) => {
    const body = SettingsBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "invalid", message: body.error.issues[0]?.message });
    const { autostart, ...patch } = body.data;
    if (autostart !== undefined) {
      if (!opts.appExe) return reply.code(409).send({ error: "unavailable", message: "Start with Windows is available in the installed app" });
      if (!(await setAutostart(opts.appExe, autostart))) return reply.code(500).send({ error: "failed", message: "Could not change the Windows startup setting" });
    }
    const restartRequired = Object.keys(patch).length > 0 ? opts.updateSettings(patch) : false;
    if (patch.preferredAddress !== undefined) clients.applyInterface();
    if (patch.searchEnabled !== undefined) clients.broadcastFeatures();
    return { ok: true, restartRequired };
  });
  app.post("/api/admin/reset", async (_req, reply) => {
    if (opts.appExe && !(await setAutostart(opts.appExe, false))) {
      return reply.code(500).send({ ok: false, message: "Could not reset the Windows startup setting" });
    }
    const restartRequired = opts.resetSettings();
    clients.broadcastFeatures();
    log.info("settings reset to defaults");
    return { ok: true, restartRequired };
  });

  // -- process / shell helpers
  app.post("/api/admin/restart", async (_req, reply) => {
    if (!opts.onRestart) return reply.code(409).send({ error: "unavailable", message: "Restart is handled by the IDE in development" });
    setTimeout(opts.onRestart, 100);
    return { ok: true };
  });
  app.post("/api/admin/shutdown", async () => {
    setTimeout(opts.onShutdown, 100);
    return { ok: true };
  });
  app.post("/api/admin/open", async (req, reply) => {
    const body = OpenBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "invalid" });
    const cfg = opts.getConfig();
    const lan = lanAddresses();
    const addr = lan.find(a => a.address === cfg.preferredAddress) ?? lan[0];
    const targets: Record<typeof body.data.target, string | null> = {
      phone: addr ? `${opts.config.tls ? "https" : "http"}://${addr.address}:${opts.config.port}/` : null,
      logs: opts.logDir,
      data: opts.dataDir,
      "network-settings": "ms-settings:network-status",
    };
    const target = targets[body.data.target];
    if (!target) return reply.code(409).send({ error: "unavailable" });
    if (!(await openWithShell(target))) return reply.code(500).send({ error: "failed", message: "Windows could not open this target" });
    return { ok: true };
  });
  app.get("/api/admin/logs", async () => {
    try {
      const text = fs.readFileSync(path.join(opts.logDir, "bridge.log"), "utf8");
      return { lines: text.split("\n").filter(Boolean).slice(-200) };
    } catch {
      return { lines: [] };
    }
  });
}
