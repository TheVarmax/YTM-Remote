import { Settings2 } from "lucide-react";
import type { ReactNode } from "react";
import { health } from "../lib/health";
import { useApp } from "../lib/store";
import { openLayer } from "../lib/ui";

/** Page header with title, connection dot and the settings button. */
export function PageHeader({ title, children }: { title: ReactNode; children?: ReactNode }) {
  const app = useApp();
  const h = health(app);
  return (
    <header className="page-header">
      <h1>{title}</h1>
      <div className="page-header-actions">
        {children}
        <button className="icon-btn conn-btn" aria-label={`Settings. Connection: ${h.label}`} onClick={() => openLayer({ kind: "settings" })}>
          <Settings2 />
          <span className={`conn-dot ${h.tone}`} aria-hidden />
        </button>
      </div>
    </header>
  );
}

/** One-line banner when the remote cannot control playback right now. */
export function StatusBanner() {
  const h = health(useApp());
  if (!h.hint) return null;
  return (
    <div className={`status-banner ${h.tone}`} role="status">
      {h.hint}
    </div>
  );
}

export function Chips<T extends string>(props: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="chips" role="tablist" aria-label={props.label}>
      {props.options.map(o => (
        <button key={o.value} role="tab" aria-selected={props.value === o.value} className={`chip ${props.value === o.value ? "on" : ""}`} onClick={() => props.onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function SkeletonRows({ count = 6 }: { count?: number }) {
  return (
    <div className="skeleton-list" aria-label="Loading" role="status">
      {Array.from({ length: count }, (_, i) => (
        <div className="skeleton-row" key={i}>
          <span className="sk sk-art" />
          <span className="sk-lines">
            <span className="sk sk-line" style={{ width: `${70 - (i % 3) * 12}%` }} />
            <span className="sk sk-line short" />
          </span>
        </div>
      ))}
    </div>
  );
}

export function timeAgo(ts: number): string {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  return d === 1 ? "yesterday" : `${d} days ago`;
}
