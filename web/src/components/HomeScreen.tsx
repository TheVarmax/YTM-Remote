import { useSyncExternalStore } from "react";

interface InstallPromptEvent extends Event {
  prompt(): Promise<unknown>;
}

const android = /Android/i.test(navigator.userAgent);
const appleMobile = /iPhone|iPad|iPod/i.test(navigator.userAgent)
  || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = window.matchMedia("(display-mode: standalone)");
const listeners = new Set<() => void>();
let installPrompt: InstallPromptEvent | undefined;
let installed = false;

function notify(): void {
  listeners.forEach(listener => listener());
}

if (android) {
  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    installPrompt = event as InstallPromptEvent;
    notify();
  });
  window.addEventListener("appinstalled", () => {
    installed = true;
    installPrompt = undefined;
    notify();
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  standalone.addEventListener("change", listener);
  return () => {
    listeners.delete(listener);
    standalone.removeEventListener("change", listener);
  };
}

function getOption() {
  if (installed || standalone.matches || (navigator as Navigator & { standalone?: boolean }).standalone) return null;
  if (android) return installPrompt ? "install" : "android";
  return appleMobile ? "ios" : null;
}

function install(): void {
  const prompt = installPrompt;
  if (!prompt) return;
  installPrompt = undefined;
  void prompt.prompt().catch(() => undefined);
  notify();
}

export function HomeScreen({ className }: { className: string }) {
  const option = useSyncExternalStore(subscribe, getOption);
  if (option === "install") {
    return <button type="button" className="btn wide" onClick={install}>Install on this device</button>;
  }
  if (option === "android") {
    return (
      <p className={className}>
        For a Home Screen icon, open your browser menu and look for <b>Install app</b> or <b>Add to Home screen</b>.
        In Chrome, look under <b>Install and create shortcut</b>.
      </p>
    );
  }
  if (option === "ios") {
    return (
      <p className={className}>
        For a Home Screen icon, open this page in Safari and choose <b>Share → Add to Home Screen</b>.
      </p>
    );
  }
  return null;
}
