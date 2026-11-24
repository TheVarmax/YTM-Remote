import { useState } from "react";
import { Check, Copy, ExternalLink, Loader2, Music2, ShieldAlert, Smartphone, Wifi } from "lucide-react";
import { artUrl, post, type AdminStatus } from "./api";
import { Dot, type Tone } from "./ui";

const COMPANION_TEXT: Record<string, [string, Tone]> = {
  starting: ["Starting…", "warn"],
  connecting: ["Connecting…", "warn"],
  connected: ["Connected", "ok"],
  reconnecting: ["Reconnecting…", "warn"],
  offline: ["Not running", "bad"],
  auth_required: ["Needs permission", "bad"],
  authorizing: ["Waiting for approval", "warn"],
};

/** What the user has to do next, in order. null = everything is ready. */
function nextStep(s: AdminStatus): "start-ytmd" | "authorize" | "connect-phone" | null {
  if (s.companion.companion === "offline") return "start-ytmd";
  if (!s.hasToken || s.companion.companion === "auth_required" || s.companion.companion === "authorizing") return "authorize";
  if (s.devices.length === 0) return "connect-phone";
  return null;
}

export function Overview({ s, refresh }: { s: AdminStatus; refresh: () => Promise<void> }) {
  const [copied, setCopied] = useState(false);
  const step = nextStep(s);
  const [companionText, companionTone] = COMPANION_TEXT[s.companion.companion] ?? ["Unknown", "idle"];
  const selected = s.addresses.find(a => a.selected);
  const publicNetwork = selected?.category === "Public";
  const portMoved = s.server.port !== s.settings.port;

  const copy = async () => {
    if (!s.phoneUrl) return;
    try {
      await navigator.clipboard.writeText(s.phoneUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  return (
    <div className="page">
      <header className="page-head">
        <h1>Overview</h1>
        <p className="lead">{step === null ? "Ready. Control YouTube Music from your phone." : "A few steps to get started."}</p>
      </header>

      {step && <Onboarding step={step} s={s} refresh={refresh} />}

      <section className="tiles">
        <div className="tile">
          <span className="tile-label">YouTube Music Desktop</span>
          <span className="tile-value">
            <Dot tone={companionTone} /> {companionText}
          </span>
        </div>
        <div className="tile">
          <span className="tile-label">Phone server</span>
          <span className="tile-value">
            <Dot tone="ok" /> Running · port {s.server.port}
          </span>
        </div>
        <div className="tile">
          <span className="tile-label">Permission</span>
          <span className="tile-value">
            <Dot tone={s.hasToken ? "ok" : "bad"} /> {s.hasToken ? "Granted" : "Not granted"}
          </span>
        </div>
        <div className="tile">
          <span className="tile-label">Phones</span>
          <span className="tile-value">
            <Dot tone={s.connectedCount > 0 ? "ok" : "idle"} /> {s.connectedCount} connected
          </span>
        </div>
      </section>

      {portMoved && (
        <p className="note warn">
          Port {s.settings.port} is used by another program, so YTM Remote uses port {s.server.port} for now. The phone address
          below already includes it.
        </p>
      )}

      <div className="grid-2">
        <section className="card connect">
          <h2>
            <Smartphone size={18} aria-hidden /> Connect a phone
          </h2>
          {s.phoneUrl && s.qrSvg ? (
            <div className="connect-body">
              <div className="qr" role="img" aria-label="QR code with the phone address" dangerouslySetInnerHTML={{ __html: s.qrSvg }} />
              <div className="connect-text">
                <p>Scan the code with the phone's camera. The phone must be on the same Wi-Fi network as this PC.</p>
                <div className="url">{s.phoneUrl}</div>
                <div className="btn-row">
                  <button className="btn" onClick={() => void copy()}>
                    {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />} {copied ? "Copied" : "Copy address"}
                  </button>
                  <button className="btn" onClick={() => void post("/api/admin/open", { target: "phone" })}>
                    <ExternalLink size={16} aria-hidden /> Open in browser
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <p className="note bad">
              <Wifi size={16} aria-hidden /> This PC is not connected to a network. Connect to your Wi-Fi or LAN.
            </p>
          )}
          {publicNetwork && (
            <div className="note warn">
              <ShieldAlert size={16} aria-hidden />
              <div>
                Windows treats this network as <b>Public</b>, so phones cannot connect. If this is your home network, set it to{" "}
                <b>Private</b>.{" "}
                <button className="link" onClick={() => void post("/api/admin/open", { target: "network-settings" })}>
                  Open network settings
                </button>
              </div>
            </div>
          )}
        </section>

        <section className="card now">
          <h2>
            <Music2 size={18} aria-hidden /> Now playing
          </h2>
          {s.track ? (
            <div className="now-body">
              {s.track.artwork ? <img src={artUrl(s.track.artwork)!} alt="" className="now-art" /> : <div className="now-art empty" />}
              <div>
                <div className="now-title">{s.track.title || "Loading…"}</div>
                <div className="now-artist">{s.track.author}</div>
                <div className="muted small">{s.track.playing ? "Playing" : "Paused"}</div>
              </div>
            </div>
          ) : (
            <p className="muted">{s.companion.companion === "connected" ? "Nothing is playing." : "Not connected to YouTube Music Desktop."}</p>
          )}
        </section>
      </div>
    </div>
  );
}

function Onboarding({ step, s, refresh }: { step: "start-ytmd" | "authorize" | "connect-phone"; s: AdminStatus; refresh: () => Promise<void> }) {
  const order = ["start-ytmd", "authorize", "connect-phone"] as const;
  const current = order.indexOf(step);
  const authBusy = s.auth.phase === "requesting_code" || s.auth.phase === "waiting_approval";
  return (
    <section className="card onboarding">
      <ol className="steps">
        {["Open YouTube Music Desktop", "Allow YTM Remote", "Connect your phone"].map((t, i) => (
          <li key={t} className={i < current ? "done" : i === current ? "current" : ""}>
            <span className="step-num">{i < current ? <Check size={14} /> : i + 1}</span> {t}
          </li>
        ))}
      </ol>

      {step === "start-ytmd" && (
        <div className="step-body">
          <p>
            Start <b>YouTube Music Desktop</b> (YTMDesktop). Then open its <b>Settings → Integrations</b> and turn on{" "}
            <b>Companion server</b>.
          </p>
          <p className="muted small">YTM Remote checks automatically and continues as soon as it finds it.</p>
        </div>
      )}

      {step === "authorize" && (
        <div className="step-body">
          {authBusy ? (
            <>
              <p className="big-line">
                <Loader2 className="spin" size={18} aria-hidden /> Switch to YouTube Music Desktop and click <b>Allow</b>.
              </p>
              {s.auth.code && (
                <p>
                  The window there shows the code <b className="code">{s.auth.code}</b>.
                </p>
              )}
              <button className="btn" onClick={() => void post("/api/admin/authorize/cancel").then(refresh)}>
                Cancel
              </button>
            </>
          ) : (
            <>
              <p>
                YTM Remote needs your permission to control YouTube Music Desktop. In YTMDesktop open{" "}
                <b>Settings → Integrations</b>, turn on <b>Enable companion authorization</b>, then click the button below.
              </p>
              {s.auth.phase === "failed" && s.auth.message && <p className="note bad">{s.auth.message}</p>}
              <button className="btn primary" onClick={() => void post("/api/admin/authorize").then(refresh)}>
                Ask for permission
              </button>
            </>
          )}
        </div>
      )}

      {step === "connect-phone" && (
        <div className="step-body">
          <p>
            Scan the QR code below with your phone. Your PC will then ask you to <b>allow</b> the phone.
          </p>
          <p className="muted small">On iPhone: after opening the page, tap Share → Add to Home Screen for an app-like experience.</p>
        </div>
      )}
    </section>
  );
}
