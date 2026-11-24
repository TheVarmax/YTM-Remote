import { useMemo, useState } from "react";
import { Link2, MoreVertical, RefreshCw, Search, X } from "lucide-react";
import { health } from "../lib/health";
import { refreshPlaylists, useApp } from "../lib/store";
import { run, toast } from "../lib/toast";
import { openAlbum, openLayer } from "../lib/ui";
import { Artwork, PlaylistTile } from "./Artwork";
import { Chips, PageHeader, SkeletonRows, timeAgo } from "./common";

type View = "playlists" | "history";

export function Library() {
  const app = useApp();
  const h = health(app);
  const [view, setView] = useState<View>(() => (sessionStorage.getItem("libView") === "history" ? "history" : "playlists"));
  const [filter, setFilter] = useState("");
  const pl = app.playlists;
  const f = filter.trim().toLowerCase();

  const playlists = useMemo(() => (f ? pl.items.filter(p => p.title.toLowerCase().includes(f)) : pl.items), [pl.items, f]);
  const history = useMemo(
    () => (f ? app.history.filter(e => `${e.title} ${e.author}`.toLowerCase().includes(f)) : app.history),
    [app.history, f],
  );

  const changeView = (v: View) => {
    setView(v);
    try {
      sessionStorage.setItem("libView", v);
    } catch {
      /* private mode */
    }
  };

  return (
    <div className="page">
      <PageHeader title="Library">
        <button className="icon-btn" aria-label="Play from a link" onClick={() => openLayer({ kind: "link" })}>
          <Link2 />
        </button>
      </PageHeader>

      <Chips
        label="Library section"
        value={view}
        onChange={changeView}
        options={[
          { value: "playlists", label: "Playlists" },
          { value: "history", label: "History" },
        ]}
      />

      <label className="filter-field">
        <Search aria-hidden />
        <input
          type="search"
          enterKeyHint="search"
          placeholder={view === "playlists" ? "Filter playlists" : "Filter history"}
          value={filter}
          onChange={e => setFilter(e.target.value)}
          aria-label="Filter"
        />
        {filter && (
          <button className="icon-btn small" aria-label="Clear filter" onClick={() => setFilter("")}>
            <X />
          </button>
        )}
      </label>

      {view === "playlists" && (
        <>
          <div className="list-head">
            <span className="muted">{pl.fetchedAt ? `${pl.items.length} playlists` : ""}</span>
            <button
              className="text-btn"
              disabled={h.stale || pl.loading}
              onClick={async () => {
                const r = await refreshPlaylists();
                if (!r.ok) toast(r.message);
              }}
            >
              <RefreshCw className={pl.loading ? "spin" : ""} aria-hidden /> Refresh
            </button>
          </div>
          {pl.error && <p className="error-text">{pl.error}</p>}
          {pl.loading && pl.items.length === 0 ? (
            <SkeletonRows count={5} />
          ) : playlists.length === 0 ? (
            <p className="empty">{pl.items.length === 0 ? (pl.fetchedAt ? "No playlists in your account." : "Playlists load when YouTube Music Desktop is connected.") : "No playlist matches."}</p>
          ) : (
            <div className="rows">
              {playlists.map(p => {
                const target = { kind: "playlist" as const, title: p.title, subtitle: "Playlist", thumbnail: null, playlistId: p.id };
                return (
                  <div className="row-item" key={p.id}>
                    <button className="row-main" onClick={() => openAlbum({ type: "playlist", title: p.title || "Untitled playlist", subtitle: "Playlist", thumbnail: null, playlistId: p.id })}>
                      <PlaylistTile title={p.title} className="row-art" />
                      <span className="row-text">
                        <span className="row-title">{p.title || "Untitled playlist"}</span>
                        <span className="row-sub">Playlist</span>
                      </span>
                    </button>
                    <button className="icon-btn small" aria-label={`More actions for ${p.title}`} onClick={() => openLayer({ kind: "track", target })}>
                      <MoreVertical />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          {!app.features.search && <p className="footnote">Track lists of playlists and saved albums need Music search (turn it on in YTM Remote on your PC). Private playlists and Liked music can only be played.</p>}
        </>
      )}

      {view === "history" &&
        (history.length === 0 ? (
          <p className="empty">{app.history.length === 0 ? "Tracks you play appear here." : "Nothing matches."}</p>
        ) : (
          <div className="rows">
            {history.map(e => {
              const target = { kind: "song" as const, title: e.title, subtitle: e.author, thumbnail: e.artwork, videoId: e.videoId };
              return (
                <div className="row-item" key={e.videoId}>
                  <button className="row-main" disabled={h.stale} onClick={() => void run({ type: "changeVideo", videoId: e.videoId })} onContextMenu={ev => (ev.preventDefault(), openLayer({ kind: "track", target }))}>
                    <Artwork src={e.artwork} className="row-art" />
                    <span className="row-text">
                      <span className="row-title">{e.title}</span>
                      <span className="row-sub">
                        {e.author} • {timeAgo(e.playedAt)}
                      </span>
                    </span>
                  </button>
                  <button className="icon-btn small" aria-label={`More actions for ${e.title}`} onClick={() => openLayer({ kind: "track", target })}>
                    <MoreVertical />
                  </button>
                </div>
              );
            })}
          </div>
        ))}
    </div>
  );
}
