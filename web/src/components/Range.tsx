import { useEffect, useLayoutEffect, useRef, useState } from "react";

interface RangeProps {
  label: string;
  value: number;
  max: number;
  step?: number;
  disabled?: boolean;
  valueText: (v: number) => string;
  /** Called while the user drags (already throttled by the caller if needed). */
  onScrub?: (v: number) => void;
  /** Called once when the gesture ends. */
  onCommit: (v: number) => void;
  /** After commit, keep showing the committed value until the incoming value is within this distance (or 2.5 s pass). */
  tolerance: number;
  className?: string;
  readout?: (value: number) => React.ReactNode;
}

/**
 * Native <input type=range> styled via CSS custom properties.
 * Incoming updates never move the thumb while the user is dragging it.
 */
export function Range(p: RangeProps) {
  const ref = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [held, setHeld] = useState<{ v: number; until: number } | null>(null);
  const cb = useRef(p);
  useLayoutEffect(() => {
    cb.current = p;
  });

  // Release the held value once the authoritative value caught up (adjusting state during render)…
  if (held && Math.abs(p.value - held.v) <= p.tolerance) setHeld(null);
  // …or when it did not catch up in time.
  useEffect(() => {
    if (!held) return;
    const t = setTimeout(() => setHeld(null), Math.max(0, held.until - Date.now()));
    return () => clearTimeout(t);
  }, [held]);

  // `change` fires once when the finger is lifted (React's onChange fires on every input).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onChange = () => {
      const v = Number(el.value);
      setDrag(null);
      setHeld({ v, until: Date.now() + 2500 });
      cb.current.onCommit(v);
    };
    el.addEventListener("change", onChange);
    return () => el.removeEventListener("change", onChange);
  }, []);

  const max = Math.max(p.max, 0.0001);
  const shown = Math.min(max, Math.max(0, drag ?? held?.v ?? p.value));
  const pct = Math.min(100, Math.max(0, (shown / max) * 100));

  return (
    <>
      <input
        ref={ref}
        type="range"
        className={`range ${p.className ?? ""}`}
        aria-label={p.label}
        aria-valuetext={p.valueText(shown)}
        min={0}
        max={max}
        step={p.step ?? 1}
        value={shown}
        disabled={p.disabled}
        style={{ "--slider-progress": `${pct}%` } as React.CSSProperties}
        onInput={e => {
          const v = Number((e.target as HTMLInputElement).value);
          setDrag(v);
          p.onScrub?.(v);
        }}
        onChange={() => undefined}
        onPointerCancel={() => setDrag(null)}
        onBlur={() => setDrag(null)}
      />
      {p.readout?.(shown)}
    </>
  );
}
