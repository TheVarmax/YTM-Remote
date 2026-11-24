import { useSyncExternalStore } from "react";

/** Per-phone appearance (stored on the phone only). Dark is the default, like most music apps. */
export type ThemePref = "dark" | "light" | "system";

let pref: ThemePref = (() => {
  try {
    const v = localStorage.getItem("theme");
    return v === "light" || v === "system" ? v : "dark";
  } catch {
    return "dark";
  }
})();
const listeners = new Set<() => void>();

function apply(): void {
  const root = document.documentElement;
  const light = pref === "light" || (pref === "system" && matchMedia("(prefers-color-scheme: light)").matches);
  root.dataset.theme = light ? "light" : "dark";
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", light ? "#ffffff" : "#0b0b0f");
}

export function initTheme(): void {
  apply();
  matchMedia("(prefers-color-scheme: light)").addEventListener("change", apply);
}

export function setTheme(next: ThemePref): void {
  pref = next;
  try {
    localStorage.setItem("theme", next);
  } catch {
    /* private mode */
  }
  apply();
  listeners.forEach(l => l());
}

export function useTheme(): ThemePref {
  return useSyncExternalStore(
    l => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => pref,
  );
}
