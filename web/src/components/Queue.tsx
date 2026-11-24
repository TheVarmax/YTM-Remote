import { useEffect, useMemo, useRef, useState } from "react";
import { AudioLines, ChevronDown, GripVertical, MoreVertical } from "lucide-react";
import type { QueueEntry } from "../../../src/shared/protocol";
import { useDismissDrag } from "../lib/dismiss";
import { health } from "../lib/health";
import { useApp } from "../lib/store";
import { run } from "../lib/toast";
import { closeLayer, openLayer } from "../lib/ui";
import { Artwork } from "./Artwork";

interface Drag {
  from: number; // position among editable rows
  startY: number;
  startScroll: number;
  offset: number;
  rowH: number;
  revision: string | undefined;
}

/**
 * The play queue. Rows of the user's queue ("items") can be reordered by dragging the handle;
 * autoplay suggestions ("automixItems") can only be played. Every change is checked against the
 * current queue on the PC (by video id), so a queue that changed meanwhile is never edited blindly.
 */
export function Queue() {
  const app = useApp();
  const h = health(app);
  const queue = app.player?.queue ?? null;
  const can = !h.stale;
  const editable = can && app.status?.queueEditSupported !== false;

  const [drag, setDrag] = useState<Drag | null>(null);
  const [optimistic, setOptimistic] = useState<{ revision: string; order: string[] } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pointerY = useRef(0);
  const panel = useRef<HTMLElement>(null);
  const dismiss = useDismissDrag(panel, "y");

  // Drop the optimistic order as soon as the PC reports a new queue (or after a timeout).
  const revision = queue?.revision;
  if (optimistic && revision !== optimistic.revision) setOptimistic(null);
  if (drag && revision !== drag.revision) setDrag(null);
  useEffect(() => {
    if (!optimistic) return;
    const t = setTimeout(() => setOptimistic(null), 4000);
    return () => clearTimeout(t);
  }, [optimistic]);

  const items = useMemo(() => {
    const list = (queue?.entries ?? []).filter(e => e.source === "items");
    if (!optimistic) return list;
    const byKey = new Map(list.map(e => [`${e.sourceIndex}:${e.videoId}`, e]));
    return optimistic.order.map(k => byKey.get(k)).filter((e): e is QueueEntry => !!e);
  }, [queue, optimistic]);
  const automix = (queue?.entries ?? []).filter(e => e.source === "automix");

  useEffect(() => {
    const scroller = scrollRef.current;
    const selected = scroller?.querySelector(".q-row.current");
    if (!selected || !scroller) return;
    const row = selected.getBoundingClientRect();
    const area = scroller.getBoundingClientRect();
    if (row.top < area.top || row.bottom > area.bottom) {
      scroller.scrollTop += row.top - area.top - (area.height - row.height) / 2;
    }
  }, []);

  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    let frame = 0;
    const followPointer = () => {
      const { top, bottom } = scroller.getBoundingClientRect();
      const y = pointerY.current;
      const speed = y < top + 44 ? -8 : y > bottom - 44 ? 8 : 0;
      const before = scroller.scrollTop;
      if (speed) scroller.scrollTop += speed;
      if (before !== scroller.scrollTop) {
        setDrag(current => current && { ...current, offset: y - current.startY + scroller.scrollTop - current.startScroll });
      }
      frame = requestAnimationFrame(followPointer);
    };
    frame = requestAnimationFrame(followPointer);
    return () => cancelAnimationFrame(frame);
  }, [dragging]);

  const target = drag ? Math.max(0, Math.min(items.length - 1, drag.from + Math.round(drag.offset / drag.rowH))) : -1;

  const onDrop = () => {
    if (!drag || !queue) return setDrag(null);
    const from = items[drag.from];
    const to = items[target];
    setDrag(null);
    if (!from || !to || from === to) return;
    const order = items.map(e => `${e.sourceIndex}:${e.videoId}`);
    const [moved] = order.splice(drag.from, 1);
    order.splice(target, 0, moved!);
    setOptimistic({ revision: queue.revision, order });
    void run({ type: "queueMove", fromIndex: from.sourceIndex, toIndex: to.sourceIndex, videoId: from.videoId })
      .then(result => { if (!result.ok) setOptimistic(null); });
  };

  const rowStyle = (pos: number): React.CSSProperties | undefined => {
    if (!drag) return undefined;
    if (pos === drag.from) return { transform: `translateY(${drag.offset}px)`, zIndex: 2, transition: "none" };
    if (drag.from < target && pos > drag.from && pos <= target) return { transform: `translateY(${-drag.rowH}px)` };
    if (drag.from > target && pos < drag.from && pos >= target) return { transform: `translateY(${drag.rowH}px)` };
    return undefined;
  };

  return (
    <section ref={panel} className="queue-panel" aria-label="Up next">
      <span className="queue-grabber" aria-hidden />
      <header className="queue-head" {...dismiss}>
        <button className="icon-btn" aria-label="Close" onClick={closeLayer}>
          <ChevronDown />
        </button>
        <h2>Up next</h2>
        <span className="queue-count">{queue ? `${queue.entries.length} tracks` : ""}</span>
      </header>

      <div className="queue-scroll" ref={scrollRef}>
        {!queue || queue.entries.length === 0 ? (
          <p className="empty">{queue?.isGenerating ? "YouTube Music is building the queue…" : "The queue is empty."}</p>
        ) : (
          <ol className="q-list">
            {items.map((e, pos) => (
              <QueueRow
                key={`${e.sourceIndex}:${e.videoId}`}
                entry={e}
                can={can}
                style={rowStyle(pos)}
                dragging={drag?.from === pos}
                handle={
                  editable && items.length > 1 ? (
                    <span
                      className="q-handle"
                      aria-label={`Drag to move ${e.title}`}
                      onPointerDown={ev => {
                        if (!ev.isPrimary || ev.button !== 0) return;
                        ev.preventDefault();
                        (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
                        const row = (ev.currentTarget as HTMLElement).closest("li")!;
                        pointerY.current = ev.clientY;
                        setDrag({
                          from: pos,
                          startY: ev.clientY,
                          startScroll: scrollRef.current?.scrollTop ?? 0,
                          offset: 0,
                          rowH: row.getBoundingClientRect().height,
                          revision,
                        });
                      }}
                      onPointerMove={ev => {
                        if (!drag) return;
                        pointerY.current = ev.clientY;
                        const scrolled = (scrollRef.current?.scrollTop ?? 0) - drag.startScroll;
                        setDrag({ ...drag, offset: ev.clientY - drag.startY + scrolled });
                      }}
                      onPointerUp={onDrop}
                      onPointerCancel={() => setDrag(null)}
                      onLostPointerCapture={() => setDrag(null)}
                    >
                      <GripVertical />
                    </span>
                  ) : null
                }
              />
            ))}
            {automix.length > 0 && <li className="q-section">Autoplay</li>}
            {automix.map(e => (
              <QueueRow key={`a:${e.index}:${e.videoId}`} entry={e} can={can} handle={null} />
            ))}
          </ol>
        )}
        {app.status?.queueEditSupported === false && <p className="footnote center">Reordering needs YouTube Music Desktop 2.1 or newer.</p>}
      </div>
    </section>
  );
}

function QueueRow(props: { entry: QueueEntry; can: boolean; handle: React.ReactNode; style?: React.CSSProperties; dragging?: boolean }) {
  const e = props.entry;
  return (
    <li className={`q-row ${e.selected ? "current" : ""} ${props.dragging ? "dragging" : ""}`} style={props.style} aria-current={e.selected ? "true" : undefined}>
      <button
        className="q-main"
        disabled={!props.can || e.selected}
        onClick={() => void run({ type: "playQueueIndex", index: e.index, videoId: e.videoId })}
        onContextMenu={ev => {
          ev.preventDefault();
          openTrackMenu(e);
        }}
      >
        <span className="q-art-wrap">
          <Artwork src={e.thumbnail} className="q-art" />
          {e.selected && (
            <span className="q-playing" aria-label="Now playing">
              <AudioLines />
            </span>
          )}
        </span>
        <span className="q-text">
          <span className="q-title">{e.title}</span>
          <span className="q-sub">
            {e.author}
            {e.duration ? ` • ${e.duration}` : ""}
          </span>
        </span>
      </button>
      <button className="icon-btn small" aria-label={`More actions for ${e.title}`} onClick={() => openTrackMenu(e)}>
        <MoreVertical />
      </button>
      {props.handle}
    </li>
  );
}

function openTrackMenu(e: QueueEntry): void {
  openLayer({
    kind: "track",
    target: {
      kind: "queue",
      title: e.title,
      subtitle: e.author,
      thumbnail: e.thumbnail,
      videoId: e.videoId,
      queue: { index: e.index, sourceIndex: e.sourceIndex, source: e.source, videoId: e.videoId },
    },
  });
}
