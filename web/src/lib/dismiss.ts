import { useRef, type RefObject } from "react";
import { setFrames, spring, suppressNextClick, trackPointer, VelocityTracker, type Frame, type SpringHandle } from "./motion";
import { closeLayer } from "./ui";

/**
 * Drag-to-dismiss for a layer: the panel follows the finger (down for sheets, right for pages),
 * and is closed when it was pulled far enough or flicked; otherwise it springs back.
 * Spread the returned handler on the drag zone (the zone needs a matching `touch-action`).
 */
export function useDismissDrag(panel: RefObject<HTMLElement | null>, axis: "x" | "y") {
  const active = useRef(false);
  const offset = useRef(0);
  const anim = useRef<SpringHandle | null>(null);

  const frames = (d: number): Frame[] => [[panel.current, { transform: axis === "y" ? `translate3d(0, ${d}px, 0)` : `translate3d(${d}px, 0, 0)` }]];
  const set = (d: number) => {
    offset.current = d;
    setFrames(frames(d));
  };
  const halt = () => {
    if (anim.current) offset.current = anim.current.stop();
    anim.current = null;
  };
  const size = () => (axis === "y" ? panel.current?.offsetHeight : panel.current?.offsetWidth) || 1;

  return {
    onPointerDown: (e: React.PointerEvent) => {
      if (!e.isPrimary || e.button !== 0 || active.current) return;
      if ((e.target as Element).closest("input, .no-drag")) return;
      halt();
      active.current = true;
      const tracker = new VelocityTracker();
      tracker.add(e.clientX, e.clientY);
      const x0 = e.clientX - (axis === "x" ? offset.current : 0);
      const y0 = e.clientY - (axis === "y" ? offset.current : 0);
      let locked = offset.current > 0;
      let ignored = false;

      const stop = trackPointer(
        e.pointerId,
        ev => {
          if (ignored) return;
          tracker.add(ev.clientX, ev.clientY);
          const dx = ev.clientX - x0;
          const dy = ev.clientY - y0;
          if (!locked) {
            if (Math.hypot(dx, dy) < 10) return;
            const along = axis === "y" ? dy : dx;
            const across = axis === "y" ? dx : dy;
            // Only a drag in the dismiss direction is ours; anything else (scrolling) is left alone.
            if (along <= 0 || Math.abs(across) > along) {
              ignored = true;
              stop();
              active.current = false;
              return;
            }
            locked = true;
            if (ev.pointerType !== "mouse") panel.current?.setPointerCapture(ev.pointerId);
          }
          set(Math.max(0, axis === "y" ? dy : dx));
        },
        (_ev, cancelled) => {
          active.current = false;
          if (!locked) return;
          suppressNextClick();
          const v = tracker.velocity();
          const speed = axis === "y" ? v.y : v.x;
          const dismiss = !cancelled && (offset.current > size() * 0.3 || (speed > 500 && offset.current > 12));
          halt();
          const from = offset.current;
          if (dismiss) {
            panel.current?.setAttribute("data-dismissed", "");
            offset.current = size();
            anim.current = spring({ from, to: size(), velocity: Math.max(speed, 800), stiffness: 520, frames });
            closeLayer();
          } else {
            offset.current = 0;
            anim.current = spring({ from, to: 0, velocity: speed, stiffness: 420, frames });
          }
        },
      );
    },
  };
}
