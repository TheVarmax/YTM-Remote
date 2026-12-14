import fs from "node:fs";
import path from "node:path";
import { app, BaseWindow, Menu, nativeImage, session, shell, Tray, WebContentsView, type WebContents } from "electron";
import { applyEnvOverrides, loadConfig } from "../server/config";
import { BridgeStartError, controlFilePath, pidAlive, startBridge, type ControlFile, type RunningBridge } from "../server/server";
import { readJsonFile } from "../server/util/jsonFile";
import { dataDir, runtimeDir } from "../server/util/paths";
import { setAutostartHost } from "../server/util/system";
import { firewall } from "../server/util/firewall";
import { PageBridge } from "./pageBridge";

/*
 * YTM Remote desktop app: one window with two tabs, YouTube Music (the player) and the control centre,
 * the phone server running in this process, and a tray icon. One instance per user.
 */

const YTM_ORIGIN = "https://music.youtube.com";
const PLAYER_PARTITION = "persist:ytmview";
const PANEL_PARTITION = "persist:panel";
const TAB_BAR_HEIGHT = 40;
/** Google sign-in uses the embedded browser's own identity and session. */
const SIGN_IN_URL =
  "https://accounts.google.com/ServiceLogin?ltmpl=music&service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2Fsignin%3Faction_handle_signin%3Dtrue%26app%3Ddesktop%26next%3Dhttps%253A%252F%252Fmusic.youtube.com%252F";

type Tab = "music" | "panel";
/** Same Run-key value name as YTM Remote 2.0, so Setup and the uninstaller find it. */
const LOGIN_ITEM = { name: "YTM Remote", args: ["--autostart"] };

if (!app.isPackaged) {
  const envFile = path.join(app.getAppPath(), ".env");
  if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
}

// Chromium profile (Google session, cache) lives next to the logs, never in the roaming data directory.
// The installed app encrypts cookies (Electron fuse); a development run cannot read them, so it keeps its own profile.
app.setPath("userData", path.join(runtimeDir(), app.isPackaged ? "electron" : "electron-dev"));
app.setAppUserModelId("YTMRemote");

const startedByWindows = process.argv.includes("--autostart");
let bridge: RunningBridge | null = null;
let win: BaseWindow | null = null;
let tabBar: WebContentsView | null = null;
let musicView: WebContentsView | null = null;
let panelView: WebContentsView | null = null;
let activeTab: Tab = "music";
let tray: Tray | null = null;
let quitting = false;

const log = (level: "info" | "warn" | "error", message: string, err?: unknown) => {
  if (bridge) bridge.logger[level](`[app] ${message}`, ...(err ? [err] : []));
  else console[level === "info" ? "log" : level](`[app] ${message}`, err ?? "");
};

function webRoot(): string {
  const candidates = [path.join(process.resourcesPath, "web"), path.join(app.getAppPath(), "dist", "web")];
  return candidates.find(p => fs.existsSync(path.join(p, "index.html"))) ?? candidates[1]!;
}

function desktopPrefs() {
  return applyEnvOverrides(loadConfig(dataDir())).desktop;
}

function isPlayerUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  const host = url.hostname;
  if (host === "music.youtube.com" || host === "consent.youtube.com" || host === "accounts.youtube.com") return true;
  if (host === "accounts.google.com" || host.endsWith(".google.com")) return true; // sign-in, consent, 2-step pages
  if (host === "www.youtube.com" || host === "youtube.com") {
    return ["/signin", "/signin_prompt", "/premium", "/musicpremium"].includes(url.pathname);
  }
  return false;
}

/** Anything a tab may not show opens in the user's browser (https only). */
function openOutside(raw: string): void {
  try {
    if (new URL(raw).protocol === "https:") void shell.openExternal(raw);
  } catch {
    /* ignore malformed links */
  }
}

function isPremiumRedirect(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (url.hostname === "www.youtube.com" || url.hostname === "youtube.com") &&
      (url.pathname === "/premium" || url.pathname === "/musicpremium");
  } catch {
    return false;
  }
}

function lockDown(contents: WebContents, allowed: (url: string) => boolean): void {
  contents.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (e, url) => {
    if (!allowed(url)) {
      e.preventDefault();
      openOutside(url);
    }
  });
  contents.on("will-redirect", (e, url) => {
    if (!allowed(url)) {
      e.preventDefault();
      log("warn", `blocked redirect to ${new URL(url).origin}`);
    }
  });
  contents.on("will-attach-webview", e => e.preventDefault());
}

// ---- tabs ----------------------------------------------------------------------------------------

/** The tab strip is a local page without Node or IPC; a click changes the document title, which the main process reads. */
const TAB_BAR_HTML = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
  html,body{margin:0;height:100%;background:#0f0f0f;color:#aaa;font:13px "Segoe UI",system-ui,sans-serif;user-select:none;overflow:hidden}
  nav{display:flex;height:100%;align-items:flex-end;gap:2px;padding:0 8px}
  button{all:unset;cursor:pointer;padding:0 18px;height:32px;display:flex;align-items:center;border-radius:8px 8px 0 0;color:#aaa}
  button:hover{color:#fff;background:#1c1c1c}
  button[aria-selected=true]{color:#fff;background:#212121}
  button:focus-visible{outline:2px solid #3ea6ff;outline-offset:-2px}
</style></head><body><nav role="tablist">
  <button role="tab" id="music" aria-selected="true">YouTube Music</button>
  <button role="tab" id="panel" aria-selected="false">Control centre</button>
</nav><script>
  function setActive(tab){for(const b of document.querySelectorAll("button"))b.setAttribute("aria-selected",String(b.id===tab));}
  for(const b of document.querySelectorAll("button"))b.addEventListener("click",()=>{setActive(b.id);document.title="tab:"+b.id+":"+Date.now();});
</script></body></html>`;

function layout(): void {
  if (!win) return;
  const { width, height } = win.getContentBounds();
  tabBar?.setBounds({ x: 0, y: 0, width, height: TAB_BAR_HEIGHT });
  const content = { x: 0, y: TAB_BAR_HEIGHT, width, height: Math.max(0, height - TAB_BAR_HEIGHT) };
  musicView?.setBounds(content);
  panelView?.setBounds(content);
}

function selectTab(tab: Tab): void {
  activeTab = tab;
  if (tab === "panel") ensurePanel();
  musicView?.setVisible(tab === "music");
  panelView?.setVisible(tab === "panel");
  (tab === "music" ? musicView : panelView)?.webContents.focus();
  void tabBar?.webContents.executeJavaScript(`setActive(${JSON.stringify(tab)})`).catch(() => undefined);
}

/**
 * The player identifies itself as the plain Chrome it is built on. Electron's default user agent adds
 * "Electron/x" and "ytm-remote/x", and YouTube treats unknown clients differently (formats, sign-in pages).
 * Derived from the session's own UA, so the Chrome version always matches the bundled Chromium.
 */
function chromeUserAgent(ua: string): string {
  return ua
    .replace(/\sElectron\/\S+/i, "")
    .replace(new RegExp(`\\s${app.getName().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\/\\S+`, "i"), "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function createMusicView(): WebContentsView {
  const ses = session.fromPartition(PLAYER_PARTITION);
  ses.setUserAgent(chromeUserAgent(ses.getUserAgent()));
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === "fullscreen"));
  ses.setPermissionCheckHandler((_wc, permission) => permission === "fullscreen");
  const view = new WebContentsView({
    webPreferences: {
      partition: PLAYER_PARTITION,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Keep timers and media events running while the window is hidden in the tray.
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  view.setBackgroundColor("#030303");
  const wc = view.webContents;
  lockDown(wc, isPlayerUrl);
  // YouTube can redirect signed-out visitors to a Premium page instead of the player.
  wc.on("will-redirect", (e, url) => {
    if (isPremiumRedirect(url)) {
      e.preventDefault();
      void wc.loadURL(SIGN_IN_URL);
    }
  });
  wc.on("render-process-gone", (_e, details) => {
    log("error", `player page process gone (${details.reason}); reloading`);
    if (!quitting) void wc.loadURL(YTM_ORIGIN);
  });
  void wc.loadURL(YTM_ORIGIN);
  return view;
}

function panelOrigin(): string | null {
  return bridge ? `${bridge.secure ? "https" : "http"}://127.0.0.1:${bridge.port}` : null;
}

function isPanelUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.origin === panelOrigin() && url.pathname.startsWith("/desktop");
  } catch {
    return false;
  }
}

function setupPanelSession(): void {
  const ses = session.fromPartition(PANEL_PARTITION);
  ses.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on("will-download", e => e.preventDefault());
  // The control token goes only to the local desktop page and its admin API, in the control centre session.
  ses.webRequest.onBeforeSendHeaders((details, cb) => {
    const headers = { ...details.requestHeaders };
    try {
      const url = new URL(details.url);
      if (bridge && url.origin === panelOrigin() && (url.pathname.startsWith("/desktop") || url.pathname.startsWith("/api/admin/"))) {
        headers["X-Control-Token"] = bridge.controlToken;
      }
    } catch {
      /* not a URL we handle */
    }
    cb({ requestHeaders: headers });
  });
}

const PANEL_UNAVAILABLE = "data:text/html;charset=utf-8," + encodeURIComponent(
  `<!doctype html><meta charset="utf-8"><body style="margin:0;display:grid;place-items:center;height:100vh;background:#0f0f0f;color:#ccc;font:14px 'Segoe UI',sans-serif">` +
    `<p>The phone server is not running. Check the log in %LOCALAPPDATA%\\YTMRemote\\logs and restart YTM Remote.</p></body>`,
);

function loadPanel(): void {
  if (!panelView) return;
  const origin = panelOrigin();
  void panelView.webContents.loadURL(origin ? `${origin}/desktop` : PANEL_UNAVAILABLE);
}

function ensurePanel(): void {
  if (panelView || !win) return;
  panelView = new WebContentsView({
    webPreferences: { partition: PANEL_PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  panelView.setBackgroundColor("#0f0f0f");
  lockDown(panelView.webContents, url => isPanelUrl(url) || url === PANEL_UNAVAILABLE);
  win.contentView.addChildView(panelView);
  layout();
  loadPanel();
}

function createWindow(): BaseWindow {
  const w = new BaseWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 520,
    title: "YTM Remote",
    show: false,
    backgroundColor: "#0f0f0f",
    autoHideMenuBar: true,
  });
  win = w;
  tabBar = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, javascript: true } });
  tabBar.setBackgroundColor("#0f0f0f");
  lockDown(tabBar.webContents, () => false);
  tabBar.webContents.on("page-title-updated", (e, title) => {
    e.preventDefault();
    const m = /^tab:(music|panel):/.exec(title);
    if (m) selectTab(m[1] as Tab);
  });
  void tabBar.webContents.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(TAB_BAR_HTML));
  musicView = createMusicView();
  w.contentView.addChildView(tabBar);
  w.contentView.addChildView(musicView);
  w.on("resize", layout);
  w.on("close", e => {
    if (!quitting && desktopPrefs().closeToTray) {
      e.preventDefault();
      w.hide();
    }
  });
  w.on("minimize", () => {
    if (desktopPrefs().minimizeToTray) w.hide();
  });
  w.on("closed", () => {
    win = tabBar = musicView = panelView = null;
  });
  layout();
  selectTab("music");
  if (!(startedByWindows && desktopPrefs().startMinimized)) w.show();
  return w;
}

function showWindow(tab?: Tab): void {
  const w = win ?? createWindow();
  if (tab) selectTab(tab);
  if (w.isMinimized()) w.restore();
  w.show();
  w.focus();
}

function createTray(): void {
  const icon = nativeImage.createFromPath(path.join(webRoot(), "icon-192.png")).resize({ width: 32, height: 32 });
  tray = new Tray(icon);
  tray.setToolTip("YTM Remote");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "YouTube Music", click: () => showWindow("music") },
    { label: "Control centre", click: () => showWindow("panel") },
    { type: "separator" },
    { label: "Quit YTM Remote", click: () => app.quit() },
  ]));
  tray.on("click", () => showWindow(activeTab));
}

// ---- phone server --------------------------------------------------------------------------------

async function runBridge(): Promise<void> {
  bridge = await startBridge({
    appExe: app.isPackaged ? process.execPath : null,
    webRoot: webRoot(),
    onRestart: () => void restartBridge(),
    createPlayer: logger => new PageBridge(() => musicView?.webContents ?? null, logger),
  });
}

async function restartBridge(): Promise<void> {
  const old = bridge;
  bridge = null;
  await old?.stop();
  try {
    await runBridge();
  } catch (err) {
    log("error", "could not restart the phone server", err);
  }
  loadPanel();
}

/**
 * `YTM Remote.exe --shutdown` (used by Setup before an upgrade and by the uninstaller): ask the running
 * instance to quit and wait until it is gone. Exit code 0 = no instance is running any more.
 */
async function shutdownRunningInstance(): Promise<never> {
  if (app.requestSingleInstanceLock({ shutdown: true })) app.exit(0);
  const control = readJsonFile(controlFilePath()) as ControlFile | undefined;
  for (let i = 0; i < 75; i++) {
    if (!control || control.pid === process.pid || !pidAlive(control.pid)) break;
    await new Promise(r => setTimeout(r, 200));
  }
  app.exit(control && pidAlive(control.pid) ? 1 : 0);
  return new Promise<never>(() => undefined);
}

if (app.isPackaged && (process.argv.includes("--setup-firewall") || process.argv.includes("--remove-firewall"))) {
  const action = process.argv.includes("--remove-firewall") ? "remove" : "repair";
  void firewall(action, loadConfig(dataDir()).port).then(result => app.exit(result === "configured" ? 0 : 1));
} else if (process.argv.includes("--shutdown")) {
  void shutdownRunningInstance();
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_e, _argv, _cwd, data) => {
    if (data && typeof data === "object" && (data as { shutdown?: unknown }).shutdown === true) app.quit();
    else showWindow();
  });

  setAutostartHost({
    get: () => Promise.resolve(app.getLoginItemSettings(LOGIN_ITEM).openAtLogin),
    set: enabled => {
      app.setLoginItemSettings({ ...LOGIN_ITEM, openAtLogin: enabled });
      return Promise.resolve(app.getLoginItemSettings(LOGIN_ITEM).openAtLogin === enabled);
    },
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    setupPanelSession();
    createWindow();
    try {
      await runBridge();
    } catch (err) {
      // The player still works without the phone server; the control centre tab explains the problem.
      const reason = err instanceof BridgeStartError ? err.reason : "listen_failed";
      log("error", `phone server did not start (${reason})`, err);
    }
    loadPanel();
    createTray();
  }).catch(err => {
    log("error", "startup failed", err);
    app.exit(1);
  });

  // The tray keeps the app alive when the window is hidden or closed.
  app.on("window-all-closed", () => undefined);

  app.on("before-quit", e => {
    if (quitting) return;
    quitting = true;
    if (!bridge) return;
    e.preventDefault();
    const force = setTimeout(() => app.exit(0), 4000);
    void bridge.stop().finally(() => {
      clearTimeout(force);
      app.exit(0);
    });
  });
}
