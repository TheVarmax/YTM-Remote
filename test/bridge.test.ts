import { afterEach, describe, expect, it } from "vitest";
import { CompanionBridge } from "../src/server/companion/bridge";
import { Logger } from "../src/server/util/logger";
import { MemorySecretStore } from "../src/server/util/secretStore";
import { MockCompanion } from "./mockCompanion";

const logger = new Logger("error");

async function until(cond: () => boolean, timeoutMs = 8000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error("timeout waiting for condition");
    await new Promise(r => setTimeout(r, 20));
  }
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function setup(opts: { legacy?: boolean; withToken?: boolean; stateLimitMs?: number } = {}) {
  const mock = new MockCompanion({ legacy: opts.legacy, stateLimitMs: opts.stateLimitMs });
  await mock.start();
  const store = new MemorySecretStore(opts.withToken === false ? null : mock.issueToken());
  const bridge = new CompanionBridge({
    companionUrl: mock.url,
    secretStore: store,
    logger,
    stateMinIntervalMs: opts.stateLimitMs ? opts.stateLimitMs + 50 : 10,
    playlistsMinIntervalMs: 10,
    backoffBaseMs: 50,
    backoffMaxMs: 200,
  });
  cleanups.push(async () => {
    await bridge.stop();
    await mock.stop();
  });
  return { mock, store, bridge };
}

describe("CompanionBridge against mock Companion Server", () => {
  it("asks for authorization when there is no token", async () => {
    const { bridge } = await setup({ withToken: false });
    await bridge.start();
    expect(bridge.status.companion).toBe("auth_required");
    const r = await bridge.sendCommand({ type: "next" });
    expect(r).toMatchObject({ ok: false, error: "auth_required" });
  });

  it("authorizes, stores the token and connects", async () => {
    const { bridge, store } = await setup({ withToken: false });
    await bridge.start();
    await bridge.authorize();
    expect(bridge.auth.phase).toBe("success");
    expect(await store.load()).toMatch(/^tok/);
    await until(() => bridge.status.companion === "connected");
    expect(bridge.state?.video?.title).toBe("Second");
    await until(() => bridge.playlists.items.length === 2);
  });

  it("reports a denied authorization and allows only one flow at a time", async () => {
    const { bridge, mock } = await setup({ withToken: false });
    mock.approval = "deny";
    await bridge.start();
    const a = bridge.authorize();
    const b = bridge.authorize();
    expect(a).toBe(b);
    await a;
    expect(bridge.auth.phase).toBe("failed");
    expect(bridge.auth.message).toMatch(/Denied/);
    expect(bridge.status.companion).toBe("auth_required");
  });

  it("explains when companion authorization is disabled", async () => {
    const { bridge, mock } = await setup({ withToken: false });
    mock.authEnabled = false;
    await bridge.start();
    await bridge.authorize();
    expect(bridge.auth.message).toMatch(/Enable "Companion authorization"/);
  });

  it("sends commands (HTTP 204) and mirrors state-update events", async () => {
    const { bridge, mock } = await setup();
    await bridge.start();
    await until(() => bridge.status.companion === "connected");
    expect(await bridge.sendCommand({ type: "setVolume", value: 20 })).toEqual({ ok: true });
    expect(mock.commands.at(-1)).toEqual({ command: "setVolume", data: 20 });
    await until(() => bridge.state?.volume === 20);
  });

  it("serialises bursts within the 2/s rate limit without errors", async () => {
    const { bridge, mock } = await setup();
    await bridge.start();
    await until(() => bridge.status.companion === "connected");
    const results = await Promise.all([1, 2, 3, 4].map(() => bridge.sendCommand({ type: "next" })));
    expect(results.every(r => r.ok)).toBe(true);
    expect(mock.commands.filter(c => c.command === "next").length).toBe(4);
  });

  it.each([
    ["empty player", true, { type: "changeVideo", videoId: "aaaaaaaaaaa" }],
    ["paused queue", false, { type: "playQueueIndex", index: 0, videoId: "aaaaaaaaaaa" }],
    ["paused playlist", false, { type: "changeVideo", playlistId: "PL123" }],
  ] as const)("starts the selected track from %s", async (_label, empty, command) => {
    const { bridge, mock } = await setup();
    mock.emptyPlayer = empty;
    mock.state.player.trackState = empty ? -1 : 0;
    await bridge.start();
    await until(() => bridge.status.companion === "connected");
    expect(await bridge.sendCommand(command)).toEqual({ ok: true });
    await until(() => bridge.state?.trackState === "playing");
    expect(mock.commands.map(entry => entry.command)).toEqual([command.type, "play"]);
  });

  it("cancels auto-play when a newer playback control is requested", async () => {
    const { bridge, mock } = await setup();
    mock.state.player.trackState = 0;
    await bridge.start();
    await until(() => bridge.status.companion === "connected");
    expect(await bridge.sendCommand({ type: "changeVideo", videoId: "aaaaaaaaaaa" })).toEqual({ ok: true });
    await until(() => bridge.state?.video?.videoId === "aaaaaaaaaaa");
    expect(await bridge.sendCommand({ type: "pause" })).toEqual({ ok: true });
    await new Promise(resolve => setTimeout(resolve, 600));
    expect(mock.commands.map(entry => entry.command)).toEqual(["changeVideo", "pause"]);
  });

  it("rejects stale queue indices without calling YTMDesktop", async () => {
    const { bridge, mock } = await setup();
    await bridge.start();
    await until(() => bridge.status.companion === "connected");
    const before = mock.commands.length;
    const r = await bridge.sendCommand({ type: "queueRemove", index: 0, videoId: "zzzzzzzzzzz" });
    expect(r).toMatchObject({ ok: false, error: "stale_queue" });
    expect(mock.commands.length).toBe(before);
  });

  it("detects YTMDesktop versions without queue editing", async () => {
    const { bridge } = await setup({ legacy: true });
    await bridge.start();
    await until(() => bridge.status.companion === "connected");
    const r = await bridge.sendCommand({ type: "queueRemove", index: 0, videoId: "aaaaaaaaaaa" });
    expect(r).toMatchObject({ ok: false, error: "unsupported" });
    expect(bridge.status.queueEditSupported).toBe(false);
  });

  it("goes to auth_required when the token is revoked and does not re-authorize by itself", async () => {
    const { bridge, mock, store } = await setup();
    await bridge.start();
    await until(() => bridge.status.companion === "connected");
    await mock.revokeAll();
    await until(() => bridge.status.companion === "auth_required");
    expect(await store.load()).toBeNull();
    expect(bridge.auth.phase).toBe("idle");
  });

  it("reconnects after YTMDesktop restarts and keeps the last state meanwhile", async () => {
    const { bridge, mock } = await setup();
    await bridge.start();
    await until(() => bridge.status.companion === "connected");
    const port = mock.port;
    await mock.stop();
    await until(() => bridge.status.companion === "offline" || bridge.status.companion === "reconnecting");
    expect(bridge.state?.video?.title).toBe("Second");
    expect(await bridge.sendCommand({ type: "next" })).toMatchObject({ ok: false, error: "companion_offline" });
    await mock.start(port);
    await until(() => bridge.status.companion === "connected", 10000);
  });

  it("respects the /state rate limit (429) during reconnects", async () => {
    const { bridge, mock } = await setup({ stateLimitMs: 300 });
    await bridge.start();
    await until(() => bridge.status.companion === "connected");
    const port = mock.port;
    await mock.stop();
    await mock.start(port);
    await until(() => bridge.status.companion === "connected", 10000);
    expect(mock.stateRequests).toBeGreaterThanOrEqual(1);
  });

  it("applies playlist-created / playlist-deleted events", async () => {
    const { bridge, mock } = await setup();
    await bridge.start();
    await until(() => bridge.playlists.items.length === 2);
    mock.emit("playlist-created", { id: "PL3", title: "New" });
    await until(() => bridge.playlists.items.some(p => p.id === "PL3"));
    mock.emit("playlist-deleted", "PL1");
    await until(() => !bridge.playlists.items.some(p => p.id === "PL1"));
  });
});
