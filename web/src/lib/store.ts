import { io, type Socket } from "socket.io-client";
import { useSyncExternalStore } from "react";
import type {
  AlbumResult,
  BridgeStatus,
  ClientCommand,
  ClientToServerEvents,
  CommandResult,
  Features,
  HelloPayload,
  HistoryEntry,
  SearchResponse,
  PlayerSnapshot,
  PlaylistsSnapshot,
  ServerToClientEvents,
} from "../../../src/shared/protocol";

export type Session = "checking" | "paired" | "unpaired" | "unreachable";
export type Conn = "idle" | "connecting" | "connected" | "reconnecting" | "disconnected";

export interface AppState {
  session: Session;
  deviceName: string | null;
  conn: Conn;
  status: BridgeStatus | null;
  player: PlayerSnapshot | null;
  /** performance.now() when `player` arrived on this phone (for progress interpolation). */
  playerAt: number;
  playlists: PlaylistsSnapshot;
  history: HistoryEntry[];
  features: Features;
  insecure: boolean;
  version: string | null;
}

let state: AppState = {
  session: "checking",
  deviceName: null,
  conn: "idle",
  status: null,
  player: null,
  playerAt: 0,
  playlists: { items: [], fetchedAt: null, loading: false, error: null },
  history: [],
  features: { search: false },
  insecure: location.protocol !== "https:",
  version: null,
};

const listeners = new Set<() => void>();
function set(patch: Partial<AppState>): void {
  state = { ...state, ...patch };
  listeners.forEach(l => l());
}
export function useApp(): AppState {
  return useSyncExternalStore(
    l => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}
export const getState = () => state;

type ClientSocket = Socket<ServerToClientEvents, ClientToServerEvents>;
let socket: ClientSocket | null = null;
let carriedProgress: { value: number; until: number } | null = null;

function playerPatch(player: PlayerSnapshot | null): Pick<AppState, "player" | "playerAt"> {
  const previous = state.player;
  const now = performance.now();
  if (carriedProgress && now >= carriedProgress.until) carriedProgress = null;
  if (!player?.video) {
    carriedProgress = null;
  } else if (previous?.video?.videoId !== player.video.videoId) {
    // Companion can publish the new video ID one event before it resets the position.
    const previousProgress = carriedProgress?.value ?? previous?.progress ?? 0;
    carriedProgress = previousProgress > 2 && player.progress === previousProgress
      ? { value: previousProgress, until: now + 1500 }
      : null;
  } else if (player.progress !== carriedProgress?.value) {
    carriedProgress = null;
  }
  return {
    player: player && carriedProgress !== null ? { ...player, progress: 0 } : player,
    playerAt: now,
  };
}

function applyHello(h: HelloPayload): void {
  set({
    status: h.status,
    ...playerPatch(h.state),
    playlists: h.playlists,
    history: h.history,
    features: h.features,
    insecure: h.insecureTransport,
  });
}

function connectSocket(): void {
  if (socket) return;
  set({ conn: "connecting" });
  const s: ClientSocket = io({
    path: "/socket.io",
    transports: ["websocket"],
    reconnectionDelay: 500,
    reconnectionDelayMax: 8000,
    randomizationFactor: 0.3,
    timeout: 6000,
  });
  socket = s;
  s.on("connect", () => set({ conn: "connected" }));
  s.on("hello", applyHello);
  s.on("status", status => set({ status }));
  s.on("state", player => set(playerPatch(player)));
  s.on("playlists", playlists => set({ playlists }));
  s.on("history", history => set({ history }));
  s.on("features", features => set({ features }));
  s.on("revoked", () => unpaired());
  s.on("disconnect", reason => {
    // "io server disconnect" = the bridge kicked us (e.g. access revoked) → re-check the session.
    if (reason === "io server disconnect") void checkSession();
    else set({ conn: "reconnecting" });
  });
  s.on("connect_error", err => {
    if (err.message === "unauthorized") {
      unpaired();
      return;
    }
    set({ conn: s.active ? "reconnecting" : "disconnected" });
  });
  s.io.on("reconnect_failed", () => set({ conn: "disconnected" }));
}

function closeSocket(): void {
  if (!socket) return;
  socket.removeAllListeners();
  socket.io.removeAllListeners();
  socket.disconnect();
  socket = null;
}

function unpaired(): void {
  closeSocket();
  set({ session: "unpaired", conn: "idle", deviceName: null, ...playerPatch(null) });
}

export async function checkSession(): Promise<void> {
  try {
    const res = await fetch("/api/session", { cache: "no-store", credentials: "same-origin" });
    const json = (await res.json()) as { paired: boolean; deviceName: string | null; insecureTransport: boolean; version?: string };
    set({ insecure: json.insecureTransport, version: json.version ?? null });
    if (json.paired) {
      set({ session: "paired", deviceName: json.deviceName });
      connectSocket();
    } else {
      unpaired();
    }
  } catch {
    set({ session: state.session === "paired" ? "paired" : "unreachable", conn: state.session === "paired" ? "disconnected" : state.conn });
  }
}

async function postJson<T>(path: string, body: unknown): Promise<{ ok: boolean; data: T } | null> {
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(body),
    });
    return { ok: res.ok, data: (await res.json().catch(() => ({}))) as T };
  } catch {
    return null;
  }
}

/** Step 1 of pairing: ask the PC. The user then allows the device in YTM Remote on the PC. */
export async function requestPairing(
  name: string,
): Promise<{ ok: true; requestId: string; shortCode: string; expiresAt: number } | { ok: false; message: string }> {
  const r = await postJson<{ requestId?: string; shortCode?: string; expiresAt?: number; message?: string }>("/api/pair/request", { name });
  if (!r) return { ok: false, message: "Cannot reach the PC. Check that the phone is on the same Wi-Fi." };
  if (!r.ok || !r.data.requestId) return { ok: false, message: r.data.message ?? "The PC did not accept the request." };
  return { ok: true, requestId: r.data.requestId, shortCode: r.data.shortCode ?? "", expiresAt: r.data.expiresAt ?? 0 };
}

/** Step 2: poll until the PC decides. On approval the device cookie is set and the app connects. */
export async function pollPairing(requestId: string): Promise<"pending" | "approved" | "denied" | "expired" | "offline"> {
  const r = await postJson<{ state?: string; name?: string }>("/api/pair/poll", { requestId });
  if (!r) return "offline";
  const st = r.data.state;
  if (st === "approved") {
    set({ session: "paired", deviceName: r.data.name ?? null });
    connectSocket();
    return "approved";
  }
  return st === "denied" || st === "expired" ? st : "pending";
}

/** Music search (runs on the PC). */
export async function searchMusic(query: string): Promise<{ ok: true; data: SearchResponse } | { ok: false; message: string }> {
  const s = socket;
  if (!s || !s.connected) return { ok: false, message: "Not connected to the PC" };
  try {
    return await s.timeout(12000).emitWithAck("search", query);
  } catch {
    return { ok: false, message: "No answer from the PC" };
  }
}

export async function browseAlbum(albumId: string): Promise<AlbumResult> {
  const s = socket;
  if (!s?.connected) return { ok: false, message: "Not connected to the PC" };
  try {
    return await s.timeout(12000).emitWithAck("browseAlbum", albumId);
  } catch {
    return { ok: false, message: "No answer from the PC" };
  }
}

export async function browsePlaylist(playlistId: string): Promise<AlbumResult> {
  const s = socket;
  if (!s?.connected) return { ok: false, message: "Not connected to the PC" };
  try {
    return await s.timeout(12000).emitWithAck("browsePlaylist", playlistId);
  } catch {
    return { ok: false, message: "No answer from the PC" };
  }
}

export async function unpair(): Promise<void> {
  try {
    await fetch("/api/unpair", { method: "POST", credentials: "same-origin" });
  } finally {
    unpaired();
  }
}

function randomId(): string {
  // crypto.randomUUID needs a secure context; getRandomValues works on plain HTTP too.
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
}

/**
 * Send a command once. Never queued while offline and never retried automatically:
 * if the outcome is unknown the user sees an error and the next state update shows the truth.
 */
export async function send(command: ClientCommand): Promise<CommandResult> {
  const s = socket;
  if (!s || !s.connected) return { ok: false, error: "companion_offline", message: "Not connected to the PC" };
  try {
    return await s.timeout(6000).emitWithAck("command", { id: randomId(), command });
  } catch {
    return { ok: false, error: "companion_offline", message: "No answer from the PC" };
  }
}

export async function refreshPlaylists(): Promise<CommandResult> {
  const s = socket;
  if (!s || !s.connected) return { ok: false, error: "companion_offline", message: "Not connected to the PC" };
  try {
    return await s.timeout(25000).emitWithAck("refreshPlaylists");
  } catch {
    return { ok: false, error: "companion_offline", message: "No answer from the PC" };
  }
}

/**
 * iOS suspends pages in the background and does not keep WebSockets alive.
 * When we come back, verify the connection quickly instead of waiting for ping timeouts.
 */
async function revalidate(): Promise<void> {
  if (state.session !== "paired") {
    if (state.session === "unreachable") void checkSession();
    return;
  }
  const s = socket;
  if (!s) return connectSocket();
  if (!s.connected) {
    set({ conn: "reconnecting" });
    s.connect();
    return;
  }
  try {
    const hello = await s.timeout(2500).emitWithAck("resync");
    applyHello(hello);
  } catch {
    // The socket looked open but is dead (typical after unlocking the phone): reconnect now.
    set({ conn: "reconnecting" });
    s.disconnect();
    s.connect();
  }
}

let lastRevalidate = 0;
function onResume(): void {
  if (document.visibilityState !== "visible") return;
  const now = Date.now();
  if (now - lastRevalidate < 1000) return;
  lastRevalidate = now;
  void revalidate();
}

export function startApp(): void {
  document.addEventListener("visibilitychange", onResume);
  window.addEventListener("pageshow", onResume);
  window.addEventListener("online", onResume);
  window.addEventListener("focus", onResume);
  window.addEventListener("offline", () => set({ conn: socket ? "reconnecting" : state.conn }));
  void checkSession();
}

/** Current position in seconds with local interpolation while playing and connected. */
export function currentProgress(s: AppState, now = performance.now()): number {
  const p = s.player;
  if (!p) return 0;
  const live = s.conn === "connected" && s.status?.companion === "connected";
  let t = p.progress;
  if (live && p.trackState === "playing" && !p.adPlaying) t += (now - s.playerAt) / 1000;
  const d = p.video?.durationSeconds ?? 0;
  return d > 0 ? Math.min(t, d) : t;
}
