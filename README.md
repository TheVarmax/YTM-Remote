# YTM Remote

Control YouTube Music on your Windows PC from an iPhone or Android phone. Audio plays on the PC. The remote opens in your phone’s browser over your local network.

[Download the latest release](https://github.com/TheVarmax/YTM-Remote/releases/latest) · Windows 10 (2004 or later) and Windows 11, x64

## Get started

1. Run **YTM-Remote-2.1.0-Setup-x64.exe**. On a trusted home network, leave the firewall option selected and approve the Windows prompt if it appears.
2. Open **YTM Remote** and sign in to **YouTube Music** on the PC.
3. Connect both devices to the same local network. In **Control centre → Overview**, scan the QR code with your phone or enter the displayed address in its browser.
4. Name your phone, compare the pairing codes and approve the request on the PC.

Keep the app running in the system tray while you listen. You can enable **Start with Windows** in **Settings** and revoke phone access under **Devices**. Installing over an existing copy keeps your settings and paired phones.

## Use the remote

- **Playback** — Tap the mini player to expand it. Swipe the cover sideways to skip tracks, swipe up for the queue or swipe down to collapse the player. Drag the sliders to seek or change the PC player’s volume.
- **Library** — Browse albums, saved playlists, Liked Music and listening history. Open a playlist to choose a track or play it in order.
- **Search** — Search the queue, playlists and history locally. To search the YouTube Music catalog, enable **Music search** under **Settings → Phones** on the PC. This optional feature uses an unofficial public endpoint and is off by default.
- **Lock screen** — Tap the remote while music plays to activate system playback controls in supported browsers. A silent audio loop may interrupt other audio on your phone. Disable **Lock screen controls** in the phone’s settings within YTM Remote to stop it. Background updates depend on the browser and OS.

### Add to your Home Screen

On iPhone, open the remote in Safari and select **Share → Add to Home Screen**. On Android, open the Chrome menu and select **Add to Home screen**. Approve a new pairing request if prompted.

## Troubleshooting

| Problem | What to check |
| --- | --- |
| The QR link won't open | Check that both devices are on the same network. Guest Wi-Fi and VPNs may block access. Scan the current QR code after switching networks. |
| Windows Firewall blocks the phone | On a trusted home network, check that Windows uses the **Private** profile. In **Control centre → Overview**, select **Check firewall**, then **Repair firewall** if the rule is missing. The rule only allows the app on the local subnet. |
| The phone asks you to sign in | Sign in on the **YouTube Music** tab on the PC and wait for the page to load. |
| Library tracks fail to load | Check that the playlist opens in the **YouTube Music** tab, then tap **Try again** on the phone. |

The default port is `8765`. If it is busy, the app tries the next nine ports. The QR code always shows the active address. Choose a network adapter under **Settings** → **Phones** or change the port under **Settings** → **Advanced**.

Phone access uses HTTP by default. Use it on a trusted local network. Settings, paired devices, and listening history live under `%APPDATA%\YTMRemote`. Logs and the browser profile for your Google session live under `%LOCALAPPDATA%\YTMRemote`. The app uses that session through the embedded page without reading or exporting your Google credentials or cookies.

## Develop and build

Use Node.js 24 LTS x64, npm 11, PowerShell 7, and Inno Setup 7 for the installer. If Inno Setup is installed elsewhere, set `YTMR_ISCC` to the path to `ISCC.exe`.

```powershell
npm ci
npm run app
```

The development app uses its own browser profile. Sign in on its **YouTube Music** tab to try account features. For development settings, see `.env.example`. The WebStorm run configurations are in `.run/`.

| Command | Result |
| --- | --- |
| `npm run app` or `npm run dev` | Build and run the Electron app with its phone server |
| `npm run build` | Build the web UI and the Electron main process |
| `npm run check` | Check types and lint, then run local tests |
| `npm run package` | Build the portable app in `release/YTMRemote` |
| `npm run installer` | Build the Windows installer and its SHA-256 checksum in `release/` |

Builds are unsigned by default. To sign locally, set `YTMR_SIGN_CERT_SHA1` to your code-signing certificate thumbprint and set `YTMR_SIGNTOOL` if SignTool is outside your PATH.

- `src/electron/` manages the desktop window, the embedded page and player adapter, and the tray.
- `src/server/` runs in Electron and handles phone pairing, live updates, library parsing, and local history.
- `web/` contains the mobile remote and the **Control centre**.
- `scripts/windows/` builds the portable app and the installer.
