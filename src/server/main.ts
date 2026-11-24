import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { CompanionBridge } from "./companion/bridge";
import { applyEnvOverrides, ConfigSchema, loadConfig, mergeSettings, saveConfig, type Config } from "./config";
import { DeviceStore } from "./devices/deviceStore";
import { PairingManager } from "./devices/pairing";
import { HistoryStore } from "./history";
import { createApp } from "./http/app";
import { YtmSearch } from "./search/ytmSearch";
import { Logger } from "./util/logger";
import { dataDir, runtimeDir } from "./util/paths";
import { createSecretStore } from "./util/secretStore";
import { readJsonFile, writeJsonFile } from "./util/jsonFile";
import { APP_VERSION } from "./version";

/*
 * Entry point of the Remote Bridge.
 * - Standalone (`npm run dev`, `npm start`): single instance via control.json, port from config.
 * - Managed (YTMR_MANAGED=1, started by "YTM Remote.exe"): the Windows app owns single-instance,
 *   window and tray; the bridge reports lifecycle events on stdout and exits with code 75 to be restarted.
 */

interface ControlFile {
  pid: number;
  port: number;
  secure?: boolean;
  controlToken?: string;
  startedAt: number;
}

/** Exit code that asks the Windows shell to start the server again. */
const RESTART_EXIT_CODE = 75;

const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log(APP_VERSION);
  process.exit(0);
}
const flag = (name: string) => args.includes(name);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

function webRoot(): string {
  // Packaged: YTMR_WEB_ROOT from the shell. Bundled zip: <app>/server.cjs + <app>/web. Dev (tsx): dist/web.
  const scriptDir = path.dirname(path.resolve(process.argv[1] ?? "."));
  const candidates = [
    process.env.YTMR_WEB_ROOT ?? "",
    path.join(scriptDir, "web"),
    path.resolve(scriptDir, "../../dist/web"),
    path.resolve("dist/web"),
  ].filter(Boolean);
  return candidates.find(p => fs.existsSync(path.join(p, "index.html"))) ?? candidates[0]!;
}

function openInBrowser(url: string): void {
  if (process.platform !== "win32") return;
  spawn("rundll32.exe", ["url.dll,FileProtocolHandler", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
}

async function isBridgeRunning(port: number, secure = false): Promise<boolean> {
  try {
    const res = await fetch(`${secure ? "https" : "http"}://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    const json = (await res.json()) as { app?: string };
    return json.app === "ytm-remote";
  } catch {
    return false;
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function stopRunning(controlPath: string): Promise<number> {
  const control = readJsonFile(controlPath) as ControlFile | undefined;
  if (!control?.controlToken || !pidAlive(control.pid)) {
    console.log("YTM Remote is not running.");
    return 0;
  }
  try {
    const res = await fetch(`${control.secure ? "https" : "http"}://127.0.0.1:${control.port}/api/admin/shutdown`, {
      method: "POST",
      headers: { "X-Control-Token": control.controlToken },
      signal: AbortSignal.timeout(3000),
      redirect: "error",
    });
    if (!res.ok) throw new Error("Shutdown was not accepted");
  } catch {
    console.error("Could not stop the development bridge.");
    return 1;
  }
  for (let i = 0; i < 30 && pidAlive(control.pid); i++) await new Promise(r => setTimeout(r, 200));
  if (pidAlive(control.pid)) {
    console.error("The development bridge did not exit.");
    return 1;
  }
  console.log("YTM Remote stopped.");
  return 0;
}

/** True if nothing listens on 0.0.0.0:port right now. */
function portFree(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const srv = net.createServer();
    srv.once("error", () => resolve(false));
    srv.listen({ host: "0.0.0.0", port, exclusive: true }, () => srv.close(() => resolve(true)));
  });
}

/** Machine-readable lifecycle events for the Windows shell (one line per event on stdout). */
function emitEvent(event: Record<string, unknown>): void {
  if (process.env.YTMR_MANAGED === "1") process.stdout.write(`@@ytmr ${JSON.stringify(event)}\n`);
}

async function main(): Promise<void> {
  const managed = process.env.YTMR_MANAGED === "1";
  const appExe = managed ? (process.env.YTMR_APP_EXE ?? null) : null;
  const dDir = option("--data-dir") ?? dataDir();
  if (option("--data-dir")) process.env.YTMR_DATA_DIR = dDir;
  const rDir = runtimeDir();
  fs.mkdirSync(dDir, { recursive: true });
  fs.mkdirSync(rDir, { recursive: true });
  // The desktop app and a development bridge use separate control files, so `npm run stop` never stops the app.
  const controlPath = path.join(rDir, managed ? "control-app.json" : "control.json");

  if (flag("--stop")) process.exit(await stopRunning(controlPath));
  if (flag("--print-port")) {
    console.log(applyEnvOverrides(loadConfig(dDir)).port);
    process.exit(0);
  }

  let fileConfig: Config = loadConfig(dDir);
  let config: Config = applyEnvOverrides(fileConfig);
  const portArg = option("--port");
  if (portArg) config = { ...config, port: Number(portArg) };

  const logger = new Logger(config.logLevel);
  const logDir = path.join(rDir, "logs");
  logger.attachFile(logDir);
  logger.info(`YTM Remote ${APP_VERSION} starting (${managed ? "desktop app" : "standalone"})`);

  // Both modes share the Companion identity and user files. Do not start a second writer.
  for (const name of ["control.json", "control-app.json"]) {
    const existing = readJsonFile(path.join(rDir, name)) as ControlFile | undefined;
    if (existing && pidAlive(existing.pid) && (await isBridgeRunning(existing.port, existing.secure))) {
      logger.info(`YTM Remote is already running (pid ${existing.pid}, port ${existing.port})`);
      if (flag("--open") && name === "control.json") openInBrowser(`http://127.0.0.1:${existing.port}/desktop`);
      emitEvent({ event: "error", reason: "already_running" });
      process.exit(managed ? 1 : 0);
    }
  }

  // The desktop app must come up even if the port is taken (e.g. by a development bridge): try the next ports.
  let port = config.port;
  if (managed) {
    for (let p = config.port; p <= Math.min(config.port + 9, 65535); p++) {
      if (await portFree(p)) {
        port = p;
        break;
      }
    }
    if (port !== config.port) logger.warn(`Port ${config.port} is in use; using ${port} for this session`);
  }
  const runtimeConfig: Config = { ...config, port };

  const secretStore = createSecretStore(dDir);
  const bridge = new CompanionBridge({ companionUrl: config.companionUrl, secretStore, logger });
  const devices = new DeviceStore(dDir);
  const pairing = new PairingManager();
  const history = new HistoryStore(dDir);
  bridge.on("state", state => history.observe(state));
  const controlToken = process.env.YTMR_CONTROL_TOKEN || crypto.randomBytes(24).toString("base64url");

  let shuttingDown = false;
  const shutdown = async (reason: string, exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`shutting down (${reason})`);
    const force = setTimeout(() => process.exit(exitCode), 4000);
    force.unref();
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
    process.exit(exitCode);
  };

  const { app, io } = await createApp({
    config: runtimeConfig,
    bridge,
    devices,
    pairing,
    history,
    search: new YtmSearch(),
    logger,
    webRoot: webRoot(),
    controlToken,
    secretStoreKind: secretStore.kind,
    logDir,
    dataDir: dDir,
    appExe,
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
        effective.companionUrl !== runtimeConfig.companionUrl ||
        JSON.stringify(effective.tls) !== JSON.stringify(runtimeConfig.tls) ||
        JSON.stringify(effective.extraHosts) !== JSON.stringify(runtimeConfig.extraHosts);
    },
    onShutdown: () => void shutdown("shutdown request"),
    onRestart: managed ? () => void shutdown("restart requested", RESTART_EXIT_CODE) : null,
  });

  if (managed) {
    process.stdin.once("end", () => void shutdown("desktop app went away"));
    process.stdin.resume();
  }

  try {
    await app.listen({ host: "0.0.0.0", port });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EADDRINUSE") {
      if (!managed && (await isBridgeRunning(port, config.tls !== null))) {
        logger.info("YTM Remote is already running on this port");
        if (flag("--open")) openInBrowser(`http://127.0.0.1:${port}/desktop`);
        process.exit(0);
      }
      logger.error(`Port ${port} is used by another program. Choose another port in Settings.`);
    } else {
      logger.error("Could not start the HTTP server", err);
    }
    emitEvent({ event: "error", reason: code === "EADDRINUSE" ? "port_in_use" : "listen_failed", port });
    process.exit(1);
  }

  const scheme = config.tls ? "https" : "http";
  writeJsonFile(controlPath, {
    pid: process.pid, port, secure: config.tls !== null, ...(managed ? {} : { controlToken }), startedAt: Date.now(),
  } satisfies ControlFile);
  logger.info(`listening on port ${port} (${scheme}); desktop UI: ${scheme}://127.0.0.1:${port}/desktop`);
  if (!config.tls) logger.warn("Running without HTTPS: traffic on the local network is not encrypted.");
  emitEvent({ event: "ready", port, secure: config.tls !== null, version: APP_VERSION });

  await bridge.start();
  if (flag("--open") && !managed) openInBrowser(`${scheme}://127.0.0.1:${port}/desktop`);

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGBREAK", () => void shutdown("SIGBREAK"));
  process.on("uncaughtException", err => {
    logger.error("uncaught exception", err);
    void shutdown("uncaught exception", 1);
  });
  process.on("unhandledRejection", err => {
    logger.error("unhandled rejection", err);
  });
}

void main();
