import { useEffect, useState } from "react";

/**
 * Re-render on an interval while playing so progress moves smoothly.
 * (The mini player itself is the collapsed state of the player sheet in NowPlaying.tsx.)
 */
export function useTicker(active: boolean, ms = 500): void {
  const [, force] = useState(0);
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => force(x => x + 1), ms);
    return () => clearInterval(id);
  }, [active, ms]);
}
