import { art } from "./media";
import { currentProgress, getState, subscribeApp } from "./store";
import { run } from "./toast";

export const supportsMedia = !!navigator.mediaSession && typeof MediaMetadata !== "undefined";
let enabled = true;
try { enabled = localStorage.getItem("phoneMedia") !== "off"; } catch { /* private browsing */ }
export const mediaEnabled = () => enabled;

function connected() {
  const s = getState();
  return s.session === "paired" && s.conn === "connected" && s.status?.phase === "ready" ? s.player : null;
}

const session = navigator.mediaSession;
let audio: HTMLAudioElement | undefined;
let metadataKey = "";
let playing = false;
let active = false;
let suspended = false;
let activateUntil = 0;
const actions: MediaSessionAction[] = ["play", "pause", "nexttrack", "previoustrack", "seekto", "seekforward", "seekbackward"];

function handle(details: MediaSessionActionDetails) {
  const p = connected();
  if (!active || !p?.video) return;
  switch (details.action) {
    case "play":
      if (p.trackState === "paused") void run({ type: "play" });
      else if (p.trackState === "playing") sync(true);
      break;
    case "pause": void run({ type: "pause" }); break;
    case "nexttrack": void run({ type: "next" }); break;
    case "previoustrack": void run({ type: "previous" }); break;
    case "seekto":
    case "seekforward":
    case "seekbackward": {
      const duration = p.video.durationSeconds;
      if (p.video.isLive || p.adPlaying || !duration) return;
      const delta = (details.seekOffset ?? 10) * (details.action === "seekforward" ? 1 : -1);
      const time = details.action === "seekto" ? details.seekTime : currentProgress(getState()) + delta;
      if (time !== undefined && Number.isFinite(time)) void run({ type: "seekTo", seconds: Math.max(0, Math.min(time, duration)) });
    }
  }
}

function handlers(on: boolean) {
  for (const action of actions) {
    try { session.setActionHandler(action, on ? handle : null); } catch { /* unsupported action */ }
  }
}

function sync(gesture = false) {
  // Partial Media Session implementations must never interrupt the store's other subscribers.
  try { updateSession(gesture); } catch { /* browser declined the media session */ }
}

function updateSession(gesture: boolean) {
  if (!supportsMedia) return;
  const p = connected();
  const v = p?.video;
  if (!enabled || suspended || !p || !v) {
    if (!active) return;
    active = playing = false;
    metadataKey = "";
    audio?.pause();
    handlers(false);
    session.metadata = null;
    session.playbackState = "none";
    session.setPositionState?.();
    return;
  }
  const running = p.trackState === "playing";
  if (!active) {
    if ((!gesture && performance.now() >= activateUntil) || !running || document.visibilityState !== "visible") return;
    // A real media element is needed for system controls. This local PCM loop
    // contains only silence. No YouTube audio is downloaded by the phone.
    audio ??= new Audio("/clock.wav");
    audio.loop = true;
    active = true;
    handlers(true);
  }
  if (running && (!playing || gesture) && audio?.paused) {
    void audio.play().catch(() => { /* retry only on a user gesture or playback transition */ });
  } else if (!running && playing) audio?.pause();
  playing = running;
  const key = JSON.stringify([v.videoId, v.title, v.author, v.album, v.artwork, p.adPlaying]);
  if (key !== metadataKey) {
    const src = art(v.artwork);
    session.metadata = new MediaMetadata({
      title: p.adPlaying ? "Ad playing" : v.title || "YouTube Music",
      artist: p.adPlaying ? "YTM Remote" : v.author || "YTM Remote",
      album: p.adPlaying ? "" : v.album || "",
      artwork: [{ src: (!p.adPlaying && src) || "/icon-512.png" }],
    });
    metadataKey = key;
  }
  session.playbackState = running ? "playing" : "paused";
  const duration = v.durationSeconds;
  if (duration && duration > 0 && !v.isLive && !p.adPlaying) {
    const position = Math.min(duration, Math.max(0, currentProgress(getState())));
    session.setPositionState?.({ duration, position, playbackRate: 1 });
  } else session.setPositionState?.();
}

export function setMediaEnabled(value: boolean) {
  enabled = value;
  try { localStorage.setItem("phoneMedia", value ? "on" : "off"); } catch { /* private browsing */ }
  sync(value);
}

export function initPhoneMedia() {
  if (!supportsMedia) return;
  subscribeApp(() => sync());
  document.addEventListener("click", () => {
    // Allow time for the PC to acknowledge a tap on Play or a track.
    if (connected() && enabled) activateUntil = performance.now() + 5000;
    sync(true);
  });
  window.addEventListener("pagehide", () => { suspended = true; activateUntil = 0; sync(); });
  window.addEventListener("pageshow", () => { suspended = false; });
}
