import { useSyncExternalStore } from "react";
import type { SearchItem } from "../../../src/shared/protocol";

/** Something a track menu can act on (search result, history entry, playlist, queue entry). */
export interface TrackTarget {
  title: string;
  subtitle: string;
  thumbnail: string | null;
  videoId?: string;
  playlistId?: string;
  /** Present when the target is an entry of the current queue. */
  queue?: { index: number; sourceIndex: number; source: "items" | "automix"; videoId: string };
  /** YouTube Music album page ("Go to album"). */
  albumId?: string;
  albumTitle?: string;
  kind: "song" | "video" | "album" | "playlist" | "queue";
}

export type Tab = "home" | "search" | "library";
/** An album (albumId) or a playlist (playlistId) page. Saved albums in the library are playlists too. */
export type AlbumItem = SearchItem & ({ albumId: string } | { playlistId: string });
export type Layer = { kind: "player" } | { kind: "queue" } | { kind: "track"; target: TrackTarget } | { kind: "settings" } | { kind: "link" } | { kind: "album"; item: AlbumItem };

interface UiState {
  tab: Tab;
  layers: Layer[];
}

function initialTab(): Tab {
  try {
    const t = sessionStorage.getItem("tab");
    return t === "search" || t === "library" ? t : "home";
  } catch {
    return "home";
  }
}

let ui: UiState = { tab: initialTab(), layers: [] };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(l => l());

export function useUi(): UiState {
  return useSyncExternalStore(
    l => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => ui,
  );
}

export function setTab(tab: Tab): void {
  ui = { ...ui, tab };
  try {
    sessionStorage.setItem("tab", tab);
  } catch {
    /* private mode */
  }
  emit();
}

/**
 * Overlays (full player, queue, sheets) are pushed onto the browser history so the
 * iOS edge-swipe / Android back button closes the top one instead of leaving the app.
 */
export function openLayer(layer: Layer): void {
  // Replace a sheet of the same kind instead of stacking duplicates.
  const top = ui.layers[ui.layers.length - 1];
  if (top && top.kind === layer.kind) {
    ui = { ...ui, layers: [...ui.layers.slice(0, -1), layer] };
    emit();
    return;
  }
  ui = { ...ui, layers: [...ui.layers, layer] };
  history.pushState({ ytmrLayer: ui.layers.length }, "");
  emit();
}

/**
 * Open an album page. Album pages sit under the player and the sheets, so whatever is open
 * (player, menu, queue) gives way to the album, like "Go to album" in YouTube Music.
 */
export function openAlbum(item: AlbumItem): void {
  const layer: Layer = { kind: "album", item };
  const depth = ui.layers.length;
  if (depth === 0) {
    openLayer(layer);
    return;
  }
  // Reuse the first history entry: [player, track] → [album], then step the browser back to depth 1.
  ui = { ...ui, layers: [layer] };
  emit();
  if (depth > 1) history.go(-(depth - 1));
}

export function closeLayer(): void {
  if (ui.layers.length === 0) return;
  history.back(); // popstate removes the layer
}

export function closeAll(): void {
  const n = ui.layers.length;
  if (n > 0) history.go(-n);
}

export function isOpen(kind: Layer["kind"]): boolean {
  return ui.layers.some(l => l.kind === kind);
}

window.addEventListener("popstate", e => {
  const depth = (e.state as { ytmrLayer?: number } | null)?.ytmrLayer ?? 0;
  if (ui.layers.length > depth) {
    ui = { ...ui, layers: ui.layers.slice(0, depth) };
    emit();
  }
});
