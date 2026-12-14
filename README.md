<p align="center">
  <img src="web/public/icon-192.png" width="96" height="96" alt="YTM Remote icon" />
</p>

<h1 align="center">YTM Remote</h1>

<p align="center"><strong>Your PC plays the music. Your phone is the remote.</strong></p>

<p align="center">
  Play YouTube Music in a dedicated Windows app and control it from your iPhone or Android browser over your local network. Audio stays on the PC.
</p>

<p align="center">
  <a href="https://github.com/TheVarmax/YTM-Remote/releases/latest"><img alt="Download the latest Windows release" src="https://img.shields.io/badge/Download-Windows_x64-ff4e6a?style=flat-square&logo=github&logoColor=white" /></a>
  <a href="https://github.com/TheVarmax/YTM-Remote/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/TheVarmax/YTM-Remote?style=flat-square" /></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" /></a>
</p>

---

## At a glance

| Feature | What you can do from your phone |
| --- | --- |
| **Now playing** | Play, pause, skip, seek, and adjust the PC player's volume. Swipe the artwork to skip tracks or swipe up to see the queue. |
| **Your library** | Browse albums, saved playlists, Liked Music, and listening history. Pick a track or start a playlist in order. |
| **Search** | Find tracks in your queue, playlists, or history. Catalog search is optional and off by default. |
| **Lock screen controls** | Use system playback controls in supported browsers, without switching back to the remote. |
| **QR pairing** | Scan a code and approve the connection on your PC. No separate mobile app to install. |

## Get started

**You'll need:** Windows 10 (version 2004 or later) or Windows 11, x64, and both devices on the same trusted local network.

1. [Download the latest release](https://github.com/TheVarmax/YTM-Remote/releases/latest) and run the Windows installer. On a trusted home network, leave the firewall option selected and approve the Windows prompt if it appears.
2. Open **YTM Remote** on your PC and sign in on the **YouTube Music** tab.
3. In **Control centre > Overview**, scan the QR code with your phone or enter the displayed address in its browser.
4. Name your phone, compare the pairing codes, and approve the request on the PC.

Keep YTM Remote running in the system tray while you listen. You can enable **Start with Windows** in **Settings** and remove a paired phone under **Devices**. Installing over an existing copy keeps your settings and paired phones.

### Put the remote on your home screen

- **iPhone:** In Safari, tap **Share > Add to Home Screen**.
- **Android:** In Chrome, open the menu and tap **Add to Home screen**.

Approve a new pairing request if prompted.

## Good to know

- **Lock screen controls:** Tap the remote while music plays to activate them on supported browsers. The remote uses a silent audio loop that may interrupt other audio on your phone. You can turn it off under **Lock screen controls** in the phone remote. Background updates depend on the browser and OS.
- **Catalog search:** Enable **Music search** under **Settings > Phones** on the PC. This optional feature uses an unofficial public endpoint.
- **Local access:** The remote uses HTTP by default. Use it on a trusted local network. The app uses your Google session through the embedded page without reading or exporting your Google credentials or cookies.

## Troubleshooting

| Problem | What to check |
| --- | --- |
| The QR link won't open | Make sure both devices are on the same network. Guest Wi-Fi and VPNs may block access. Scan the current QR code after switching networks. |
| Windows Firewall blocks the phone | On a trusted home network, check that Windows is using the **Private** profile. In **Control centre > Overview**, select **Check firewall**, then **Repair firewall** if the rule is missing. The rule only allows the app on the local subnet. |
| The remote asks you to sign in | Sign in on the **YouTube Music** tab on the PC and wait for it to load. |
| Library tracks fail to load | Check that the playlist opens on the **YouTube Music** tab, then tap **Try again** on the phone. |

The default port is `8765`. If it's busy, the app tries the next nine ports. The QR code always shows the active address. Choose a network adapter under **Settings > Phones** or a port under **Settings > Advanced**.

Still stuck? [Open an issue](https://github.com/TheVarmax/YTM-Remote/issues). Include your Windows version, phone browser, and what you tried. Leave pairing codes and account details out.

## Develop and build

Use Node.js 24 LTS x64, npm 11, PowerShell 7, and Inno Setup 7 for the installer. If Inno Setup is installed elsewhere, set `YTMR_ISCC` to the path to `ISCC.exe`.

```powershell
npm ci
npm run app
```

| Command | Result |
| --- | --- |
| `npm run app` or `npm run dev` | Build and run the Electron app with its phone server |
| `npm run build` | Build the web UI and the Electron main process |
| `npm run check` | Check types and lint, then run local tests |
| `npm run package` | Build the portable app in `release/YTMRemote` |
| `npm run installer` | Build the Windows installer and SHA-256 checksum in `release/` |

The development app uses a separate browser profile. See [`.env.example`](.env.example) for settings and [`.run/`](.run/) for WebStorm run configurations. Builds are unsigned by default. To sign locally, set `YTMR_SIGN_CERT_SHA1` and, if needed, `YTMR_SIGNTOOL`.

<details>
<summary>Project layout and local data</summary>

- `src/electron/`: desktop window, embedded player, and system tray.
- `src/server/`: phone pairing, live updates, library parsing, and local history.
- `web/`: mobile remote and Windows Control centre.
- `scripts/windows/`: portable package and Windows installer.
- `%APPDATA%/YTMRemote`: settings, paired devices, and listening history.
- `%LOCALAPPDATA%/YTMRemote`: logs and browser profile.

</details>

## License

[MIT](LICENSE). YTM Remote is an independent project and is not affiliated with YouTube or Google.
