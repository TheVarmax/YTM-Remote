import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Info, LayoutDashboard, Loader2, Settings as SettingsIcon, Smartphone } from "lucide-react";
import { post, useStatus, type AdminStatus } from "./api";
import { Overview } from "./Overview";
import { Devices, KindIcon } from "./Devices";
import { Settings } from "./Settings";
import "./desktop.css";

type Page = "overview" | "devices" | "settings" | "about";
const PAGES: Page[] = ["overview", "devices", "settings", "about"];

function pageFromHash(): Page {
  const h = location.hash.replace("#", "") as Page;
  return PAGES.includes(h) ? h : "overview";
}

function useTheme(theme: AdminStatus["settings"]["desktop"]["theme"] | undefined) {
  useEffect(() => {
    const root = document.documentElement;
    if (!theme || theme === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", theme);
  }, [theme]);
}

function App() {
  const { status: s, offline, refresh } = useStatus();
  const [page, setPage] = useState<Page>(pageFromHash);
  const [restarting, setRestarting] = useState(false);
  useTheme(s?.settings.desktop.theme);

  useEffect(() => {
    const onHash = () => setPage(pageFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    if (restarting && !offline && s) {
      const t = setTimeout(() => setRestarting(false), 1500);
      return () => clearTimeout(t);
    }
  }, [restarting, offline, s]);

  const go = (p: Page) => {
    history.replaceState(null, "", `#${p}`);
    setPage(p);
  };
  const restart = async () => {
    setRestarting(true);
    await post("/api/admin/restart");
  };

  if (!s) {
    return (
      <div className="splash">
        <Loader2 className="spin" size={28} aria-hidden />
        <p>{offline ? "Starting the phone server…" : "Loading…"}</p>
      </div>
    );
  }

  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Sections">
        <div className="brand">
          <img src="/icon.svg" alt="" width={28} height={28} />
          <span>YTM Remote</span>
        </div>
        <NavItem icon={<LayoutDashboard size={18} />} label="Overview" active={page === "overview"} onClick={() => go("overview")} />
        <NavItem
          icon={<Smartphone size={18} />}
          label="Devices"
          active={page === "devices"}
          onClick={() => go("devices")}
          badge={s.devices.length || undefined}
        />
        <NavItem icon={<SettingsIcon size={18} />} label="Settings" active={page === "settings"} onClick={() => go("settings")} />
        <NavItem icon={<Info size={18} />} label="About" active={page === "about"} onClick={() => go("about")} />
      </nav>

      <main className="content">
        {s.pairingRequests.map(r => (
          <div className="pair-request" key={r.id} role="alertdialog" aria-label="New device wants to connect">
            <div className="pr-icon">
              <KindIcon kind={r.kind} />
            </div>
            <div className="pr-text">
              <b>{r.name}</b> ({r.kind}) wants to control YouTube Music.
              <div className="muted small">
                Check that your phone shows the code <b className="code">{r.shortCode}</b>
              </div>
            </div>
            <div className="btn-row">
              <button className="btn" onClick={() => void post(`/api/admin/pairing/${r.id}`, { approve: false }).then(refresh)}>
                Deny
              </button>
              <button className="btn primary" onClick={() => void post(`/api/admin/pairing/${r.id}`, { approve: true }).then(refresh)}>
                Allow
              </button>
            </div>
          </div>
        ))}

        {page === "overview" && <Overview s={s} refresh={refresh} />}
        {page === "devices" && <Devices s={s} refresh={refresh} />}
        {page === "settings" && <Settings s={s} refresh={refresh} onRestart={() => void restart()} />}
        {page === "about" && <About s={s} />}
      </main>

      {(offline || restarting) && (
        <div className="overlay" role="status">
          <Loader2 className="spin" size={28} aria-hidden />
          <p>{restarting ? "Restarting the phone server…" : "Reconnecting to the phone server…"}</p>
        </div>
      )}
    </div>
  );
}

function NavItem(props: { icon: React.ReactNode; label: string; active: boolean; onClick: () => void; badge?: number }) {
  return (
    <button className={`nav-item ${props.active ? "active" : ""}`} aria-current={props.active ? "page" : undefined} onClick={props.onClick}>
      {props.icon}
      <span>{props.label}</span>
      {props.badge !== undefined && <span className="badge">{props.badge}</span>}
    </button>
  );
}

function About({ s }: { s: AdminStatus }) {
  return (
    <div className="page">
      <header className="page-head">
        <h1>About</h1>
      </header>
      <section className="card about">
        <img src="/icon.svg" alt="" width={64} height={64} />
        <div>
          <h2>YTM Remote</h2>
          <p className="muted">Version {s.version}</p>
          <p>Control YouTube Music Desktop on this PC from your phone over your home network. Music keeps playing on the PC.</p>
          <dl className="about-list">
            <dt>Developer</dt>
            <dd>Varmax</dd>
            <dt>License</dt>
            <dd>Not published yet — internal test build. Third-party licenses are listed in THIRD_PARTY_LICENSES.txt in the install folder.</dd>
            <dt>Works with</dt>
            <dd>YouTube Music Desktop App (YTMDesktop) 2.x through its official Companion API.</dd>
          </dl>
          <p className="muted small">
            YTM Remote is an independent project and is not affiliated with Google, YouTube or the YTMDesktop project.
          </p>
        </div>
      </section>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
