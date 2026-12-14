import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import {
  ChevronDown,
  ListMusic,
  Loader2,
  MoreVertical,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  ThumbsDown,
  ThumbsUp,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import { formatTime, type QueueEntry } from "../../../src/shared/protocol";
import { health } from "../lib/health";
import { art, remaining, sized, useArtColors } from "../lib/media";
import { clamp, lerp, reducedMotion, rubberBand, setFrames, spring, suppressNextClick, trackPointer, VelocityTracker, type Frame, type SpringHandle } from "../lib/motion";
import { currentProgress, useApp } from "../lib/store";
import { run } from "../lib/toast";
import { closeLayer, openAlbum, openLayer, useUi } from "../lib/ui";
import { Artwork } from "./Artwork";
import { useTicker } from "./MiniPlayer";
import { Range } from "./Range";

/** Gap between covers in the swipe carousel, in full-size pixels. */
const SLIDE_GAP = 24;

interface Rect {
  x: number;
  y: number;
  size: number;
}
interface Geometry {
  /** Sheet offset when collapsed: its top sits on the mini player row. */
  rest: number;
  mini: Rect;
  full: Rect;
  /** Width of the mini player row (swipe distance for one track there). */
  rowWidth: number;
}

interface Gesture {
  id: number;
  x0: number;
  y0: number;
  p0: number;
  zone: "mini" | "full" | "art";
  axis: "x" | "y" | null;
  tracker: VelocityTracker;
}

/** Combined queue position of the current track and its neighbours. */
function neighbours(entries: QueueEntry[] | undefined, videoId: string | undefined) {
  const list = entries ?? [];
  let i = list.findIndex(e => e.selected);
  if (i < 0 && videoId) i = list.findIndex(e => e.videoId === videoId);
  return { current: list[i] ?? null, prev: i > 0 ? list[i - 1] ?? null : null, next: i >= 0 ? list[i + 1] ?? null : null };
}

/** Mounts the player sheet while there is something to show. */
export function PlayerHost() {
  const app = useApp();
  const ui = useUi();
  const open = ui.layers.some(l => l.kind === "player");
  if (!app.player?.video && !open) return null;
  return <PlayerSheet />;
}

/**
 * The player as one sheet, like YouTube Music: collapsed it is the mini player above the tab bar;
 * dragging it up (or tapping) expands it while the cover grows from the mini thumbnail into place.
 * Drag down anywhere to collapse, swipe the cover (or the mini player) sideways to change track,
 * swipe up on the expanded player for Up next.
 */
function PlayerSheet() {
  const app = useApp();
  const ui = useUi();
  const h = health(app);
  const p = app.player;
  const v = p?.video ?? null;
  const playing = p?.trackState === "playing";
  const can = !h.stale;
  useTicker(playing && can && !p?.adPlaying, 250);
  const colors = useArtColors(art(v?.artwork));

  const open = ui.layers.some(l => l.kind === "player");
  const top = ui.layers.at(-1)?.kind;
  const covered = !!top && top !== "player" && top !== "album";

  const root = useRef<HTMLDivElement>(null);
  const bg = useRef<HTMLDivElement>(null);
  const miniRef = useRef<HTMLDivElement>(null);
  const miniText = useRef<HTMLSpanElement>(null);
  const miniSlot = useRef<HTMLSpanElement>(null);
  const full = useRef<HTMLDivElement>(null);
  const fullSlot = useRef<HTMLDivElement>(null);
  const artBox = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const tabbar = useRef<HTMLElement | null>(null);

  const hasVideo = !!v;
  const geo = useRef<Geometry>({ rest: 0, mini: { x: 0, y: 0, size: 42 }, full: { x: 0, y: 0, size: 300 }, rowWidth: 360 });
  const progress = useRef(open ? 1 : 0);
  const target = useRef(open ? 1 : 0);
  const anim = useRef<SpringHandle | null>(null);
  const swipe = useRef(0);
  const swipeAnim = useRef<SpringHandle | null>(null);
  const pendingSwipe = useRef<{ from: string; dir: 1 | -1; timer: ReturnType<typeof setTimeout> } | null>(null);
  const gesture = useRef<Gesture | null>(null);

  const { current: currentEntry, prev, next } = neighbours(p?.queue?.entries, v?.videoId);

  /** How everything looks at expansion progress `x` (0 = mini player, 1 = full screen). */
  const frames = useCallback((x: number): Frame[] => {
    const g = geo.current;
    const t = clamp(x, 0, 1);
    const s = g.full.size > 0 ? lerp(g.mini.size / g.full.size, 1, t) : 1;
    const tx = (1 - t) * (g.mini.x - g.full.x);
    const ty = (1 - t) * (g.mini.y - g.full.y);
    return [
      [root.current, { transform: `translate3d(0, ${(1 - x) * g.rest}px, 0)` }],
      [bg.current, { opacity: String(clamp(t * 1.6, 0, 1)) }],
      [miniRef.current, { opacity: String(clamp(1 - t * 4, 0, 1)) }],
      [full.current, { opacity: String(clamp((t - 0.3) / 0.55, 0, 1)) }],
      [tabbar.current, { transform: `translate3d(0, ${t * 100}%, 0)` }],
      [artBox.current, { transform: `translate3d(${tx}px, ${ty}px, 0) scale(${s})` }],
    ];
  }, []);
  const apply = useCallback((x: number) => setFrames(frames(x)), [frames]);

  const swipeFrames = useCallback((sx: number): Frame[] => {
    const g = geo.current;
    return [
      [strip.current, { transform: `translate3d(${-sx * (g.full.size + SLIDE_GAP)}px, 0, 0)` }],
      [miniText.current, { transform: `translate3d(${-sx * g.rowWidth * 0.5}px, 0, 0)`, opacity: String(clamp(1 - Math.abs(sx) * 1.8, 0, 1)) }],
    ];
  }, []);
  const applySwipe = useCallback((sx: number) => {
    swipe.current = sx;
    setFrames(swipeFrames(sx));
  }, [swipeFrames]);

  const measure = useCallback(() => {
    const sheet = root.current;
    const appEl = sheet?.parentElement;
    if (!sheet || !appEl) return;
    const dock = appEl.querySelector<HTMLElement>(".dock");
    tabbar.current = appEl.querySelector<HTMLElement>(".tabbar");
    const g = geo.current;
    g.rest = dock && miniRef.current && hasVideo ? dock.offsetTop : sheet.offsetHeight;
    const origin = sheet.getBoundingClientRect();
    const m = miniSlot.current?.getBoundingClientRect();
    if (m) g.mini = { x: m.left - origin.left, y: m.top - origin.top, size: m.width };
    const f = fullSlot.current?.getBoundingClientRect();
    if (f) g.full = { x: f.left - origin.left, y: f.top - origin.top, size: f.width };
    g.rowWidth = miniRef.current?.offsetWidth || g.rowWidth;
    if (artBox.current) {
      const s = artBox.current.style;
      s.left = `${g.full.x}px`;
      s.top = `${g.full.y}px`;
      s.width = s.height = `${g.full.size}px`;
    }
    apply(progress.current);
    applySwipe(swipe.current);
  }, [apply, applySwipe, hasVideo]);

  useLayoutEffect(() => {
    measure();
    const appEl = root.current?.parentElement;
    const observer = new ResizeObserver(() => measure());
    if (appEl) observer.observe(appEl);
    if (fullSlot.current) observer.observe(fullSlot.current);
    // The slot may move without resizing when the title wraps or a warning appears.
    if (fullSlot.current?.parentElement) observer.observe(fullSlot.current.parentElement);
    const dock = appEl?.querySelector(".dock");
    if (dock) observer.observe(dock);
    return () => observer.disconnect();
  }, [measure]);

  // Put the tab bar back when the sheet goes away.
  useEffect(() => () => {
    anim.current?.stop();
    swipeAnim.current?.stop();
    if (tabbar.current) tabbar.current.style.transform = "";
    if (pendingSwipe.current) clearTimeout(pendingSwipe.current.timer);
  }, []);

  /** Stop a running expand/collapse where it is (the finger caught it). */
  const halt = useCallback(() => {
    if (anim.current) progress.current = anim.current.stop();
    anim.current = null;
  }, []);

  const animateTo = useCallback((to: number, velocity = 0) => {
    halt();
    target.current = to;
    const from = progress.current;
    progress.current = to;
    anim.current = spring({ from, to, velocity, stiffness: to === 1 ? 260 : 320, frames, onSettle: x => (progress.current = x) });
  }, [frames, halt]);

  // Follow the layer stack (tap on the mini player, back gesture, Escape, "Go to album"…).
  useEffect(() => {
    const want = open ? 1 : 0;
    if (target.current !== want) animateTo(want);
  }, [open, animateTo]);

  const haltSwipe = useCallback(() => {
    if (swipeAnim.current) swipe.current = swipeAnim.current.stop();
    swipeAnim.current = null;
  }, []);

  const animateSwipe = useCallback((to: number, velocity = 0) => {
    haltSwipe();
    const from = swipe.current;
    swipe.current = to;
    swipeAnim.current = spring({ from, to, velocity, stiffness: 420, frames: swipeFrames, onSettle: x => (swipe.current = x) });
  }, [haltSwipe, swipeFrames]);

  // A swiped-to track arrived: the neighbour cover is now the current one.
  const videoId = v?.videoId;
  useLayoutEffect(() => {
    const pending = pendingSwipe.current;
    if (!pending || pending.from === videoId) return;
    clearTimeout(pending.timer);
    pendingSwipe.current = null;
    haltSwipe();
    applySwipe(0);
    // The mini player text comes in from the side the finger pushed towards.
    if (!reducedMotion()) {
      miniText.current?.animate(
        [{ transform: `translate3d(${pending.dir * 40}px, 0, 0)`, opacity: 0 }, { transform: "none", opacity: 1 }],
        { duration: 240, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
      );
    }
  }, [videoId, applySwipe, haltSwipe]);

  const commitSwipe = (dir: 1 | -1, velocity: number) => {
    const entry = dir === 1 ? next : prev;
    const from = v?.videoId;
    if (!from) return animateSwipe(0, velocity);
    animateSwipe(dir, velocity);
    if (pendingSwipe.current) clearTimeout(pendingSwipe.current.timer);
    pendingSwipe.current = {
      from,
      dir,
      timer: setTimeout(() => {
        pendingSwipe.current = null;
        animateSwipe(0);
      }, 3000),
    };
    const command = entry
      ? run({ type: "playQueueIndex", index: entry.index, videoId: entry.videoId })
      : run({ type: dir === 1 ? "next" : "previous" });
    void command.then(r => {
      if (!r.ok && pendingSwipe.current?.from === from) {
        clearTimeout(pendingSwipe.current.timer);
        pendingSwipe.current = null;
        animateSwipe(0);
      }
    });
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (!e.isPrimary || e.button !== 0 || gesture.current) return;
    const el = e.target as Element;
    if (el.closest("input, .no-drag")) return;
    const expanded = target.current === 1;
    let zone: Gesture["zone"];
    if (!expanded) {
      if (!el.closest(".np-mini, .np-art")) return;
      zone = "mini";
    } else {
      zone = el.closest(".player-art-wrap, .np-art") ? "art" : "full";
    }
    halt();
    const tracker = new VelocityTracker();
    tracker.add(e.clientX, e.clientY);
    gesture.current = { id: e.pointerId, x0: e.clientX, y0: e.clientY, p0: progress.current, zone, axis: null, tracker };
    const id = e.pointerId;
    trackPointer(id, ev => handlers.current.move(ev), (ev, cancelled) => handlers.current.end(ev, cancelled));
  };

  const onPointerMove = (e: PointerEvent) => {
    const gs = gesture.current;
    if (!gs || gs.id !== e.pointerId) return;
    gs.tracker.add(e.clientX, e.clientY);
    const dx = e.clientX - gs.x0;
    const dy = e.clientY - gs.y0;
    if (!gs.axis) {
      if (Math.hypot(dx, dy) < 10) return;
      gs.axis = Math.abs(dy) > Math.abs(dx) ? "y" : "x";
      if (gs.axis === "x" && (gs.zone === "full" || !can || !v)) {
        gesture.current = null;
        animateTo(target.current);
        return;
      }
      if (gs.axis === "x") haltSwipe();
      if (e.pointerType !== "mouse") root.current?.setPointerCapture(e.pointerId);
    }
    const g = geo.current;
    if (gs.axis === "y") {
      const travel = Math.max(g.rest, 1);
      const raw = gs.p0 - dy / travel;
      apply((progress.current = raw > 1 ? 1 + rubberBand(raw - 1, 1) * 0.04 : Math.max(0, raw)));
    } else {
      const width = gs.zone === "mini" ? g.rowWidth : g.full.size + SLIDE_GAP;
      let sx = -dx / width;
      // Resist where there is nothing to swipe to.
      if ((sx > 0 && !next && p?.queue) || (sx < 0 && !prev && p?.queue)) sx = rubberBand(sx, 1) * 0.35;
      applySwipe(clamp(sx, -1, 1));
    }
  };

  const onPointerEnd = (e: PointerEvent, cancelled = false) => {
    const gs = gesture.current;
    if (!gs || gs.id !== e.pointerId) return;
    gesture.current = null;
    if (!gs.axis) {
      if (target.current !== progress.current) animateTo(target.current);
      return;
    }
    suppressNextClick();
    const vel = gs.tracker.velocity();
    const g = geo.current;
    if (gs.axis === "y") {
      const dy = e.clientY - gs.y0;
      const expanded = gs.p0 > 0.5;
      if (!cancelled && expanded && (dy < -70 || (dy < -24 && vel.y < -500))) {
        animateTo(1);
        openLayer({ kind: "queue" });
        return;
      }
      const vp = -vel.y / Math.max(g.rest, 1);
      const x = progress.current;
      const wantOpen = cancelled ? expanded : Math.abs(vel.y) > 350 ? vel.y < 0 : expanded ? x > 0.75 : x > 0.25;
      animateTo(wantOpen ? 1 : 0, vp);
      if (wantOpen && !open) openLayer({ kind: "player" });
      else if (!wantOpen && open) closeLayer();
      return;
    }
    const width = gs.zone === "mini" ? g.rowWidth : g.full.size + SLIDE_GAP;
    const sx = swipe.current;
    const vx = -vel.x / width;
    const dir: 1 | -1 = sx > 0 ? 1 : -1;
    const available = dir === 1 ? !!next || !p?.queue : !!prev || !p?.queue;
    const flung = Math.abs(vel.x) > 500 && Math.sign(vx) === dir;
    if (!cancelled && available && (Math.abs(sx) > (gs.zone === "mini" ? 0.25 : 0.35) || flung)) commitSwipe(dir, vx);
    else animateSwipe(0, vx);
  };

  const handlers = useRef({ move: onPointerMove, end: onPointerEnd });
  useLayoutEffect(() => {
    handlers.current = { move: onPointerMove, end: onPointerEnd };
  });

  // ---------- full player controls ----------
  const lastVol = useRef(0);
  const volTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (volTimer.current) clearTimeout(volTimer.current);
  }, []);
  const scrubVolume = (val: number) => {
    const now = Date.now();
    const send = () => {
      lastVol.current = Date.now();
      void run({ type: "setVolume", value: val });
    };
    if (volTimer.current) clearTimeout(volTimer.current);
    if (now - lastVol.current >= 300) send();
    else volTimer.current = setTimeout(send, 300 - (now - lastVol.current));
  };
  const commitVolume = (val: number) => {
    if (volTimer.current) clearTimeout(volTimer.current);
    lastVol.current = Date.now();
    void run({ type: "setVolume", value: val });
  };

  const position = currentProgress(app);
  const duration = v?.durationSeconds ?? 0;
  const pct = duration > 0 ? Math.min(100, (position / duration) * 100) : 0;
  const seekable = can && !!v && !v.isLive && !p?.adPlaying && duration > 0;
  const repeat = p?.repeatMode ?? "unknown";
  const nextRepeat: 0 | 1 | 2 = repeat === "none" ? 1 : repeat === "all" ? 2 : 0;
  const volume = p?.volume ?? 0;
  const VolIcon = p?.muted || volume === 0 ? VolumeX : volume < 50 ? Volume1 : Volume2;
  const liked = v?.likeStatus === "like";
  const disliked = v?.likeStatus === "dislike";
  const PlayIcon = playing ? Pause : Play;
  const goToAlbum = () => {
    if (v?.albumId) openAlbum({ type: "album", title: v.album || "Album", subtitle: v.author, thumbnail: v.artwork, albumId: v.albumId });
  };

  return (
    <div
      ref={root}
      className="np"
      inert={covered}
      style={{ "--tint": colors.tint } as React.CSSProperties}
      onPointerDown={onPointerDown}
    >
      <div ref={bg} className="np-bg" aria-hidden />

      {/* The cover lives outside both layouts and morphs between their slots. */}
      <div ref={artBox} className="np-art" aria-hidden>
        <div ref={strip} className="np-strip">
          <div className="np-slide prev">{prev && <Artwork src={sized(prev.thumbnail, 720)} placeholder={prev.thumbnail} className="np-cover" eager />}</div>
          <div className="np-slide">
            <Artwork key="current" src={v?.artwork} placeholder={currentEntry?.thumbnail} className="np-cover" eager />
          </div>
          <div className="np-slide next">{next && <Artwork src={sized(next.thumbnail, 720)} placeholder={next.thumbnail} className="np-cover" eager />}</div>
        </div>
        {p?.trackState === "buffering" && (
          <span className="player-buffering" aria-label="Buffering">
            <Loader2 className="spin" />
          </span>
        )}
      </div>

      {v && (
        <div ref={miniRef} className={`np-mini mini ${h.stale ? "stale" : ""}`} inert={open}>
          <div key={v.videoId} className="mini-progress" style={{ transform: `scaleX(${pct / 100})` }} aria-hidden />
          <button className="mini-main" onClick={() => openLayer({ kind: "player" })} aria-label={`Open player: ${v.title}`}>
            <span ref={miniSlot} className="mini-art" />
            <span ref={miniText} className="mini-text">
              <span className="mini-title">{v.title || "Loading…"}</span>
              <span className="mini-sub">{h.stale ? h.label : v.author}</span>
            </span>
          </button>
          <button className="icon-btn play-toggle" aria-label={playing ? "Pause" : "Play"} disabled={h.stale} onClick={() => void run({ type: "playPause" })}>
            <PlayIcon key={playing ? "pause" : "play"} fill="currentColor" className="swap-icon" />
          </button>
          <button className="icon-btn" aria-label="Next" disabled={h.stale} onClick={() => void run({ type: "next" })}>
            <SkipForward fill="currentColor" />
          </button>
        </div>
      )}

      <section ref={full} className="player np-full" aria-label="Now playing" inert={!open}>
        <header className="player-top">
          <button className="icon-btn" aria-label="Close player" onClick={closeLayer}>
            <ChevronDown />
          </button>
          <div className="player-top-title">{h.stale ? h.label : p?.adPlaying ? "Ad playing" : "Now playing"}</div>
          <button
            className="icon-btn"
            aria-label="More actions"
            disabled={!v}
            onClick={() =>
              v &&
              openLayer({
                kind: "track",
                target: { kind: "song", title: v.title, subtitle: v.author, thumbnail: v.artwork, videoId: v.videoId, ...(v.albumId ? { albumId: v.albumId, albumTitle: v.album ?? undefined } : {}) },
              })
            }
          >
            <MoreVertical />
          </button>
        </header>

        <div className="player-art-wrap">
          <div ref={fullSlot} className="player-art" />
        </div>

        <div className="player-body">
          <div className="player-meta" key={v?.videoId ?? "none"}>
            <h1 className="player-title">{v ? v.title || (v.metadataFilled ? "Unknown title" : "Loading…") : "Nothing playing"}</h1>
            <p className="player-artist">
              {v?.author && <span className="player-artist-text">{v.author}</span>}
              {v?.author && v.album && <span aria-hidden>•</span>}
              {v?.album && (v.albumId ? (
                <button className="player-artist-text player-album-link" onClick={goToAlbum}>
                  {v.album}
                </button>
              ) : <span className="player-artist-text">{v.album}</span>)}
              {!v && <span className="player-artist-text">Choose something on Home or Search</span>}
            </p>
            {h.hint && <p className="player-hint" role="status">{h.hint}</p>}
          </div>

          <div className="pill-row">
            <div className="pill-group">
              <button className={`pill ${liked ? "on" : ""}`} aria-pressed={liked} aria-label="Like" disabled={!can || !v} onClick={() => void run({ type: "toggleLike" })}>
                <ThumbsUp fill={liked ? "currentColor" : "none"} />
              </button>
              <span className="pill-divider" />
              <button className={`pill ${disliked ? "on" : ""}`} aria-pressed={disliked} aria-label="Dislike" disabled={!can || !v} onClick={() => void run({ type: "toggleDislike" })}>
                <ThumbsDown fill={disliked ? "currentColor" : "none"} />
              </button>
            </div>
            <button className="pill pill-label" onClick={() => openLayer({ kind: "queue" })}>
              <ListMusic /> Up next
            </button>
          </div>

          <div className="player-seek">
            <Range
              key={v?.videoId ?? "empty"}
              label="Seek"
              className="seek-range"
              value={position}
              max={duration || 1}
              step={1}
              disabled={!seekable}
              tolerance={3}
              valueText={x => `${formatTime(x)} of ${formatTime(duration)}`}
              onCommit={x => void run({ type: "seekTo", seconds: x })}
              readout={x => (
                <div className="times">
                  <span>{v?.isLive ? "LIVE" : formatTime(x)}</span>
                  <span>{v?.isLive ? "" : remaining(x, duration)}</span>
                </div>
              )}
            />
          </div>

          <div className="transport">
            <button className={`icon-btn ${p?.shuffleEnabled ? "on" : ""}`} aria-label="Shuffle" aria-pressed={p?.shuffleEnabled === true} disabled={!can} onClick={() => void run({ type: "shuffle" })}>
              <Shuffle />
            </button>
            <button className="icon-btn big" aria-label="Previous" disabled={!can} onClick={() => void run({ type: "previous" })}>
              <SkipBack fill="currentColor" />
            </button>
            <button className="play-btn" aria-label={playing ? "Pause" : "Play"} disabled={!can} onClick={() => void run({ type: "playPause" })}>
              <PlayIcon key={playing ? "pause" : "play"} fill="currentColor" className="swap-icon" />
            </button>
            <button className="icon-btn big" aria-label="Next" disabled={!can} onClick={() => void run({ type: "next" })}>
              <SkipForward fill="currentColor" />
            </button>
            <button
              className={`icon-btn ${repeat === "all" || repeat === "one" ? "on" : ""}`}
              aria-label={`Repeat: ${repeat}`}
              disabled={!can || repeat === "unknown"}
              onClick={() => void run({ type: "repeatMode", mode: nextRepeat })}
            >
              {repeat === "one" ? <Repeat1 key="one" className="swap-icon" /> : <Repeat key="all" className="swap-icon" />}
            </button>
          </div>

          <div className="volume-row no-drag">
            <button className="icon-btn small" aria-label={p?.muted ? "Unmute" : "Mute"} disabled={!can} onClick={() => void run({ type: p?.muted ? "unmute" : "mute" })}>
              <VolIcon />
            </button>
            <Range
              label="Volume"
              className="vol-range"
              value={volume}
              max={100}
              disabled={!can}
              tolerance={2}
              valueText={x => `${Math.round(x)}%`}
              onScrub={scrubVolume}
              onCommit={commitVolume}
              readout={x => <span className="vol-value">{Math.round(x)}</span>}
            />
          </div>
        </div>
      </section>
    </div>
  );
}

