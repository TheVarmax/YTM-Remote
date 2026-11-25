import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { applyEnvOverrides, ConfigSchema, loadConfig, mergeSettings, saveConfig, type Config } from "./config";
import { DeviceStore } from "./devices/deviceStore";
import { PairingManager } from "./devices/pairing";
import { HistoryStore } from "./history";
import { createApp } from "./http/app";
import type { PlayerBridge } from "./playerBridge";
import { YtmSearch } from "./search/ytmSearch";
import { readJsonFile, writeJsonFile } from "./util/jsonFile";
import { Logger } from "./util/logger";
import { dataDir, runtimeDir } from "./util/paths";
import { APP_VERSION } from "./version";

/** The phone server runs inside the Electron app. */

export interface ControlFile {
  pid: number;
  port: number;
  secure: boolean;
  startedAt: number;
}

export type StartFailure = "already_running" | "port_in_use" | "listen_failed";

export class BridgeStartError extends Error {
  constructor(readonly reason: StartFailure, readonly port: number | null, message: string) {
    super(message);
  }
}

export interface StartOptions {
  /** Executable of the desktop app (enables Windows startup settings). null for an unpackaged build. */
  appExe: string | null;
  /** Directory with the built web UI. */
  webRoot: string;
  dataDir?: string;
  port?: number;
  controlToken?: string;
  /** Called when the desktop UI asks for a restart (port change). null = not supported. */
  onRestart: (() => void) | null;
  createPlayer: (logger: Logger) => PlayerBridge;
}

export interface RunningBridge {
  port: number;
  secure: boolean;
  controlToken: string;
  logger: Logger;
  /** Closes HTTP, Socket.IO and the embedded player bridge and flushes files. Safe to call twice. */
  stop(): Promise<void>;
}

export function isBridgeRunning(port: number, secure = false): Promise<boolean> {
  return fetch(`${secure ? "https" : "http"}://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) })
    .then(res => res.json() as Promise<{ app?: string }>)
    .then(json => json.app === "ytm-remote")
    .catch(() => false);
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** True if nothing listens on 0.0.0.0:port right now. */
function portFree(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const srv = net.createServer();
    srv.once("error", () => resolve(false));
    srv.listen({ host: "0.0.0.0", port, exclusive: true }, () => srv.close(() => resolve(true)));
  });
}

export function controlFilePath(): string {
  return path.join(runtimeDir(), "control-app.json");
}

export async function startBridge(opts: StartOptions): Promise<RunningBridge> {
  const dDir = opts.dataDir ?? dataDir();
  const rDir = runtimeDir();
  fs.mkdirSync(dDir, { recursive: true });
  fs.mkdirSync(rDir, { recursive: true });
  const controlPath = controlFilePath();

  let fileConfig: Config = loadConfig(dDir);
  let config: Config = applyEnvOverrides(fileConfig);
  if (opts.port) config = { ...config, port: opts.port };

  const logger = new Logger(config.logLevel);
  const logDir = path.join(rDir, "logs");
  logger.attachFile(logDir);
  logger.info(`YTM Remote ${APP_VERSION} starting (desktop app)`);

  const existing = readJsonFile(controlPath) as ControlFile | undefined;
  if (existing && existing.pid !== process.pid && pidAlive(existing.pid) && (await isBridgeRunning(existing.port, existing.secure))) {
    logger.info(`YTM Remote is already running (pid ${existing.pid}, port ${existing.port})`);
    throw new BridgeStartError("already_running", existing.port, "YTM Remote is already running");
  }

  let port = config.port;
  for (let candidate = config.port; candidate <= Math.min(config.port + 9, 65535); candidate++) {
    if (await portFree(candidate)) {
      port = candidate;
      break;
    }
  }
  if (port !== config.port) logger.warn(`Port ${config.port} is in use; using ${port} for this session`);
  const runtimeConfig: Config = { ...config, port };

  const bridge = opts.createPlayer(logger);
  const devices = new DeviceStore(dDir);
  const pairing = new PairingManager();
  const history = new HistoryStore(dDir);
  bridge.on("state", state => history.observe(state));
  const controlToken = opts.controlToken || crypto.randomBytes(24).toString("base64url");

  const { app, io } = await createApp({
    config: runtimeConfig,
    bridge,
    devices,
    pairing,
    history,
    search: new YtmSearch(),
    logger,
    webRoot: opts.webRoot,
    controlToken,
    logDir,
    dataDir: dDir,
    appExe: opts.appExe,
    getConfig: () => applyEnvOverrides(fileConfig),
    updateSettings: patch => {
      // Persist on top of the file contents so YTMR_* environment overrides are never written to disk.
      const next = mergeSettings(loadConfig(dDir), patch);
      saveConfig(dDir, next);
      fileConfig = next;
      logger.info("settings saved");
      return patch.port !== undefined && patch.port !== runtimeConfig.port;
    },
    resetSettings: () => {
      const next = ConfigSchema.parse({});
      saveConfig(dDir, next);
      fileConfig = next;
      const effective = applyEnvOverrides(fileConfig);
      logger.setLevel(effective.logLevel);
      return effective.port !== runtimeConfig.port ||
        JSON.stringify(effective.tls) !== JSON.stringify(runtimeConfig.tls) ||
        JSON.stringify(effective.extraHosts) !== JSON.stringify(runtimeConfig.extraHosts);
    },
    onRestart: opts.onRestart,
  });

  try {
    await app.listen({ host: "0.0.0.0", port });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    await bridge.stop();
    if (code === "EADDRINUSE") {
      logger.error(`Port ${port} is used by another program. Choose another port in Settings.`);
      throw new BridgeStartError("port_in_use", port, `Port ${port} is in use`);
    }
    logger.error("Could not start the HTTP server", err);
    throw new BridgeStartError("listen_failed", port, "Could not start the HTTP server");
  }

  const secure = config.tls !== null;
  writeJsonFile(controlPath, {
    pid: process.pid, port, secure, startedAt: Date.now(),
  } satisfies ControlFile);
  const scheme = secure ? "https" : "http";
  logger.info(`listening on port ${port} (${scheme}); desktop UI: ${scheme}://127.0.0.1:${port}/desktop`);
  if (!secure) logger.warn("Running without HTTPS: traffic on the local network is not encrypted.");

  await bridge.start();

  let stopping: Promise<void> | null = null;
  const stop = () => {
    stopping ??= (async () => {
      logger.info("stopping");
      try {
        io.close();
        await app.close();
      } catch {
        /* ignore */
      }
      await bridge.stop();
      devices.flush();
      history.flush();
      const current = readJsonFile(controlPath) as ControlFile | undefined;
      if (current?.pid === process.pid) fs.rmSync(controlPath, { force: true });
    })();
    return stopping;
  };

  return { port, secure, controlToken, logger, stop };
}
