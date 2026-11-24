import { useEffect, useRef, type ReactNode } from "react";

export function Toggle(props: { checked: boolean; disabled?: boolean; label: string; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked}
      aria-label={props.label}
      disabled={props.disabled}
      className={`toggle ${props.checked ? "on" : ""}`}
      onClick={() => props.onChange(!props.checked)}
    >
      <span className="knob" />
    </button>
  );
}

export function Row(props: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="row">
      <div className="row-text">
        <div className="row-title">{props.title}</div>
        {props.hint && <div className="row-hint">{props.hint}</div>}
      </div>
      <div className="row-control">{props.children}</div>
    </div>
  );
}

export type Tone = "ok" | "warn" | "bad" | "idle";

export function Dot({ tone }: { tone: Tone }) {
  return <span className={`dot dot-${tone}`} aria-hidden />;
}

/** Modal confirmation built on the native <dialog> element (focus trap, Esc to cancel). */
export function Confirm(props: {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (props.open && !d.open) d.showModal();
    if (!props.open && d.open) d.close();
  }, [props.open]);
  return (
    <dialog ref={ref} className="dialog" onCancel={e => (e.preventDefault(), props.onCancel())}>
      <h3>{props.title}</h3>
      <div className="dialog-body">{props.body}</div>
      <div className="dialog-actions">
        <button className="btn" onClick={props.onCancel}>
          Cancel
        </button>
        <button className={`btn ${props.danger ? "danger" : "primary"}`} onClick={props.onConfirm} autoFocus>
          {props.confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
