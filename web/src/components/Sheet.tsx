import { useEffect, useRef, type ReactNode } from "react";
import { useDismissDrag } from "../lib/dismiss";
import { closeLayer } from "../lib/ui";

/**
 * Bottom sheet with backdrop. Dismiss by tapping outside, dragging the handle or header down
 * (it follows the finger and can be flicked), Escape, or the system back gesture.
 */
export function Sheet(props: { children: ReactNode; label: string; className?: string; head?: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  const drag = useDismissDrag(panel, "y");

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    panel.current?.focus({ preventScroll: true });
    return () => prev?.focus?.({ preventScroll: true });
  }, []);

  return (
    <div className="sheet-root" role="presentation">
      <div className="sheet-backdrop" onClick={closeLayer} />
      <div ref={panel} className={`sheet ${props.className ?? ""}`} role="dialog" aria-modal="true" aria-label={props.label} tabIndex={-1}>
        <div className="sheet-grab" {...drag}>
          <div className="sheet-handle-area">
            <span className="sheet-handle" />
          </div>
          {props.head}
        </div>
        {props.children}
      </div>
    </div>
  );
}
