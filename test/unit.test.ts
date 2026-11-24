import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatTime, parseYouTubeLink } from "../src/shared/protocol";
import { normalizeState, pickThumbnail } from "../src/server/companion/normalize";
import { ClientCommandSchema, translateCommand } from "../src/server/companion/commands";
import { CommandScheduler, SchedulerError } from "../src/server/companion/commandScheduler";
import { CompanionHttpError } from "../src/server/companion/rest";
import { deviceKind, PairingManager } from "../src/server/devices/pairing";
import { HistoryStore } from "../src/server/history";
import { isAllowedArtUrl } from "../src/server/http/artProxy";
import { parseAlbumResponse, parsePlaylistResponse, parseSearchResponse } from "../src/server/search/ytmSearch";
import type { PlayerSnapshot } from "../src/shared/protocol";
import { DeviceStore } from "../src/server/devices/deviceStore";
import { isAllowedHost, originMatchesHost, parseCookies, parseHostHeader } from "../src/server/http/security";
import { redact } from "../src/server/util/logger";
import { applyEnvOverrides, ConfigSchema } from "../src/server/config";
import { sampleState } from "./mockCompanion";

describe("parseYouTubeLink", () => {
  it.each([
    ["https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RDAMVM", { videoId: "dQw4w9WgXcQ", playlistId: "RDAMVM" }],
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", { videoId: "dQw4w9WgXcQ" }],
    ["youtu.be/dQw4w9WgXcQ?si=abc", { videoId: "dQw4w9WgXcQ" }],
    ["https://music.youtube.com/playlist?list=PLabc_DEF-123", { playlistId: "PLabc_DEF-123" }],
    ["https://m.youtube.com/shorts/dQw4w9WgXcQ", { videoId: "dQw4w9WgXcQ" }],
  ])("parses %s", (input, expected) => {
    expect(parseYouTubeLink(input)).toEqual(expected);
  });

  it.each(["", "hello", "https://evil.com/watch?v=dQw4w9WgXcQ", "https://youtube.com/watch?v=short", "https://music.youtube.com/browse/MPREb_x", "javascript:alert(1)"])(
    "rejects %s",
    input => expect(parseYouTubeLink(input)).toHaveProperty("error"),
  );
});

describe("formatTime", () => {
  it("formats", () => {
    expect(formatTime(0)).toBe("0:00");
    expect(formatTime(65.9)).toBe("1:05");
    expect(formatTime(3725)).toBe("1:02:05");
    expect(formatTime(NaN)).toBe("0:00");
  });
});

describe("normalizeState", () => {
  it("maps a full payload", () => {
    const s = normalizeState(sampleState(), 1000)!;
    expect(s.trackState).toBe("playing");
    expect(s.volume).toBe(55);
    expect(s.video?.title).toBe("Second");
    expect(s.video?.likeStatus).toBe("indifferent");
    expect(s.repeatMode).toBe("none");
    expect(s.receivedAt).toBe(1000);
  });

  it("keeps original queue indices across null slots and automix", () => {
    const q = normalizeState(sampleState())!.queue!;
    expect(q.itemsLength).toBe(4);
    expect(q.entries.map(e => [e.index, e.source, e.sourceIndex, e.videoId])).toEqual([
      [0, "items", 0, "aaaaaaaaaaa"],
      [1, "items", 1, "bbbbbbbbbbb"],
      [3, "items", 3, "ddddddddddd"],
      [4, "automix", 0, "mmmmmmmmmmm"],
    ]);
    expect(q.entries.find(e => e.selected)?.videoId).toBe("bbbbbbbbbbb");
  });

  it("tolerates missing video, queue and odd types", () => {
    const s = normalizeState({ player: { trackState: 2, volume: "30", queue: null }, video: null, playlistId: null })!;
    expect(s.trackState).toBe("buffering");
    expect(s.volume).toBe(30);
    expect(s.video).toBeNull();
    expect(s.queue).toBeNull();
    expect(normalizeState({ player: {} })!.trackState).toBe("unknown");
  });

  it("passes through a valid album id and drops anything else", () => {
    expect(normalizeState(sampleState())!.video?.albumId).toBe("MPREb_mockalbum01");
    const raw = sampleState() as Record<string, any>;
    raw.video.albumId = "../../etc";
    expect(normalizeState(raw)!.video?.albumId).toBeNull();
    delete raw.video.albumId;
    expect(normalizeState(raw)!.video?.albumId).toBeNull();
  });

  it("handles partial metadata and live streams", () => {
    const raw = sampleState() as Record<string, any>;
    raw.video = { id: "bbbbbbbbbbb", title: "", author: "", metadataFilled: false, isLive: true, thumbnails: [] };
    const s = normalizeState(raw)!;
    expect(s.video?.metadataFilled).toBe(false);
    expect(s.video?.isLive).toBe(true);
    expect(s.video?.artwork).toBeNull();
    expect(s.video?.album).toBeNull();
  });

  it("revision changes when the queue changes", () => {
    const a = normalizeState(sampleState())!.queue!.revision;
    const raw = sampleState();
    raw.player.queue.items.reverse();
    expect(normalizeState(raw)!.queue!.revision).not.toBe(a);
  });

  it("upsizes Google CDN thumbnails", () => {
    expect(pickThumbnail([{ url: "https://lh3.googleusercontent.com/abc=w60-h60-l90-rj", width: 60, height: 60 }], 720)).toBe(
      "https://lh3.googleusercontent.com/abc=w720-h720-l90-rj",
    );
    expect(pickThumbnail([{ url: "http://insecure/x.jpg", width: 60, height: 60 }], 100)).toBeNull();
  });
});

describe("translateCommand", () => {
  const state = normalizeState(sampleState())!;
  const parse = (c: unknown) => ClientCommandSchema.parse(c);

  it("rejects commands not on the allow-list", () => {
    expect(ClientCommandSchema.safeParse({ type: "deleteEverything" }).success).toBe(false);
    expect(ClientCommandSchema.safeParse({ type: "setVolume", value: 101 }).success).toBe(false);
    expect(ClientCommandSchema.safeParse({ type: "changeVideo", videoId: "../../x" }).success).toBe(false);
  });

  it("maps playQueueIndex using the combined index and checks the videoId", () => {
    const ok = translateCommand(parse({ type: "playQueueIndex", index: 4, videoId: "mmmmmmmmmmm" }), state);
    expect(ok).toMatchObject({ ok: true, body: { command: "playQueueIndex", data: 4 } });
    const stale = translateCommand(parse({ type: "playQueueIndex", index: 3, videoId: "mmmmmmmmmmm" }), state);
    expect(stale).toMatchObject({ ok: false, result: { error: "stale_queue" } });
  });

  it("protects queueRemove / queueMove against stale indices", () => {
    expect(translateCommand(parse({ type: "queueRemove", index: 3, videoId: "ddddddddddd" }), state)).toMatchObject({ ok: true });
    expect(translateCommand(parse({ type: "queueRemove", index: 2, videoId: "ddddddddddd" }), state)).toMatchObject({ ok: false });
    expect(translateCommand(parse({ type: "queueMove", fromIndex: 0, toIndex: 9, videoId: "aaaaaaaaaaa" }), state)).toMatchObject({ ok: false });
    expect(translateCommand(parse({ type: "queueMove", fromIndex: 0, toIndex: 1, videoId: "aaaaaaaaaaa" }), state)).toMatchObject({
      ok: true,
      body: { command: "queueMove", data: { fromIndex: 0, toIndex: 1 } },
    });
  });

  it("computes queueAdd index for next/end and requires exactly one id", () => {
    expect(translateCommand(parse({ type: "queueAdd", videoId: "zzzzzzzzzzz", position: "next" }), state)).toMatchObject({
      body: { data: { index: 2, videoId: "zzzzzzzzzzz" } },
    });
    expect(translateCommand(parse({ type: "queueAdd", playlistId: "PL1", position: "end" }), state)).toMatchObject({
      body: { data: { index: 4, playlistId: "PL1" } },
    });
    expect(translateCommand(parse({ type: "queueAdd", videoId: "zzzzzzzzzzz", playlistId: "PL1", position: "end" }), state)).toMatchObject({
      ok: false,
    });
  });

  it("refuses seeking during ads and live streams, clamps to duration", () => {
    expect(translateCommand(parse({ type: "seekTo", seconds: 9999 }), state)).toMatchObject({ body: { data: 240 } });
    expect(translateCommand(parse({ type: "seekTo", seconds: 1 }), { ...state, adPlaying: true })).toMatchObject({ ok: false });
  });
});

describe("CommandScheduler", () => {
  afterEach(() => vi.useRealTimers());

  it("paces commands to the rate limit and keeps order", async () => {
    vi.useFakeTimers();
    const s = new CommandScheduler({ maxPerWindow: 2, windowMs: 1000 });
    const times: number[] = [];
    const start = Date.now();
    const ps = [1, 2, 3, 4].map(i => s.enqueue(async () => void times.push(Date.now() - start + i * 0)));
    await vi.advanceTimersByTimeAsync(2500);
    await Promise.all(ps);
    expect(times.length).toBe(4);
    expect(times[2]! - times[0]!).toBeGreaterThanOrEqual(1000);
  });

  it("coalesces setVolume so only the latest value is sent", async () => {
    vi.useFakeTimers();
    const s = new CommandScheduler({ maxPerWindow: 1, windowMs: 1000 });
    const sent: number[] = [];
    const first = s.enqueue(async () => void sent.push(0), "setVolume");
    const a = s.enqueue(async () => void sent.push(1), "setVolume");
    const b = s.enqueue(async () => void sent.push(2), "setVolume");
    await expect(a).rejects.toBeInstanceOf(SchedulerError);
    await vi.advanceTimersByTimeAsync(1200);
    await first;
    await b;
    expect(sent).toEqual([0, 2]);
  });

  it("retries once after 429 (not executed) but never after other errors", async () => {
    vi.useFakeTimers();
    const s = new CommandScheduler({ maxPerWindow: 5, windowMs: 1000 });
    let calls = 0;
    const p = s.enqueue(async () => {
      calls++;
      if (calls === 1) throw new CompanionHttpError(429, "FST_ERR_RATE_LIMIT", "", 500);
    });
    await vi.advanceTimersByTimeAsync(600);
    await p;
    expect(calls).toBe(2);

    let otherCalls = 0;
    const q = s.enqueue(async () => {
      otherCalls++;
      throw new Error("network");
    });
    await expect(q).rejects.toThrow("network");
    expect(otherCalls).toBe(1);
  });

  it("rejects when the backlog is full", async () => {
    const s = new CommandScheduler({ maxPerWindow: 1, windowMs: 100000, maxQueue: 1 });
    void s.enqueue(async () => undefined);
    const waiting = s.enqueue(async () => undefined);
    await expect(s.enqueue(async () => undefined)).rejects.toMatchObject({ code: "busy" });
    s.dispose();
    await expect(waiting).rejects.toBeTruthy();
  });
});

describe("PairingManager (approval on the PC)", () => {
  const UA_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)";

  it("hands out the credential exactly once after approval", () => {
    const p = new PairingManager();
    const r = p.request("My iPhone", UA_IPHONE, "10.0.0.2");
    if (!r.ok) throw new Error("request failed");
    expect(r.shortCode).toMatch(/^[A-Z2-9]{4}$/);
    expect(p.poll(r.id).result).toMatchObject({ state: "pending", shortCode: r.shortCode });
    expect(p.pending()).toMatchObject([{ name: "My iPhone", kind: "iPhone" }]);
    expect(p.decide(r.id, true)).toBeTruthy();
    const first = p.poll(r.id);
    expect(first.result).toEqual({ state: "approved", name: "My iPhone" });
    expect(first.consume?.userAgent).toBe(UA_IPHONE);
    expect(p.poll(r.id)).toEqual({ result: { state: "expired" } });
  });

  it("reports denial and never approves twice", () => {
    const p = new PairingManager();
    const r = p.request("x", "", "1.1.1.1");
    if (!r.ok) throw new Error("request failed");
    p.decide(r.id, false);
    expect(p.poll(r.id).result).toEqual({ state: "denied" });
    expect(p.decide(r.id, true)).toBeNull();
    expect(p.pending()).toEqual([]);
  });

  it("expires pending requests", () => {
    let now = 0;
    const p = new PairingManager(() => now);
    const r = p.request("x", "", "1.1.1.1");
    if (!r.ok) throw new Error("request failed");
    now = 3 * 60 * 1000 + 1;
    expect(p.poll(r.id).result).toEqual({ state: "expired" });
    expect(p.decide(r.id, true)).toBeNull();
  });

  it("limits requests per IP and pending requests overall", () => {
    const p = new PairingManager();
    for (let i = 0; i < 10; i++) p.request("x", "", "9.9.9.9");
    expect(p.request("x", "", "9.9.9.9")).toEqual({ ok: false, reason: "rate_limited" });
    expect(p.request("x", "", "8.8.8.8")).toEqual({ ok: false, reason: "busy" });
  });

  it("detects common device kinds", () => {
    expect(deviceKind(UA_IPHONE)).toBe("iPhone");
    expect(deviceKind("Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile Safari")).toBe("Android phone");
    expect(deviceKind("curl/8")).toBe("Unknown device");
  });
});

describe("HistoryStore", () => {
  const snap = (videoId: string, progress: number, extra: Record<string, unknown> = {}) =>
    ({ ...normalizeState(sampleState())!, progress, video: { ...normalizeState(sampleState())!.video!, videoId, ...extra } }) as PlayerSnapshot;

  it("records a track once it has played a while, newest first, without duplicates", () => {
    const h = new HistoryStore(null);
    h.observe(snap("aaaaaaaaaaa", 3));
    expect(h.list()).toEqual([]);
    h.observe(snap("aaaaaaaaaaa", 20));
    h.observe(snap("aaaaaaaaaaa", 40));
    h.observe(snap("bbbbbbbbbbb", 30));
    h.observe(snap("aaaaaaaaaaa", 30));
    expect(h.list().map(e => e.videoId)).toEqual(["aaaaaaaaaaa", "bbbbbbbbbbb"]);
  });

  it("ignores ads and tracks without metadata", () => {
    const h = new HistoryStore(null);
    h.observe({ ...snap("aaaaaaaaaaa", 30), adPlaying: true });
    h.observe(snap("ccccccccccc", 30, { metadataFilled: false }));
    expect(h.list()).toEqual([]);
  });
});

describe("artwork proxy allow-list", () => {
  it("accepts only https Google image CDN URLs", () => {
    expect(isAllowedArtUrl("https://lh3.googleusercontent.com/abc=w60-h60")).toBeTruthy();
    expect(isAllowedArtUrl("https://i.ytimg.com/vi/x/hqdefault.jpg")).toBeTruthy();
    expect(isAllowedArtUrl("https://yt3.googleusercontent.com/x")).toBeTruthy();
    expect(isAllowedArtUrl("http://lh3.googleusercontent.com/abc")).toBeNull();
    expect(isAllowedArtUrl("https://evil.com/x.jpg")).toBeNull();
    expect(isAllowedArtUrl("https://lh3.googleusercontent.com.evil.com/x")).toBeNull();
    expect(isAllowedArtUrl("https://127.0.0.1/x")).toBeNull();
    expect(isAllowedArtUrl("https://user@lh3.googleusercontent.com/x")).toBeNull();
  });
});

describe("YouTube Music search parsing", () => {
  const item = (cols: string[], extra: Record<string, unknown> = {}) => ({
    musicResponsiveListItemRenderer: {
      flexColumns: cols.map(t => ({ musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: t }] } } })),
      thumbnail: { musicThumbnailRenderer: { thumbnail: { thumbnails: [{ url: "https://lh3.googleusercontent.com/x=w60-h60" }] } } },
      ...extra,
    },
  });
  const response = {
    contents: {
      tabbedSearchResultsRenderer: {
        tabs: [
          {
            tabRenderer: {
              content: {
                sectionListRenderer: {
                  contents: [
                    { itemSectionRenderer: { contents: [item(["The Middle", "Song • Jimmy Eat World • 3:00"], { playlistItemData: { videoId: "rubpIfLPzvU" } })] } },
                    { itemSectionRenderer: { contents: [item(["The Middle", "Song • Jimmy Eat World"], { playlistItemData: { videoId: "rubpIfLPzvU" } })] } },
                    {
                      itemSectionRenderer: {
                        contents: [
                          item(["Bleed American", "Album • Jimmy Eat World • 2001"], {
                            overlay: { musicItemThumbnailOverlayRenderer: { content: { musicPlayButtonRenderer: { playNavigationEndpoint: { watchPlaylistEndpoint: { playlistId: "OLAK5uy_n2e7KTnklwSG" } } } } } },
                          }),
                        ],
                      },
                    },
                    { itemSectionRenderer: { contents: [item(["Some list", "Playlist • Someone • 20 songs"], { navigationEndpoint: { browseEndpoint: { browseId: "VLPL0123456789" } } })] } },
                    { itemSectionRenderer: { contents: [item(["Jimmy Eat World", "Artist • 4M monthly audience"])] } },
                    { itemSectionRenderer: { contents: [item(["Episode 42", "Episode • Mar 14, 2021"], { playlistItemData: { videoId: "gb_OodiTB64" } })] } },
                    { itemSectionRenderer: { contents: [item(["Broken", "Song • X"], { playlistItemData: { videoId: "bad id" } })] } },
                  ],
                },
              },
            },
          },
        ],
      },
    },
  };

  it("extracts playable songs, albums and playlists, skips podcasts and invalid ids, de-duplicates", () => {
    const items = parseSearchResponse(response);
    expect(items.map(i => [i.type, i.title, i.videoId ?? i.playlistId ?? null])).toEqual([
      ["song", "The Middle", "rubpIfLPzvU"],
      ["album", "Bleed American", "OLAK5uy_n2e7KTnklwSG"],
      ["playlist", "Some list", "PL0123456789"],
      ["artist", "Jimmy Eat World", null],
    ]);
    expect(items[0]!.subtitle).toBe("Jimmy Eat World • 3:00");
    expect(items[0]!.thumbnail).toBe("https://lh3.googleusercontent.com/x=w226-h226");
  });

  it("puts the top result card first, with its album page and play list", () => {
    const card = {
      title: { runs: [{ text: "Discovery", navigationEndpoint: { browseEndpoint: { browseId: "MPREb_7ltM34kr0mH" } } }] },
      subtitle: { runs: [{ text: "Album" }, { text: " • " }, { text: "Daft Punk" }, { text: " • " }, { text: "2001" }] },
      buttons: [{ buttonRenderer: { command: { watchPlaylistEndpoint: { playlistId: "OLAK5uy_mz6eafmqdRHSaR4" } } } }],
      contents: [{ musicResponsiveListItemRenderer: { flexColumns: [
        { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: "One More Time" }] } } },
        { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: "Song • Daft Punk" }] } } },
      ], playlistItemData: { videoId: "FGBhQbmPwH8" } } }],
    };
    expect(parseSearchResponse({ contents: [{ musicCardShelfRenderer: card }] })).toEqual([
      { type: "album", title: "Discovery", subtitle: "Daft Punk • 2001", thumbnail: null, albumId: "MPREb_7ltM34kr0mH", playlistId: "OLAK5uy_mz6eafmqdRHSaR4" },
      { type: "song", title: "One More Time", subtitle: "Daft Punk", thumbnail: null, videoId: "FGBhQbmPwH8" },
    ]);
  });

  it("survives unexpected shapes", () => {
    expect(parseSearchResponse(null)).toEqual([]);
    expect(parseSearchResponse({ contents: { foo: [1, "x", { bar: null }] } })).toEqual([]);
  });
});

describe("album browsing", () => {
  const column = (label: string) => ({
    musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: label }] } },
  });

  it("retains albums that have a browse ID but no play shortcut", () => {
    const album = {
      flexColumns: [column("Public album"), column("Album • Artist")],
      navigationEndpoint: { browseEndpoint: { browseId: "MPREb_test" } },
    };
    expect(parseSearchResponse({ contents: [{ musicResponsiveListItemRenderer: album }] })).toEqual([
      { type: "album", title: "Public album", subtitle: "Artist", thumbnail: null, albumId: "MPREb_test" },
    ]);
  });

  it("preserves track order and availability without mixing in other releases", () => {
    const track = (title: string, unavailable = false) => ({
      musicResponsiveListItemRenderer: {
        flexColumns: [column(title)],
        playlistItemData: { videoId: "aaaaaaaaaaa" },
        musicItemRendererDisplayPolicy: unavailable ? "MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT" : undefined,
      },
    });
    const sections = [
      { musicShelfRenderer: { contents: [track("First"), track("Second", true)] } },
      { musicCarouselShelfRenderer: { contents: [track("Another release")] } },
    ];
    expect(parseAlbumResponse({ contents: { twoColumnBrowseResultsRenderer: { secondaryContents: {
      sectionListRenderer: { contents: sections },
    } } } }).tracks).toEqual([
      { title: "First", subtitle: "", videoId: "aaaaaaaaaaa" },
      { title: "Second", subtitle: "", videoId: null },
    ]);
  });

  it("reads a playlist page with its header and per-track covers", () => {
    const thumb = (url: string) => ({ musicThumbnailRenderer: { thumbnail: { thumbnails: [{ url }] } } });
    const page = {
      contents: {
        twoColumnBrowseResultsRenderer: {
          tabs: [{ tabRenderer: { content: { sectionListRenderer: { contents: [{ musicResponsiveHeaderRenderer: {
            title: { runs: [{ text: "Road trip" }] },
            subtitle: { runs: [{ text: "Playlist" }, { text: " • " }, { text: "2026" }] },
            thumbnail: thumb("https://yt3.googleusercontent.com/cover=s192"),
          } }] } } } }],
          secondaryContents: { sectionListRenderer: { contents: [{ musicPlaylistShelfRenderer: { contents: [
            { musicResponsiveListItemRenderer: { flexColumns: [column("Song A"), column("Artist A")], playlistItemData: { videoId: "aaaaaaaaaaa" }, thumbnail: thumb("https://lh3.googleusercontent.com/a=w60-h60") } },
          ] } }] } },
        },
      },
    };
    expect(parsePlaylistResponse(page, "PL0123456789")).toEqual({
      playlistId: "PL0123456789",
      title: "Road trip",
      subtitle: "Playlist • 2026",
      thumbnail: "https://yt3.googleusercontent.com/cover=s192",
      tracks: [{ title: "Song A", subtitle: "Artist A", videoId: "aaaaaaaaaaa", thumbnail: "https://lh3.googleusercontent.com/a=w226-h226" }],
    });
    expect(() => parsePlaylistResponse({ contents: {} }, "LM")).toThrow("playlist track list");
  });

  it("surfaces incompatible responses for retry", () => {
    expect(() => parseAlbumResponse({ contents: {} })).toThrow("album track list");
  });
});

describe("DeviceStore", () => {
  it("stores only hashes and verifies credentials", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ytmr-dev-"));
    const store = new DeviceStore(dir);
    const { device, credential } = store.add("My iPhone", "UA", "10.0.0.2");
    const file = fs.readFileSync(path.join(dir, "devices.json"), "utf8");
    expect(file).not.toContain(credential.split(".")[1]);
    expect(new DeviceStore(dir).verify(credential)?.id).toBe(device.id);
    expect(store.verify(credential.slice(0, -1) + (credential.endsWith("A") ? "B" : "A"))).toBeNull();
    expect(store.verify("garbage")).toBeNull();
    expect(store.revoke(device.id)).toBe(true);
    expect(store.verify(credential)).toBeNull();
  });
});

describe("security helpers", () => {
  const policy = { port: 8765, extraHosts: ["remote.home.arpa"] };
  it("accepts only known hosts on the right port", () => {
    expect(isAllowedHost("127.0.0.1:8765", policy, 80)).toBe(true);
    expect(isAllowedHost("localhost:8765", policy, 80)).toBe(true);
    expect(isAllowedHost("remote.home.arpa:8765", policy, 80)).toBe(true);
    expect(isAllowedHost("evil.example:8765", policy, 80)).toBe(false);
    expect(isAllowedHost("127.0.0.1:9999", policy, 80)).toBe(false);
    expect(isAllowedHost(undefined, policy, 80)).toBe(false);
    expect(isAllowedHost("127.0.0.1:8765@evil", policy, 80)).toBe(false);
  });
  it("matches origin exactly", () => {
    expect(originMatchesHost("http://192.168.1.5:8765", "192.168.1.5:8765", false)).toBe(true);
    expect(originMatchesHost("https://192.168.1.5:8765", "192.168.1.5:8765", false)).toBe(false);
    expect(originMatchesHost("http://evil.com", "192.168.1.5:8765", false)).toBe(false);
    expect(originMatchesHost(undefined, "192.168.1.5:8765", false)).toBe(false);
  });
  it("parses hosts and cookies", () => {
    expect(parseHostHeader("[::1]:8765")).toEqual({ hostname: "[::1]", port: 8765 });
    expect(parseCookies("a=1; ytmr_device=abc.def; a=2")).toEqual({ a: "1", ytmr_device: "abc.def" });
  });
  it("redacts secrets in log data", () => {
    expect(redact({ token: "x", nested: { Authorization: "y", ok: 1 } })).toEqual({ token: "[redacted]", nested: { Authorization: "[redacted]", ok: 1 } });
  });
});

describe("applyEnvOverrides", () => {
  const base = ConfigSchema.parse({});
  it("returns the file config unchanged without YTMR_* variables", () => {
    expect(applyEnvOverrides(base, {})).toBe(base);
  });
  it("applies valid overrides", () => {
    const c = applyEnvOverrides(base, { YTMR_PORT: "8766", YTMR_LOG_LEVEL: "debug", YTMR_EXTRA_HOSTS: "a.lan, b.lan" });
    expect(c).toMatchObject({ port: 8766, logLevel: "debug", extraHosts: ["a.lan", "b.lan"] });
  });
  it("rejects invalid values instead of silently ignoring them", () => {
    expect(() => applyEnvOverrides(base, { YTMR_PORT: "80" })).toThrow(/YTMR_/);
  });
});
