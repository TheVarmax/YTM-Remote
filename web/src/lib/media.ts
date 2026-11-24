import { useEffect, useState } from "react";

/** Same-origin artwork URL through the bridge's cache (also lets us read pixels for colours). */
export function art(url: string | null | undefined): string | null {
  return url ? `/api/art?u=${encodeURIComponent(url)}` : null;
}

export interface ArtColors {
  /** Background tint derived from the artwork (rgb triplet "r g b"). */
  tint: string;
}

const colorCache = new Map<string, ArtColors>();
const DEFAULT: ArtColors = { tint: "48 40 52" };

/** Average the artwork's colours, favouring saturated pixels, and darken for white text on top. */
function extract(img: HTMLImageElement): ArtColors {
  const c = document.createElement("canvas");
  c.width = c.height = 24;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) return DEFAULT;
  ctx.drawImage(img, 0, 0, 24, 24);
  const d = ctx.getImageData(0, 0, 24, 24).data;
  let r = 0, g = 0, b = 0, w = 0;
  for (let i = 0; i < d.length; i += 4) {
    const R = d[i]!, G = d[i + 1]!, B = d[i + 2]!;
    const max = Math.max(R, G, B), min = Math.min(R, G, B);
    const weight = 0.15 + (max === 0 ? 0 : (max - min) / max); // saturation weighting
    r += R * weight;
    g += G * weight;
    b += B * weight;
    w += weight;
  }
  if (w === 0) return DEFAULT;
  r /= w;
  g /= w;
  b /= w;
  // Keep the colour but cap brightness so white text stays readable (target luminance ≤ ~0.28).
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  const k = lum > 0.28 ? 0.28 / lum : 1;
  return { tint: `${Math.round(r * k)} ${Math.round(g * k)} ${Math.round(b * k)}` };
}

export function useArtColors(url: string | null): ArtColors {
  const [loaded, setLoaded] = useState<{ url: string; colors: ArtColors } | null>(null);
  useEffect(() => {
    if (!url || colorCache.has(url)) return;
    let cancelled = false;
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      try {
        const c = extract(img);
        colorCache.set(url, c);
        if (!cancelled) setLoaded({ url, colors: c });
      } catch {
        /* tainted canvas or decode error: keep the default */
      }
    };
    img.src = url;
    return () => {
      cancelled = true;
    };
  }, [url]);
  if (!url) return DEFAULT;
  return colorCache.get(url) ?? (loaded?.url === url ? loaded.colors : DEFAULT);
}

/** Remaining time label like YouTube Music ("-1:23"). */
export function remaining(progress: number, duration: number): string {
  const left = Math.max(0, Math.round(duration - progress));
  return `-${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

/** Ask Google's image CDN for a square variant of `px` (URLs without a size suffix are kept). */
export function sized(url: string | null | undefined, px: number): string | null {
  return url ? url.replace(/=w\d+-h\d+/, `=w${px}-h${px}`) : null;
}
