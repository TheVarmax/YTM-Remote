/**
 * Wire protocol between Remote Bridge and the mobile web app.
 * Pure types + helpers only: imported by both the server and the browser bundle.
 */

export type TrackState = "unknown" | "paused" | "playing" | "buffering";
export type RepeatMode = "unknown" | "none" | "all" | "one";
export type LikeStatus = "unknown" | "dislike" | "indifferent" | "like";

export interface NowPlaying {
  videoId: string;
  title: string;
  author: string;
  album: string | null;
  /** YouTube Music album page of the track (browseId "MPRE…"), when YTMDesktop knows it. */
  albumId: string | null;
  durationSeconds: number;
  /** Large artwork URL (null when YTM has not provided thumbnails yet). */
  artwork: string | null;
  likeStatus: LikeStatus;
  isLive: boolean;
  /** False while YTM is still loading full metadata for the track. */
  metadataFilled: boolean;
}

export interface QueueEntry {
  /** Index accepted by Companion `playQueueIndex` (items first, then automixItems). */
  index: number;
  source: "items" | "automix";
  /** Index inside its own source array (used by queueRemove / queueMove for `items`). */
  sourceIndex: number;
  videoId: string;
  title: string;
  author: string;
  duration: string;
  thumbnail: string | null;
  selected: boolean;
}

export interface QueueSnapshot {
  entries: QueueEntry[];
  /** Number of raw `items` (including null slots). */
  itemsLength: number;
  isGenerating: boolean;
  autoplay: boolean;
  /** Changes whenever the order/content of the queue changes. */
  revision: string;
}

export interface PlayerSnapshot {
  trackState: TrackState;
  /** Seconds, as reported by YTMDesktop at `receivedAt`. */
  progress: number;
  volume: number;
  muted: boolean;
  adPlaying: boolean;
  repeatMode: RepeatMode;
  /** null when this YTMDesktop version does not report it. */
  shuffleEnabled: boolean | null;
  video: NowPlaying | null;
  playlistId: string | null;
  queue: QueueSnapshot | null;
  /** Bridge clock (epoch ms) when this snapshot was received from YTMDesktop. */
  receivedAt: number;
}

export type CompanionStatus =
  | "starting"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "offline"
  | "auth_required"
  | "authorizing";

export interface BridgeStatus {
  companion: CompanionStatus;
  /** Human readable detail for the current status (never contains secrets). */
  detail: string | null;
  /** null = unknown yet; false = YTMDesktop rejected queue editing commands (older than 2.1.0). */
  queueEditSupported: boolean | null;
}

export interface Playlist {
  id: string;
  title: string;
}

export interface PlaylistsSnapshot {
  items: Playlist[];
  /** Epoch ms of last successful fetch, null if never fetched. */
  fetchedAt: number | null;
  loading: boolean;
  error: string | null;
}

export type SimpleCommandType =
  | "playPause"
  | "play"
  | "pause"
  | "next"
  | "previous"
  | "volumeUp"
  | "volumeDown"
  | "mute"
  | "unmute"
  | "shuffle"
  | "toggleLike"
  | "toggleDislike";

export type ClientCommand =
  | { type: SimpleCommandType }
  | { type: "setVolume"; value: number }
  | { type: "seekTo"; seconds: number }
  | { type: "repeatMode"; mode: 0 | 1 | 2 }
  | { type: "playQueueIndex"; index: number; videoId: string }
  | { type: "queueRemove"; index: number; videoId: string }
  | { type: "queueMove"; fromIndex: number; toIndex: number; videoId: string }
  | { type: "changeVideo"; videoId?: string; playlistId?: string }
  | { type: "queueAdd"; videoId?: string; playlistId?: string; position: "next" | "end" };

export interface CommandEnvelope {
  /** Random id; the bridge ignores repeated ids so a command is never executed twice. */
  id: string;
  command: ClientCommand;
}

export type CommandErrorCode =
  | "invalid"
  | "stale_queue"
  | "busy"
  | "superseded"
  | "rate_limited"
  | "unsupported"
  | "companion_offline"
  | "auth_required"
  | "companion_error"
  | "duplicate";

export type CommandResult = { ok: true } | { ok: false; error: CommandErrorCode; message: string };

export interface HistoryEntry {
  videoId: string;
  title: string;
  author: string;
  album: string | null;
  artwork: string | null;
  /** Epoch ms. */
  playedAt: number;
}

export type SearchItemType = "song" | "video" | "album" | "artist" | "playlist";

export interface SearchItem {
  type: SearchItemType;
  title: string;
  /** e.g. artist • album, or "Album • Artist • 2001" */
  subtitle: string;
  thumbnail: string | null;
  /** Playable track (songs, videos). */
  videoId?: string;
  /** Playable list (albums, playlists). */
  playlistId?: string;
  /** Public YouTube Music album page. */
  albumId?: string;
}

export interface SearchResponse {
  query: string;
  items: SearchItem[];
}

export interface AlbumTrack {
  title: string;
  subtitle: string;
  videoId: string | null;
  /** Per-track cover (playlists mix albums; album tracks share the album cover and omit it). */
  thumbnail?: string | null;
}

export interface AlbumDetails {
  tracks: AlbumTrack[];
  playlistId?: string;
  /** Header of a playlist page, when YouTube Music sends one. */
  title?: string;
  subtitle?: string;
  thumbnail?: string | null;
}

export type AlbumResult = { ok: true; data: AlbumDetails } | { ok: false; message: string };

export interface Features {
  /** Music search via YouTube Music's public web endpoint, enabled on the PC. */
  search: boolean;
}

export interface HelloPayload {
  status: BridgeStatus;
  history: HistoryEntry[];
  features: Features;
  state: PlayerSnapshot | null;
  playlists: PlaylistsSnapshot;
  serverTime: number;
  insecureTransport: boolean;
}

export interface ServerToClientEvents {
  hello: (payload: HelloPayload) => void;
  status: (status: BridgeStatus) => void;
  state: (state: PlayerSnapshot | null) => void;
  playlists: (playlists: PlaylistsSnapshot) => void;
  history: (history: HistoryEntry[]) => void;
  features: (features: Features) => void;
  revoked: () => void;
}

export interface ClientToServerEvents {
  command: (envelope: CommandEnvelope, ack: (result: CommandResult) => void) => void;
  resync: (ack: (payload: HelloPayload) => void) => void;
  refreshPlaylists: (ack: (result: CommandResult) => void) => void;
  search: (query: string, ack: (result: { ok: true; data: SearchResponse } | { ok: false; message: string }) => void) => void;
  browseAlbum: (albumId: string, ack: (result: AlbumResult) => void) => void;
  browsePlaylist: (playlistId: string, ack: (result: AlbumResult) => void) => void;
}

export const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
export const PLAYLIST_ID_RE = /^[A-Za-z0-9_-]{2,80}$/;
export const ALBUM_ID_RE = /^MPRE[A-Za-z0-9_-]{2,76}$/;

export type ParsedLink = { videoId?: string; playlistId?: string };

const YT_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtu.be",
]);

/**
 * Parse a YouTube / YouTube Music link into a videoId and/or playlistId.
 * Returns `{ error }` for anything that is not a recognisable track or playlist link.
 */
export function parseYouTubeLink(input: string): ParsedLink | { error: string } {
  const raw = input.trim();
  if (!raw) return { error: "Paste a YouTube or YouTube Music link" };
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return { error: "This is not a valid link" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return { error: "Unsupported link" };
  const host = url.hostname.toLowerCase();
  if (!YT_HOSTS.has(host)) return { error: "Only youtube.com, youtu.be and music.youtube.com links are supported" };

  let videoId: string | undefined;
  let playlistId: string | undefined;
  const parts = url.pathname.split("/").filter(Boolean);

  if (host.endsWith("youtu.be")) {
    videoId = parts[0];
  } else if (parts[0] === "watch") {
    videoId = url.searchParams.get("v") ?? undefined;
  } else if (parts[0] === "shorts" || parts[0] === "live" || parts[0] === "embed") {
    videoId = parts[1];
  } else if (parts[0] === "playlist") {
    // playlist id comes from the `list` parameter below
  } else if (parts[0] === "browse" || parts[0] === "channel") {
    return { error: "Album and artist pages are not supported — copy a track or playlist link instead" };
  } else {
    return { error: "Unsupported YouTube link" };
  }

  const list = url.searchParams.get("list");
  if (list) playlistId = list;

  if (videoId !== undefined && !VIDEO_ID_RE.test(videoId)) return { error: "The video id in this link looks invalid" };
  if (playlistId !== undefined && !PLAYLIST_ID_RE.test(playlistId)) return { error: "The playlist id in this link looks invalid" };
  if (!videoId && !playlistId) return { error: "The link does not contain a track or playlist" };

  const result: ParsedLink = {};
  if (videoId) result.videoId = videoId;
  if (playlistId) result.playlistId = playlistId;
  return result;
}

export function formatTime(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return "0:00";
  const s = Math.floor(totalSeconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const ss = sec.toString().padStart(2, "0");
  return h > 0 ? `${h}:${m.toString().padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
