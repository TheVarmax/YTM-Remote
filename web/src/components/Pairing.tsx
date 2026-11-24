import { useEffect, useState } from "react";
import { Loader2, MonitorSmartphone } from "lucide-react";
import { checkSession, pollPairing, requestPairing } from "../lib/store";

type Phase = { step: "name" } | { step: "waiting"; requestId: string; shortCode: string; expiresAt: number } | { step: "failed"; message: string };

function defaultName(): string {
  const ua = navigator.userAgent;
  if (/iPad/.test(ua)) return "iPad";
  if (/iPhone/.test(ua)) return "iPhone";
  if (/Android/.test(ua)) return "Android phone";
  return "Phone";
}

/** First run on a phone: ask the PC for access, then wait until the user allows it in YTM Remote on the PC. */
export function Pairing({ unreachable }: { unreachable: boolean }) {
  const [name, setName] = useState(defaultName);
  const [phase, setPhase] = useState<Phase>({ step: "name" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (phase.step !== "waiting") return;
    let stop = false;
    const tick = async () => {
      if (stop) return;
      const r = await pollPairing(phase.requestId);
      if (stop) return;
      if (r === "approved") return; // the store switches to the app
      if (r === "denied") return setPhase({ step: "failed", message: "The request was declined on the PC." });
      if (r === "expired") return setPhase({ step: "failed", message: "The request expired. Try again." });
      setTimeout(() => void tick(), 1500);
    };
    void tick();
    return () => {
      stop = true;
    };
  }, [phase]);

  if (unreachable) {
    return (
      <div className="onboard">
        <MonitorSmartphone className="onboard-icon" aria-hidden />
        <h1>Can't reach your PC</h1>
        <p>Make sure this phone is on the same Wi-Fi as your PC and that YTM Remote is running there.</p>
        <button className="btn primary wide" onClick={() => void checkSession()}>
          Try again
        </button>
      </div>
    );
  }

  if (phase.step === "waiting") {
    return (
      <div className="onboard">
        <Loader2 className="onboard-icon spin" aria-hidden />
        <h1>Allow on your PC</h1>
        <p>
          In <b>YTM Remote</b> on your PC, click <b>Allow</b> for “{name}”. It shows this code:
        </p>
        <div className="pair-code" aria-label={`Code ${phase.shortCode.split("").join(" ")}`}>
          {phase.shortCode}
        </div>
        <button className="btn wide" onClick={() => setPhase({ step: "name" })}>
          Cancel
        </button>
      </div>
    );
  }

  return (
    <form
      className="onboard"
      onSubmit={async e => {
        e.preventDefault();
        setBusy(true);
        const r = await requestPairing(name.trim() || defaultName());
        setBusy(false);
        setPhase(r.ok ? { step: "waiting", requestId: r.requestId, shortCode: r.shortCode, expiresAt: r.expiresAt } : { step: "failed", message: r.message });
      }}
    >
      <img src="/icon.svg" alt="" width={72} height={72} className="onboard-logo" />
      <h1>YTM Remote</h1>
      <p>Control YouTube Music on your PC from this phone.</p>
      <label className="field-label" htmlFor="devname">
        Name this device
      </label>
      <input id="devname" className="text-input" maxLength={40} value={name} onChange={e => setName(e.target.value)} required />
      {phase.step === "failed" && (
        <p className="error-text" role="alert">
          {phase.message}
        </p>
      )}
      <button className="btn primary wide" type="submit" disabled={busy || !name.trim()}>
        {busy ? "Connecting…" : "Connect"}
      </button>
      <p className="footnote">
        Tip: on iPhone, tap Share → <b>Add to Home Screen</b> first and connect from the Home Screen app — it keeps its own
        storage, separate from Safari.
      </p>
    </form>
  );
}
