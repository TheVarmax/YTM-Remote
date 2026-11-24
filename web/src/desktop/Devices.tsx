import { useState } from "react";
import { Laptop, Smartphone, Tablet } from "lucide-react";
import { del, post, timeAgo, type AdminStatus } from "./api";
import { Confirm, Dot } from "./ui";

export function KindIcon({ kind }: { kind: string }) {
  if (/iPad|tablet|Mac or iPad/i.test(kind)) return <Tablet size={20} aria-hidden />;
  if (/PC|Mac/.test(kind)) return <Laptop size={20} aria-hidden />;
  return <Smartphone size={20} aria-hidden />;
}

export function Devices({ s, refresh }: { s: AdminStatus; refresh: () => Promise<void> }) {
  const [revoke, setRevoke] = useState<{ id: string; name: string } | null>(null);
  const [revokeAll, setRevokeAll] = useState(false);

  return (
    <div className="page">
      <header className="page-head">
        <h1>Devices</h1>
        <p className="lead">Phones and tablets allowed to control YouTube Music on this PC.</p>
      </header>

      {s.devices.length === 0 ? (
        <section className="card empty-state">
          <Smartphone size={32} aria-hidden />
          <p>No devices yet. Scan the QR code on the Overview page with your phone.</p>
        </section>
      ) : (
        <section className="card list">
          {s.devices
            .slice()
            .sort((a, b) => Number(b.connected) - Number(a.connected) || (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0))
            .map(d => (
              <div className="device" key={d.id}>
                <div className="device-icon">
                  <KindIcon kind={d.kind} />
                </div>
                <div className="device-main">
                  <div className="device-name">{d.name}</div>
                  <div className="muted small">
                    {d.kind} · added {new Date(d.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}
                  </div>
                </div>
                <div className="device-status">
                  <Dot tone={d.connected ? "ok" : "idle"} /> {d.connected ? "Connected" : `Last active ${timeAgo(d.lastSeenAt)}`}
                </div>
                <button className="btn danger-ghost" onClick={() => setRevoke({ id: d.id, name: d.name })}>
                  Remove
                </button>
              </div>
            ))}
        </section>
      )}

      {s.devices.length > 1 && (
        <button className="btn danger-ghost self-start" onClick={() => setRevokeAll(true)}>
          Remove all devices
        </button>
      )}

      <Confirm
        open={!!revoke}
        title={`Remove “${revoke?.name ?? ""}”?`}
        body="The device is disconnected immediately. To use it again, scan the QR code and allow it on this PC."
        confirmLabel="Remove"
        danger
        onCancel={() => setRevoke(null)}
        onConfirm={() => {
          const id = revoke!.id;
          setRevoke(null);
          void del(`/api/admin/devices/${id}`).then(refresh);
        }}
      />
      <Confirm
        open={revokeAll}
        title="Remove all devices?"
        body="Every phone is disconnected and has to be allowed again."
        confirmLabel="Remove all"
        danger
        onCancel={() => setRevokeAll(false)}
        onConfirm={() => {
          setRevokeAll(false);
          void post("/api/admin/devices/revoke-all").then(refresh);
        }}
      />
    </div>
  );
}
