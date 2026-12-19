# hera

<img src="public/app-icon.png" alt="Hera app icon" width="72" align="right">

**lightweight, user-focused, local-first Windows home/dashboard for everything you need. (with expansion planned)**

**(!!) VERY UNPOLISHED AND UNFINISHED PROJECT, POSSIBLE COMPLETE OVERHAULS IN THE FUTURE. IF YOU HAVE ANY ISSUES FEEL FREE TO MESSAGE ME ON DISCORD @EQUIVALENTEXCHANGE. OR AT MY EMAIL eyeswidecreativity@gmail.com (!!)**

*also down to see how you guys customize your __hera__, feel free to send screenshots*

[**Download latest stable build**](https://github.com/earlybird-debug/hera/releases/download/v0.3.8/hera_0.3.8_x64-setup.exe) · [Getting started](#getting-started) · [Screenshots](#screenshots) · [All releases](https://github.com/earlybird-debug/hera/releases)

![Windows 10/11 x64](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-29335c) ![MIT license](https://img.shields.io/badge/license-MIT-29335c) ![Latest release v0.3.8](https://img.shields.io/badge/release-v0.3.8-29335c)

![hera home screen with custom opening shelves and optional panels](docs/assets/screenshots/home.jpg?v=4)

hera is a desktop app and local web app for organizing and saving your thoughts for later, accessing all your peripherals, managing your agents, listening to music, keeping your library on your own computer, and more. There is no account, no cloud sync, and no telemetry. (no i have no need nor care for your personal info bruh)

## Screenshots

| Library | Collections |
| --- | --- |
| ![hera library with opening shelves, filters, and saved cards](docs/assets/screenshots/library.jpg?v=2) | ![hera collections with cover previews and item counts](docs/assets/screenshots/collections.jpg?v=2) |
| **Inbox** | **Listening** |
| ![hera inbox with sample captures waiting for review](docs/assets/screenshots/inbox.jpg?v=2) | ![hera Listening view with a synthetic demo track and queue](docs/assets/screenshots/listening-demo.jpg?v=2) |

The home screenshot is a current Hera window; its Recent Items, Projects, and Upcoming Reminders panels use sample entries. The other screenshots use a temporary sample library with generated cover art, and the Listening image uses a synthetic demo track and queue items. Live Spotify playback is explained below and in [docs/SPOTIFY.md](docs/SPOTIFY.md).

## What Hera does

- **Capture quickly.** Save links, images, thoughts, and local files from the app or a keyboard shortcut, or capture links and text from the clipboard. File captures are copied into the local data folder (up to 50 MB each).
- **Keep a library you can browse.** Group items into collections, pin favorites, search notes and tags, and use opening shelves for the things you return to most.
- **Review without losing context.** Inbox keeps new captures together; open an item to edit its title, note, tags, collection, and cover.
- **Bring your desktop into one place.** Games & Apps keeps a local catalog, Devices shows audio and peripheral status with explicit audio controls, and Reminders keeps dated reminders and timers while Hera is running. Edit titles, notes, times, recurrence, and timer lengths; finished reminders can be deleted individually, in bulk, or cleared with Undo.
- **Read mail inside Hera.** On Windows desktop, connect Gmail and Outlook accounts with your own public OAuth client IDs, browse folders, search, read messages and conversations, save attachments on demand, keep local drafts, and send only after reviewing the message and pressing **Send email**. Read permission comes first; send permission is requested separately when you enable it. Remote images are blocked by default. **Email is a local/development feature** until Google and Microsoft provider reviews finish; see [docs/EMAIL.md](docs/EMAIL.md).
- **Make it yours.** Choose a top bar or sidebar, reorder and hide pages, pick an accent, adjust covers, choose from 20 label fonts, assign or remove in-app shortcuts (including opening shelves, Email, Reminders, and Listening), set optional Windows-wide shortcuts for the command palette and quick capture, and preview optional seasonal and button styles.
- **Listen to your music.** Demo data works offline. On Windows desktop, connect your own Spotify Developer app to play Spotify inside Hera, edit playlists, and manage Liked Songs, or index and play local music folders. Create local-only **Hera playlists** with covers, track order, and relinking for moved files; local tracks and Hera playlists never sync to Spotify, and Spotify playlists stay in Spotify. **Spotify has not reviewed or approved Hera**; live Spotify features are unofficial and need your own Client ID. Spotify's five-user limit applies per Developer app Client ID, not to Hera overall. See [docs/SPOTIFY.md](docs/SPOTIFY.md).
- **Keep your data local.** Export a streaming `.herabackup` archive (large libraries over 200 MB work without loading the whole backup into memory), import one with a safety copy, or use automatic snapshots. Backups include captured files, local Hera playlists, and the local music folder index with custom covers; local audio files stay in their folders. Files live in a plain local data folder.
- **more unlisted and more in the future** (next priorities include sound effects, finishing provider review for public Email availability, and a possible UI redesign.)

## Install

### Windows desktop app

The latest published release is **v0.3.8**. It uses the Hera name for the installer, app, and Start Menu shortcut.

1. Open [Releases](https://github.com/earlybird-debug/hera/releases) and download the latest installer.
2. Run the installer.
3. Launch the app from the Start Menu or Windows Search.

The installer is unsigned, so Windows SmartScreen may show a warning on first launch. The updater signature is separate from Windows code signing.

hera installs for the current user and stores data in `%LOCALAPPDATA%\com.hera.desktop\data`. On first launch, when the new data folder is missing or empty, hera copies local data from the old `%LOCALAPPDATA%\com.beast.desktop\data` folder and keeps the old folder in place. Existing data is kept across updates. The desktop app can check for signed updates from **Settings → Updates**.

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

Desktop shortcuts include `Ctrl+Alt+Space` for the command palette and `Ctrl+Alt+C` for quick capture. Closing the window with **X** hides Hera in the tray by default; choose **Quit** from the tray menu to fully exit. You can change this in **Settings → Close to tray**.

## Where your data lives

| Version | Data folder |
| --- | --- |
| Windows desktop | `%LOCALAPPDATA%\com.hera.desktop\data` |
| Browser | `data/` in the project folder |

The folder contains your library (`library.json`), projects and hub data (`hub.json`), uploads, captured files (`files/`), local Hera playlists (`music-playlists.json`) and their covers (`playlist-covers/`), local music index and covers, launcher entries and media, reminders, backups, and optional app icon files. Exports and snapshots include captured file contents, local Hera playlist data and covers, and the local music folder index (folders, track metadata, and custom covers, not audio files). New exports and snapshots use streaming `.herabackup` archives; older `.beastbackup` archives and `.json` backups stay readable and can still be imported. Optional third-party keys such as a Steam Web API key are kept in **Windows Credential Manager** on desktop, not in backups or library files. Email client IDs, account settings, local drafts, and optional cache also live in this folder; mailbox tokens and the optional Google Desktop client secret stay in Windows Credential Manager. See [docs/EMAIL.md](docs/EMAIL.md).

## Privacy and network use

- Your library, uploads, captured files, local playlists, snapshots, reminders, and settings stay local. Hera has no accounts, analytics, or telemetry.
- The desktop app runs a local server on loopback. It is not designed to be exposed to a network.
- Link previews ask the linked site for title, description, and preview image. Discovery sends search terms to Safebooru, Openverse, and, only if configured, Pinterest or Unsplash.
- Steam requests happen only when you press **Fetch** or **Refresh**, using your own key and SteamID64. Results stay in memory for the session.
- The updater contacts the configured GitHub Releases endpoint only when you click **Check for updates** and verifies the package signature before installing.
- Spotify requests happen only after you save your own Spotify Developer app Client ID and use Listening. Your Spotify refresh token stays in Windows Credential Manager; Soloist is optional and not bundled. **Spotify has not reviewed or approved Hera.** Spotify's five-user limit applies per Developer app Client ID, not to Hera overall. See [docs/SPOTIFY.md](docs/SPOTIFY.md).
- **Email connections are local and need your own public client IDs.** In the Windows desktop app, Gmail and Outlook use official OAuth sign-in in your system browser. Tokens and the optional Google Desktop client secret stay in Windows Credential Manager (or memory for session-only accounts); the local page never receives them. Read access is requested first, send access only when you enable it, drafts and cache stay on this PC, remote images are blocked by default, and nothing goes to a hera cloud or AI service. A public release must still complete Google and Microsoft provider review and security requirements; see [docs/EMAIL.md](docs/EMAIL.md).

For security reporting, see [SECURITY.md](SECURITY.md). For device limits, see [docs/DEVICES.md](docs/DEVICES.md). For Spotify setup and limits, see [docs/SPOTIFY.md](docs/SPOTIFY.md). For updater details, see [docs/UPDATER.md](docs/UPDATER.md).

## Known limitations

- **Windows desktop first.** The packaged app targets Windows 10/11 x64. The browser version runs with Node.js 20+.
- **Unsigned installer.** Windows SmartScreen may warn until the installer is code-signed.
- **Device control is limited.** Direct control covers Windows audio endpoint volume/mute and saved audio profiles. Other devices show **Status only**, **Requires manufacturer software**, or **Unsupported** with links to the right Windows or manufacturer settings. See [docs/DEVICES.md](docs/DEVICES.md).
- **Steam is optional and needs your own credentials.** Private profiles and friend lists can hide data.
- **Game discovery is local and limited.** Hera checks Start Menu shortcuts and recognized Steam and Epic locations only; add other games or apps manually.
- **Reminders run while Hera is running**, including hidden in the tray. **Quit** stops them; reminders that came due while Hera was closed are marked at next launch with a banner and one grouped desktop notification. Choose a custom snooze length from 1 to 1440 minutes (default 10). Editing a reminder's time replaces the old schedule, and finished-reminder Undo is available briefly after deletion.
- **Global shortcuts are desktop-only.** Browser mode falls back to window shortcuts.
- **Workflows are not a shell.** They open apps/games, folders, or links only.
- **Email is local/development and needs your own OAuth client IDs; provider review is pending.** Gmail and Outlook connections work in the Windows desktop app after you add public client IDs in Email → Connection setup. Some Google Desktop app clients also need their Desktop client secret, which Hera stores only in Windows Credential Manager. Google Testing refresh tokens expire after 7 days; if Google shows **Access blocked** or **403 access_denied**, add the sign-in account under Google Auth Platform → Audience → Test users in the same project as the Client ID. Some Microsoft work/school tenants need admin approval, outgoing attachments and provider-side drafts are not supported, and public distribution needs Google restricted-scope verification and security assessment plus Microsoft registration/privacy requirements. See [docs/EMAIL.md](docs/EMAIL.md).
- **Spotify Listening is unofficial and needs your own Client ID.** Spotify has not reviewed or approved Hera. Live playback needs the Windows desktop app and Spotify Premium. Spotify's five-user limit applies per Spotify Developer app Client ID, not to Hera overall: each app can be used by its owner plus up to five other Spotify users, and each person can create their own app. See [docs/SPOTIFY.md](docs/SPOTIFY.md).
- **Local files stay on your PC.** Hera indexes only folders you choose and does not upload, sync, or convert local audio. Hera local playlists contain only local files; they are separate from Spotify playlists and never sync to Spotify. Drag and drop playlist tracks to reorder them, and relink a track from Listening if its file moves or is absent from the library. Backups include local Hera playlists, their covers, and the local music folder index with custom covers, but local audio files stay in your folders. After restoring on another PC or a fresh data folder, add your music folders again or relink missing tracks (track IDs are based on file paths) so playlist references resolve. File captures are limited to 50 MB each and open as downloads, not inline previews. Backups include captured file contents, so large collections can make backups big; streaming `.herabackup` archives are accepted up to 4 GB (8 GB uncompressed), while older JSON imports stay limited to 200 MB.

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
server.js              local server entrypoint
server/                server modules (API, backups, reminders, playlists, ...)
backup-archive.js      streaming .herabackup archive reader/writer
discovery.js           discovery taxonomy, interpretation, ranking
public/                browser UI, styles, modules (including email/ and listening/), fonts, icons
desktop/               Tauri desktop wrapper and runtime staging
docs/                  user guides and screenshots
USER_CHANGELOG.md      short user release notes
LICENSE                MIT license for source code
NOTICE                 third-party assets, licenses, and device notes
```

## Credits and license

Source code is released under the [MIT License](LICENSE). Bundled fonts are under the SIL Open Font License 1.1; see [public/fonts/LICENSES.md](public/fonts/LICENSES.md) and [NOTICE](NOTICE). The Hera application icon and welcome symbol are custom artwork not covered by the MIT license. Tauri, Node.js, and the other dependencies keep their own licenses; see [NOTICE](NOTICE).
