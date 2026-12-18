# Beast desktop

The Windows desktop app wraps the same local `server.js` and `public/` UI in a Tauri 2 window. It starts the bundled Node runtime on a free `127.0.0.1` port, stores data in `%LOCALAPPDATA%\com.beast.desktop\data`, and opens the app in a native window titled **beast**.

## What the desktop wrapper adds

- **Native window:** dark Windows title bar, resizable window, taskbar icon, and a single-instance lock so launching Beast again restores the existing window.
- **Tray behavior:** closing with **X** hides Beast in the tray by default. The tray menu has **Open Beast**, **Reminders**, and **Quit**. **Quit** stops the local server and background work. You can turn off close-to-tray in Settings.
- **Bundled local server:** Node.js, `server.js`, `discovery.js`, `device-scan.ps1`, `USER_CHANGELOG.md`, and `public/` are staged into the app resources. The server receives `BEAST_DATA_DIR`, `PORT`, and `HOST` from the launcher.
- **Reminders:** a local scheduler shows Windows toasts for due reminders while Beast is running, including in the tray. Snooze, Done, and Open actions are supported.
- **Devices and audio:** local Windows audio controls, saved audio profiles, and a read-only peripheral scan. Hardware is written only after an explicit user action.
- **Games & Apps:** local Start Menu, Steam, and Epic discovery; launching allowed targets; optional per-game playtime tracking for apps launched through Beast.
- **Updater:** signed GitHub Release updates, verified with the public key in `tauri.conf.json`. See [../docs/UPDATER.md](../docs/UPDATER.md).
- **Secrets:** optional third-party keys use Windows Credential Manager. The webview-facing generic secret commands are limited to the Steam Web API key.
- **Window navigation:** the window only navigates to the local Beast server origin. Other links open outside the app.

## Build from source

Requirements:

- Node.js 20+ and npm
- Rust stable for `x86_64-pc-windows-msvc` or `x86_64-pc-windows-gnu`
- A C linker for the chosen target (Visual Studio Build Tools for MSVC, or w64devkit/MinGW for GNU)
- WebView2 runtime (present on Windows 10/11; the installer handles the bootstrapper)

```bash
cd desktop
npm install
npm run prepare:runtime
npx tauri build --no-bundle   # builds beast-desktop.exe only
npx tauri build               # also builds the NSIS installer
```

Or from the project root: `npm run desktop:exe` / `npm run desktop:build`.

The installer is unsigned for Windows code signing, so SmartScreen may warn on first launch. The updater signature is separate and uses the public key in `src-tauri/tauri.conf.json`.

### GNU toolchain note

If you use w64devkit with Rust's `x86_64-pc-windows-gnu` target and the linker cannot find `libgcc_eh.a`, create an empty archive when `libgcc.a` already provides the unwinding symbols:

```bash
ar rcs "$W64DEVKIT/lib/gcc/x86_64-w64-mingw32/<gcc-version>/libgcc_eh.a"
```

## Permissions and commands

`capabilities/default.json` grants the main window the app's command sets: app icon, launcher, game scan, updater, and extras. The custom commands are declared in `build.rs` and in `permissions/*.toml`.

- `app-icon.toml`: `set_app_icon`, `reset_app_icon`
- `launcher.toml`: `pick_launcher_target`, `launch_target`
- `games-scan.toml`: `scan_installed_games`, `cancel_game_scan`
- `updater.toml`: `updater_status`, `updater_check`, `updater_install`, `updater_progress`, `updater_take_completion`, `updater_restart`
- `extras.toml`: clipboard, project picker, folder/settings open, manufacturer app checks, Steam key storage, audio controls, audio profile shortcuts, global shortcuts

The window only loads the local Beast server origin. The server binds to loopback only.

## What gets packaged

`prepare.mjs` stages these files into `src-tauri/runtime/`:

- `node.exe` — copy of the Node runtime running `prepare.mjs` (`BEAST_NODE_PATH` overrides it)
- `beast/server.js`
- `beast/discovery.js`
- `beast/device-scan.ps1`
- `beast/USER_CHANGELOG.md`
- `beast/build-info.json`
- `beast/package.json`
- `beast/public/`

Tauri bundles `src-tauri/runtime/**/*` as app resources. Logs go to `%LOCALAPPDATA%\com.beast.desktop\data\desktop.log`. The release page is <https://github.com/earlybird-debug/beast/releases>.
