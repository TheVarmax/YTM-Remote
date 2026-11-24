import { Home as HomeIcon, Library as LibraryIcon, Search as SearchIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useApp } from "./lib/store";
import { useToast } from "./lib/toast";
import { closeAll, closeLayer, setTab, useUi, type Layer, type Tab } from "./lib/ui";
import { Album } from "./components/Album";
import { Home } from "./components/Home";
import { Library } from "./components/Library";
import { PlayerHost } from "./components/NowPlaying";
import { Pairing } from "./components/Pairing";
import { Queue } from "./components/Queue";
import { Search } from "./components/Search";
import { LinkSheet, SettingsSheet } from "./components/Sheets";
import { TrackSheet } from "./components/TrackSheet";

export function App() {
  const app = useApp();
  const ui = useUi();
  const toastMsg = useToast();
  const view = useRef<HTMLElement>(null);

  useEffect(() => {
    view.current?.scrollTo(0, 0);
  }, [ui.tab]);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    let frame = 0;
    const sync = () => {
      const focused = document.activeElement;
      const editing = focused instanceof HTMLInputElement && /^(text|search|url|email|tel|password|number)$/.test(focused.type);
      if (editing && viewport.scale === 1 && window.innerHeight - viewport.height > 100) {
        root.style.setProperty("--app-height", `${viewport.height}px`);
        root.style.setProperty("--app-top", `${viewport.offsetTop}px`);
      } else {
        root.style.removeProperty("--app-height");
        root.style.removeProperty("--app-top");
      }
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(sync);
    };
    viewport.addEventListener("resize", schedule);
    viewport.addEventListener("scroll", schedule);
    document.addEventListener("focusin", schedule);
    document.addEventListener("focusout", schedule);
    return () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener("resize", schedule);
      viewport.removeEventListener("scroll", schedule);
      document.removeEventListener("focusin", schedule);
      document.removeEventListener("focusout", schedule);
      root.style.removeProperty("--app-height");
      root.style.removeProperty("--app-top");
    };
  }, []);

  if (app.session === "checking") {
    return (
      <div className="onboard">
        <div className="spinner" aria-label="Loading" />
      </div>
    );
  }
  if (app.session === "unpaired" || app.session === "unreachable") return <Pairing unreachable={app.session === "unreachable"} />;

  const overlayOpen = ui.layers.length > 0;
  const hasTrack = !!app.player?.video;
  const albumOpen = ui.layers.at(-1)?.kind === "album";
  const navigate = (tab: Tab) => {
    if (albumOpen) closeAll();
    if (ui.tab !== tab) setTab(tab);
    else if (!albumOpen) view.current?.scrollTo({
      top: 0,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  };

  return (
    <div className={`app ${hasTrack ? "with-mini" : ""}`}>
      <main ref={view} className="view" inert={overlayOpen}>
        {ui.tab === "home" && <Home />}
        {ui.tab === "search" && <Search />}
        {ui.tab === "library" && <Library />}
      </main>

      <div className="dock" inert={overlayOpen && !albumOpen}>
        {hasTrack && <div className="dock-mini-space" aria-hidden />}
        <nav className="tabbar" aria-label="Sections">
          <TabButton active={ui.tab === "home"} label="Home" icon={<HomeIcon />} onClick={() => navigate("home")} />
          <TabButton active={ui.tab === "search"} label="Search" icon={<SearchIcon />} onClick={() => navigate("search")} />
          <TabButton active={ui.tab === "library"} label="Library" icon={<LibraryIcon />} onClick={() => navigate("library")} />
        </nav>
      </div>

      <PlayerHost />

      <Layers layers={ui.layers} />

      {toastMsg && (
        <div className={`toast${toastMsg.leaving ? " leaving" : ""}`} role="status" key={toastMsg.id}>
          {toastMsg.text}
        </div>
      )}
    </div>
  );
}

function TabButton({ active, label, icon, onClick }: { active: boolean; label: string; icon: React.ReactNode; onClick: () => void }) {
  return (
    <button className={`tab ${active ? "active" : ""}`} aria-current={active ? "page" : undefined} onClick={onClick}>
      {icon}
      <span>{label}</span>
    </button>
  );
}

function Layers({ layers }: { layers: Layer[] }) {
  const [previous, setPrevious] = useState(layers);
  const [leaving, setLeaving] = useState<Layer[]>([]);
  if (previous !== layers) {
    setPrevious(layers);
    setLeaving(previous.length > layers.length ? previous.slice(layers.length) : []);
  }
  useEffect(() => {
    if (!leaving.length) return;
    const timer = setTimeout(() => setLeaving([]), 310);
    return () => clearTimeout(timer);
  }, [leaving]);
  const open = layers.length > 0;
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !e.repeat) closeLayer();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  return [...layers, ...leaving].map((layer, index) => {
    const closing = index >= layers.length;
    // The player is a persistent sheet (PlayerHost), not a frame.
    if (layer.kind === "player") return null;
    return (
      <div
        className={`overlay-frame ${layer.kind}-frame${closing ? " closing" : ""}`}
        key={`${layer.kind}-${index}${layer.kind === "album" ? layer.item.albumId ?? layer.item.playlistId : ""}`}
        inert={index !== layers.length - 1}
      >
        {layer.kind === "queue" && <div className="layer" onClick={e => e.target === e.currentTarget && closeLayer()}><Queue /></div>}
        {layer.kind === "track" && <TrackSheet target={layer.target} />}
        {layer.kind === "settings" && <SettingsSheet />}
        {layer.kind === "link" && <LinkSheet />}
        {layer.kind === "album" && <Album item={layer.item} />}
      </div>
    );
  });
}
