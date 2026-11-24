# YTM Remote

Control [YouTube Music Desktop](https://github.com/ytmdesktop/ytmdesktop) from your phone over your home network. Music plays on your Windows PC.

- Play or pause, skip tracks, seek, and adjust playback volume.
- Browse your queue, playlists, and listening history. Available queue actions depend on your version of YouTube Music Desktop.
- Pair your phone with a QR code and manage device access from the PC.
- Keep YTM Remote running in the Windows tray and optionally launch it at sign-in.

## Install on Windows

Run `YTM-Remote-2.0.0-Setup-x64.exe`, then open **YTM Remote** from the Start menu. This internal test build supports Windows 10 version 1903 or later and Windows 11 on x64 PCs.

YTM Remote requires .NET Framework 4.8 or later and Microsoft Edge WebView2. Setup can download WebView2 and offers to install YouTube Music Desktop 2.1.0 if either component is missing. The installer bundles Node.js.

To update, run Setup again. To uninstall, use **Settings → Apps**. Both keep your settings and paired devices. For a portable build, keep the entire `release/YTMRemote` folder together and run **YTM Remote.exe** from it.

## Connect your phone

1. In YouTube Music Desktop, go to **Settings → Integrations** and turn on **Companion server** and **Enable companion authorization**.
2. In YTM Remote, open **Overview** and click **Ask for permission**. Check that the codes match, then click **Allow** in YouTube Music Desktop.
3. Connect your phone and PC to the same network. Scan the QR code in **Overview**, or choose **Copy phone address** from the Windows tray.
4. Open the address on your phone, name the device, and send a pairing request. Compare the pairing codes and approve the request on the PC. You can revoke access later from **Devices**.
5. On iPhone, use **Share → Add to Home Screen** in Safari to get a dedicated icon. If it asks you to pair again, approve the new request on the PC.

### Music search

Search covers your queue, playlists, and listening history by default. To search the YouTube Music catalog, enable **Music search** under **Settings → Phones** on the PC. Catalog search is experimental and uses an unofficial public endpoint without Google sign-in or account cookies. For supported albums and playlists, you can select a track or use **Play** to start the collection.

## Troubleshooting

| Problem | What to check |
| --- | --- |
| The QR link won't open | Make sure both devices are on the same trusted network. Guest Wi-Fi and VPNs can block access. Scan the current QR code after a change of network, address, or port. |
| Windows Firewall blocks the phone | In the tray, choose **Allow phone access through Windows Firewall** and approve the Windows prompt. The rule covers the bridge's active TCP port on private networks and the local subnet. |
| YouTube Music Desktop appears offline | Open YouTube Music Desktop and check that its Companion server is enabled. YTM Remote reconnects automatically. |
| Playback stays at 0:00 after launch | In YouTube Music Desktop 2.1.0, disable **Continue where you left off** under **Settings → Playback**, then fully restart it. This can happen when **Pause on application launch** is also enabled. |

The default port is `8765`. If it is busy, the bridge tries the next nine ports. The QR code shows the active address. Choose the network adapter in **Settings → Phones** or change the port in **Settings → Advanced**.

Phone access uses HTTP by default, so use a trusted local network. Settings, listening history, paired devices, and the DPAPI-protected Companion token live under `%APPDATA%\YTMRemote`. Logs and WebView2 data live under `%LOCALAPPDATA%\YTMRemote`.

Some personal playlist tracks and artwork may be unavailable through Companion. iPhone lock-screen playback controls may be unavailable because the PC plays the audio.

## Develop and build

Use Node.js 24 LTS x64, npm 11, PowerShell 7, and the .NET SDK with .NET Framework 4.8 reference assemblies. Building the installer also requires [Inno Setup 7](https://jrsoftware.org/ishelp/). Set `YTMR_ISCC` to the path to `ISCC.exe` if it is installed outside the default locations.

```powershell
npm ci
npm run dev
```

Open `http://127.0.0.1:5173` for the phone UI or `http://127.0.0.1:5173/desktop.html` for the desktop UI. Use `npm run dev:mock` for a simulated Companion server. WebStorm run configurations are in `.run/`, and local settings are described in `.env.example`.

| Command | Result |
| --- | --- |
| `npm run check` | Check types, lint, and run tests |
| `npm run build` | Build the frontend and bridge |
| `npm run package` | Run checks and build the portable app in `release/YTMRemote` |
| `npm run installer` | Build `release/YTM-Remote-2.0.0-Setup-x64.exe` and its SHA-256 checksum |

Builds are unsigned by default. To sign a build, set `YTMR_SIGN_CERT_SHA1` to your code-signing certificate's thumbprint. Set `YTMR_SIGNTOOL` to the Windows SDK's SignTool path if needed.

To smoke-test the portable build, quit YTM Remote from the tray, then run `pwsh -NoProfile -File test/production.ps1` from a Windows desktop session. The test uses a separate profile while sharing the installed app's single-instance lock. Add `-LiveCompanion` to verify the real Companion connection with the existing encrypted token and `-RequireDashboard` to verify that WebView2 loads the desktop UI.

### Project layout

- `web/` contains the phone and desktop interfaces.
- `src/server/` handles Companion, phone pairing, and live player updates.
- `desktop/YtmRemote.Shell/` contains the WinForms and WebView2 app, including the tray and bridge supervisor.
- `scripts/windows/` packages the bridge, the Windows app, and the installer.
