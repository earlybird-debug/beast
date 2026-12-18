# beast

beast is a light, local-first dashboard for links, images, and passing thoughts. It keeps your library on your own computer with no account needed, no cloud sync (yet), and no telemetry. (no i have no use nor care for your personal info relax) It is a Windows (no intentions for Linux) desktop app with a native window, plus a pretty unpolished browser version that runs from the same local server.

***!! IF YOU HAVE ANY SUGGESTIONS/BUG REPORTS, PLEASE FEEL FREE TO MESSAGE ME ON DISCORD @equivalentexchange. !!*** 
**VERY UNFINISHED/UNPOLISHED.**

> **Status:** version **0.3.2** is the latest published stable release ([v0.3.2](https://github.com/earlybird-debug/beast/releases/tag/v0.3.2)). The desktop installer is unsigned, so Windows SmartScreen may show a warning on first launch. See [Known limitations](#known-limitations) and [Publishing rule](#publishing-rule).

## What it does (for now)

- **Capture** links, thoughts, and images. Paste a screenshot or copied image with `Ctrl+V` in the Image tab.

- **Opening shelves and collections** organize what you save. Five customizable shelves sit on Home and open a collection view with a large image and its items.

- **Search and discovery** find items in your library by title, note, tag, source, or URL. Discovery suggests related images from Safebooru and Openverse, with optional Pinterest and Unsplash support soon.

- **Command palette (`Ctrl+Alt+Space` globally on desktop, or the top-bar button):** fuzzy search captures, projects, shelves, games, apps, reminders, workflows, and actions. Results show their type; you can open content, start a capture/reminder/timer, jump to a Settings section, or run a workflow. Shortcut conflicts are checked when you save shortcuts.

- **Quick capture (`Ctrl+Alt+C` globally on desktop):** bring up a small popover from another app. It reads clipboard text, links, or images, previews what will be saved, and lets you keep it in the Inbox or choose a destination. Replacing or closing an unsaved capture asks first.

- **Project spaces:** optional workspaces for websites, apps, game modding, or other projects. They gather existing captures, links, images, folders, games/apps, reminders, and next steps without copying the underlying items, and show recent activity.

- **Workflows:** named routines built from safe actions — open an app or game, open a folder, or open a web link. Preview the steps before running, and edit, reorder, disable, or delete them. Workflows never run shell commands.

- **Home panels:** show, hide, and reorder panels for favorites, recent items, projects, upcoming reminders, games, and device status. The opening shelves always stay first.

- **Devices & Peripherals:** readable cards with a short status, clear actions, and an expandable **Device support details** section. Devices show exact name, vendor/product IDs, connection type, and one of four capability labels: **Direct control**, **Status only**, **Requires manufacturer software**, or **Unsupported**. Windows audio endpoints support direct volume and mute control, and the desktop app also lists active apps with per-app volume and mute controls. Save, restore, and delete audio profiles, and optionally give a saved profile a global shortcut that applies it even while beast is hidden in the tray. The default playback/recording device opens Windows Sound settings. Scans are read-only; hardware is written only after an explicit action. Supported models, exact limits, and hardware that was not tested are listed in [docs/DEVICES.md](docs/DEVICES.md).

- **Games & Apps hub:** visual catalog with covers, icons, categories, favorites, launch behavior, and safe local discovery (**Find installed games**). Cards show **Beast-tracked playtime** and last-played time for games launched through beast, optional Steam playtime/friend activity when you add your own key, and an optional per-game workspace. See setup and limits below.

- **Reminders and timers:** dated reminders or countdown timers, optionally linked to a saved item, shelf, or game. Windows toasts offer **Snooze 10 min**, **Done**, and **Open**. They keep running while beast is hidden in the tray; **Quit** stops them.

- **Configurable navigation:** **Settings → Navigation** chooses a horizontal top bar or grouped vertical sidebar, reorders pages by drag or **Move up / Move down**, and hides/restores individual pages without deleting data. The top bar shows every visible page and collapses labels to icons when space is tight; the sidebar collapses on narrower windows and the bottom bar returns on small ones. The top-left **b. beast** logo menu lists every available page, including nav-hidden ones, with counts and hidden tags. Right-click a nav item for **Move earlier / Move later / Hide page**. **Home** and **Capture** stay easy to reach. Preferences (`navLayout`, `hiddenPages`) persist across restarts.

- **Adjust cover:** every image cover (captured image items, opening shelves, collections, project cards/pages, and games/apps) has an **Adjust cover** control. Drag the frame or image, resize with corner handles, use the zoom slider, or use keyboard arrows, `+`/`-`, and Shift for larger steps. A live preview shows the destination shape. **Reset position** clears the crop. Each destination stores its own crop values; original images are never modified or replaced.

- **Help pages:** page 1 keeps the **WELCOME** header, supplied copy, and theme-tinted symbol. Five short Help pages follow for Capture, opening shelves, Inbox & Library, Games & Apps, and Settings, with Back/Next, dots, Skip, Close, and arrow-key navigation. Reopen Help from the top bar or Settings → Help.
- **Email tab (plan only)** explains the proposed local-first mailbox data flow, permissions, token storage, opt-in cloud AI, and disconnect/revocation steps. No mailbox is connected; see [docs/EMAIL.md](docs/EMAIL.md).

- **Windows tray behavior** is on by default: closing the window with **X** hides beast in the tray. The tray menu has **Open Beast**, **Reminders**, and **Quit**. Opening beast again from Windows Search, the Start Menu, or the tray brings the existing window back, restores it if minimized, and focuses it without starting a second window or server. **Quit** fully exits and stops background work; launching beast after **Quit** starts a fresh instance. Turn **Settings → Close to tray** off to make **X** exit instead.

- **Customization:** accent and collection colors, card layout, motion, a 20-family label font catalog, context menus, and a custom app icon. Accent changes now drive shared color tokens across navigation, icons, links, badges, outlines, focus rings, selected controls, and hovers, with contrast-checked ink on fills. **Settings → Appearance** also offers a **Seasonal effect** (gentle falling snow is on by default; soft snow piles on the top edges of selected buttons, both, or off are optional) and an opt-in **Button style** preview comparing the current style with an experimental accent-filled/outlined treatment. The default icon is the bundled Ichigo artwork described below.

- **Local data and backups** stay in a plain `data/` folder. Export a JSON backup (including hub projects, workflows, device profiles, reminders, and the Games & Apps catalog), copy the folder by hand, or use automatic daily snapshots with restore preview in **Backup & storage**.

- **Secure in-app updates:** Settings → Updates checks the configured signed GitHub release feed only when asked, shows matching release notes from `USER_CHANGELOG.md`, verifies the package signature, and lets you choose when to install.

## Install

### Windows desktop app

The latest **published** stable release is 0.3.2:

1. Open [Releases](https://github.com/earlybird-debug/beast/releases).
2. Download `beast_0.3.2_x64-setup.exe` from the latest stable release.
3. Run the installer. It installs for the current user and adds a Start Menu shortcut named **Beast**.
4. Launch **Beast** from the Start Menu or Windows Search.

Portable builds do not add a shortcut by themselves. To add an optional Start Menu shortcut for a portable copy, run `powershell -ExecutionPolicy Bypass -File scripts\portable-shortcut.ps1 -PortableDir "C:\path\to\portable"`. Add `-Remove` to remove that shortcut again.

Installed 0.2.0 builds can also update from **Settings → Updates**. Beast keeps data in `%LOCALAPPDATA%\com.beast.desktop\data`, separate from the browser version. Use **Data → Export backup** and **Import backup** to move content between desktop and browser.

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

- **Home** shows the opening shelves, then optional Home panels you enable and order. Click a shelf to open its collection, or assign a collection if it is empty.
- **Pages menu** sits on the **b. beast** logo button at the top-left. It lists every available page (including pages hidden from the bar), shows counts where useful, marks the current page, and includes a shortcut to **Settings → Navigation** for layout, ordering, and visibility.
- **Cover framing:** use **Adjust cover** on an image item, shelf, collection, project, or game/app cover. Your crop is saved for that destination only; the source image stays unchanged.
- **Command palette** opens with `Ctrl+Alt+Space` from anywhere in the desktop app (or the top-bar palette button). Type to fuzzy-search; results are labelled by type (Capture, Project, Shelf, Game, Action, and so on). `Enter` runs the selected result, `Esc` closes it.
- **Quick capture** opens with `Ctrl+Alt+C` from any desktop app. It reads clipboard text, links, or images and shows a preview before saving. Pick the Inbox or a collection, save, or close; if you edited it, beast asks before discarding.
- **Capture** (`C` in the browser/window) saves a link, thought, or image to the Inbox. Image capture supports drag-and-drop, file selection, and `Ctrl+V` paste.
- **Inbox** reviews new captures. Use `J`/`K` or the arrow keys to move, `X` to select, `R` to mark reviewed, and `Enter` to open.
- **Library** searches and filters everything. Pinned items sort first.
- **Projects** gathers existing notes, links, images, folders, apps/games, reminders, and next steps for one project. Open a project card to see its items and activity, add steps, or jump to related workflows and reminders.
- **Workflows** creates named routines from safe open actions (app/game, folder, link). Preview runs first; edit, reorder, disable, or delete steps anytime. There is no shell-command action.
- **Reminders** creates a dated reminder or countdown timer with an optional link. Lists show Upcoming, Completed, and Dismissed. **Snooze** adds 10 minutes, **Done** completes, **Open** opens the link.
- **Games & Apps** (`G`) opens the launcher catalog. Use **Find installed games** to scan Start Menu shortcuts, Steam libraries, and Epic manifests locally, then tick only what you want. Add an entry manually with **Add game or app**. Game cards show Beast-tracked time and last played, optional Steam stats, and a **Workspace** button for related apps/folders/links/notes.
- **Devices** lists Windows audio endpoints and detected peripherals. Audio cards have explicit volume/mute controls, profile actions, and an expandable support-details section. Peripheral cards show a concise status, capability label, clear actions, and **Device support details** with exact limits. See [docs/DEVICES.md](docs/DEVICES.md) for supported models and tasks.
- **Email** shows the mailbox privacy and data-flow plan and keeps **Connect** disabled. No inbox is connected.
- **Settings** is split into eight pages (Opening shelves, Appearance, Navigation, Modules & Home, Shortcuts & menus, Integrations, Data & privacy, Updates & help) with a page rail, independent scrolling, and search across all pages. It manages shelves, appearance, motion, fonts, layout, context menus, app icon, shortcuts, **Navigation**, seasonal snow and button style previews, modules, global shortcuts, **integrity/privacy details**, **Steam integration**, updates (including build date and source fingerprint), Help pages, and close-to-tray. Every setting persists.
- **Data** exports or imports a backup, lists automatic snapshots (7 daily + 5 manual kept separately), previews what a snapshot restore will change, and shows where your files live.

### Default app icon and icon position sliders

- **Default icon for outside installers:** the bundled **Ichigo artwork** (`desktop/src-tauri/icons/icon.ico`, `public/app-icon.png`, `desktop/app-icon.png`, generated from `ichigocourage.jpg`). It is the artwork shown in the installer, executable, window, taskbar, and browser favicon until a user replaces it in Settings → App icon. It is custom project artwork, not the `b.` logo, and is not covered by the MIT license (see [NOTICE](NOTICE)). To change the default for future installs, replace those icon assets and rebuild.
- **Horizontal position slider:** the X slider moves only when the image is wider than the square crop after zoom. At zoom 1× a wide landscape image has X room but little or no Y room; a square or portrait image may have no X room until you zoom in. Axes without overflow are disabled and the editor explains why. The initial editor state recalculates this before an image is chosen.

### Keyboard shortcuts

Window shortcuts default to the following (all can be changed in **Settings → Keyboard shortcuts**):

| Action | Default |
| --- | --- |
| Open Capture | `C` |
| Go to Home | `H` |
| Search Library | `/` |
| Go to Games & Apps | `G` |
| Inbox next / previous | `J` / `K` |
| Inbox select | `X` |
| Inbox mark reviewed | `R` |

Desktop global shortcuts (change or reset in **Settings → Global shortcuts**; conflicts are checked against Windows registration):

| Action | Default |
| --- | --- |
| Command palette | `Ctrl+Alt+Space` |
| Quick capture | `Ctrl+Alt+C` |

`Esc` closes the top dialog or leaves a shelf view. `Tab` cycles focus inside dialogs. Shortcut changes are checked for duplicates and conflicts with beast, text-editing, and common Windows/browser shortcuts before saving.

## Where your data lives

| Version | Data folder |
| --- | --- |
| Desktop (Windows) | `%LOCALAPPDATA%\com.beast.desktop\data` |
| Browser | `data/` in the project folder |

Inside the desktop data folder (`%LOCALAPPDATA%\com.beast.desktop\data`):

- `library.json` — items, collections, shelves, and settings (appearance, layout, shortcuts, modules, global shortcuts, close-to-tray)
- `hub.json` — project spaces, safe workflows, and saved audio/device profiles
- `uploads/` — saved images and preview images
- `launcher.json` and `launcher-media/` — Games & Apps catalog and local copies of cover art/icons
- `reminders.json` — reminders and timers, including links and completed/dismissed state
- `app-icon.png` and `app-icon.ico` — optional custom icon and the shortcut icon generated from it
- `backups/` — automatic safety copies before imports and migrations
- `pinterest.json` — optional Pinterest token (never included in backups or sent back to the browser)
- `update-pending.json` / `update-complete.json` — short-lived updater completion markers

The optional Steam Web API key is stored only in **Windows Credential Manager** (`beast:steam-api-key` on the desktop) and is never written to `library.json`, `hub.json`, `launcher.json`, logs, or exported backups. In the browser version the key stays in memory for the open tab only.

Backups are version 1 JSON files and remain compatible with older beast/Commonplace backups. Export from **Data → Export backup**; import replaces the whole library after saving a safety copy. Backups include the optional Games & Apps catalog and media, reminders, projects, workflows, and device profiles.

## Privacy and network use

- Saved data stays local. There are no accounts, analytics, or sync.
- **Global shortcuts** are registered with Windows so they work while beast is hidden in the tray. They are local OS registrations, not network requests.
- **Quick capture** reads the clipboard only when you open it or press its shortcut, and saves only when you confirm.
- **Devices & Peripherals** runs a local read-only PowerShell PnP scan (limited to keyboard/mouse/HID/USB/Bluetooth/battery/image classes, capped at 80 entries, skipping hubs, virtual devices, and generic system controller entries). It returns name, manufacturer, class, connection type, status, vendor ID, and product ID — no serial numbers or full device paths. Scanning never changes settings. Hardware writes happen only after explicit user actions (volume/mute, or restore profile after confirmation).
- **Steam (optional, off by default):** only when you press **Fetch** or **Refresh** in Settings → Integrations or Games & Apps, beast sends Steam Web API requests with your own key and SteamID64 to retrieve owned games, recently played games, and friend activity. Results stay in memory for the session and are not written to ordinary app data. The key is stored only in Windows Credential Manager on desktop. Private profiles or friend lists are respected and the page explains when a field is unavailable. The browser version does not store a Steam key.
- **Find installed games** reads only limited local locations: Start Menu shortcuts, Steam library folders/manifests, and Epic Games Launcher manifests. It skips system/uninstaller entries and runtime components, does not scan the whole disk, does not upload paths, and does not change, move, install, or launch anything.
- **Reminders/timers** stay local; Windows toasts are shown by the local desktop app and nothing is sent to a beast server.
- The **Email** tab sends nothing. [docs/EMAIL.md](docs/EMAIL.md) describes the planned future data flow.
- Link previews ask the linked website for its title, description, and preview image. Discovery sends only search terms to Safebooru, Openverse, and (if configured) Pinterest or Unsplash. Images are analyzed locally and not uploaded.
- The updater contacts the configured GitHub Releases endpoint only when you click **Check for updates**. Packages are verified with the bundled public signing key before installation.

## Known limitations

- **Windows desktop build only.** The Tauri wrapper targets Windows; the browser version works on other systems with Node.js.
- **Unsigned installer.** Windows SmartScreen may warn until the installer is code-signed. The updater signature is separate from Windows code signing.
- **Device control depends on the device and Windows.** Direct control is currently implemented for Windows audio endpoint volume/mute and saved audio profiles only. Default playback/recording device selection is a protected Windows setting and opens `ms-settings:sound`. Blue Yeti/Blue VO!CE, TRUTHEAR SHIO, EPOMAKER, AULA, Razer, Logitech, and Wooting lighting/DPI/profile control is not implemented directly; those devices show **Requires manufacturer software**, **Status only**, or **Unsupported** as appropriate, with a shortcut to the relevant manufacturer app/page or Windows settings. Battery/status appears only when Windows or the device exposes it. No firmware flashing, input hooks, anti-cheat interaction, or vendor code bundling exists. On this PC only Windows audio endpoints and the devices actually connected (including a real Razer Viper V2 Pro and generic Razer/HID interfaces) were tested; no physical Blue Yeti, TRUTHEAR SHIO, EPOMAKER, Logitech, Wooting, or AULA hardware was available. See [docs/DEVICES.md](docs/DEVICES.md).
- **Steam is optional and needs your own credentials.** Create a Steam Web API key and enter it with your SteamID64 in Settings → Integrations. A live Steam account was not available for automated testing; validation, privacy explanations, secure-store behavior, and error paths were tested. Private profiles/friend lists can hide data. Other launchers show only local/Beast-tracked data.
- **Beast-tracked playtime** measures time while a launched process is running and was verified with Notepad launched through Games & Apps. Steam games need Steam and a matching process; launcher links that do not expose a process show no measured time. Beast time is kept separate from platform-reported Steam time.
- **Global shortcuts** work in the Windows desktop app; the browser version falls back to window-only shortcuts. A shortcut already reserved by Windows or another app is rejected with an explanation and keeps the previous active registration.
- **Custom icon scope.** Settings → App icon updates the running window, taskbar entry, and matching Start Menu/desktop/taskbar shortcuts. It does not rewrite the executable's or installer's embedded icon. A pinned shortcut may need to be unpinned/re-pinned or the icon cache refreshed.
- **Default icon.** The bundled Ichigo artwork is the default for outside installers until the icon assets are replaced and rebuilt. It is custom artwork not covered by the MIT license; see [NOTICE](NOTICE).
- **Icon position slider.** The horizontal slider only moves when the image has horizontal overflow after zoom; otherwise it is disabled with an explanation. Zoom in to gain room.
- **Discovery depends on external services.** Safebooru and Openverse can be slow or rate-limited. Pinterest public search needs partner access; otherwise only the token account's own Pins are searched. Unsplash needs an API key.
- **Updater uses the latest stable GitHub Release.** It checks only the configured feed when asked and verifies each package with the bundled public key. See [docs/UPDATER.md](docs/UPDATER.md) for the verified older-build update test and key backup status.
- **Reminders run only while beast is running**, including hidden in the tray. **Quit** stops them; due reminders are handled at next launch. Toast delivery depends on Windows notifications and Focus Assist, and on the installed Start Menu shortcut for the app identifier.
- **Close to tray is desktop-only.** Closing a browser tab ends the browser version.
- **Game scanning is limited on purpose.** It checks Start Menu shortcuts and recognized Steam and Epic library locations only; other launchers and portable games need manual add.
- **Email is not connected.** Email stays a plan only until provider review, the privacy policy, and security checks are complete. The Connect button stays disabled; no account or developer setup is needed from users. See [docs/EMAIL.md](docs/EMAIL.md).
- **Workflows are not a shell.** Only apps/games, folders, and URLs can be opened. Workflows do not run commands, scripts, or arbitrary input.
- **Navigation layout** hides pages from the bars only; hidden pages keep all data and stay reachable from the logo menu and **Settings → Navigation**. Modules disabled in Settings stay absent from both bars and the logo menu.
- **Seasonal effect and experimental button style** are appearance previews. Gentle falling snow is on by default; snow piles and the experimental button style stay off until chosen. You can change or turn off snow at any time. Chosen snow keeps falling even when Windows reduced motion is on; the in-app **Reduce motion** setting hides it. Other browsers and physical touch devices were not tested for this pass.
- **No mobile app.** The interface is responsive, but the packaged app is for Windows desktop.

## Publishing rule

**Ask before any public action.** Do not push, create/edit a GitHub release, upload assets, or publish a new build/change until you have tested it locally and explicitly approved publishing. When a new published change/build is approved, update GitHub wherever necessary for it: the public source repository (`earlybird-debug/beast`, `main`), the release tag `vX.Y.Z`, release assets (installer, `.sig`, `latest.json`, `SHA256SUMS.txt`), release notes taken from `USER_CHANGELOG.md`, and README/docs/version references. Inspect branch, remote, status, staged files, and full diff first; never publish local data, credentials, keys, logs, serial numbers, private friend data, or unsanitized media. Never force-push, rewrite history, change visibility, or delete a repository. Keep `CHANGELOG.md` for developer notes and `USER_CHANGELOG.md` for plain-language user release notes. Never bypass update-signature checks.

## Build from source

Requirements:

- Node.js 20+
- Rust (stable) with a C linker for your target (MSVC or GNU on Windows)
- Tauri CLI 2.x (installed by `npm --prefix desktop install`)

```bash
npm --prefix desktop install
npm run desktop:build
```

Outputs land in `desktop/src-tauri/target/release/` and `desktop/src-tauri/target/release/bundle/nsis/`. The build stages `server.js`, `discovery.js`, `device-scan.ps1`, `USER_CHANGELOG.md`, `public/`, and `node.exe` into the app resources. See [desktop/README.md](desktop/README.md) for packaging details.

To build a signed release with updater artifacts, set up the signing key as described in [docs/UPDATER.md](docs/UPDATER.md), then run `scripts/build-release.ps1` from PowerShell.

Useful checks:

```bash
npm run check   # syntax-check server and browser modules
npm start       # browser version on http://127.0.0.1:4173
```

## Project layout

```text
beast/
├── server.js              local server, storage, API, backups, hub data
├── discovery.js           discovery taxonomy, interpretation, ranking
├── device-scan.ps1        read-only local peripheral scan
├── USER_CHANGELOG.md      plain-language user update log (also in Settings → Updates)
├── CHANGELOG.md           developer/technical changelog
├── public/                browser UI (HTML, CSS, JS, fonts, icons)
├── desktop/               Tauri desktop wrapper
│   ├── prepare.mjs        stages the bundled runtime
│   └── src-tauri/         Rust launcher, permissions, icons, config
├── scripts/               release build, key backup, manifest, welcome-symbol helpers
├── docs/UPDATER.md        updater setup, key storage, recovery, verified update
├── docs/EMAIL.md          user-facing Email privacy and data-flow plan (plan only)
├── docs/DEVICES.md        supported devices, capability labels, and limits
├── LICENSE                MIT license for source code
└── NOTICE                 third-party assets, licenses, and device reference notes
```

## License

Source code is released under the [MIT License](LICENSE). Bundled fonts are under the SIL Open Font License 1.1; see [public/fonts/LICENSES.md](public/fonts/LICENSES.md) and [NOTICE](NOTICE). The beast icon artwork, including the default Ichigo artwork, is custom project artwork not covered by the MIT license.
