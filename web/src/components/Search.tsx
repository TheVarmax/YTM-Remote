import { useEffect, useMemo, useRef, useState } from "react";
import { History, MoreVertical, Search as SearchIcon, X } from "lucide-react";
import type { SearchItem, SearchItemType } from "../../../src/shared/protocol";
import { health } from "../lib/health";
import { searchMusic, useApp } from "../lib/store";
import { run } from "../lib/toast";
import { openAlbum, openLayer } from "../lib/ui";
import { Artwork, PlaylistTile } from "./Artwork";
import { Chips, PageHeader, SkeletonRows } from "./common";

type Filter = "all" | SearchItemType;
const TYPE_LABEL: Record<SearchItemType, string> = { song: "Song", video: "Video", album: "Album", artist: "Artist", playlist: "Playlist" };

function loadRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem("recentSearches") ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 8) : [];
  } catch {
    return [];
  }
}
function saveRecent(list: string[]): void {
  try {
    localStorage.setItem("recentSearches", JSON.stringify(list.slice(0, 8)));
  } catch {
    /* private mode */
  }
}

export function Search() {
  const app = useApp();
  const h = health(app);
  const enabled = app.features.search;
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [results, setResults] = useState<SearchItem[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recent, setRecent] = useState<string[]>(loadRecent);
  const seq = useRef(0);
  const input = useRef<HTMLInputElement>(null);

  const changeQuery = (text: string, type: Filter = "all") => {
    if (text.trim() !== query.trim()) {
      seq.current++;
      setResults(null);
      setError(null);
      setLoading(enabled && text.trim().length >= 2);
    }
    setQuery(text);
    setFilter(type);
  };

  const doSearch = async (q: string) => {
    const text = q.trim();
    if (!enabled || text.length < 2) return;
    const id = ++seq.current;
    setLoading(true);
    setError(null);
    const r = await searchMusic(text);
    if (id !== seq.current) return;
    setLoading(false);
    if (r.ok) {
      setResults(r.data.items);
      const next = [text, ...recent.filter(x => x.toLowerCase() !== text.toLowerCase())];
      setRecent(next);
      saveRecent(next);
    } else {
      setError(r.message);
    }
  };

  // Search while typing, debounced (the PC limits searches per minute).
  useEffect(() => {
    if (!enabled) return;
    const text = query.trim();
    if (text.length < 2) return;
    const t = setTimeout(() => void doSearch(text), 650);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, enabled]);

  // Without music search: still find things that are already available (queue, playlists, history).
  const local = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 1) return [];
    const out: { key: string; item: SearchItem; where: string }[] = [];
    for (const e of app.player?.queue?.entries ?? []) {
      if ((e.title + " " + e.author).toLowerCase().includes(q))
        out.push({ key: `q${e.index}`, where: "In your queue", item: { type: "song", title: e.title, subtitle: e.author, thumbnail: e.thumbnail, videoId: e.videoId } });
    }
    for (const p of app.playlists.items) {
      if (p.title.toLowerCase().includes(q)) out.push({ key: `p${p.id}`, where: "Your playlists", item: { type: "playlist", title: p.title, subtitle: "Playlist", thumbnail: null, playlistId: p.id } });
    }
    for (const e of app.history) {
      if ((e.title + " " + e.author).toLowerCase().includes(q))
        out.push({ key: `h${e.videoId}`, where: "Played recently", item: { type: "song", title: e.title, subtitle: e.author, thumbnail: e.artwork, videoId: e.videoId } });
    }
    return out.slice(0, 30);
  }, [query, app.player?.queue, app.playlists.items, app.history]);

  const visible = query.trim().length >= 2 ? results : null;
  const types = useMemo(() => [...new Set((visible ?? []).map(r => r.type))], [visible]);
  const shown = (visible ?? []).filter(r => filter === "all" || r.type === filter);

  const play = (item: SearchItem) => {
    if (item.type === "album" && item.albumId) {
      openAlbum({ ...item, albumId: item.albumId });
      return;
    }
    if ((item.type === "album" || item.type === "playlist") && item.playlistId) {
      openAlbum({ ...item, playlistId: item.playlistId });
      return;
    }
    if (item.type === "artist") {
      changeQuery(item.title, "song");
      return;
    }
    void run({ type: "changeVideo", ...(item.videoId ? { videoId: item.videoId } : {}), ...(item.playlistId ? { playlistId: item.playlistId } : {}) });
  };
  const menu = (item: SearchItem) =>
    openLayer({
      kind: "track",
      target: {
        kind: item.type === "artist" ? "song" : item.type === "video" ? "video" : item.type,
        title: item.title,
        subtitle: item.subtitle,
        thumbnail: item.thumbnail,
        videoId: item.videoId,
        playlistId: item.playlistId,
        ...(item.type === "song" && item.albumId ? { albumId: item.albumId } : {}),
      },
    });

  return (
    <div className="page">
      <PageHeader title="Search" />
      <form
        className="search-field"
        role="search"
        onSubmit={e => {
          e.preventDefault();
          input.current?.blur();
          void doSearch(query);
        }}
      >
        <SearchIcon aria-hidden />
        <input
          ref={input}
          type="search"
          inputMode="search"
          enterKeyHint="search"
          autoCapitalize="off"
          autoCorrect="off"
          placeholder={enabled ? "Songs, albums, artists, playlists" : "Search your queue, playlists, history"}
          value={query}
          onChange={e => changeQuery(e.target.value)}
          aria-label="Search"
        />
        {query && (
          <button type="button" className="icon-btn small" aria-label="Clear" onClick={() => changeQuery("")}>
            <X />
          </button>
        )}
      </form>

      {!enabled && (
        <div className="info-card">
          <b>Music search is off.</b> Turn it on in YTM Remote on your PC: Settings → Music search. Until then you can search what's
          already on your PC.
        </div>
      )}

      {enabled && visible && types.length > 1 && (
        <Chips
          label="Result type"
          value={filter}
          onChange={setFilter}
          options={[{ value: "all", label: "All" }, ...(["song", "album", "playlist", "video", "artist"] as SearchItemType[]).filter(t => types.includes(t)).map(t => ({ value: t, label: `${TYPE_LABEL[t]}s` }))]}
        />
      )}

      {enabled && !query && recent.length > 0 && (
        <div className="rows">
          {recent.map(r => (
            <button key={r} className="row-item recent" onClick={() => changeQuery(r)}>
              <History aria-hidden />
              <span className="row-title">{r}</span>
            </button>
          ))}
        </div>
      )}

      {enabled && loading && !visible && <SkeletonRows />}
      {enabled && error && <p className="error-text">{error}</p>}

      {enabled && visible && (
        <div className={`rows rows-in ${loading ? "refreshing" : ""}`} key={`${visible.length}:${filter}:${visible[0]?.title ?? ""}`}>
          {shown.length === 0 && !loading && <p className="empty">No results.</p>}
          {shown.map((item, i) => (
            <ResultRow key={`${item.type}:${item.videoId ?? item.albumId ?? item.playlistId ?? item.title}:${i}`} index={i} item={item} disabled={h.stale && item.type !== "artist" && item.type !== "album" && item.type !== "playlist"} onPlay={() => play(item)} onMenu={() => menu(item)} />
          ))}
        </div>
      )}

      {!enabled && local.length > 0 && (
        <div className="rows">
          {local.map(({ key, item, where }) => (
            <ResultRow key={key} item={{ ...item, subtitle: `${where} • ${item.subtitle}` }} disabled={h.stale} onPlay={() => play(item)} onMenu={() => menu(item)} />
          ))}
        </div>
      )}
      {!enabled && query && local.length === 0 && <p className="empty">Nothing found on your PC.</p>}
    </div>
  );
}

function ResultRow(props: { item: SearchItem; index?: number; disabled: boolean; onPlay: () => void; onMenu: () => void }) {
  const it = props.item;
  return (
    <div className="row-item" style={props.index !== undefined ? ({ "--i": Math.min(props.index, 14) } as React.CSSProperties) : undefined}>
      <button className="row-main" disabled={props.disabled} onClick={props.onPlay} onContextMenu={e => (e.preventDefault(), props.onMenu())}>
        {it.type === "playlist" && !it.thumbnail ? (
          <PlaylistTile title={it.title} className="row-art" />
        ) : (
          <Artwork src={it.thumbnail} className="row-art" round={it.type === "artist"} fallback={it.type === "artist" ? "artist" : it.type === "album" ? "album" : "music"} />
        )}
        <span className="row-text">
          <span className="row-title">{it.title}</span>
          <span className="row-sub">{[TYPE_LABEL[it.type], it.subtitle].filter(Boolean).join(" • ")}</span>
        </span>
      </button>
      {it.type !== "artist" && (it.videoId || it.playlistId) && (
        <button className="icon-btn small" aria-label={`More actions for ${it.title}`} onClick={props.onMenu}>
          <MoreVertical />
        </button>
      )}
    </div>
  );
}
