# beast

<img src="public/app-icon.png" alt="Beast app icon" width="72" align="right">

**lightweight, user-focused, local-first Windows home/dashboard for everything you need. (with expansion planned)**

**(!!) VERY UNPOLISHED AND UNFINISHED PROJECT, POSSIBLE COMPLETE OVERHAULS IN THE FUTURE. IF YOU HAVE ANY ISSUES FEEL FREE TO MESSAGE ME ON DISCORD @EQUIVALENTEXCHANGE. OR AT MY EMAIL eyeswidecreativity@gmail.com (!!)**

[**Download latest stable build**](https://github.com/earlybird-debug/beast/releases/download/v0.3.5/beast_0.3.5_x64-setup.exe) · [Getting started](#getting-started) · [Screenshots](#screenshots) · [All releases](https://github.com/earlybird-debug/beast/releases)

![Windows 10/11 x64](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-29335c) ![MIT license](https://img.shields.io/badge/license-MIT-29335c) ![Latest release v0.3.5](https://img.shields.io/badge/release-v0.3.5-29335c)

![beast home screen with custom opening shelves and optional panels](docs/assets/screenshots/home.jpg?v=2)

beast is a desktop app and local web app for organizing and saving your thoughts for later, accessing all your peripherals, managing your agents, listening to music, keeping your library on your own computer, and more. There is no account, no cloud sync, and no telemetry. (no i have no need nor care for your personal info bruh)

## Screenshots

| Library | Collections |
| --- | --- |
| ![beast library with opening shelves, filters, and saved cards](docs/assets/screenshots/library.jpg) | ![beast collections with cover previews and item counts](docs/assets/screenshots/collections.jpg) |
| **Inbox** | **Listening** |
| ![beast inbox with sample captures waiting for review](docs/assets/screenshots/inbox.jpg) | ![beast Listening view with a synthetic demo playlist and queue](docs/assets/screenshots/listening-demo.jpg) |

The screenshots use a temporary sample library with generated cover art, including the Listening image, which uses synthetic demo playlists, tracks, and queue items. Live Spotify playback is explained below and in [docs/SPOTIFY.md](docs/SPOTIFY.md).

## What Beast does

- **Capture quickly.** Save links, images, and thoughts from the app, a keyboard shortcut, or the clipboard.
- **Keep a library you can browse.** Group items into collections, pin favorites, search notes and tags, and use opening shelves for the things you return to most.
- **Review without losing context.** Inbox keeps new captures together; open an item to edit its title, note, tags, collection, and cover.
- **Bring your desktop into one place.** Games & Apps keeps a local catalog, Devices shows audio and peripheral status with explicit audio controls, and Reminders keeps dated reminders and timers while Beast is running.
- **Make it yours.** Choose a top bar or sidebar, reorder and hide pages, pick an accent, adjust covers, choose from 20 label fonts, and preview optional seasonal and button styles.
- **Listen to your music.** Demo data works offline. On Windows desktop, connect your own Spotify Developer app to play Spotify inside Beast, edit playlists, and manage Liked Songs, or index and play local music folders. **Spotify has not reviewed or approved Beast**; live Spotify features are unofficial and need your own Client ID. Spotify's five-user limit applies per Developer app Client ID, not to Beast overall. See [docs/SPOTIFY.md](docs/SPOTIFY.md).
- **Keep your data local.** Export a backup, import one with a safety copy, or use automatic snapshots. Files live in a plain local data folder.
- **more unlisted and more in the future** (features prioritized right now will be email integration, sound effects, and possible ui redesign.)

## Install

### Windows desktop app

The latest stable release is **v0.3.5**.

1. Open [Releases](https://github.com/earlybird-debug/beast/releases) or use the [direct installer link](https://github.com/earlybird-debug/beast/releases/download/v0.3.5/beast_0.3.5_x64-setup.exe).
2. Download `beast_0.3.5_x64-setup.exe` and run it.
3. Launch **beast** from the Start Menu or Windows Search.

The installer is unsigned, so Windows SmartScreen may show a warning on first launch. The updater signature is separate from Windows code signing.

beast installs for the current user and stores data in `%LOCALAPPDATA%\com.beast.desktop\data`. Existing data is kept across updates. The desktop app can check for signed updates from **Settings → Updates**.

Portable copies do not add a Start Menu shortcut automatically. Add one with:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\portable-shortcut.ps1 -PortableDir "C:\path\to\portable"
```

Add `-Remove` to remove it.

### Browser version (NON-FUNCTIONAL AT THE MOMENT)

You need Node.js 20 or newer. The browser app has no npm runtime dependencies.

```bash
npm start
```

Open <http://127.0.0.1:4173>. Use another port with `PORT=4180 npm start`. The server binds to loopback only, and API requests reject cross-site browser origins.

## Getting started

1. **Capture something.** Press `C` in the app or use **Capture** to save a link, thought, or image. `Ctrl+V` pastes an image on the Image tab.
2. **Open a shelf or collection.** Home starts with five opening shelves. Click one to see its collection, or assign a collection from its menu.
3. **Review the Inbox.** Use `J` / `K` or the arrow keys to move, `X` to select, `R` to mark reviewed, and `Enter` to open.
4. **Search and filter.** Library searches titles, notes, tags, sources, and URLs. Sort, filter by type or status, or open a collection.
5. **Make it yours.** Open **Settings** for navigation, appearance, label fonts, shortcuts, modules, integrations, data, and updates.

Desktop shortcuts include `Ctrl+Alt+Space` for the command palette and `Ctrl+Alt+C` for quick capture. Closing the window with **X** hides Beast in the tray by default; choose **Quit** from the tray menu to fully exit. You can change this in **Settings → Close to tray**.

## Where your data lives

| Version | Data folder |
| --- | --- |
| Windows desktop | `%LOCALAPPDATA%\com.beast.desktop\data` |
| Browser | `data/` in the project folder |

The folder contains your library (`library.json`), projects and hub data (`hub.json`), uploads, launcher entries and media, reminders, backups, and optional app icon files. Optional third-party keys such as a Steam Web API key are kept in **Windows Credential Manager** on desktop, not in backups or library files.

## Privacy and network use

- Your library, uploads, snapshots, reminders, and settings stay local. Beast has no accounts, analytics, or telemetry.
- The desktop app runs a local server on loopback. It is not designed to be exposed to a network.
- Link previews ask the linked site for title, description, and preview image. Discovery sends search terms to Safebooru, Openverse, and, only if configured, Pinterest or Unsplash.
- Steam requests happen only when you press **Fetch** or **Refresh**, using your own key and SteamID64. Results stay in memory for the session.
- The updater contacts the configured GitHub Releases endpoint only when you click **Check for updates** and verifies the package signature before installing.
- Spotify requests happen only after you save your own Spotify Developer app Client ID and use Listening. Your Spotify refresh token stays in Windows Credential Manager; Soloist is optional and not bundled. **Spotify has not reviewed or approved Beast.** Spotify's five-user limit applies per Developer app Client ID, not to Beast overall. See [docs/SPOTIFY.md](docs/SPOTIFY.md).
- **Email stays a plan only.** The Email page sends nothing and keeps **Connect** disabled. See [docs/EMAIL.md](docs/EMAIL.md).

For security reporting, see [SECURITY.md](SECURITY.md). For device limits, see [docs/DEVICES.md](docs/DEVICES.md). For Spotify setup and limits, see [docs/SPOTIFY.md](docs/SPOTIFY.md). For updater details, see [docs/UPDATER.md](docs/UPDATER.md).

## Known limitations

- **Windows desktop first.** The packaged app targets Windows 10/11 x64. The browser version runs with Node.js 20+.
- **Unsigned installer.** Windows SmartScreen may warn until the installer is code-signed.
- **Device control is limited.** Direct control covers Windows audio endpoint volume/mute and saved audio profiles. Other devices show **Status only**, **Requires manufacturer software**, or **Unsupported** with links to the right Windows or manufacturer settings. See [docs/DEVICES.md](docs/DEVICES.md).
- **Steam is optional and needs your own credentials.** Private profiles and friend lists can hide data.
- **Game discovery is local and limited.** Beast checks Start Menu shortcuts and recognized Steam and Epic locations only; add other games or apps manually.
- **Reminders run while Beast is running**, including hidden in the tray. **Quit** stops them; due reminders are handled at next launch.
- **Global shortcuts are desktop-only.** Browser mode falls back to window shortcuts.
- **Workflows are not a shell.** They open apps/games, folders, or links only.
- **Email is not connected.** See [docs/EMAIL.md](docs/EMAIL.md).
- **Spotify Listening is unofficial and needs your own Client ID.** Spotify has not reviewed or approved Beast. Live playback needs the Windows desktop app and Spotify Premium. Spotify's five-user limit applies per Spotify Developer app Client ID, not to Beast overall: each app can be used by its owner plus up to five other Spotify users, and each person can create their own app. Do not present Beast as an approved Spotify app. See [docs/SPOTIFY.md](docs/SPOTIFY.md).
- **Local files stay on your PC.** Beast indexes only folders you choose and does not upload, sync, or convert local audio.

## Build from source

Requirements: Node.js 20+, Rust stable with a C linker for your Windows target, and the Tauri CLI installed by `npm --prefix desktop install`.

```bash
npm --prefix desktop install
npm run desktop:build
```

`npm run desktop:build` creates the desktop executable and NSIS installer under `desktop/src-tauri/target/release/`. `npm run desktop:exe` builds only the executable. See [desktop/README.md](desktop/README.md) for packaging and permission details.

```bash
npm run check   # syntax-check server and browser modules
npm start       # browser version on http://127.0.0.1:4173
```

## Project layout

```text
server.js              local server, storage, API, backups, hub data
discovery.js           discovery taxonomy, interpretation, ranking
public/                browser UI, styles, modules, fonts, icons
desktop/               Tauri desktop wrapper and runtime staging
docs/                  user guides and screenshots
USER_CHANGELOG.md      short user release notes
LICENSE                MIT license for source code
NOTICE                 third-party assets, licenses, and device notes
```

## Credits and license

Source code is released under the [MIT License](LICENSE). Bundled fonts are under the SIL Open Font License 1.1; see [public/fonts/LICENSES.md](public/fonts/LICENSES.md) and [NOTICE](NOTICE). The Beast application icon and welcome symbol are custom artwork not covered by the MIT license. Tauri, Node.js, and the other dependencies keep their own licenses; see [NOTICE](NOTICE).
