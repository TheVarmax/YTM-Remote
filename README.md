# YTM Remote

YouTube Music for Windows with a phone remote for iPhone and Android. Your PC plays the music. Your phone controls it over your local network.

The app has two tabs. Use **YouTube Music** to sign in and play music on the PC. Use **Control centre** to pair phones, manage their access, and change settings.

From the phone you can play, pause, skip, seek, adjust volume, shuffle, repeat, and like tracks. You can also edit the queue, browse your listening history, and open saved playlists, including **Liked Music** and private playlists in your library.

## Install on Windows

Run `YTM-Remote-2.1.0-Setup-x64.exe` and open **YTM Remote** from the Start menu. This private build supports Windows 10 version 2004 or later and Windows 11 on x64 PCs.

The installer updates an existing YTM Remote installation in place and keeps your settings and paired phones. For a portable build, keep the full `release/YTMRemote` folder together and run **YTM Remote.exe** from it.

## Connect your phone

1. Open the **YouTube Music** tab and sign in to your Google account there.
2. Connect your PC and phone to the same network. Open **Control centre** → **Overview**, then scan the QR code or open the address shown there.
3. Name the phone and send a pairing request. Compare the code on both screens and approve the request on the PC. You can revoke access under **Devices**.

Keep YTM Remote running while you use the phone. You can hide it in the Windows tray and enable **Start with Windows** in **Settings**.

### Add to the Home Screen

- **iPhone**. Open the remote in Safari and use **Share** → **Add to Home Screen**. If the Home Screen app asks to pair, approve it on the PC.
- **Android**. Open the remote in Chrome and use **Add to Home screen**. Choose **Install** if offered or **Create shortcut** to open the remote in Chrome.

### Library and search

Open **Library** to see playlists from the account signed in on the PC. Tap a playlist to browse tracks, then tap a track or use **Play** to start the playlist. Saved playlists and albums use the session in the **YouTube Music** tab.

The **Search** tab searches your queue, playlists, and local history. To also search the YouTube Music catalog, enable **Music search** under **Settings** → **Phones** on the PC. This optional feature uses an unofficial public endpoint. Library browsing works with the switch off.

## Troubleshooting

| Problem | What to check |
| --- | --- |
| The QR link won't open | Check that both devices are on the same network. Guest Wi-Fi and VPNs may block access. Scan the current QR code after switching networks. |
| Windows Firewall blocks the phone | In the Windows prompt, allow **YTM Remote** on your private network. Check that Windows marks your home network as **Private**. |
| The phone asks you to sign in | Sign in in the **YouTube Music** tab on the PC and wait for the page to load. |
| Library tracks fail to load | Check that the playlist opens in the **YouTube Music** tab, then tap **Try again** on the phone. |

The default port is `8765`. If it is busy, the app tries the next nine ports. The QR code always shows the active address. Choose a network adapter under **Settings** → **Phones** or change the port under **Settings** → **Advanced**.

Phone access uses HTTP by default. Use it on a trusted local network. Settings, paired devices, and listening history live under `%APPDATA%\YTMRemote`. Logs and the browser profile for your Google session live under `%LOCALAPPDATA%\YTMRemote`. The app uses that session through the embedded page without reading or exporting your Google credentials or cookies.

## Develop and build

Use Node.js 24 LTS x64, npm 11, PowerShell 7, and Inno Setup 7 for the installer. If Inno Setup is installed elsewhere, set `YTMR_ISCC` to the path to `ISCC.exe`.

```powershell
npm ci
npm run app
```

The development app uses its own browser profile. Sign in in its **YouTube Music** tab to try account features. For development settings, see `.env.example`. The WebStorm run configurations are in `.run/`.

| Command | Result |
| --- | --- |
| `npm run app` or `npm run dev` | Build and run the Electron app with its phone server |
| `npm run build` | Build the web UI and the Electron main process |
| `npm run check` | Check types and lint, then run local tests |
| `npm run package` | Build the portable app in `release/YTMRemote` |
| `npm run installer` | Build the Windows installer and its SHA-256 checksum in `release/` |

Builds are unsigned by default. To sign locally, set `YTMR_SIGN_CERT_SHA1` to your code-signing certificate thumbprint and set `YTMR_SIGNTOOL` if SignTool is outside your PATH.

- `src/electron/` owns the Windows window, the embedded page and player adapter, and the tray.
- `src/server/` runs in Electron and handles phone pairing, live updates, library parsing, and local history.
- `web/` contains the mobile remote and the **Control centre**.
- `scripts/windows/` builds the portable app and the installer.
