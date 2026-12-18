# beast desktop

A Windows desktop wrapper around the same local `server.js` and `public/` UI. It starts the bundled Node executable on a free `127.0.0.1` port, stores data under `%LOCALAPPDATA%\com.beast.desktop\data`, and opens the app in a native window titled `beast`.

By default, closing the window with **X** hides beast in the Windows system tray and leaves it running so reminders and timers stay active. The tray icon opens the window on left click; its menu has **Open Beast**, **Reminders**, and **Quit**. **Quit** stops the reminder scheduler, exits, stops the child server, and releases the single-instance lock. With **Settings → Close to tray** turned off, closing the window exits beast the same way.

Launching beast again while it is running (from Windows Search, the Start Menu shortcut named **Beast**, or another copy) sends an activation request to the existing instance over the single-instance port. The existing window is restored if minimized, shown, and focused; the second process then exits without starting a window, server, or background process. If the running instance has not created its window yet, the activation waits briefly. After **Quit**, the port is released and the next launch starts a fresh instance.

## What the desktop wrapper adds

- **Native window and title bar:** dark DWM title bar with `#000505` caption/border and warm off-white title text on Windows 11. Windows 10 keeps the system dark title bar.
- **Taskbar icon consistency:** the selected icon is applied with Win32 `WM_SETICON` for `ICON_SMALL`, `ICON_SMALL2`, and `ICON_BIG`, plus the window class icons. Tauri's own `set_icon` only sets the small icon on Windows, which is why the taskbar kept showing the old icon.
- **Saved icon and shortcuts:** a custom icon is saved as `data/app-icon.png` and `data/app-icon.ico`. On launch it is re-applied to the window. Existing Start Menu, desktop, and taskbar shortcuts that point to `beast-desktop.exe` are updated to use the generated `.ico`, and `SHChangeNotify` asks Explorer to refresh icons. The executable's embedded icon and the installer icon are not rewritten at runtime.
- **Reminders and notifications:** a local scheduler polls the embedded server's reminders API (about 750 ms) while the app is alive, including when hidden in the tray. Due reminders show a Windows toast under the `com.beast.desktop` app identifier with **Snooze** (10 minutes), **Done**, and **Open** actions (Open opens the linked capture, thought, shelf, or game). The server records `notifiedForDueAt` so a reminder is not shown repeatedly. **Quit** stops the scheduler; a reminder that becomes due while beast is closed is handled at the next launch. Toast display and action buttons depend on Windows notification and Focus Assist settings; the installed Start Menu shortcut supplies the app identifier.
- **Local game scanning:** `scan_installed_games` (cancellable through `cancel_games_scan`) reads Start Menu shortcuts in the user and common Programs folders (depth 3, capped at 80, excluding system/uninstaller/runtime entries), Steam library roots plus `libraryfolders.vdf` and `appmanifest_*.acf`, and Epic manifest `.item` files. Up to 160 unique suggestions are returned with name, launch target, source, and an icon extracted locally with the Windows shell/GDI APIs (PNG data URL, when available). It skips Steam redistributables/Proton/runtime entries, never scans the whole disk, never uploads paths, and never changes, moves, installs, or launches games. Choosing a suggestion in the UI only uploads its icon copy and adds the catalog entry.
- **Games & Apps launching:** `pick_launcher_target` opens a native file picker for `.exe`, `.lnk`, `.bat`, `.cmd`, `.url`, and `.appref-ms` files. `launch_target` validates the target and starts it with `ShellExecuteW`. Common launcher links (`steam:`, `com.epicgames.launcher:`, `uplay:`, `origin:`, `goggalaxy:`, `battlenet:`, `minecraft:`, `roblox:`, `discord:`, `ms-windows-store:`, `http(s)://`) are opened directly. beast never moves, installs, or modifies the target program.
- **Global shortcuts:** `tauri-plugin-global-shortcut` registers the configurable command palette shortcut (default `Ctrl+Alt+Space`) and quick capture shortcut (default `Ctrl+Alt+C`). `set_global_shortcuts` checks registrations with Windows and reports conflicts honestly; the previous working shortcuts stay active until valid replacements register. Shortcuts also work while beast is hidden in the tray.
- **Hub commands (`extras.rs`):** `clipboard_read` reads text or an encoded PNG image via `arboard` (40 MP limit, clear error for empty/oversized images); `pick_project_path` picks a project file/folder with `rfd`; `open_folder` and `open_settings_page` open validated paths or Windows settings URIs (`sound`, `bluetooth`, `devices`, `apps`, `mouse`, `keyboard`, etc.) through `ShellExecuteW`; `secret_set`/`secret_get`/`secret_delete` use Windows Credential Manager for the single allowed entry `beast:steam-api-key`; `audio_list_devices`/`audio_set_volume`/`audio_set_mute` use Windows Core Audio endpoint interfaces for explicit user volume/mute controls; `audio_list_sessions`/`audio_set_session_volume`/`audio_set_session_mute` control active app audio sessions; `audio_profile_shortcut_status`/`set_audio_profile_shortcut` register a saved audio profile shortcut that applies even while beast is hidden in the tray; `manufacturer_app_status`/`open_manufacturer_app` check allowlisted install paths and open known manufacturer apps or official pages. Scanning itself performs no hardware writes.
- **Peripheral scan:** `server.js` invokes the bundled `device-scan.ps1` read-only PowerShell PnP query. It returns at most 80 peripherals with name, maker, class, connection type, status, and vendor/product IDs — no serial numbers or full device paths. Full hardware control is limited to Windows audio endpoints; other devices are labelled **Direct control**, **Status only**, **Requires manufacturer software**, or **Unsupported** and link to Windows/manufacturer settings. No vendor SDK, firmware tool, or input hook is bundled.
- **Playtime watcher:** after a game/app is launched through Games & Apps, the desktop server polls local processes (about every 6 seconds, with a short startup check) and records `playtimeMs` and `lastPlayedAt` for the launcher entry. Games & Apps cards and the Home games panel show Beast-tracked playtime separately from optional Steam-reported time. Resetting this measurement never changes the launched program.
- **Tray and toast click paths verified:** real mouse clicks through the Windows tray overflow menu confirm **Open Beast**, **Reminders**, and **Quit**; toasts confirm **Snooze 10 min**, **Done**, and **Open**. `review/tools/test-desktop-clicks.mjs` reports 14/14 checks on Windows 11 (tray menu, toast actions, restart/focus, process exit, and local server stop).
- **Reopen from Windows Search and the Start Menu:** the NSIS hook (`src-tauri/nsis/installer-hooks.nsh`) creates one Start Menu shortcut named **Beast** (with the app identifier used for notifications) and removes the old lowercase shortcut. It runs on fresh installs and silent updates. Uninstall removes the **Beast** shortcut when it targets this install. `scripts/portable-shortcut.ps1 -PortableDir <folder>` adds an optional **Beast** Start Menu shortcut for a portable copy, and `-Remove` removes it only when it still targets that portable copy. The runtime custom-icon updater also refreshes this shortcut like other beast shortcuts.
- **Secure updater:** `tauri-plugin-updater` checks the configured GitHub Releases endpoint and verifies signed packages with the public key in `tauri.conf.json`. Custom commands expose status, check, install, progress, restart, and post-restart completion confirmation. Before install runs, the bundled Node server is stopped and fully exited so runtime files are not locked. If the installer cannot start, the server restarts on the same local port so the app stays usable. The real older-build → published 0.2.0 update was verified; see [../docs/UPDATER.md](../docs/UPDATER.md).
- **Default icon:** the bundled Ichigo artwork (`src-tauri/icons/icon.ico`, `../public/app-icon.png`, `../desktop/app-icon.png`, from `ichigocourage.jpg`) is the default for outside installers, not the `b.` logo. Replacing those assets and rebuilding changes the default for future installs. The executable/installer icon is not rewritten by the runtime icon picker; `Settings → App icon` updates the running window, taskbar, and matching shortcuts.

## Ready-to-run copies

Published release assets live on GitHub Releases, not in the repository. The latest published stable release is **0.3.2**:

- `beast_0.3.2_x64-setup.exe` — per-user NSIS installer. Installs under `%LOCALAPPDATA%\beast` and adds a Start Menu shortcut named **Beast**.
- `beast_0.3.2_x64-setup.exe.sig` — updater signature for the installer.
- `latest.json` — updater manifest pointing at the release asset.
- `SHA256SUMS.txt` — checksums for the release assets.

Release page: <https://github.com/earlybird-debug/beast/releases/tag/v0.3.2>. Ask before any public push or release; when approved, update GitHub wherever necessary for the published build.

Local build outputs land in `src-tauri/target/release/` and `src-tauri/target/release/bundle/nsis/`. The installer is unsigned for Windows code signing, so SmartScreen may warn on first launch.

## What gets packaged

`prepare.mjs` stages files into `src-tauri/runtime/`:

- `node.exe` — copy of the Node runtime running `prepare.mjs` (`BEAST_NODE_PATH` overrides it)
- `beast/server.js` — copy of the app server
- `beast/discovery.js` — shared discovery taxonomy, interpretation, and ranking module (required by `server.js`)
- `beast/device-scan.ps1` — read-only local peripheral scanner used by Devices & Peripherals
- `beast/USER_CHANGELOG.md` — plain-language user update log shown in Settings → Updates
- `beast/build-info.json` — build date and source fingerprint shown in Settings → Updates
- `beast/package.json` — version metadata used by the local server
- `beast/public/` — copy of the static UI, fonts, and scripts

Tauri bundles `src-tauri/runtime/**/*` as app resources. `server.js` receives `BEAST_DATA_DIR`, `PORT`, and `HOST` from the Rust launcher. Logs go to `%LOCALAPPDATA%\com.beast.desktop\data\desktop.log`.

## Build from source

Requirements:

- Node.js 20+ and npm
- Rust stable for `x86_64-pc-windows-msvc` or `x86_64-pc-windows-gnu`
- A C linker for the chosen target (Visual Studio Build Tools for MSVC, or w64devkit/MinGW for GNU)
- WebView2 runtime (present on Windows 10/11; the NSIS installer handles the bootstrapper)

```bash
cd desktop
npm install
npm run prepare:runtime
npx tauri build --no-bundle   # builds beast-desktop.exe only
npx tauri build               # also builds the NSIS installer
```

Or from the project root: `npm run desktop:exe` / `npm run desktop:build`.

For a signed release with updater artifacts, use `scripts/build-release.ps1` from PowerShell after setting up the key as described in [../docs/UPDATER.md](../docs/UPDATER.md).

### GNU toolchain note

If you use w64devkit with Rust's `x86_64-pc-windows-gnu` target, make sure the linker can find `libgcc_eh.a`. Newer w64devkit releases may not ship it; an empty archive in the GCC lib folder works when `libgcc.a` already provides the unwinding symbols:

```bash
ar rcs "$W64DEVKIT/lib/gcc/x86_64-w64-mingw32/<gcc-version>/libgcc_eh.a"
```

## Permissions and commands

`capabilities/default.json` grants `core:default`, `allow-app-icon`, `allow-launcher`, `allow-games-scan`, `allow-updater`, and `allow-extras` to the main window, with remote URLs limited to `http://127.0.0.1:*` and `http://localhost:*`. The custom commands are declared in `build.rs` and in `permissions/*.toml`:

- `app-icon.toml`: `set_app_icon`, `reset_app_icon`
- `launcher.toml`: `pick_launcher_target`, `launch_target`
- `games-scan.toml`: `scan_installed_games`, `cancel_games_scan`
- `updater.toml`: `updater_status`, `updater_check`, `updater_install`, `updater_progress`, `updater_take_completion`, `updater_restart`
- `extras.toml`: `clipboard_read`, `pick_project_path`, `open_folder`, `open_settings_page`, `manufacturer_app_status`, `open_manufacturer_app`, `secret_set`, `secret_get`, `secret_delete`, `audio_list_devices`, `audio_set_volume`, `audio_set_mute`, `audio_list_sessions`, `audio_set_session_volume`, `audio_set_session_mute`, `audio_profile_shortcut_status`, `set_audio_profile_shortcut`, `set_global_shortcuts`

## Files

- `package.json` — scripts: `prepare:runtime`, `tauri`, `dev`, `build`, `build:exe`.
- `prepare.mjs` — stages the runtime files into `src-tauri/runtime/`.
- `src-tauri/src/main.rs` — single-instance lock, bundled server start/readiness wait, native window, DWM title bar, icon handling, tray and close-to-tray behavior, reminder scheduler/toasts, launcher and game-scan commands, updater commands, global shortcut registration.
- `src-tauri/src/extras.rs` — clipboard, project file picker, folder/settings open, Windows Credential Manager, and Core Audio endpoint commands.
- `src-tauri/src/games.rs` — local Start Menu/Steam/Epic scanner and icon extraction.
- `src-tauri/capabilities/default.json` and `src-tauri/permissions/` — main-window permissions, including `games-scan.toml`.
- `src-tauri/tauri.conf.json` — bundle settings, icons, NSIS installer hook, updater public key and endpoint.
- `src-tauri/nsis/installer-hooks.nsh` — creates the **Beast** Start Menu shortcut on install/update and removes it on uninstall.
- `src-tauri/Cargo.toml` — Tauri (with `tray-icon`), updater and global-shortcut plugins, arboard, rfd, serde, base64, png, and Windows API dependencies (Core Audio endpoints, notifications, registry, shell/GDI icon extraction, XML).
- `src-tauri/icons/` — generated app icons used by the exe, installer, and default window icon.
