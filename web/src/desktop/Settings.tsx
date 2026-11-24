import { useState, type ReactNode } from "react";
import { ChevronDown, FolderOpen, RotateCcw } from "lucide-react";
import { post, type AdminStatus } from "./api";
import { Confirm, Row, Toggle } from "./ui";

type Desktop = AdminStatus["settings"]["desktop"];

export function Settings({ s, refresh, onRestart }: { s: AdminStatus; refresh: () => Promise<void>; onRestart: () => void }) {
  const [port, setPort] = useState(String(s.settings.port));
  const [notice, setNotice] = useState<{ text: string; restart?: boolean; error?: boolean } | null>(null);
  const [confirm, setConfirm] = useState<null | "reset" | "forget" | "history">(null);
  const [advanced, setAdvanced] = useState(false);
  const [logs, setLogs] = useState<string[] | null>(null);

  // Follow the saved port when it changes (adjusting state during render instead of an effect).
  const [shownPort, setShownPort] = useState(s.settings.port);
  if (shownPort !== s.settings.port) {
    setShownPort(s.settings.port);
    setPort(String(s.settings.port));
  }

  const save = async (patch: Record<string, unknown>) => {
    const r = await post<{ restartRequired?: boolean; message?: string }>("/api/admin/settings", patch);
    if (!r.ok) setNotice({ text: r.data.message ?? "Could not save the setting", error: true });
    else if (r.data.restartRequired) setNotice({ text: "Saved. Restart the server to apply the new port.", restart: true });
    await refresh();
  };
  const saveDesktop = (patch: Partial<Desktop>) => save({ desktop: patch });
  const d = s.settings.desktop;

  return (
    <div className="page">
      <header className="page-head">
        <h1>Settings</h1>
      </header>

      {notice && (
        <div className={`note ${notice.error ? "bad" : "info"}`}>
          <span>{notice.text}</span>
          {notice.restart && s.managed && (
            <button className="btn small" onClick={onRestart}>
              Restart server
            </button>
          )}
        </div>
      )}

      <Section title="General">
        <Row
          title="Start with Windows"
          hint={s.settings.autostart === null ? "Available in the installed app." : "YTM Remote starts when you sign in."}
        >
          <Toggle
            label="Start with Windows"
            checked={!!s.settings.autostart}
            disabled={s.settings.autostart === null}
            onChange={v => void save({ autostart: v })}
          />
        </Row>
        <Row title="Start minimized" hint="When started with Windows, stay in the notification area.">
          <Toggle label="Start minimized" checked={d.startMinimized} onChange={v => void saveDesktop({ startMinimized: v })} />
        </Row>
        <Row title="Closing the window" hint="The phone remote keeps working while YTM Remote runs in the notification area.">
          <select value={d.closeToTray ? "tray" : "quit"} onChange={e => void saveDesktop({ closeToTray: e.target.value === "tray" })}>
            <option value="tray">Keep running in the tray</option>
            <option value="quit">Quit YTM Remote</option>
          </select>
        </Row>
        <Row title="Minimize to tray" hint="Hide the window instead of showing it in the taskbar when minimized.">
          <Toggle label="Minimize to tray" checked={d.minimizeToTray} onChange={v => void saveDesktop({ minimizeToTray: v })} />
        </Row>
        <Row title="Theme">
          <select value={d.theme} onChange={e => void saveDesktop({ theme: e.target.value as Desktop["theme"] })}>
            <option value="system">Same as Windows</option>
            <option value="dark">Dark</option>
            <option value="light">Light</option>
          </select>
        </Row>
      </Section>

      <Section title="Phones">
        <Row
          title="Music search"
          hint={
            <>
              Lets phones search songs, albums and playlists. The PC sends your search text to YouTube Music's public web
              search (no account or sign-in is used). This is not an official API and may stop working.
            </>
          }
        >
          <Toggle label="Music search" checked={s.settings.searchEnabled} onChange={v => void save({ searchEnabled: v })} />
        </Row>
        {s.addresses.length > 1 && (
          <Row title="Network" hint="The network adapter used for the phone address and QR code.">
            <select value={s.settings.preferredAddress ?? ""} onChange={e => void save({ preferredAddress: e.target.value || null })}>
              <option value="">Automatic ({s.addresses[0]?.address})</option>
              {s.addresses.map(a => (
                <option key={a.address} value={a.address}>
                  {a.interfaceName} — {a.address}
                </option>
              ))}
            </select>
          </Row>
        )}
        <Row title="Play history" hint="Shown on phones under Home and Library. Stored only on this PC.">
          <button className="btn" onClick={() => setConfirm("history")}>
            Clear history
          </button>
        </Row>
      </Section>

      <Section title="YouTube Music Desktop">
        <Row
          title="Permission"
          hint={s.hasToken ? "YTM Remote is allowed to control YouTube Music Desktop." : "Not allowed yet. Use Overview to set it up."}
        >
          <div className="btn-row">
            <button className="btn" onClick={() => void post("/api/admin/authorize").then(refresh)}>
              Ask again
            </button>
            {s.hasToken && (
              <button className="btn danger-ghost" onClick={() => setConfirm("forget")}>
                Remove
              </button>
            )}
          </div>
        </Row>
      </Section>

      <section className="card">
        <button className="disclosure" aria-expanded={advanced} onClick={() => setAdvanced(a => !a)}>
          <span>Advanced</span> <ChevronDown size={18} className={advanced ? "rot" : ""} aria-hidden />
        </button>
        {advanced && (
          <div className="advanced">
            <Row title="Port" hint="Change only if another program uses this port. Phones need the new address afterwards.">
              <form
                className="btn-row"
                onSubmit={e => {
                  e.preventDefault();
                  const n = Number(port);
                  if (!Number.isInteger(n) || n < 1024 || n > 65535) setNotice({ text: "The port must be a number from 1024 to 65535", error: true });
                  else void save({ port: n });
                }}
              >
                <input className="port" inputMode="numeric" value={port} onChange={e => setPort(e.target.value.replace(/\D/g, "").slice(0, 5))} aria-label="Port" />
                <button className="btn" type="submit" disabled={Number(port) === s.settings.port}>
                  Apply
                </button>
              </form>
            </Row>
            {s.managed && (
              <Row title="Restart server" hint="Phones reconnect automatically.">
                <button className="btn" onClick={onRestart}>
                  <RotateCcw size={16} aria-hidden /> Restart
                </button>
              </Row>
            )}
            <div className="diag">
              <h3>Diagnostics</h3>
              <dl>
                <dt>Version</dt>
                <dd>{s.version}</dd>
                <dt>Runtime</dt>
                <dd>{s.diagnostics.runtime}</dd>
                <dt>Server</dt>
                <dd>
                  port {s.server.port} · {s.server.secure ? "HTTPS" : "HTTP (unencrypted, local network only)"} · up{" "}
                  {Math.round(s.diagnostics.uptimeSeconds / 60)} min
                </dd>
                <dt>Companion Server</dt>
                <dd>
                  {s.diagnostics.companionUrl} · {s.companion.companion}
                  {s.companion.detail ? ` — ${s.companion.detail}` : ""}
                </dd>
                <dt>Queue editing</dt>
                <dd>{s.companion.queueEditSupported === null ? "not checked yet" : s.companion.queueEditSupported ? "supported" : "not supported by this YTMDesktop version"}</dd>
                <dt>Addresses</dt>
                <dd>
                  {s.addresses.map(a => `${a.address} (${a.interfaceName}${a.category ? `, ${a.category}` : ""})`).join(", ") || "none"}
                  <br />
                  {s.mdnsUrl} (name-based, may not work on every network)
                </dd>
                <dt>Token storage</dt>
                <dd>{s.diagnostics.secretStore}</dd>
                <dt>Data</dt>
                <dd className="path">{s.diagnostics.dataDir}</dd>
                <dt>Logs</dt>
                <dd className="path">{s.diagnostics.logDir}</dd>
              </dl>
              <div className="btn-row">
                <button className="btn" onClick={() => void post("/api/admin/open", { target: "logs" })}>
                  <FolderOpen size={16} aria-hidden /> Open logs folder
                </button>
                <button className="btn" onClick={() => void post("/api/admin/open", { target: "data" })}>
                  <FolderOpen size={16} aria-hidden /> Open data folder
                </button>
                <button
                  className="btn"
                  onClick={async () => {
                    const r = await fetch("/api/admin/logs", { cache: "no-store" });
                    setLogs(((await r.json()) as { lines: string[] }).lines);
                  }}
                >
                  Show recent log
                </button>
              </div>
              {logs && <pre className="log">{logs.slice(-80).join("\n") || "The log is empty."}</pre>}
            </div>
            <Row title="Reset settings" hint="Restores default settings and turns off Start with Windows. Devices and permission are kept.">
              <button className="btn danger-ghost" onClick={() => setConfirm("reset")}>
                Reset…
              </button>
            </Row>
          </div>
        )}
      </section>

      <Confirm
        open={confirm === "reset"}
        title="Reset all settings?"
        body="Settings go back to their defaults. Paired devices and the YouTube Music Desktop permission are not changed."
        confirmLabel="Reset"
        danger
        onCancel={() => setConfirm(null)}
        onConfirm={async () => {
          setConfirm(null);
          const r = await post<{ restartRequired?: boolean; message?: string }>("/api/admin/reset");
          if (!r.ok) {
            setNotice({ text: r.data.message ?? "Could not reset settings.", error: true });
            return;
          }
          setNotice(r.data.restartRequired ? { text: "Settings reset. Restart the server to apply all defaults.", restart: true } : { text: "Settings reset." });
          await refresh();
        }}
      />
      <Confirm
        open={confirm === "forget"}
        title="Remove the permission?"
        body="Phones stop controlling YouTube Music until you allow YTM Remote again in YouTube Music Desktop."
        confirmLabel="Remove"
        danger
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          setConfirm(null);
          void post("/api/admin/forget-token").then(refresh);
        }}
      />
      <Confirm
        open={confirm === "history"}
        title="Clear play history?"
        body="Recently played tracks disappear from all phones."
        confirmLabel="Clear"
        danger
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          setConfirm(null);
          void post("/api/admin/history/clear").then(refresh);
        }}
      />
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card">
      <h2 className="section-title">{title}</h2>
      {children}
    </section>
  );
}
