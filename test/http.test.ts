import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { io as ioClient, type Socket } from "socket.io-client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CompanionBridge } from "../src/server/companion/bridge";
import { ConfigSchema, mergeSettings, type Config } from "../src/server/config";
import { HistoryStore } from "../src/server/history";
import { YtmSearch } from "../src/server/search/ytmSearch";
import { DeviceStore } from "../src/server/devices/deviceStore";
import { PairingManager } from "../src/server/devices/pairing";
import { createApp, type AppOptions, type BridgeApp } from "../src/server/http/app";
import { Logger } from "../src/server/util/logger";
import { MemorySecretStore } from "../src/server/util/secretStore";
import type { CommandResult, HelloPayload } from "../src/shared/protocol";
import { MockCompanion } from "./mockCompanion";

const PHONE_HOST = "phone.test"; // stands in for the PC's LAN IP via extraHosts
let mock: MockCompanion;
let bridge: CompanionBridge;
let srv: BridgeApp;
let port = 0;
let pairing: PairingManager;
let cfg: Config;
let devices: DeviceStore;
let options: AppOptions;
const CONTROL_TOKEN = "control-token-for-tests";
const sockets: Socket[] = [];

function req(
  method: string,
  urlPath: string,
  opts: { host?: string; origin?: string | null; cookie?: string; body?: unknown; controlToken?: string } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const host = opts.host ?? `${PHONE_HOST}:${port}`;
    const headers: Record<string, string> = { Host: host };
    if (opts.origin !== null) headers.Origin = opts.origin ?? `http://${host}`;
    if (opts.cookie) headers.Cookie = opts.cookie;
    if (opts.controlToken) headers["X-Control-Token"] = opts.controlToken;
    let payload: string | undefined;
    if (opts.body !== undefined) {
      payload = JSON.stringify(opts.body);
      headers["Content-Type"] = "application/json";
    }
    const r = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers }, res => {
      let body = "";
      res.on("data", d => (body += d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    r.on("error", reject);
    r.end(payload);
  });
}

function phoneSocket(cookie: string | null, origin = `http://${PHONE_HOST}:${port}`): Socket {
  const s = ioClient(`http://127.0.0.1:${port}`, {
    transports: ["websocket"],
    reconnection: false,
    extraHeaders: { Host: `${PHONE_HOST}:${port}`, Origin: origin, ...(cookie ? { Cookie: cookie } : {}) },
  });
  sockets.push(s);
  return s;
}

const ADMIN = () => ({ host: `127.0.0.1:${port}` });

async function pairPhone(): Promise<string> {
  const r = await req("POST", "/api/pair/request", { body: { name: "Test iPhone" } });
  expect(r.status).toBe(200);
  const { requestId, shortCode } = JSON.parse(r.body) as { requestId: string; shortCode: string };
  // The PC sees the request (with the same short code) and approves it.
  const status = JSON.parse((await req("GET", "/api/admin/status", ADMIN())).body) as { pairingRequests: { id: string; shortCode: string }[] };
  const pending = status.pairingRequests.find(p => p.shortCode === shortCode);
  expect(pending).toBeTruthy();
  const decide = await req("POST", `/api/admin/pairing/${pending!.id}`, { ...ADMIN(), body: { approve: true } });
  expect(decide.status).toBe(200);
  const res = await req("POST", "/api/pair/poll", { body: { requestId } });
  expect(JSON.parse(res.body)).toMatchObject({ state: "approved" });
  const setCookie = String(res.headers["set-cookie"]);
  expect(setCookie).toMatch(/HttpOnly/i);
  expect(setCookie).toMatch(/SameSite=Strict/i);
  return setCookie.split(";")[0]!;
}

beforeAll(async () => {
  if (!fs.existsSync(path.resolve("dist/web/index.html"))) throw new Error("Run `npm run build:web` before the HTTP tests");
  mock = new MockCompanion();
  await mock.start();
  const logger = new Logger("error");
  bridge = new CompanionBridge({
    companionUrl: mock.url,
    secretStore: new MemorySecretStore(mock.issueToken()),
    logger,
    stateMinIntervalMs: 10,
    backoffBaseMs: 50,
  });
  devices = new DeviceStore(fs.mkdtempSync(path.join(os.tmpdir(), "ytmr-http-")));
  pairing = new PairingManager();
  // Port is unknown until listen; bind to an ephemeral port first to learn a free one.
  const probe = http.createServer();
  await new Promise<void>(r => probe.listen(0, "127.0.0.1", () => r()));
  port = (probe.address() as AddressInfo).port;
  await new Promise<void>(r => probe.close(() => r()));

  cfg = ConfigSchema.parse({ port, extraHosts: [PHONE_HOST], companionUrl: mock.url });
  options = {
    config: cfg,
    bridge,
    devices,
    pairing,
    history: new HistoryStore(null),
    search: new YtmSearch(),
    logger,
    webRoot: path.resolve("dist/web"),
    controlToken: CONTROL_TOKEN,
    secretStoreKind: "memory",
    logDir: os.tmpdir(),
    dataDir: os.tmpdir(),
    appExe: null,
    getConfig: () => cfg,
    updateSettings: patch => {
      cfg = mergeSettings(cfg, patch);
      return false;
    },
    resetSettings: () => false,
    onShutdown: () => undefined,
    onRestart: null,
  };
  srv = await createApp(options);
  await srv.app.listen({ host: "127.0.0.1", port });
  await bridge.start();
});

afterAll(async () => {
  sockets.forEach(s => s.disconnect());
  srv.io.close();
  await srv.app.close();
  await bridge.stop();
  await mock.stop();
});

describe("HTTP security", () => {
  it("serves the mobile UI with security headers", async () => {
    const res = await req("GET", "/");
    expect(res.status).toBe(200);
    expect(res.body).toContain("YTM Remote");
    expect(res.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("rejects unknown Host headers (DNS rebinding)", async () => {
    const res = await req("GET", "/", { host: `attacker.example:${port}` });
    expect(res.status).toBe(421);
  });

  it("hides the admin API from LAN host names", async () => {
    expect((await req("GET", "/api/admin/status")).status).toBe(404);
    expect((await req("GET", "/admin")).status).toBe(404);
    const local = await req("GET", "/api/admin/status", { host: `127.0.0.1:${port}` });
    expect(local.status).toBe(200);
    expect(local.body).not.toContain("tok1-"); // Companion token never leaves the bridge
  });

  it("rejects cross-origin state-changing requests (CSRF)", async () => {
    const res = await req("POST", "/api/admin/devices/revoke-all", { host: `127.0.0.1:${port}`, origin: "http://evil.example", body: {} });
    expect(res.status).toBe(403);
    const noOrigin = await req("POST", "/api/pair/request", { origin: null, body: { name: "x" } });
    expect(noOrigin.status).toBe(403);
  });

  it("only exposes the managed dashboard and its API to the native host", async () => {
    options.appExe = "YTM Remote.exe";
    try {
      const shell = { ...ADMIN(), controlToken: CONTROL_TOKEN };
      expect((await req("GET", "/desktop", ADMIN())).status).toBe(404);
      expect((await req("GET", "/desktop.html", ADMIN())).status).toBe(404);
      expect((await req("GET", "/api/admin/shell", ADMIN())).status).toBe(404);
      expect((await req("GET", "/api/admin/shell", { controlToken: CONTROL_TOKEN })).status).toBe(404);
      expect((await req("GET", "/desktop", shell)).status).toBe(200);
      expect(JSON.parse((await req("GET", "/api/admin/shell", shell)).body)).toMatchObject({
        pid: process.pid,
        desktop: { closeToTray: true, startMinimized: true },
      });
      expect((await req("POST", "/api/admin/devices/revoke-all", { ...shell, origin: null, body: {} })).status).toBe(403);
    } finally {
      options.appExe = null;
    }
  });

  it("requires JSON bodies", async () => {
    const res = await new Promise<number>(resolve => {
      const r = http.request(
        { host: "127.0.0.1", port, method: "POST", path: "/api/pair/request", headers: { Host: `${PHONE_HOST}:${port}`, Origin: `http://${PHONE_HOST}:${port}`, "Content-Type": "text/plain" } },
        res => resolve(res.statusCode ?? 0),
      );
      r.end("name=x");
    });
    expect(res).toBe(415);
  });

  it("allows CLI shutdown only with the control token", async () => {
    const bad = await req("POST", "/api/admin/shutdown", { host: `127.0.0.1:${port}`, origin: null, body: {} });
    expect(bad.status).toBe(403);
  });
});

describe("pairing and realtime", () => {
  it("refuses sockets without a paired device", async () => {
    const s = phoneSocket(null);
    const err = await new Promise<Error>(resolve => s.on("connect_error", resolve));
    expect(err.message).toBe("unauthorized");
  });

  it("refuses sockets from a foreign Origin even with a valid cookie", async () => {
    const cookie = await pairPhone();
    const s = phoneSocket(cookie, "http://evil.example");
    const err = await new Promise<Error>(resolve => s.on("connect_error", resolve));
    expect(err).toBeTruthy();
    expect(s.connected).toBe(false);
  });

  it("does not pair a phone that the PC denied", async () => {
    const r = JSON.parse((await req("POST", "/api/pair/request", { body: { name: "Stranger" } })).body) as { requestId: string };
    const status = JSON.parse((await req("GET", "/api/admin/status", ADMIN())).body) as { pairingRequests: { id: string; name: string }[] };
    const pending = status.pairingRequests.find(p => p.name === "Stranger")!;
    // Approving needs the loopback admin API: from the LAN host name it does not exist.
    expect((await req("POST", "/api/admin/pairing/" + pending.id, { body: { approve: true } })).status).toBe(404);
    await req("POST", "/api/admin/pairing/" + pending.id, { ...ADMIN(), body: { approve: false } });
    const poll = await req("POST", "/api/pair/poll", { body: { requestId: r.requestId } });
    expect(JSON.parse(poll.body)).toEqual({ state: "denied" });
    expect(poll.headers["set-cookie"]).toBeUndefined();
  });

  it("serves artwork only to paired devices and only from allowed hosts", async () => {
    expect((await req("GET", "/api/art?u=" + encodeURIComponent("https://lh3.googleusercontent.com/x"))).status).toBe(401);
    const cookie = await pairPhone();
    expect((await req("GET", "/api/art?u=" + encodeURIComponent("https://evil.example/x.jpg"), { cookie })).status).toBe(400);
  });

  it("saves settings through the admin API and exposes features to phones", async () => {
    const res = await req("POST", "/api/admin/settings", { ...ADMIN(), body: { searchEnabled: true, desktop: { theme: "dark" } } });
    expect(res.status).toBe(200);
    expect(cfg.searchEnabled).toBe(true);
    expect(cfg.desktop.theme).toBe("dark");
    expect((await req("POST", "/api/admin/settings", { ...ADMIN(), body: { port: 80 } })).status).toBe(400);
    expect((await req("POST", "/api/admin/settings", { ...ADMIN(), body: { autostart: true } })).status).toBe(409);
  });

  it("only requests valid album IDs when the paired phone has opted in through PC settings", async () => {
    const s = phoneSocket(await pairPhone());
    await new Promise(resolve => s.on("hello", resolve));
    const details = { tracks: [{ title: "First", subtitle: "", videoId: "aaaaaaaaaaa" }] };
    const lookup = vi.spyOn(options.search, "browseAlbum").mockResolvedValue(details);
    const initial = cfg.searchEnabled;
    try {
      cfg.searchEnabled = false;
      expect(await s.timeout(1000).emitWithAck("browseAlbum", "MPREb_test")).toMatchObject({ ok: false });
      cfg.searchEnabled = true;
      expect(await s.timeout(1000).emitWithAck("browseAlbum", "https://example.test/")).toMatchObject({ ok: false });
      expect(lookup).not.toHaveBeenCalled();
      expect(await s.timeout(1000).emitWithAck("browseAlbum", "MPREb_test")).toEqual({ ok: true, data: details });
      expect(lookup).toHaveBeenCalledOnce();
    } finally {
      cfg.searchEnabled = initial;
      lookup.mockRestore();
      s.close();
    }
  });

  it("pairs a phone, receives state, executes a command and gets revoked", async () => {
    const cookie = await pairPhone();
    expect((await req("GET", "/api/session", { cookie })).body).toContain('"paired":true');

    const s = phoneSocket(cookie);
    const hello = await new Promise<HelloPayload>(resolve => s.on("hello", resolve));
    expect(hello.insecureTransport).toBe(true);
    await new Promise(r => setTimeout(r, 300));

    const t0 = Date.now();
    const result = await s.timeout(5000).emitWithAck("command", { id: "cmd-0000001", command: { type: "playPause" } }) as CommandResult;
    expect(result).toEqual({ ok: true });
    expect(Date.now() - t0).toBeLessThan(500);
    expect(mock.commands.at(-1)?.command).toBe("playPause");

    const dup = await s.timeout(5000).emitWithAck("command", { id: "cmd-0000001", command: { type: "playPause" } }) as CommandResult;
    expect(dup).toMatchObject({ ok: false, error: "duplicate" });

    const bad = await s.timeout(5000).emitWithAck("command", { id: "cmd-0000002", command: { type: "rm -rf" } }) as CommandResult;
    expect(bad).toMatchObject({ ok: false, error: "invalid" });

    const id = devices.list().at(-1)!.id;
    const disconnected = new Promise(resolve => s.on("disconnect", resolve));
    const revoke = await req("DELETE", `/api/admin/devices/${id}`, { host: `127.0.0.1:${port}` });
    expect(revoke.status).toBe(200);
    await disconnected;
    expect((await req("GET", "/api/session", { cookie })).body).toContain('"paired":false');
  });

  it("broadcasts PC-side changes to every connected phone", async () => {
    const connect = async () => {
      const s = phoneSocket(await pairPhone());
      await new Promise(r => s.on("hello", r));
      return s;
    };
    const a = await connect();
    const b = await connect();
    const seen = [a, b].map(
      s => new Promise<number>(resolve => s.on("state", st => st && st.volume === 77 && resolve(st.volume))),
    );
    mock.state.player.volume = 77;
    mock.emitState();
    expect(await Promise.all(seen)).toEqual([77, 77]);
  });
});
