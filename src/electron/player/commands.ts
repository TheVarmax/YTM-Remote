import { z } from "zod";
import { PLAYLIST_ID_RE, VIDEO_ID_RE, type CommandResult, type PlayerSnapshot } from "../../shared/protocol";
type CommandBody = { command: string; data?: unknown };

/**
 * Allow-list of commands accepted from mobile clients. Anything else is rejected —
 * the bridge only sends known commands to the embedded player.
 */
const index = z.number().int().min(0).max(10000);
const videoId = z.string().regex(VIDEO_ID_RE);
const playlistId = z.string().regex(PLAYLIST_ID_RE);

export const ClientCommandSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.enum([
      "playPause",
      "play",
      "pause",
      "next",
      "previous",
      "volumeUp",
      "volumeDown",
      "mute",
      "unmute",
      "shuffle",
      "toggleLike",
      "toggleDislike",
    ]),
  }),
  z.object({ type: z.literal("setVolume"), value: z.number().min(0).max(100) }),
  z.object({ type: z.literal("seekTo"), seconds: z.number().min(0).max(24 * 3600) }),
  z.object({ type: z.literal("repeatMode"), mode: z.union([z.literal(0), z.literal(1), z.literal(2)]) }),
  z.object({ type: z.literal("playQueueIndex"), index, videoId }),
  z.object({ type: z.literal("queueRemove"), index, videoId }),
  z.object({ type: z.literal("queueMove"), fromIndex: index, toIndex: index, videoId }),
  z.object({ type: z.literal("changeVideo"), videoId: videoId.optional(), playlistId: playlistId.optional() }),
  z.object({
    type: z.literal("queueAdd"),
    videoId: videoId.optional(),
    playlistId: playlistId.optional(),
    position: z.enum(["next", "end"]),
  }),
]);

export const CommandEnvelopeSchema = z.object({
  id: z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/),
  command: ClientCommandSchema,
});

type ValidCommand = z.infer<typeof ClientCommandSchema>;

export type Translation =
  | { ok: true; body: CommandBody }
  | { ok: false; result: Extract<CommandResult, { ok: false }> };

const stale = (): Translation => ({
  ok: false,
  result: { ok: false, error: "stale_queue", message: "The queue changed, refresh and try again" },
});
const invalid = (message: string): Translation => ({ ok: false, result: { ok: false, error: "invalid", message } });

/**
 * Turn a validated client command into a page adapter command,
 * checking queue indices against the *current* state so stale indices are never sent.
 */
export function translateCommand(cmd: ValidCommand, state: PlayerSnapshot | null): Translation {
  switch (cmd.type) {
    case "setVolume":
      return { ok: true, body: { command: "setVolume", data: Math.round(cmd.value) } };
    case "seekTo": {
      const duration = state?.video?.durationSeconds ?? 0;
      if (state?.video?.isLive) return invalid("Cannot seek in a live stream");
      if (state?.adPlaying) return invalid("Cannot seek during an ad");
      const seconds = duration > 0 ? Math.min(cmd.seconds, duration) : cmd.seconds;
      return { ok: true, body: { command: "seekTo", data: Math.round(seconds * 10) / 10 } };
    }
    case "repeatMode":
      return { ok: true, body: { command: "repeatMode", data: cmd.mode } };
    case "playQueueIndex": {
      const entry = state?.queue?.entries.find(e => e.index === cmd.index);
      if (!entry || entry.videoId !== cmd.videoId) return stale();
      return { ok: true, body: { command: "playQueueIndex", data: { index: cmd.index, videoId: cmd.videoId } } };
    }
    case "queueRemove": {
      const entry = state?.queue?.entries.find(e => e.source === "items" && e.sourceIndex === cmd.index);
      if (!entry || entry.videoId !== cmd.videoId) return stale();
      return { ok: true, body: { command: "queueRemove", data: { index: cmd.index, videoId: cmd.videoId } } };
    }
    case "queueMove": {
      const q = state?.queue;
      const entry = q?.entries.find(e => e.source === "items" && e.sourceIndex === cmd.fromIndex);
      if (!q || !entry || entry.videoId !== cmd.videoId || cmd.toIndex >= q.itemsLength) return stale();
      if (cmd.fromIndex === cmd.toIndex) return invalid("Nothing to move");
      return { ok: true, body: { command: "queueMove", data: { fromIndex: cmd.fromIndex, toIndex: cmd.toIndex, videoId: cmd.videoId } } };
    }
    case "changeVideo": {
      if (!cmd.videoId && !cmd.playlistId) return invalid("videoId or playlistId is required");
      const data: Record<string, string> = {};
      if (cmd.videoId) data.videoId = cmd.videoId;
      if (cmd.playlistId) data.playlistId = cmd.playlistId;
      return { ok: true, body: { command: "changeVideo", data } };
    }
    case "queueAdd": {
      // queueAdd accepts one target.
      if (!!cmd.videoId === !!cmd.playlistId) return invalid("Provide either a track or a playlist");
      const q = state?.queue;
      if (!q) return invalid("There is no active queue to add to");
      const selected = q.entries.find(e => e.selected && e.source === "items");
      const at = cmd.position === "next" && selected ? selected.sourceIndex + 1 : q.itemsLength;
      const data: Record<string, unknown> = { index: Math.min(at, q.itemsLength) };
      if (cmd.videoId) data.videoId = cmd.videoId;
      else data.playlistId = cmd.playlistId;
      return { ok: true, body: { command: "queueAdd", data } };
    }
    default:
      return { ok: true, body: { command: cmd.type } };
  }
}
