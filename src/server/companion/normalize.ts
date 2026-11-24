import { z } from "zod";
import type {
  LikeStatus,
  NowPlaying,
  Playlist,
  PlayerSnapshot,
  QueueEntry,
  QueueSnapshot,
  RepeatMode,
  TrackState,
} from "../../shared/protocol";
import { ALBUM_ID_RE } from "../../shared/protocol";

/*
 * Raw Companion API v1 shapes, verified against YTMDesktop 2.1.0
 * (src/main/integrations/companion-server/api/v1/index.ts → transformPlayerState and
 *  src/shared/playerstatestore/types.ts). Parsing is deliberately lenient: every field
 * may be missing or null, wrong types fall back to safe defaults instead of failing.
 */

const num = (fallback: number) => z.coerce.number().refine(Number.isFinite).catch(fallback);
const str = z.string().catch("");
const nullableStr = z.string().nullable().catch(null);

const Thumbnail = z.object({ url: z.string(), width: num(0), height: num(0) });
const Thumbnails = z.array(Thumbnail.nullable().catch(null)).catch([]);

const QueueItem = z
  .object({
    thumbnails: Thumbnails.optional(),
    title: str.optional(),
    author: str.optional(),
    duration: str.optional(),
    selected: z.boolean().catch(false).optional(),
    videoId: z.string(),
  })
  .nullable()
  .catch(null);

const RawQueue = z
  .object({
    autoplay: z.boolean().catch(false).optional(),
    items: z.array(QueueItem).catch([]).optional(),
    automixItems: z.array(QueueItem).catch([]).optional(),
    isGenerating: z.boolean().catch(false).optional(),
    isInfinite: z.boolean().catch(false).optional(),
    repeatMode: num(-1).optional(),
    selectedItemIndex: num(-1).optional(),
    shuffleEnabled: z.boolean().nullable().catch(null).optional(),
  })
  .nullable()
  .catch(null);

const RawVideo = z
  .object({
    author: str.optional(),
    title: str.optional(),
    album: nullableStr.optional(),
    albumId: nullableStr.optional(),
    likeStatus: num(-1).optional(),
    thumbnails: Thumbnails.optional(),
    durationSeconds: num(0).optional(),
    id: z.string(),
    isLive: z.boolean().catch(false).optional(),
    metadataFilled: z.boolean().catch(true).optional(),
  })
  .nullable()
  .catch(null);

export const RawState = z.object({
  player: z
    .object({
      trackState: num(-1).optional(),
      videoProgress: num(0).optional(),
      volume: num(0).optional(),
      muted: z.boolean().catch(false).optional(),
      adPlaying: z.boolean().catch(false).optional(),
      queue: RawQueue.optional(),
    })
    .catch({}),
  video: RawVideo.optional(),
  playlistId: nullableStr.optional(),
});
export type RawStateType = z.infer<typeof RawState>;

export const RawPlaylists = z.array(z.object({ id: z.string(), title: z.string().catch("") }).nullable().catch(null)).catch([]);

const TRACK_STATES: Record<number, TrackState> = { [-1]: "unknown", 0: "paused", 1: "playing", 2: "buffering" };
const REPEAT_MODES: Record<number, RepeatMode> = { [-1]: "unknown", 0: "none", 1: "all", 2: "one" };
const LIKE: Record<number, LikeStatus> = { [-1]: "unknown", 0: "dislike", 1: "indifferent", 2: "like" };

type Thumb = { url: string; width: number; height: number };

/** Pick a thumbnail URL. For Google image CDN URLs, request a square image of the desired size. */
export function pickThumbnail(thumbs: (Thumb | null)[] | undefined, size: number): string | null {
  const list = (thumbs ?? []).filter((t): t is Thumb => !!t && /^https:\/\//.test(t.url));
  if (list.length === 0) return null;
  const sorted = [...list].sort((a, b) => a.width - b.width);
  const best = sorted.find(t => t.width >= size) ?? sorted[sorted.length - 1]!;
  const sizedCdn = /^(https:\/\/(?:lh\d|yt\d)\.(?:googleusercontent|ggpht)\.com\/[^=]+)=w\d+-h\d+(.*)$/.exec(best.url);
  if (sizedCdn && best.width < size) return `${sizedCdn[1]}=w${size}-h${size}${sizedCdn[2]}`;
  return best.url;
}

function fnv1a(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function normalizeQueue(raw: z.infer<typeof RawQueue> | undefined): QueueSnapshot | null {
  if (!raw) return null;
  const items = raw.items ?? [];
  const automix = raw.automixItems ?? [];
  const entries: QueueEntry[] = [];
  const pushAll = (list: typeof items, source: QueueEntry["source"], offset: number) => {
    list.forEach((item, i) => {
      // Null slots are skipped but still occupy an index in the original queue.
      if (!item) return;
      entries.push({
        index: offset + i,
        source,
        sourceIndex: i,
        videoId: item.videoId,
        title: item.title || "Unknown title",
        author: item.author ?? "",
        duration: item.duration ?? "",
        thumbnail: pickThumbnail(item.thumbnails, 120),
        selected: item.selected === true,
      });
    });
  };
  pushAll(items, "items", 0);
  pushAll(automix, "automix", items.length);
  if (!entries.some(e => e.selected) && raw.selectedItemIndex !== undefined && raw.selectedItemIndex >= 0) {
    const sel = entries.find(e => e.source === "items" && e.sourceIndex === raw.selectedItemIndex);
    if (sel) sel.selected = true;
  }
  const revision = fnv1a(`${items.length}|${automix.length}|` + entries.map(e => `${e.index}:${e.videoId}`).join(","));
  return {
    entries,
    itemsLength: items.length,
    isGenerating: raw.isGenerating ?? false,
    autoplay: raw.autoplay ?? false,
    revision,
  };
}

function normalizeVideo(raw: z.infer<typeof RawVideo> | undefined): NowPlaying | null {
  if (!raw || !raw.id) return null;
  return {
    videoId: raw.id,
    title: raw.title || "",
    author: raw.author || "",
    album: raw.album || null,
    albumId: raw.albumId && ALBUM_ID_RE.test(raw.albumId) ? raw.albumId : null,
    durationSeconds: Math.max(0, raw.durationSeconds ?? 0),
    artwork: pickThumbnail(raw.thumbnails, 720),
    likeStatus: LIKE[raw.likeStatus ?? -1] ?? "unknown",
    isLive: raw.isLive ?? false,
    metadataFilled: raw.metadataFilled ?? true,
  };
}

/** Convert a raw `GET /state` / `state-update` payload into the mobile protocol snapshot. */
export function normalizeState(input: unknown, receivedAt = Date.now()): PlayerSnapshot | null {
  const parsed = RawState.safeParse(input);
  if (!parsed.success) return null;
  const { player, video, playlistId } = parsed.data;
  const queue = player.queue ?? null;
  return {
    trackState: TRACK_STATES[player.trackState ?? -1] ?? "unknown",
    progress: Math.max(0, player.videoProgress ?? 0),
    volume: Math.min(100, Math.max(0, Math.round(player.volume ?? 0))),
    muted: player.muted ?? false,
    adPlaying: player.adPlaying ?? false,
    repeatMode: REPEAT_MODES[queue?.repeatMode ?? -1] ?? "unknown",
    shuffleEnabled: queue?.shuffleEnabled ?? null,
    video: normalizeVideo(video),
    playlistId: playlistId ?? null,
    queue: normalizeQueue(queue),
    receivedAt,
  };
}

export function normalizePlaylists(input: unknown): Playlist[] {
  return RawPlaylists.parse(input).filter((p): p is Playlist => !!p && !!p.id);
}
