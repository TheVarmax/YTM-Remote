import { useEffect, useRef, useState } from "react";
import { ArrowLeft, MoreVertical, Play } from "lucide-react";
import type { AlbumResult } from "../../../src/shared/protocol";
import { useDismissDrag } from "../lib/dismiss";
import { health } from "../lib/health";
import { sized } from "../lib/media";
import { browseAlbum, browsePlaylist, useApp } from "../lib/store";
import { run } from "../lib/toast";
import { closeLayer, openLayer, type AlbumItem } from "../lib/ui";
import { Artwork, PlaylistTile } from "./Artwork";
import { SkeletonRows } from "./common";

/**
 * Album or playlist page (saved albums in the library are "OLAK5uy_…" playlists).
 * Slides in from the right; swipe right (or the back button) to go back.
 */
export function Album({ item }: { item: AlbumItem }) {
  const app = useApp();
  const [result, setResult] = useState<AlbumResult | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [titleInBar, setTitleInBar] = useState(false);
  const screen = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const back = useDismissDrag(screen, "x");
  const albumId = "albumId" in item ? item.albumId : undefined;
  const sourceId = albumId ?? item.playlistId;

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      const load = albumId ? browseAlbum(albumId) : item.playlistId ? browsePlaylist(item.playlistId) : null;
      void load?.then(response => { if (active) setResult(response); });
    });
    return () => { active = false; };
  }, [albumId, item.playlistId, sourceId, attempt]);

  // Show the name in the top bar once the big title has scrolled away.
  useEffect(() => {
    const el = heading.current;
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => setTitleInBar(!entry?.isIntersecting), { threshold: 0 });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const data = result?.ok ? result.data : null;
  const tracks = data?.tracks ?? [];
  const playlistId = data?.playlistId ?? item.playlistId;
  const first = tracks.find(track => track.videoId)?.videoId;
  const stale = health(app).stale;
  // A saved album comes back as a playlist whose tracks all share one cover: show it like an album.
  const covers = new Set(tracks.map(t => t.thumbnail).filter(Boolean));
  const albumLike = !!albumId || item.type === "album" || (tracks.length > 1 && covers.size === 1);
  const cover = data?.thumbnail ?? item.thumbnail ?? (albumLike ? tracks[0]?.thumbnail : null) ?? null;
  const title = item.title || data?.title || "Playlist";
  const subtitle = (item.subtitle && item.subtitle !== "Playlist" ? item.subtitle : data?.subtitle) || item.subtitle;
  const kind = albumLike ? "album" : "playlist";

  return (
    <section ref={screen} className="album-screen" aria-label={`${albumLike ? "Album" : "Playlist"}: ${title}`} {...back}>
      <header className="album-bar">
        <button className="icon-btn" aria-label="Back" onClick={closeLayer}><ArrowLeft /></button>
        <span className={`album-bar-title ${titleInBar ? "shown" : ""}`}>{title}</span>
        <button
          className="icon-btn"
          aria-label={`More actions for ${title}`}
          disabled={!playlistId}
          onClick={() => playlistId && openLayer({ kind: "track", target: { kind, title, subtitle: subtitle ?? "", thumbnail: cover, playlistId } })}
        >
          <MoreVertical />
        </button>
      </header>
      <div className="album-scroll">
        <div className="album-content">
          <div className="album-hero">
            {cover || albumLike ? (
              <Artwork src={sized(cover, 544)} placeholder={cover} className="album-art" fallback={albumLike ? "album" : "playlist"} eager />
            ) : (
              <PlaylistTile title={title} className="album-art" />
            )}
            <div className="album-meta">
              <h1 ref={heading}>{title}</h1>
              {subtitle && <p>{subtitle}</p>}
              {data && tracks.length > 0 && <p className="album-count">{tracks.length === 1 ? "1 song" : `${tracks.length} songs`}</p>}
            </div>
            <button className="album-play" disabled={stale || !playlistId} onClick={() => {
              if (playlistId) void run({ type: "changeVideo", playlistId, ...(first ? { videoId: first } : {}) });
            }}><Play fill="currentColor" /> Play</button>
          </div>
          {result === null && <SkeletonRows />}
          {result && !result.ok && (
            <div className="album-error" role="status">
              <p>{result.message}</p>
              <button className="text-btn" onClick={() => { setResult(null); setAttempt(n => n + 1); }}>Try again</button>
            </div>
          )}
          {data && tracks.length === 0 && <p className="empty">No tracks are available here.</p>}
          {tracks.length > 0 && <ol className="album-tracks rows-in">
            {tracks.map(({ title: name, subtitle: sub, videoId, thumbnail }, i) => {
              const current = !!videoId && app.player?.video?.videoId === videoId;
              return (
                <li className="row-item" key={`${i}:${videoId ?? name}`} style={{ "--i": Math.min(i, 14) } as React.CSSProperties}>
                  <button className="row-main" aria-current={current ? "true" : undefined}
                    disabled={stale || !videoId} onClick={() => {
                      if (videoId) void run({ type: "changeVideo", videoId, ...(playlistId ? { playlistId } : {}) });
                    }}>
                    {albumLike ? (
                      <span className="album-index" aria-hidden>{current ? <span className="eq"><i /><i /><i /></span> : i + 1}</span>
                    ) : (
                      <span className="q-art-wrap">
                        <Artwork src={thumbnail} className="row-art" />
                        {current && <span className="q-playing" aria-hidden><span className="eq"><i /><i /><i /></span></span>}
                      </span>
                    )}
                    <span className="row-text"><span className="row-title">{name}</span>
                      <span className="row-sub">{videoId ? sub : "Unavailable"}</span></span>
                  </button>
                  {videoId && <button className="icon-btn small" aria-label={`More actions for ${name}`}
                    onClick={() => openLayer({ kind: "track", target: { kind: "song", title: name, subtitle: sub, videoId, thumbnail: thumbnail ?? cover } })}>
                    <MoreVertical />
                  </button>}
                </li>
              );
            })}
          </ol>}
        </div>
      </div>
    </section>
  );
}
