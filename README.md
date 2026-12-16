# beast

beast is a calm, local-first dashboard for links, images, and passing thoughts. It keeps your library on your own computer — no account, no cloud sync, and no telemetry. (no i have no use nor care for your personal info relax) It is a Windows (no intentions for linux) desktop app with a native window, plus a pretty unpolished browser version that runs from the same local server.

***!! IF YOU HAVE ANY SUGGESTIONS/BUG REPORTS, PLEASE FEEL FREE TO MESSAGE ME ON DISCORD @equivalentexchange. !!*** 

> **Status:** version 0.2.0. The desktop installer is unsigned, so Windows SmartScreen may show a warning on first launch. See [Known limitations](#known-limitations).

## What it does (for now)

- **Capture** links, thoughts, and images. Paste a screenshot or copied image with `Ctrl+V` in the Image tab.
- **Opening shelves and collections** organize what you save. Five customizable shelves sit on Home and open a collection view with a large image and its items.
- **Search and discovery** find items in your library by title, note, tag, source, or URL. Discovery suggests related images from Safebooru and Openverse, with optional Pinterest and Unsplash support soon.
- **Reminders and timers** let you create a dated reminder or a countdown timer, optionally linked to a saved item, shelf, or game. On Windows desktop, a toast notification offers **Snooze**, **Done**, and **Open**. Reminders are saved in `reminders.json` and keep running while beast is hidden in the tray; **Quit** stops them. Lists show upcoming, completed, and dismissed reminders.
- **Games & Apps hub** is a visual catalog of games and programs. Add a shortcut, executable, or common launcher link; choose cover art and a small icon; categorize, favorite, and launch entries. **Find installed games** scans limited local places (Start Menu shortcuts and Steam and Epic library records) and shows unchecked suggestions you choose from. beast only stores the catalog — it never moves, installs, or modifies your programs, and scanning never uploads paths or launches anything.
- **Welcome page** is a short, personal first look with the **WELCOME** header, the supplied welcome copy, and a theme-tinted symbol (`public/welcome-symbol.png`). Reopen it from Help. The taskbar and app icon are not changed by the welcome update.
- **Email tab (plan only)** explains the proposed local-first mailbox data flow, required provider permissions and verification, token storage, opt-in cloud AI, and disconnect/revocation steps in plain language. No mailbox is connected and no email data is requested yet. See [docs/EMAIL.md](docs/EMAIL.md).
- **Windows tray behavior** is on by default: closing the window hides beast in the system tray so reminders and timers stay active. The tray menu has **Open beast**, **Reminders**, and **Quit**; **Quit** fully exits and stops background work. Turn the setting off to make closing the window exit beast. Hiding in the tray leaves beast running.
- **Customization** includes accent and collection colors, card layout, motion, a 20-family label font catalog, context menus, and a custom app icon that updates the running window, taskbar, and Start Menu shortcuts.
- **Keyboard shortcuts** are customizable in Settings, with duplicate and conflict checks, reset-to-default, and a reference list.
- **Local data and backups** stay in a plain `data/` folder. Export a single JSON backup (including images, Games & Apps catalog, and reminders) or copy the folder by hand.
- **Secure in-app updates** check for a newer stable release only when you ask, verify the signed package, and let you choose when to download and install.

## Install

### Windows desktop app

1. Open [Releases](https://github.com/earlybird-debug/beast/releases).
2. Download `beast_0.2.0_x64-setup.exe` from the latest stable release.
3. Run the installer. It installs for the current user and adds a Start Menu shortcut.
4. Launch **beast** from the Start Menu.

The desktop app keeps its data in `%LOCALAPPDATA%\com.beast.desktop\data`, separate from the browser version. Use **Data → Export backup** and **Import backup** to move content between them.

### Browser version

You need Node.js 20 or newer. There are no npm dependencies for the browser app.

```bash
npm start
```

Open <http://127.0.0.1:4173>. Keep the terminal open while you use the app. To use another port:

```bash
PORT=4180 npm start
```

The server listens only on `127.0.0.1` and rejects requests with an unexpected `Host` header.

## How to use it

- **Home** shows five opening shelves. Click a shelf to open its collection, or assign a collection if it is empty.
- **Capture** (`C`) saves a link, thought, or image to the Inbox. Image capture supports drag-and-drop, file selection, and `Ctrl+V` paste.
- **Inbox** reviews new captures. Use `J`/`K` or the arrow keys to move, `X` to select, `R` to mark reviewed, and `Enter` to open.
- **Library** searches and filters everything. Pinned items sort first.
- **Reminders** (`Reminders` in the top bar or mobile bottom nav) creates a reminder for a date and time or starts a countdown timer. Choose a saved capture, thought, shelf, or game as an optional link. Upcoming, completed, and dismissed lists show what is next and what happened; **Snooze** delays a due reminder by 10 minutes, **Done** completes it, and **Open** opens its link.
- **Games & Apps** (`G`) opens the launcher catalog. Use **Find installed games** to scan Start Menu shortcuts, Steam libraries, and Epic manifests locally, then tick only the games you want to add. The scan explains its locations, can be cancelled, and never adds or launches anything by itself. Add an entry manually with **Add game or app** (`.lnk`, `.exe`, or launcher link) with optional cover art and an icon. If a shortcut stops working, the card shows a warning and lets you update the target.
- **Email** shows the mailbox privacy and data-flow plan and keeps **Connect** disabled until that plan is approved. No inbox is connected.
- **Settings** edits shelves, appearance, motion, label fonts, card layout, context menus, the app icon, keyboard shortcuts, updates, Pinterest, and **Close to tray** behavior. **Help** reopens the welcome page.
- **Data** exports or imports a backup and shows where your files live.

### Keyboard shortcuts

Defaults (all can be changed in **Settings → Keyboard shortcuts**):

| Action | Default |
| --- | --- |
| Open Capture | `C` |
| Go to Home | `H` |
| Search Library | `/` |
| Go to Games & Apps | `G` |
| Inbox next / previous | `J` / `K` |
| Inbox select | `X` |
| Inbox mark reviewed | `R` |

`Esc` closes the top dialog or leaves a shelf view. `Tab` cycles focus inside dialogs. Shortcut changes are checked for duplicates and conflicts with beast, text-editing, and common Windows/browser shortcuts before saving.

## Where your data lives

| Version | Data folder |
| --- | --- |
| Desktop (Windows) | `%LOCALAPPDATA%\com.beast.desktop\data` |
| Browser | `data/` in the project folder |

Inside the data folder:

- `library.json` — items, collections, shelves, and settings (including close-to-tray behavior)
- `uploads/` — saved images and preview images
- `launcher.json` and `launcher-media/` — Games & Apps catalog and local copies of cover art/icons
- `reminders.json` — reminders and countdown timers, including their links and completed/dismissed state
- `app-icon.png` and `app-icon.ico` — optional custom icon and the shortcut icon generated from it
- `backups/` — automatic safety copies before imports and migrations
- `pinterest.json` — optional Pinterest token (never included in backups or sent back to the browser)

Backups are version 1 JSON files and remain compatible with older beast/Commonplace backups. Export from **Data → Export backup**; import replaces the whole library after saving a safety copy. Backups include the optional Games & Apps catalog and media plus reminders.

## Privacy and network use

- Saved data stays local. There are no accounts, analytics, or sync.
- Reminders and timers stay in `reminders.json`. Windows toast notifications are shown by the local desktop app; notification text stays on your device. Nothing is sent to a beast server.
- **Find installed games** reads only limited local locations: Start Menu shortcuts (`%APPDATA%\Microsoft\Windows\Start Menu\Programs` and the common Start Menu), Steam library folders and `appmanifest_*.acf` files, and Epic Games Launcher manifest files. It skips system/uninstaller entries and runtime components, does not scan the whole disk, does not upload paths, and does not change, move, install, or launch anything. Icons are extracted locally; choosing a suggestion copies its icon into beast's `launcher-media/` folder.
- The Email tab sends nothing. [docs/EMAIL.md](docs/EMAIL.md) describes the planned future data flow; no mailbox connection or cloud AI is active.
- Link previews ask the linked website for its title, description, and preview image.
- Discovery sends only search terms to Safebooru, Openverse, and (if configured) Pinterest or Unsplash. Images are analyzed locally and are not uploaded to external services. Thumbnails are proxied through the local server from an allowlist of hosts.
- The updater contacts the configured GitHub Releases endpoint only when you click **Check for updates**. Update packages are verified with the bundled public signing key before installation.
- Welcome artwork: `public/welcome-symbol.png` is a transparent, white-alpha mask that beast tints with the current accent. Replace that file to change the symbol; keep the original supplied image unchanged.

## Known limitations

- **Windows desktop build only.** The Tauri wrapper targets Windows; the browser version works on other systems with Node.js.
- **Unsigned installer.** Windows SmartScreen may warn until the installer is code-signed. The updater signature is separate from Windows code signing.
- **Custom icon scope.** Settings → App icon updates the running window, taskbar entry, and existing Start Menu/desktop/taskbar shortcuts that point to `beast-desktop.exe`. It does not rewrite the executable's embedded icon or the installer. A pinned shortcut may need to be unpinned and re-pinned, or Windows icon cache refreshed, if Explorer keeps showing the old image.
- **Discovery depends on external services.** Safebooru and Openverse can be slow or rate-limited. Pinterest public search needs partner access; without it, only the token account's own Pins are searched. Unsplash needs an API key.
- **Updater uses the latest stable GitHub Release.** Version 0.2.0 is published with its signed installer and `latest.json` feed. The app checks that feed only when you ask and verifies each package with its bundled public key. Updating from an older installed build to 0.2.0 has not been run end-to-end yet. See [docs/UPDATER.md](docs/UPDATER.md).
- **Icon artwork.** The bundled beast icon is custom artwork supplied for this project. It is not covered by the MIT license; see [NOTICE](NOTICE).
- **Reminders run only while beast is running.** On Windows desktop they keep working while the window is hidden in the tray. Choosing **Quit** (or closing the window with close-to-tray off) fully stops beast and its background scheduler; due reminders are handled the next time beast starts. Toast delivery also depends on Windows notification settings, Focus Assist / Do Not Disturb, and the installed Start Menu shortcut used for the app identifier. The browser version saves and lists reminders but cannot show Windows toast notifications.
- **Close to tray is desktop-only.** Closing a browser tab ends the browser version. Hiding beast in the tray leaves it running in the background; use the tray menu's **Quit** to stop it.
- **Game scanning is limited on purpose.** It checks Start Menu shortcuts and recognized Steam and Epic library locations only, so launchers such as GOG Galaxy, Ubisoft Connect, Battle.net, EA app, Xbox, and portable games may not appear. Some shortcuts have no extractable icon. Use **Add game or app** manually for anything missed.
- **Email is not connected.** The Email tab is a plan only. Implementing it requires creating Google Cloud and Microsoft Entra developer apps, obtaining OAuth client IDs, and meeting provider verification requirements (Gmail read access is a restricted scope requiring verification and possibly a CASA security assessment; sending needs a separate scope). Those credentials and verification are user setup steps, not included in this release.
- **Welcome artwork.** The supplied symbol was processed into `public/welcome-symbol.png`; the unchanged source lives in `review/artwork/welcome-symbol-source.png` (not included in the public repository or release assets). The welcome symbol, like the app icon, is custom project artwork not covered by the MIT license; see [NOTICE](NOTICE).
- **No mobile app.** The interface is responsive, but the packaged app is for Windows desktop.

## Build from source

Requirements:

- Node.js 20+
- Rust (stable) with a C linker for your target (MSVC or GNU on Windows)
- Tauri CLI 2.x (installed by `npm --prefix desktop install`)

```bash
npm --prefix desktop install
npm run desktop:build
```

Outputs land in `desktop/src-tauri/target/release/` and `desktop/src-tauri/target/release/bundle/nsis/`. The build stages `server.js`, `discovery.js`, `public/`, and `node.exe` into the app resources. See [desktop/README.md](desktop/README.md) for packaging details.

To build a signed release with updater artifacts, set up the signing key as described in [docs/UPDATER.md](docs/UPDATER.md), then run `scripts/build-release.ps1` from PowerShell.

Useful checks:

```bash
npm run check   # syntax-check server and browser modules
npm start       # browser version on http://127.0.0.1:4173
```

## Project layout

```text
beast/
├── server.js              local server, storage, API, backups
├── discovery.js           discovery taxonomy, interpretation, ranking
├── public/                browser UI (HTML, CSS, JS, fonts, icons)
├── desktop/               Tauri desktop wrapper
│   ├── prepare.mjs        stages the bundled runtime
│   └── src-tauri/         Rust launcher, permissions, icons, config
├── scripts/               release build, key backup, and welcome-symbol helpers
├── docs/UPDATER.md        updater setup, key storage, and recovery
├── docs/EMAIL.md          proposed Email data flow, permissions, and provider requirements
├── LICENSE                MIT license for source code
└── NOTICE                 third-party assets and licenses
```

## License

Source code is released under the [MIT License](LICENSE). Bundled fonts are under the SIL Open Font License 1.1; see [public/fonts/LICENSES.md](public/fonts/LICENSES.md) and [NOTICE](NOTICE). The beast icon artwork is not covered by the MIT license.
