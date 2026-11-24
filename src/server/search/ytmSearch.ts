import type { AlbumDetails, AlbumTrack, SearchItem, SearchItemType, SearchResponse } from "../../shared/protocol";
import { ALBUM_ID_RE, PLAYLIST_ID_RE, VIDEO_ID_RE } from "../../shared/protocol";

/**
 * Music search through YouTube Music's public web search endpoint ("InnerTube", WEB_REMIX client) —
 * the same unauthenticated request music.youtube.com makes for a logged-out visitor, and the approach
 * used by the MIT-licensed ytmusicapi / YouTube.js projects.
 *
 * - No Google account, cookies or tokens are used or read; only the query text, language and region are sent.
 * - Unofficial and undocumented: it can change without notice. Everything is parsed defensively and
 *   failures surface as a plain "search is unavailable" message. Disabled unless the user enables it.
 * - Results are played on the PC through the official Companion API (changeVideo / queueAdd).
 */
const ENDPOINT = "https://music.youtube.com/youtubei/v1/";
const CLIENT_VERSION = "1.20251110.01.00";
const CACHE_TTL_MS = 5 * 60 * 1000;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string =>
  arr(obj(v).runs)
    .map(r => (typeof obj(r).text === "string" ? (obj(r).text as string) : ""))
    .join("");
const columnText = (r: Json, columns: "flex" | "fixed") => arr(r[`${columns}Columns`])
  .map(c => text(obj(obj(c)[`musicResponsiveListItem${columns === "flex" ? "Flex" : "Fixed"}ColumnRenderer`]).text));

function playEndpoint(r: Json): Json {
  return obj(obj(obj(obj(obj(r.overlay).musicItemThumbnailOverlayRenderer).content).musicPlayButtonRenderer).playNavigationEndpoint);
}

const TYPE_WORDS: Record<string, SearchItemType> = {
  song: "song",
  video: "video",
  album: "album",
  single: "album",
  ep: "album",
  artist: "artist",
  playlist: "playlist",
};

function pickThumb(r: Json): string | null {
  const thumbs = arr(obj(obj(obj(r.thumbnail).musicThumbnailRenderer).thumbnail).thumbnails);
  const last = obj(thumbs[thumbs.length - 1]);
  const url = typeof last.url === "string" ? last.url : null;
  if (!url || !url.startsWith("https://")) return null;
  // Ask the CDN for a square 226px variant when the URL supports sizing.
  return url.replace(/=w\d+-h\d+/, "=w226-h226");
}

/** Convert one musicResponsiveListItemRenderer into a SearchItem (or null if it is not something we can use). */
export function parseListItem(r: Json): SearchItem | null {
  const cols = columnText(r, "flex");
  const title = cols[0]?.trim();
  if (!title) return null;
  const meta = cols.slice(1).join(" • ").trim();
  const typeWord = meta.split("•")[0]?.trim().toLowerCase() ?? "";
  const type = TYPE_WORDS[typeWord];
  if (!type) return null; // episodes, podcasts, profiles…
  const subtitle = meta.split("•").slice(1).map(s => s.trim()).filter(Boolean).join(" • ");

  const play = playEndpoint(r);
  const videoId = (obj(r.playlistItemData).videoId ?? obj(play.watchEndpoint).videoId) as unknown;
  let playlistId = obj(play.watchPlaylistEndpoint).playlistId ?? obj(play.watchEndpoint).playlistId;
  const browseId = obj(obj(r.navigationEndpoint).browseEndpoint).browseId as unknown;
  if (type === "playlist" && typeof playlistId !== "string" && typeof browseId === "string" && browseId.startsWith("VL")) {
    playlistId = browseId.slice(2);
  }

  const item: SearchItem = { type, title, subtitle, thumbnail: pickThumb(r) };
  if (type === "album" && typeof browseId === "string" && ALBUM_ID_RE.test(browseId)) item.albumId = browseId;
  if (type === "song") {
    // A song row links its album in the metadata column ("Song • Artist • Album • 3:00").
    const albumLink = arr(r.flexColumns).flatMap(c => arr(obj(obj(obj(c).musicResponsiveListItemFlexColumnRenderer).text).runs))
      .map(run => obj(obj(obj(run).navigationEndpoint).browseEndpoint).browseId)
      .find((id): id is string => typeof id === "string" && ALBUM_ID_RE.test(id));
    if (albumLink) item.albumId = albumLink;
  }
  if ((type === "song" || type === "video") && typeof videoId === "string" && VIDEO_ID_RE.test(videoId)) item.videoId = videoId;
  if ((type === "album" || type === "playlist") && typeof playlistId === "string" && PLAYLIST_ID_RE.test(playlistId)) {
    item.playlistId = playlistId;
  }
  if (type === "artist") return item; // shown for navigation (search by artist), not directly playable
  return item.videoId || item.playlistId || item.albumId ? item : null;
}

/** The "Top result" card above the list (musicCardShelfRenderer). */
export function parseTopResult(r: Json): SearchItem | null {
  const runs = arr(obj(r.title).runs).map(obj);
  const title = runs.map(run => (typeof run.text === "string" ? run.text : "")).join("").trim();
  if (!title) return null;
  const meta = text(r.subtitle);
  const type = TYPE_WORDS[meta.split("•")[0]?.trim().toLowerCase() ?? ""];
  if (!type) return null;
  const subtitle = meta.split("•").slice(1).map(x => x.trim()).filter(Boolean).join(" • ");
  const nav = obj(runs[0]?.navigationEndpoint);
  const browseId = obj(nav.browseEndpoint).browseId;
  const commands = arr(r.buttons).map(b => obj(obj(obj(b).buttonRenderer).command));
  const watch = [obj(nav.watchEndpoint), ...commands.map(c => obj(c.watchEndpoint))].find(w => typeof w.videoId === "string") ?? {};
  const playlistId = commands.map(c => obj(c.watchPlaylistEndpoint).playlistId).find(id => typeof id === "string");

  const item: SearchItem = { type, title, subtitle, thumbnail: pickThumb(r) };
  if (type === "album" && typeof browseId === "string" && ALBUM_ID_RE.test(browseId)) item.albumId = browseId;
  if ((type === "song" || type === "video") && typeof watch.videoId === "string" && VIDEO_ID_RE.test(watch.videoId)) item.videoId = watch.videoId;
  if ((type === "album" || type === "playlist") && typeof playlistId === "string" && PLAYLIST_ID_RE.test(playlistId)) item.playlistId = playlistId;
  if (type === "artist") return item;
  return item.videoId || item.playlistId || item.albumId ? item : null;
}

/** Walk the response and collect list items in order, de-duplicated. */
export function parseSearchResponse(json: unknown): SearchItem[] {
  const out: SearchItem[] = [];
  const seen = new Set<string>();
  const add = (item: SearchItem) => {
    const key = `${item.type}:${item.videoId ?? item.albumId ?? item.playlistId ?? item.title}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  };
  const visit = (node: unknown, depth: number): void => {
    if (depth > 12 || !node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const n of node) visit(n, depth + 1);
      return;
    }
    const o = node as Json;
    if (o.musicCardShelfRenderer) {
      const card = obj(o.musicCardShelfRenderer);
      const item = parseTopResult(card);
      if (item) add(item);
      visit(card.contents, depth + 1);
      return;
    }
    if (o.musicResponsiveListItemRenderer) {
      const item = parseListItem(obj(o.musicResponsiveListItemRenderer));
      if (item) add(item);
      return;
    }
    for (const v of Object.values(o)) visit(v, depth + 1);
  };
  visit(obj(json).contents, 0);
  return out;
}

/** Album tracks live in the main shelf, separate from related albums and other editions. */
export function parseAlbumResponse(json: unknown): AlbumDetails {
  const contents = obj(obj(json).contents);
  const twoColumn = obj(contents.twoColumnBrowseResultsRenderer);
  const tabs = arr(obj(contents.singleColumnBrowseResultsRenderer).tabs);
  const singleColumn = obj(obj(tabs[0]).tabRenderer).content;
  const sections = arr(obj(obj(twoColumn.secondaryContents ?? singleColumn).sectionListRenderer).contents);
  const shelf = sections.map(section => obj(obj(section).musicShelfRenderer)).find(section => Array.isArray(section.contents));
  if (!shelf) throw new Error("YouTube Music did not return an album track list");
  let playlistId: string | undefined;
  for (const entry of arr(shelf.contents)) {
    const id = obj(playEndpoint(obj(obj(entry).musicResponsiveListItemRenderer)).watchEndpoint).playlistId;
    if (typeof id === "string" && /^OLAK5uy_[\w-]+$/.test(id) && PLAYLIST_ID_RE.test(id)) {
      playlistId = id;
      break;
    }
  }
  return { tracks: parseTracks(shelf, false), ...(playlistId ? { playlistId } : {}) };
}

/** A public playlist page (also how YouTube Music stores a saved album: an "OLAK5uy_..." playlist). */
export function parsePlaylistResponse(json: unknown, playlistId: string): AlbumDetails {
  const twoColumn = obj(obj(obj(json).contents).twoColumnBrowseResultsRenderer);
  const sections = arr(obj(obj(twoColumn.secondaryContents).sectionListRenderer).contents);
  const shelf = sections.map(section => obj(obj(section).musicPlaylistShelfRenderer)).find(section => Array.isArray(section.contents));
  if (!shelf) throw new Error("YouTube Music did not return a playlist track list");
  const headerSection = obj(arr(obj(obj(obj(obj(arr(twoColumn.tabs)[0]).tabRenderer).content).sectionListRenderer).contents)[0]);
  const header = obj(headerSection.musicResponsiveHeaderRenderer);
  const title = text(header.title).trim();
  const subtitle = [text(header.straplineTextOne), text(header.subtitle)].map(x => x.trim()).filter(Boolean).join(" • ");
  const thumbnail = pickThumb(header);
  return {
    tracks: parseTracks(shelf, true),
    playlistId,
    ...(title ? { title } : {}),
    ...(subtitle ? { subtitle } : {}),
    ...(thumbnail ? { thumbnail } : {}),
  };
}

function parseTracks(shelf: Json, withThumbnails: boolean): AlbumTrack[] {
  const tracks: AlbumTrack[] = [];
  for (const entry of arr(shelf.contents)) {
    const r = obj(obj(entry).musicResponsiveListItemRenderer);
    const [title, ...metadata] = columnText(r, "flex");
    if (!title?.trim()) continue;
    const play = obj(playEndpoint(r).watchEndpoint);
    const id = obj(r.playlistItemData).videoId ?? play.videoId;
    const available = r.musicItemRendererDisplayPolicy !== "MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT";
    const videoId = available && typeof id === "string" && VIDEO_ID_RE.test(id) ? id : null;
    const track: AlbumTrack = { title: title.trim(), subtitle: [...metadata, ...columnText(r, "fixed")].filter(Boolean).join(" · "), videoId };
    if (withThumbnails) track.thumbnail = pickThumb(r);
    tracks.push(track);
  }
  return tracks;
}

export class YtmSearch {
  private readonly cache = new Map<string, { at: number; data: SearchResponse }>();
  private readonly albums = new Map<string, { at: number; data: AlbumDetails }>();

  async search(query: string, lang = "en", region = "US"): Promise<SearchResponse> {
    const q = query.trim().slice(0, 150);
    const key = `${lang}|${region}|${q.toLowerCase()}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.data;

    const data: SearchResponse = { query: q, items: parseSearchResponse(await this.request("search", { query: q }, lang, region)).slice(0, 40) };
    this.cache.set(key, { at: Date.now(), data });
    if (this.cache.size > 100) this.cache.delete(this.cache.keys().next().value as string);
    return data;
  }

  async browseAlbum(albumId: string): Promise<AlbumDetails> {
    if (!ALBUM_ID_RE.test(albumId)) throw new Error("Invalid album ID");
    const hit = this.albums.get(albumId);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.data;
    const data = parseAlbumResponse(await this.request("browse", { browseId: albumId }, "en", "US"));
    this.albums.set(albumId, { at: Date.now(), data });
    if (this.albums.size > 100) this.albums.delete(this.albums.keys().next().value as string);
    return data;
  }

  async browsePlaylist(playlistId: string): Promise<AlbumDetails> {
    if (!PLAYLIST_ID_RE.test(playlistId)) throw new Error("Invalid playlist ID");
    const key = `VL${playlistId}`;
    const hit = this.albums.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.data;
    const data = parsePlaylistResponse(await this.request("browse", { browseId: key }, "en", "US"), playlistId);
    this.albums.set(key, { at: Date.now(), data });
    if (this.albums.size > 100) this.albums.delete(this.albums.keys().next().value as string);
    return data;
  }

  private async request(endpoint: "search" | "browse", data: Json, lang: string, region: string): Promise<unknown> {
    const res = await fetch(`${ENDPOINT}${endpoint}?prettyPrint=false`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://music.youtube.com",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36",
      },
      body: JSON.stringify({ context: { client: { clientName: "WEB_REMIX", clientVersion: CLIENT_VERSION, hl: lang, gl: region } }, ...data }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`YouTube Music answered ${res.status}`);
    return res.json();
  }
}
