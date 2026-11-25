import type { AlbumDetails, BridgeStatus, ClientCommand, CommandResult, PlayerSnapshot, PlaylistsSnapshot } from "../shared/protocol";

export interface PlayerEvents {
  state: [PlayerSnapshot | null];
  status: [BridgeStatus];
  playlists: [PlaylistsSnapshot];
}

/** Embedded YouTube Music player as seen by the local phone server. */
export interface PlayerBridge {
  status: BridgeStatus;
  state: PlayerSnapshot | null;
  playlists: PlaylistsSnapshot;
  start(): Promise<void>;
  stop(): Promise<void>;
  requestResync(): void;
  sendCommand(command: ClientCommand): Promise<CommandResult>;
  refreshPlaylists(): Promise<CommandResult>;
  browseAlbum(albumId: string): Promise<AlbumDetails>;
  browsePlaylist(playlistId: string): Promise<AlbumDetails>;
  on<K extends keyof PlayerEvents>(event: K, listener: (...args: PlayerEvents[K]) => void): unknown;
}
