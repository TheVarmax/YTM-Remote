/**
 * Small gesture and animation helpers for the phone UI: a critically damped spring that can start
 * from a finger's velocity, a velocity tracker, and the reduced-motion check.
 *
 * Springs run as Web Animations on `transform` / `opacity` only. Safari hands those to the
 * compositor, so they play at the display's own refresh rate (120 Hz on ProMotion iPhones) and
 * keep running smoothly even when JavaScript is busy; requestAnimationFrame would be capped.
 */

export const reducedMotion = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Inline styles for one element at one point of an animation (compositor-friendly properties only). */
export type Frame = [Element | null | undefined, { transform?: string; opacity?: string }];

export interface SpringHandle {
  /** Stop where the animation is now, keep that position, and return the current value. */
  stop(): number;
}

/** Write a set of frames as inline styles. */
export function setFrames(frames: Frame[]): void {
  for (const [el, style] of frames) {
    if (!(el instanceof HTMLElement || el instanceof SVGElement)) continue;
    if (style.transform !== undefined) el.style.transform = style.transform;
    if (style.opacity !== undefined) el.style.opacity = style.opacity;
  }
}

/** Sample a critically damped spring until it settles (or would overshoot). */
function sampleSpring(from: number, to: number, velocity: number, stiffness: number) {
  const omega = Math.sqrt(stiffness);
  const a = from - to;
  const b = velocity + omega * a;
  const range = Math.max(Math.abs(a), 1e-6);
  const step = 1000 / 120;
  const values: number[] = [from];
  for (let i = 1; i < 400; i++) {
    const t = (i * step) / 1000;
    const decay = Math.exp(-omega * t);
    const x = (a + b * t) * decay;
    const v = (b - omega * (a + b * t)) * decay;
    // A flick toward the target would overshoot it once; end there instead of bouncing back.
    const crossed = Math.sign(x) !== Math.sign(a) && x !== 0;
    if (crossed || (Math.abs(x) / range < 0.002 && Math.abs(v) / range < 0.05)) break;
    values.push(to + x);
  }
  values.push(to);
  const duration = (values.length - 1) * step;
  const at = (ms: number) => {
    const pos = Math.min(values.length - 1, Math.max(0, ms / step));
    const i = Math.floor(pos);
    const next = values[Math.min(values.length - 1, i + 1)]!;
    return values[i]! + (next - values[i]!) * (pos - i);
  };
  return { values, duration, at };
}

/**
 * Animate a value `from` → `to` with a critically damped spring (no overshoot).
 * `frames(x)` says how every element looks at value `x`; the whole curve is handed to the
 * compositor at once. `velocity` is in units per second, so a flick carries its speed on.
 */
export function spring(opts: {
  from: number;
  to: number;
  velocity?: number;
  /** Higher is faster. 300 settles in ≈ 0.3 s. */
  stiffness?: number;
  frames: (value: number) => Frame[];
  /** Called with the end value (or the value where it was stopped). */
  onSettle?: (value: number) => void;
  onDone?: () => void;
}): SpringHandle {
  const { from, to, frames, onSettle, onDone } = opts;
  if (reducedMotion() || Math.abs(from - to) < 1e-4 || typeof Element.prototype.animate !== "function") {
    setFrames(frames(to));
    onSettle?.(to);
    onDone?.();
    return { stop: () => to };
  }
  const curve = sampleSpring(from, to, opts.velocity ?? 0, opts.stiffness ?? 300);
  const perElement = new Map<HTMLElement, Keyframe[]>();
  curve.values.forEach((x, i) => {
    const offset = i / (curve.values.length - 1);
    for (const [el, style] of frames(x)) {
      if (!(el instanceof HTMLElement)) continue;
      let list = perElement.get(el);
      if (!list) perElement.set(el, (list = []));
      list.push({ ...style, offset });
    }
  });
  const start = performance.now();
  const animations = [...perElement].map(([el, keyframes]) => el.animate(keyframes, { duration: curve.duration, easing: "linear", fill: "forwards" }));
  let finished = false;
  if (animations.length === 0) {
    onSettle?.(to);
    onDone?.();
    return { stop: () => to };
  }
  const settle = (value: number) => {
    if (finished) return;
    finished = true;
    // Inline styles first, then drop the animations, so nothing flickers in between.
    setFrames(frames(value));
    animations.forEach(a => a.cancel());
    onSettle?.(value);
  };
  void animations[0]?.finished.then(() => {
    if (finished) return;
    settle(to);
    onDone?.();
  }, () => undefined);
  return {
    stop: () => {
      if (finished) return to;
      const value = curve.at(performance.now() - start);
      settle(value);
      return value;
    },
  };
}

/** Pointer velocity over the last ~100 ms, in px per second. */
export class VelocityTracker {
  private samples: { x: number; y: number; t: number }[] = [];

  add(x: number, y: number, t = performance.now()): void {
    this.samples.push({ x, y, t });
    while (this.samples.length > 2 && t - this.samples[0]!.t > 100) this.samples.shift();
  }

  velocity(): { x: number; y: number } {
    const first = this.samples[0];
    const last = this.samples[this.samples.length - 1];
    if (!first || !last || last.t - first.t < 8) return { x: 0, y: 0 };
    // A finger that stopped before lifting has no velocity.
    if (performance.now() - last.t > 80) return { x: 0, y: 0 };
    const dt = (last.t - first.t) / 1000;
    return { x: (last.x - first.x) / dt, y: (last.y - first.y) / dt };
  }

  reset(): void {
    this.samples = [];
  }
}

/** Rubber-band resistance for dragging past an edge (like iOS scroll views). */
export function rubberBand(overshoot: number, dimension: number): number {
  const sign = Math.sign(overshoot);
  const x = Math.abs(overshoot);
  return sign * (1 - 1 / ((x * 0.55) / dimension + 1)) * dimension;
}

/** Swallow the click that a browser fires after a drag that started on a button. */
export function suppressNextClick(): void {
  const stop = (e: Event) => {
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener("click", stop, { capture: true, once: true });
  // If no click follows (pointer moved off the element), remove the listener on the next frame.
  setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 60);
}

export const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/**
 * Follow one pointer through the window until it is lifted. Unlike pointer capture this keeps
 * the `click` on the element that was pressed, and still sees a mouse that leaves the element
 * (touch pointers are implicitly captured anyway).
 */
export function trackPointer(
  pointerId: number,
  onMove: (e: PointerEvent) => void,
  onEnd: (e: PointerEvent, cancelled: boolean) => void,
): () => void {
  const move = (e: PointerEvent) => {
    if (e.pointerId === pointerId) onMove(e);
  };
  const up = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    stop();
    onEnd(e, e.type === "pointercancel");
  };
  const stop = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
  return stop;
}
