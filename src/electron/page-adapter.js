/*
 * YTM Remote page adapter. Injected by the Electron main process into music.youtube.com (main world).
 * It reads the player state and runs allow-listed player commands, and fetches library pages with the
 * page's own network client (the browser attaches the session; this code never reads cookies).
 *
 * The main process validates everything returned from here: the page is not trusted.
 * Every access to YouTube Music internals is guarded, so a changed page breaks one feature, not all.
 */
(() => {
  const VERSION = 1;
  if (window.__ytmr && window.__ytmr.version === VERSION) return;

  const app = () => document.querySelector("ytmusic-app");
  const player = () => document.getElementById("movie_player");
  const store = () => {
    const a = app();
    return a && typeof a.getState === "function" && typeof a.dispatch === "function" ? a : null;
  };
  const text = v => (v && Array.isArray(v.runs) ? v.runs.map(r => (r && r.text) || "").join("") : (v && v.simpleText) || "");
  const panelRenderer = item =>
    (item &&
      (item.playlistPanelVideoRenderer ||
        (item.playlistPanelVideoWrapperRenderer &&
          item.playlistPanelVideoWrapperRenderer.primaryRenderer &&
          item.playlistPanelVideoWrapperRenderer.primaryRenderer.playlistPanelVideoRenderer))) ||
    null;

  function queueItem(item) {
    const r = panelRenderer(item);
    if (!r || typeof r.videoId !== "string") return null;
    const byline = text(r.shortBylineText) || text(r.longBylineText).split(" • ")[0] || "";
    return {
      videoId: r.videoId,
      title: text(r.title),
      author: byline,
      duration: text(r.lengthText),
      selected: r.selected === true,
      thumbnails: (r.thumbnail && Array.isArray(r.thumbnail.thumbnails) && r.thumbnail.thumbnails) || [],
    };
  }

  // YouTube player state: -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued.
  // Adapter snapshot: -1 unknown, 0 paused, 1 playing, 2 buffering.
  const TRACK_STATE = { "-1": -1, 0: 0, 1: 1, 2: 0, 3: 2, 5: 0 };
  const REPEAT = { NONE: 0, ALL: 1, ONE: 2 };
  const LIKE = { DISLIKE: 0, INDIFFERENT: 1, LIKE: 2 };

  function likeRenderer(state) {
    try {
      const overlay = state.playerPage.playerOverlay.playerOverlayRenderer;
      return (overlay.actions && overlay.actions[0] && overlay.actions[0].likeButtonRenderer) || null;
    } catch {
      return null;
    }
  }

  function likeStatus(state, videoId) {
    const fromStore = state.likeStatus && state.likeStatus.videos && state.likeStatus.videos[videoId];
    if (fromStore) return fromStore;
    const r = likeRenderer(state);
    return (r && r.likeStatus) || null;
  }

  function artwork(videoDetails) {
    const md = navigator.mediaSession && navigator.mediaSession.metadata;
    if (md && md.artwork && md.artwork.length && (!videoDetails || md.title === videoDetails.title)) {
      return [...md.artwork].map(a => {
        const m = /^(\d+)x(\d+)$/.exec(a.sizes || "");
        return { url: a.src, width: m ? Number(m[1]) : 0, height: m ? Number(m[2]) : 0 };
      });
    }
    return (videoDetails && videoDetails.thumbnail && videoDetails.thumbnail.thumbnails) || [];
  }

  function albumOf(selected) {
    const r = panelRenderer(selected);
    if (!r || !r.longBylineText || !Array.isArray(r.longBylineText.runs)) return { album: null, albumId: null };
    for (const run of r.longBylineText.runs) {
      const id = run && run.navigationEndpoint && run.navigationEndpoint.browseEndpoint && run.navigationEndpoint.browseEndpoint.browseId;
      if (typeof id === "string" && id.startsWith("MPRE")) return { album: run.text || null, albumId: id };
    }
    return { album: null, albumId: null };
  }

  function snapshot() {
    const a = store();
    const p = player();
    const loggedIn = window.ytcfg?.get?.("LOGGED_IN");
    const signedIn = typeof loggedIn === "boolean" ? loggedIn : null;
    if (!a || signedIn !== true) return { ready: false, signedIn };
    const s = a.getState() || {};
    const q = s.queue || {};
    const response = p?.getPlayerResponse?.();
    const data = p?.getVideoData?.();
    const id = data?.video_id || response?.videoDetails?.videoId || null;
    const vd = response?.videoDetails?.videoId === id ? response.videoDetails : null;
    const items = Array.isArray(q.items) ? q.items : [];
    const automix = Array.isArray(q.automixItems) ? q.automixItems : [];
    const selected = items[typeof q.selectedItemIndex === "number" ? q.selectedItemIndex : -1];
    const { album, albumId } = panelRenderer(selected)?.videoId === id ? albumOf(selected) : { album: null, albumId: null };
    const md = navigator.mediaSession && navigator.mediaSession.metadata;
    const like = id ? likeStatus(s, id) : null;
    return {
      ready: true,
      signedIn,
      state: {
        player: {
          trackState: TRACK_STATE[String(p?.getPlayerState?.())] ?? -1,
          videoProgress: Number(p?.getCurrentTime?.()) || 0,
          volume: Number(p?.getVolume?.() ?? s.player?.volume ?? 100),
          muted: !!(p?.isMuted?.() ?? s.player?.muted),
          adPlaying: !!(s.player && s.player.adPlaying),
          queue: {
            autoplay: !!q.autoplay,
            items: items.map(queueItem),
            automixItems: automix.map(queueItem),
            isGenerating: !!q.isGenerating,
            isInfinite: !!q.isInfinite,
            repeatMode: REPEAT[q.repeatMode] ?? -1,
            selectedItemIndex: typeof q.selectedItemIndex === "number" ? q.selectedItemIndex : -1,
            shuffleEnabled: typeof q.shuffleEnabled === "boolean" ? q.shuffleEnabled : null,
          },
        },
        video: id
          ? {
              id,
              title: (vd && vd.title) || (data && data.title) || "",
              author: (vd && vd.author) || (data && data.author) || "",
              album: album || (md && md.album) || null,
              albumId,
              likeStatus: like ? (LIKE[like] ?? -1) : -1,
              thumbnails: artwork(vd),
              durationSeconds: Number(vd && vd.lengthSeconds) || Number(p?.getDuration?.()) || 0,
              isLive: !!(vd && (vd.isLive || vd.isLiveContent)),
              metadataFilled: !!vd,
            }
          : null,
        playlistId: p?.getPlaylistId?.() || null,
      },
    };
  }

  function navigate(endpoint) {
    document.dispatchEvent(new CustomEvent("yt-navigate", { detail: { endpoint } }));
  }

  function serviceRequest(endpoint) {
    const a = app();
    const returnValue = [];
    a.dispatchEvent(new CustomEvent("yt-action", {
      bubbles: true,
      cancelable: false,
      composed: true,
      detail: { actionName: "yt-service-request", args: [a, endpoint], optionalAction: false, returnValue },
    }));
    return returnValue;
  }

  function clickBarButton(className) {
    const host = document.querySelector(`ytmusic-player-bar yt-icon-button.${className}`);
    const button = host && (host.querySelector("button") || host);
    if (!button) return false;
    button.click();
    return true;
  }

  function setVolume(a, p, value) {
    const v = Math.max(0, Math.min(100, Math.round(value)));
    p.setVolume(v);
    a.dispatch({ type: "SET_VOLUME", payload: v });
  }

  function toggleLike(a, p, target) {
    const state = a.getState();
    const r = likeRenderer(state);
    const videoId = (p.getVideoData() || {}).video_id;
    if (!r || !Array.isArray(r.serviceEndpoints)) throw new Error("like buttons are unavailable");
    const current = likeStatus(state, videoId) || "INDIFFERENT";
    const wanted = current === target ? "INDIFFERENT" : target;
    const endpoint = r.serviceEndpoints.find(e => e && e.likeEndpoint && e.likeEndpoint.status === wanted);
    if (!endpoint) throw new Error("like action is unavailable");
    serviceRequest(endpoint);
  }

  async function queueAdd(a, data) {
    const target = data.videoId ? { videoId: data.videoId } : { playlistId: data.playlistId };
    const returned = serviceRequest({ queueAddEndpoint: { queueTarget: target } });
    const request = returned[0];
    if (!request || !request.ajaxPromise) throw new Error("queue add is unavailable");
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("YouTube Music did not answer")), 10000);
    });
    const response = await Promise.race([request.ajaxPromise, timeout]).finally(() => clearTimeout(timer));
    const items = ((response && response.data && response.data.queueDatas) || []).map(d => d.content).filter(Boolean);
    if (items.length === 0) throw new Error("nothing to add");
    const q = a.getState().queue;
    a.dispatch({
      type: "ADD_ITEMS",
      payload: { nextQueueItemId: q.nextQueueItemId, index: data.index, items, shuffleEnabled: q.shuffleEnabled, shouldAssignIds: true },
    });
  }

  async function exec(cmd) {
    const a = store();
    const p = player();
    if (!a) return { ok: false, message: "YouTube Music is still loading" };
    const d = cmd.data;
    if (cmd.command === "changeVideo") {
      if (d.videoId) {
        navigate({ watchEndpoint: { videoId: d.videoId, ...(d.playlistId ? { playlistId: d.playlistId } : {}) } });
      } else {
        navigate({ watchPlaylistEndpoint: { playlistId: d.playlistId } });
      }
      return { ok: true };
    }
    if (!p) return { ok: false, message: "Start playing music on your PC first" };
    switch (cmd.command) {
      case "playPause":
        if (p.getPlayerState() === 1) p.pauseVideo();
        else p.playVideo();
        break;
      case "play": p.playVideo(); break;
      case "pause": p.pauseVideo(); break;
      case "next": p.nextVideo(); break;
      case "previous": p.previousVideo(); break;
      case "setVolume": setVolume(a, p, d); break;
      case "volumeUp": setVolume(a, p, p.getVolume() + 10); break;
      case "volumeDown": setVolume(a, p, p.getVolume() - 10); break;
      case "mute":
        p.mute();
        a.dispatch({ type: "SET_MUTED", payload: true });
        break;
      case "unmute":
        p.unMute();
        a.dispatch({ type: "SET_MUTED", payload: false });
        break;
      case "seekTo": p.seekTo(d, true); break;
      case "repeatMode": a.dispatch({ type: "SET_REPEAT", payload: ["NONE", "ALL", "ONE"][d] }); break;
      case "shuffle":
        if (!clickBarButton("shuffle")) return { ok: false, message: "Shuffle is unavailable" };
        break;
      case "toggleLike": toggleLike(a, p, "LIKE"); break;
      case "toggleDislike": toggleLike(a, p, "DISLIKE"); break;
      case "playQueueIndex": {
        const q = a.getState().queue;
        const items = q?.items || [];
        const item = d.index < items.length ? items[d.index] : (q?.automixItems || [])[d.index - items.length];
        const r = panelRenderer(item);
        if (r?.videoId !== d.videoId || !r.navigationEndpoint?.watchEndpoint) return { ok: false, staleQueue: true };
        navigate({ watchEndpoint: r.navigationEndpoint.watchEndpoint });
        break;
      }
      case "queueRemove": {
        if (panelRenderer(a.getState().queue?.items?.[d.index])?.videoId !== d.videoId) return { ok: false, staleQueue: true };
        a.dispatch({ type: "REMOVE_ITEM", payload: d.index });
        break;
      }
      case "queueMove": {
        const items = a.getState().queue?.items || [];
        if (panelRenderer(items[d.fromIndex])?.videoId !== d.videoId || d.toIndex >= items.length) return { ok: false, staleQueue: true };
        a.dispatch({ type: "MOVE_ITEM", payload: { fromIndex: d.fromIndex, toIndex: d.toIndex } });
        break;
      }
      case "queueAdd": await queueAdd(a, d); break;
      default:
        return { ok: false, message: "Unknown command" };
    }
    return { ok: true };
  }

  /** Browse the library or one collection through the page's own network client. */
  async function browse(browseId) {
    const a = app();
    if (!a || !a.networkManager || typeof a.networkManager.fetch !== "function") throw new Error("YouTube Music is still loading");
    const response = await a.networkManager.fetch("/browse", { browseId });
    const data = response?.contents || response?.header ? response : response?.data;
    return JSON.stringify({ contents: data?.contents, header: data?.header });
  }

  window.__ytmr = Object.freeze({
    version: VERSION,
    snapshot,
    exec: cmd => exec(cmd).catch(err => ({ ok: false, message: String((err && err.message) || err).slice(0, 200) })),
    browse,
  });
})();
