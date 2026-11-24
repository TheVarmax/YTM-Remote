import { EventEmitter } from "node:events";
import path from "node:path";
import { z } from "zod";
import type { HistoryEntry, PlayerSnapshot } from "../shared/protocol";
import { readJsonFile, writeJsonFile } from "./util/jsonFile";

const EntrySchema = z.object({
  videoId: z.string(),
  title: z.string(),
  author: z.string(),
  album: z.string().nullable(),
  artwork: z.string().nullable(),
  playedAt: z.number(),
});
const FileSchema = z.object({ version: z.literal(1), entries: z.array(EntrySchema) });

export const HISTORY_LIMIT = 100;
/** A track counts as "played" after this many seconds, so skipped tracks do not flood the history. */
export const MIN_PLAY_SECONDS = 15;

/**
 * Local play history (YTMDesktop's Companion API has none). Built only from real state updates,
 * stored next to the config, newest first, one entry per track (replaying moves it to the top).
 */
export class HistoryStore extends EventEmitter<{ change: [HistoryEntry[]] }> {
  private entries: HistoryEntry[] = [];
  private readonly file: string;
  private saveTimer: NodeJS.Timeout | null = null;
  private recordedFor: string | null = null;

  constructor(dir: string | null) {
    super();
    this.file = dir ? path.join(dir, "history.json") : "";
    if (this.file) {
      const parsed = FileSchema.safeParse(readJsonFile(this.file));
      if (parsed.success) this.entries = parsed.data.entries.slice(0, HISTORY_LIMIT);
    }
  }

  list(): HistoryEntry[] {
    return this.entries;
  }

  observe(state: PlayerSnapshot | null): void {
    const v = state?.video;
    if (!state || !v || state.adPlaying || !v.metadataFilled || !v.title) return;
    if (this.recordedFor === v.videoId) return;
    if (state.progress < MIN_PLAY_SECONDS && !(v.durationSeconds > 0 && v.durationSeconds < MIN_PLAY_SECONDS * 2)) return;
    this.recordedFor = v.videoId;
    const entry: HistoryEntry = {
      videoId: v.videoId,
      title: v.title,
      author: v.author,
      album: v.album,
      artwork: v.artwork,
      playedAt: Date.now(),
    };
    this.entries = [entry, ...this.entries.filter(e => e.videoId !== v.videoId)].slice(0, HISTORY_LIMIT);
    this.emit("change", this.entries);
    this.scheduleSave();
  }

  clear(): void {
    this.entries = [];
    this.recordedFor = null;
    this.emit("change", this.entries);
    this.flush();
  }

  private scheduleSave(): void {
    if (!this.file || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, 5000);
    this.saveTimer.unref();
  }

  flush(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (this.file) writeJsonFile(this.file, { version: 1, entries: this.entries });
  }
}
