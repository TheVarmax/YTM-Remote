import { Pause, Play } from "lucide-react";
import { health } from "../lib/health";
import { useApp } from "../lib/store";
import { run } from "../lib/toast";
import { openAlbum, openLayer, setTab } from "../lib/ui";
import { Artwork, PlaylistTile } from "./Artwork";
import { PageHeader, StatusBanner } from "./common";

/** Home: only real data — what's playing, local play history, the user's playlists and the queue. */
export function Home() {
  const app = useApp();
  const h = health(app);
  const p = app.player;
  const v = p?.video ?? null;
  const playing = p?.trackState === "playing";
  const history = app.history.filter(e => e.videoId !== v?.videoId).slice(0, 20);
  const playlists = app.playlists.items.slice(0, 12);
  const upNext = (() => {
    const entries = p?.queue?.entries ?? [];
    const i = entries.findIndex(e => e.selected);
    return entries.slice(i + 1, i + 6);
  })();
  const nothing = !v && history.length === 0 && playlists.length === 0;

  return (
    <div className="page">
      <PageHeader
        title={
          <span className="brand">
            <img src="/icon.svg" alt="" width={28} height={28} /> YTM Remote
          </span>
        }
      />
      <StatusBanner />

      {v && (
        <section className="hero" onClick={() => openLayer({ kind: "player" })}>
          <Artwork src={v.artwork} className="hero-art" eager />
          <div className="hero-text">
            <span className="eyebrow">{playing ? "Now playing" : "Paused"}</span>
            <span className="hero-title">{v.title || "Loading…"}</span>
            <span className="hero-sub">{v.author}</span>
          </div>
          <button
            className="hero-play"
            aria-label={playing ? "Pause" : "Play"}
            disabled={h.stale}
            onClick={e => {
              e.stopPropagation();
              void run({ type: "playPause" });
            }}
          >
            {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
          </button>
        </section>
      )}

      {history.length > 0 && (
        <section className="shelf">
          <div className="shelf-head">
            <h2>Listen again</h2>
            <button className="text-btn" onClick={() => setTab("library")}>
              More
            </button>
          </div>
          <div className={`tiles-scroll ${history.length > 6 ? "two-rows" : ""}`}>
            {history.map(e => (
              <button
                key={e.videoId}
                className="tile"
                disabled={h.stale}
                onClick={() => void run({ type: "changeVideo", videoId: e.videoId })}
                onContextMenu={ev => {
                  ev.preventDefault();
                  openLayer({ kind: "track", target: { kind: "song", title: e.title, subtitle: e.author, thumbnail: e.artwork, videoId: e.videoId } });
                }}
              >
                <Artwork src={e.artwork} className="tile-art" />
                <span className="tile-title">{e.title}</span>
                <span className="tile-sub">{e.author}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {upNext.length > 0 && (
        <section className="shelf">
          <div className="shelf-head">
            <h2>Up next</h2>
            <button className="text-btn" onClick={() => openLayer({ kind: "queue" })}>
              Queue
            </button>
          </div>
          <div className="rows">
            {upNext.map(e => (
              <button key={`${e.index}:${e.videoId}`} className="row-item" disabled={h.stale} onClick={() => void run({ type: "playQueueIndex", index: e.index, videoId: e.videoId })}>
                <Artwork src={e.thumbnail} className="row-art" />
                <span className="row-text">
                  <span className="row-title">{e.title}</span>
                  <span className="row-sub">{e.author}</span>
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {playlists.length > 0 && (
        <section className="shelf">
          <div className="shelf-head">
            <h2>Your playlists</h2>
            <button className="text-btn" onClick={() => setTab("library")}>
              All
            </button>
          </div>
          <div className="tiles-scroll">
            {playlists.map(pl => (
              <button
                key={pl.id}
                className="tile"
                onClick={() => openAlbum({ type: "playlist", title: pl.title || "Untitled playlist", subtitle: "Playlist", thumbnail: null, playlistId: pl.id })}
                onContextMenu={ev => {
                  ev.preventDefault();
                  openLayer({ kind: "track", target: { kind: "playlist", title: pl.title, subtitle: "Playlist", thumbnail: null, playlistId: pl.id } });
                }}
              >
                <PlaylistTile title={pl.title} className="tile-art" />
                <span className="tile-title">{pl.title || "Untitled playlist"}</span>
                <span className="tile-sub">Playlist</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {nothing && !h.stale && (
        <div className="empty-big">
          <p className="empty-title">Nothing here yet</p>
          <p>Play something in YouTube Music on your PC, open Library or search for music.</p>
          <button className="btn primary" onClick={() => setTab("search")}>
            Search
          </button>
        </div>
      )}
    </div>
  );
}
