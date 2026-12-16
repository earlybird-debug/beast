# Changelog

## 0.2.0 — 2026-12-16

### Added

- **Reminders and timers:** create a reminder for a date and time or start a countdown timer, optionally linked to a saved capture, thought, shelf, or game. Windows desktop shows a toast with **Snooze** (10 minutes), **Done**, and **Open**; reminders persist in `reminders.json` and appear in Upcoming, Completed, and Dismissed lists. They keep working while beast is hidden in the tray and stop after **Quit**.
- **Windows tray behavior:** **Settings → Close to tray** is on by default. Closing the window hides beast in the system tray; the tray menu has **Open beast**, **Reminders**, and **Quit**, and **Quit** fully exits and stops background work. Turning the setting off makes closing the window exit beast. Hiding leaves beast running.
- **Find installed games:** the Games & Apps hub scans limited local places (Start Menu shortcuts, Steam library records, Epic manifests), shows selectable unchecked suggestions with names, targets, sources, and extracted icons, and lets you cancel. Scanning is local, adds nothing automatically, and never changes, uploads, launches, or installs anything. Manual **Add game or app** remains.
- **Email tab (plan only):** a plain-language data-flow and permission plan for a future local-first mailbox, covering provider APIs, local cache protection, OS credential storage, opt-in cloud AI disclosure, disconnect/revocation, minimum read scopes, separate send scope, and draft review before **Send**. No mailbox is connected. See `docs/EMAIL.md`.
- **Custom keyboard shortcuts:** Settings manager with current keys, duplicate and conflict detection (beast, text editing, Windows/browser), inline explanations, reset-to-default, and a reference list.
- **Games & Apps hub:** visual catalog for games and programs with cover art, small icons, categories, favorites, launch actions, native file picker, common launcher links, and missing-shortcut warnings with an update action. Catalog data and copied media live in beast's app-data folder; originals are untouched.
- **Secure in-app updater:** Settings → Updates shows current version, checks for a newer stable release, shows release notes, and downloads/installs signed packages with progress and errors. Post-restart completion toast confirms the new version.
- **Taskbar icon consistency:** selected app icons now apply to the title bar, taskbar, and existing Start Menu/desktop/taskbar shortcuts, and persist across restarts.
- **Redesigned welcome page:** a shorter, personal first-look page with the **WELCOME** header, the supplied welcome copy, and a theme-tinted symbol artwork that can be replaced via `public/welcome-symbol.png`. Reopen it from Help. The taskbar and app icon are unchanged by this update.

### Changed

- Version bumped to 0.2.0.
- The former six-step welcome tour is replaced by the single redesigned welcome page.
- Settings now includes Updates, Help, and Close to tray.
- Backups now include reminders (with ID remapping on import) alongside the optional Games & Apps catalog and media, while remaining compatible with version 1 backups.
- New `scripts/make-welcome-symbol.ps1` converts a dark-on-white symbol image into the transparent white-alpha mask used by the welcome page.

### Fixed

- The Windows taskbar kept showing the old `b.` icon after changing the icon in Settings because Tauri only set the small window icon. beast now sets `ICON_SMALL`, `ICON_SMALL2`, and `ICON_BIG` with native Win32 calls and updates matching shortcuts.
- The updater now stops the bundled Node server and waits for it to exit before running the installer; if the installer fails to start, the server restarts on the same local port so the app stays usable.
- The desktop launcher's local HTTP client now decodes chunked responses, so reminder scheduling and other local API calls work with Node's chunked replies.

### Known limitations

- Reminders and timers fire only while beast desktop is running, including hidden in the tray. **Quit** stops them. The browser version lists reminders but cannot show Windows toasts. Toast visibility also depends on Windows notification/Focus Assist settings and the installed Start Menu shortcut.
- Game scanning covers Start Menu shortcuts plus Steam and Epic library locations only; other launchers and portable games need manual add.
- The Email tab is a plan only; connecting a mailbox requires creating provider developer apps and meeting Google/Microsoft verification requirements.
