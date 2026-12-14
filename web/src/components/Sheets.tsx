import { useState } from "react";
import { ListEnd, ListPlus, Play } from "lucide-react";
import { parseYouTubeLink } from "../../../src/shared/protocol";
import { health } from "../lib/health";
import { mediaEnabled, setMediaEnabled, supportsMedia } from "../lib/phoneMedia";
import { unpair, useApp } from "../lib/store";
import { setTheme, useTheme, type ThemePref } from "../lib/theme";
import { run, toast } from "../lib/toast";
import { closeLayer } from "../lib/ui";
import { HomeScreen } from "./HomeScreen";
import { Sheet } from "./Sheet";

export function SettingsSheet() {
  const app = useApp();
  const h = health(app);
  const theme = useTheme();
  const [confirmUnpair, setConfirmUnpair] = useState(false);
  const [media, setMedia] = useState(mediaEnabled);
  return (
    <Sheet label="Settings" className="settings-sheet" head={<h2 className="sheet-heading">Settings</h2>}>

      <div className="set-group">
        <div className="set-label">Appearance</div>
        <div className="segmented" role="radiogroup" aria-label="Theme">
          {(["dark", "light", "system"] as ThemePref[]).map(t => (
            <button key={t} role="radio" aria-checked={theme === t} className={theme === t ? "on" : ""} onClick={() => setTheme(t)}>
              {t === "dark" ? "Dark" : t === "light" ? "Light" : "Auto"}
            </button>
          ))}
        </div>
      </div>

      <div className="set-group">
        <label className="media-option">
          Lock screen controls
          <input type="checkbox" checked={supportsMedia && media} disabled={!supportsMedia}
            onChange={e => { setMedia(e.target.checked); setMediaEnabled(e.target.checked); }} />
        </label>
        <p className="sheet-note">{supportsMedia
          ? "Tap the remote while music plays to show the track on your lock screen. A silent loop may pause other phone audio. Music stays on your PC."
          : "This browser does not offer media controls here. Try a trusted HTTPS connection."}</p>
      </div>

      <div className="set-group">
        <div className="set-label">Connection</div>
        <dl className="set-list">
          <dt>Your PC</dt>
          <dd>
            <span className={`conn-dot inline ${app.conn === "connected" ? "ok" : app.conn === "disconnected" ? "bad" : "warn"}`} />
            {app.conn === "connected" ? "Connected" : app.conn === "disconnected" ? "Offline" : "Connecting"}
          </dd>
          <dt>YouTube Music</dt>
          <dd>
            <span className={`conn-dot inline ${h.tone}`} />
            {h.label}
          </dd>
          <dt>This device</dt>
          <dd>{app.deviceName ?? "—"}</dd>
          {app.version && (
            <>
              <dt>YTM Remote</dt>
              <dd>{app.version}</dd>
            </>
          )}
        </dl>
        {app.insecure && <p className="sheet-note">The connection is not encrypted (HTTP). Use YTM Remote only on your home network.</p>}
        <HomeScreen className="sheet-note" />
      </div>

      <div className="set-group">
        {confirmUnpair ? (
          <div className="confirm-row">
            <span>Disconnect this device? You'll need to allow it on the PC again.</span>
            <div className="btn-row">
              <button className="btn" onClick={() => setConfirmUnpair(false)}>
                Cancel
              </button>
              <button className="btn danger" onClick={() => void unpair()}>
                Disconnect
              </button>
            </div>
          </div>
        ) : (
          <button className="btn danger-ghost wide" onClick={() => setConfirmUnpair(true)}>
            Disconnect this device
          </button>
        )}
      </div>
      <p className="sheet-note">
        Media controls on the lock screen are not available: music plays on your PC, not on this phone.
      </p>
    </Sheet>
  );
}

export function LinkSheet() {
  const app = useApp();
  const h = health(app);
  const [link, setLink] = useState("");
  const [error, setError] = useState<string | null>(null);
  const queueEdit = !h.stale && !!app.player?.queue?.entries.length;

  const go = async (mode: "play" | "next" | "end") => {
    const parsed = parseYouTubeLink(link);
    if ("error" in parsed) return setError(parsed.error);
    const target = parsed.videoId ? { videoId: parsed.videoId } : { playlistId: parsed.playlistId! };
    const r = mode === "play" ? await run({ type: "changeVideo", ...parsed }) : await run({ type: "queueAdd", ...target, position: mode });
    if (r.ok) {
      toast(mode === "play" ? "Playing on your PC" : mode === "next" ? "Will play next" : "Added to queue");
      closeLayer();
    }
  };

  return (
    <Sheet label="Play from a link" head={<h2 className="sheet-heading">Play from a link</h2>}>
      <p className="sheet-note">Paste a YouTube or YouTube Music link to a song, video or playlist.</p>
      <form
        className="link-form"
        onSubmit={e => {
          e.preventDefault();
          void go("play");
        }}
      >
        <input
          className="text-input"
          type="url"
          inputMode="url"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="https://music.youtube.com/watch?v=…"
          value={link}
          onChange={e => {
            setLink(e.target.value);
            setError(null);
          }}
          aria-label="Link"
        />
        {error && <p className="error-text">{error}</p>}
        <div className="btn-row">
          <button className="btn primary" type="submit" disabled={h.stale || !link.trim()}>
            <Play aria-hidden /> Play
          </button>
          {queueEdit && (
            <>
              <button className="btn" type="button" disabled={h.stale || !link.trim()} onClick={() => void go("next")}>
                <ListPlus aria-hidden /> Next
              </button>
              <button className="btn" type="button" disabled={h.stale || !link.trim()} onClick={() => void go("end")}>
                <ListEnd aria-hidden /> Queue
              </button>
            </>
          )}
        </div>
      </form>
    </Sheet>
  );
}
