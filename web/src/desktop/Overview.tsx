import { useState } from "react";
import { Check, Copy, ExternalLink, Music2, ShieldAlert, Smartphone, Wifi } from "lucide-react";
import { artUrl, post, type AdminStatus } from "./api";
import { Dot, type Tone } from "./ui";

const PLAYER_STATUS: Record<AdminStatus["player"]["phase"], [string, Tone]> = {
  loading: ["Loading", "warn"],
  ready: ["Ready", "ok"],
  sign_in_required: ["Sign in required", "bad"],
};

export function Overview({ s }: { s: AdminStatus }) {
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState("");
  const checkFirewall = async (action: "check" | "repair") => {
    setChecking(true);
    setNotice(action === "repair" ? "Approve the Windows administrator prompt." : "Checking firewall…");
    const messages = {
      configured: "Private network rule found. Use the same non-guest network on both devices.",
      blocked: "An inbound block rule exists for this app. Review it in Windows Defender Firewall with Advanced Security.",
      missing: "No matching private network rule. Select Repair firewall to add one.",
      busy: "Firewall check already in progress.",
      failed: "Windows could not complete this operation. Check administrator permissions.",
    };
    const { data } = await post<{ result?: keyof typeof messages }>("/api/admin/firewall", { action });
    setNotice(messages[data.result ?? "failed"]);
    setChecking(false);
  };
  const [playerText, playerTone] = PLAYER_STATUS[s.player.phase];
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
      </header>

      {s.player.detail && <p className={s.player.phase === "sign_in_required" ? "note warn" : "note"}>{s.player.detail}</p>}

      <section className="tiles">
        <div className="tile">
          <span className="tile-label">YouTube Music</span>
          <span className="tile-value">
            <Dot tone={playerTone} /> {playerText}
          </span>
        </div>
        <div className="tile">
          <span className="tile-label">Phone server</span>
          <span className="tile-value">
            <Dot tone="ok" /> Running · port {s.server.port}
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
                <p>Scan the code with the phone's camera. The phone must be on the same network as this PC. Compare the pairing codes before approving the request here.</p>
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
                The phone firewall rule does not apply to <b>Public</b> networks. If you trust this home network, set it to{" "}
                <b>Private</b>.{" "}
                <button className="link" onClick={() => void post("/api/admin/open", { target: "network-settings" })}>
                  Open network settings
                </button>
              </div>
            </div>
          )}
          {s.firewallSupported && (
            <>
              <div className="btn-row">
                <button className="btn" disabled={checking} onClick={() => void checkFirewall("check")}>Check firewall</button>
                <button className="btn" disabled={checking} onClick={() => void checkFirewall("repair")}>Repair firewall</button>
              </div>
              {notice && <p className="note" role="status">{notice}</p>}
            </>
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
            <p className="muted">{s.player.phase === "ready" ? "Nothing is playing." : playerText}</p>
          )}
        </section>
      </div>
    </div>
  );
}
