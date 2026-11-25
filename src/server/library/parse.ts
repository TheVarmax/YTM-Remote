import { PLAYLIST_ID_RE, type Playlist } from "../../shared/protocol";

/*
 * Parsers for YouTube Music library responses (`youtubei/v1/browse`), fetched by the YouTube Music page
 * itself inside the YTM Remote app. The format is unofficial: parse defensively, never throw.
 */

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const runsText = (v: unknown): string =>
  arr(obj(v).runs).map(r => (typeof obj(r).text === "string" ? (obj(r).text as string) : "")).join("");

/** Every value stored under `key` anywhere in the tree (depth-first, document order). */
export function collect(root: unknown, key: string, limit = 5000): Json[] {
  const out: Json[] = [];
  const stack: unknown[] = [root];
  let seen = 0;
  while (stack.length > 0 && out.length < limit && seen < 500_000) {
    const node = stack.pop();
    seen++;
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) stack.push(node[i]);
    } else if (node && typeof node === "object") {
      const entries = Object.entries(node as Json);
      for (let i = entries.length - 1; i >= 0; i--) {
        const [k, v] = entries[i]!;
        if (k === key && v && typeof v === "object" && !Array.isArray(v)) out.push(v as Json);
        else stack.push(v);
      }
    }
  }
  return out;
}

/** Playlists from browse `FEmusic_liked_playlists` (the user's library, private playlists included). */
export function parseLibraryPlaylists(response: unknown): Playlist[] {
  const result: Playlist[] = [];
  const seen = new Set<string>();
  for (const item of collect(response, "musicTwoRowItemRenderer")) {
    const browseId = obj(obj(item.navigationEndpoint).browseEndpoint).browseId;
    if (typeof browseId !== "string" || !browseId.startsWith("VL")) continue;
    const id = browseId.slice(2);
    if (!PLAYLIST_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    result.push({ id, title: runsText(item.title).trim() || id });
  }
  return result;
}
