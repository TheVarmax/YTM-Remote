import { Disc3, ListEnd, ListPlus, Play, Trash2 } from "lucide-react";
import { useApp } from "../lib/store";
import { run, toast } from "../lib/toast";
import { closeLayer, openAlbum, type TrackTarget } from "../lib/ui";
import { Artwork, PlaylistTile } from "./Artwork";
import { Sheet } from "./Sheet";

/** Context menu for a track, album, playlist or queue entry. Only actions the Companion API supports are shown. */
export function TrackSheet({ target }: { target: TrackTarget }) {
  const app = useApp();
  const queueEdit = app.status?.queueEditSupported !== false && !!app.player?.queue;
  const t = target;
  const playable = !!(t.videoId || t.playlistId);

  const act = async (fn: () => Promise<{ ok: boolean }>, done: string) => {
    closeLayer();
    const r = await fn();
    if (r.ok) toast(done);
  };

  // queueAdd needs exactly one id: tracks use the videoId, albums/playlists their playlistId.
  const addTarget = t.videoId ? { videoId: t.videoId } : t.playlistId ? { playlistId: t.playlistId } : null;

  return (
    <Sheet
      label={`Actions for ${t.title}`}
      head={
        <div className="sheet-head">
          {t.kind === "playlist" && !t.thumbnail ? <PlaylistTile title={t.title} className="sheet-art" /> : <Artwork src={t.thumbnail} className="sheet-art" />}
          <div className="sheet-head-text">
            <div className="sheet-title">{t.title}</div>
            {t.subtitle && <div className="sheet-sub">{t.subtitle}</div>}
          </div>
        </div>
      }
    >
      <div className="sheet-actions">
        {t.queue ? (
          <>
            <SheetAction
              icon={<Play />}
              label="Play now"
              onClick={() =>
                void act(() => run({ type: "playQueueIndex", index: t.queue!.index, videoId: t.queue!.videoId }), "Playing")
              }
            />
            {t.queue.source === "items" && queueEdit && (
              <SheetAction
                icon={<Trash2 />}
                label="Remove from queue"
                onClick={() =>
                  void act(() => run({ type: "queueRemove", index: t.queue!.sourceIndex, videoId: t.queue!.videoId }), "Removed from queue")
                }
              />
            )}
          </>
        ) : (
          playable && (
            <>
              <SheetAction
                icon={<Play />}
                label={t.kind === "album" || t.kind === "playlist" ? "Play" : "Play now"}
                onClick={() =>
                  void act(() => run({ type: "changeVideo", ...(t.videoId ? { videoId: t.videoId } : {}), ...(t.playlistId ? { playlistId: t.playlistId } : {}) }), "Playing on your PC")
                }
              />
              {queueEdit && addTarget && (
                <>
                  <SheetAction icon={<ListPlus />} label="Play next" onClick={() => void act(() => run({ type: "queueAdd", ...addTarget, position: "next" }), "Will play next")} />
                  <SheetAction icon={<ListEnd />} label="Add to queue" onClick={() => void act(() => run({ type: "queueAdd", ...addTarget, position: "end" }), "Added to queue")} />
                </>
              )}
            </>
          )
        )}
        {t.albumId && (
          <SheetAction
            icon={<Disc3 />}
            label="Go to album"
            onClick={() => openAlbum({ type: "album", title: albumTitle(t), subtitle: t.subtitle, thumbnail: t.thumbnail, albumId: t.albumId! })}
          />
        )}
      </div>
      {!queueEdit && !t.queue && playable && (
        <p className="sheet-note">Adding to the queue needs YouTube Music Desktop 2.1 or newer and something playing.</p>
      )}
    </Sheet>
  );
}

function SheetAction(props: { icon: React.ReactNode; label: string; onClick: () => void }) {
  return (
    <button className="sheet-action" onClick={props.onClick}>
      <span className="sheet-action-icon" aria-hidden>
        {props.icon}
      </span>
      {props.label}
    </button>
  );
}

/** The album page title: the album's own name when the menu is for an album, else "Album". */
function albumTitle(t: TrackTarget): string {
  return t.kind === "album" ? t.title : (t.albumTitle ?? "Album");
}
