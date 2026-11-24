import { useState } from "react";
import { Disc3, ListMusic, Music2, User } from "lucide-react";
import { art } from "../lib/media";

type Fallback = "music" | "playlist" | "album" | "artist";

/**
 * Cover image through the PC's cache, with a shimmer while loading and an icon if it fails.
 * `placeholder` (e.g. the small queue thumbnail of the same track) is shown instantly underneath
 * while the large image loads, so a track change never flashes an empty square.
 */
export function Artwork(props: {
  src: string | null | undefined;
  placeholder?: string | null;
  className?: string;
  fallback?: Fallback;
  round?: boolean;
  eager?: boolean;
}) {
  const url = art(props.src);
  const placeholder = art(props.placeholder);
  const [state, setState] = useState<"loading" | "ok" | "error">(url ? "loading" : "error");
  const [lastUrl, setLastUrl] = useState(url);
  if (url !== lastUrl) {
    setLastUrl(url);
    setState(url ? "loading" : "error");
  }
  const showPlaceholder = !!placeholder && placeholder !== url && state !== "ok";
  const Icon = props.fallback === "playlist" ? ListMusic : props.fallback === "album" ? Disc3 : props.fallback === "artist" ? User : Music2;
  return (
    <div className={`artwork ${props.round ? "round" : ""} ${state === "loading" && !showPlaceholder ? "shimmer" : ""} ${props.className ?? ""}`}>
      {showPlaceholder && <img className="artwork-placeholder" src={placeholder} alt="" decoding="async" draggable={false} />}
      {url && state !== "error" && (
        <img
          src={url}
          alt=""
          loading={props.eager ? "eager" : "lazy"}
          decoding="async"
          draggable={false}
          onLoad={() => setState("ok")}
          onError={() => setState("error")}
          className={state === "ok" ? "loaded" : undefined}
        />
      )}
      {state === "error" && !showPlaceholder && <Icon className="artwork-icon" aria-hidden />}
    </div>
  );
}

/** Generated tile for playlists (the Companion API provides no playlist covers). */
export function PlaylistTile({ title, className }: { title: string; className?: string }) {
  let h = 0;
  for (let i = 0; i < title.length; i++) h = (h * 31 + title.charCodeAt(i)) % 360;
  return (
    <div className={`artwork playlist-tile ${className ?? ""}`} style={{ "--h": h } as React.CSSProperties} aria-hidden>
      <ListMusic className="artwork-icon" />
    </div>
  );
}
