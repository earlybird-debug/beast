# beast update log

A short, plain-language list of what changed in each beast build. This is separate from `CHANGELOG.md`, which keeps the developer notes. GitHub release notes use the matching section from this file.

## 0.3.2 — 2026-12-17

### What's new

- **Reopen Beast from Windows Search.** The installed app now has a Start Menu shortcut named **Beast**. Closing the window with **X** still hides Beast in the tray. If Beast is already running, launching it again from Windows Search or the Start Menu brings the existing window back, restores it if minimized, and focuses it. It does not start a second window, local server, or background process. Choosing **Quit** from the tray fully exits Beast; launching it after that starts a fresh normal instance.
- **Clearer tray menu.** The tray menu now says **Open Beast**, **Reminders**, and **Quit**. **Open Beast** shows the existing window; **Quit** fully exits.
- **Optional Start Menu shortcut for the portable build.** The portable copy does not add a shortcut by itself. Add one with `powershell -ExecutionPolicy Bypass -File scripts\portable-shortcut.ps1 -PortableDir "C:\path\to\portable"`, or remove it by adding `-Remove`.

### Improvements and fixes

- Settings explains the difference between closing with **X** (hide) and **Quit** (full exit).
- Existing saved data and features are kept.

### Install or update

Version 0.3.2 is published on GitHub Releases: <https://github.com/earlybird-debug/beast/releases/tag/v0.3.2>. Download `beast_0.3.2_x64-setup.exe` and run it. Existing library items, uploads, collections, shelves, projects, workflows, reminders, Games & Apps entries, device profiles, and backups are kept in `%LOCALAPPDATA%\com.beast.desktop\data`. Installed 0.3.1 and older builds can update from **Settings → Updates**. The installer is unsigned for Windows SmartScreen, so Windows may show a warning.

## 0.3.1 — 2026-12-17

Version 0.3.1 was published on GitHub. It includes the 0.3.0 hub features and all of the additions and fixes below.

### What's new

- **Adjust cover everywhere.** Image items, opening shelves, collections, project cards and pages, and games/apps covers now have an **Adjust cover** button. Drag the frame or the image underneath it, resize with the corner handles, zoom with the slider, or use the arrow keys and `+`/`-`. A live preview shows the destination shape, and **Reset position** clears the crop. Each place keeps its own framing, and original image files are never cropped or replaced.
- **Make navigation yours, with a Pages menu.** **Settings → Navigation** lets you choose a horizontal top bar or a grouped vertical sidebar, drag pages into your order (or use **Move up / Move down**), and hide pages without deleting anything. Restore them with **Restore hidden pages**. The **b. beast** logo menu lists every page, including hidden ones, and right-clicking a nav item lets you move it earlier/later or hide it. The top bar shows every visible page, collapses labels to icons when space is tight, and the compact bottom bar follows your visible pages and order too.
- **Help pages are back.** The first page keeps the new Welcome design and exact wording. Five short Help pages follow for Capture, opening shelves, Inbox & Library, Games & Apps, and making beast yours. Use Back/Next, the dots, Skip, Close, or the arrow keys.
- **Clearer device cards.** Devices now show a concise status and clear actions, with full limits under **Device support details**. Cards are wide enough to read comfortably, wrap properly, and reflow to fewer columns when the window narrows. The page covers exact-model guidance for Blue Yeti/Logitech G HUB, TRUTHEAR SHIO and wired IEMs, EPOMAKER, Razer, Logitech, Wooting, AULA, and Xbox, and opens installed manufacturer apps from known locations when available.
- **Accent color everywhere.** Changing the accent now updates active navigation, icons, links, badges, outlines, focus rings, selected controls, and hover states too, not only main buttons. Small text stays readable and text on filled buttons keeps good contrast for any accent. Live preview, reset, and saving across restarts still work.
- **Edit thoughts right on the shelf panel.** Opening a thought now gives the title and note separate space: the note is the main readable area, wraps, and scrolls on its own. Click the note text (or focus it and press Enter/Space) to edit it inline. The right-hand editor, inline note, and preview stay in sync. Esc or Ctrl+Enter finishes editing, Close discards, and Save changes keeps it.
- **Settings is split into pages.** Settings now has a left page list for Opening shelves, Appearance, Navigation, Modules & Home, Shortcuts & menus, Integrations, Data & privacy, and Updates & help instead of one long scroll. Search still looks across all pages, and links to a section open its page. On narrow windows the pages become a scrollable row.
- **Seasonal effect with preview.** **Settings → Appearance → Seasonal effect** has gentle falling snow on by default. You can choose soft lumpy snow piled along the top edges of selected buttons, both effects, or off. Preview another choice in Settings before applying it. Snow now shows above the app, and your chosen snow keeps falling even when Windows reduced motion is on; the in-app Reduce motion setting turns it off. It does not block clicks or cover text. You can turn it off at any time.
- **Optional experimental button style with preview.** **Settings → Appearance → Button style** lets you compare the current buttons with the experimental style before choosing. The experimental style adds a filled accent for the active page or primary action, quieter outlined secondary buttons, compact icon/label/shortcut badges, slightly rounder corners, a small hover lift, and a short pressed state. Keyboard focus stays visible and reduced motion is respected. Current style stays until you apply the new one.
- **Automatic snapshots and restore preview.** beast saves a complete snapshot at startup each day and keeps the last 7, plus up to 5 manual snapshots. In **Backup & storage**, use **Backup now** or **Preview & restore** to see what will change before anything is replaced. Snapshots stay separate from import safety copies.
- **App volume and profile shortcuts (desktop).** **Devices** now has an **App volume** section to control each running app's playback volume and mute. You can also give a saved audio profile a global shortcut so it applies even while beast is in the tray.
- **Faster large libraries.** Library, Inbox, shelf collections, and Games & Apps show the first 60 items with **Show more** instead of building every card at once. Search and filters still cover everything, and small libraries look the same as before.
- **Includes the 0.3.0 hub features:** command palette, quick capture, project spaces, safe workflows, Home panels, Devices & Peripherals, Games & Apps playtime and optional Steam stats, module visibility, global shortcuts, and the plain-language update log.

### Improvements and fixes

- **Darker sidebar.** The sidebar box now uses a deeper near-black surface.
- **Build details.** **Settings → Updates** shows the build date and a short source fingerprint beside the version.
- **Local server protection.** The local API now rejects requests from other websites and adds stricter browser headers while keeping normal use unchanged.
- **Adjusting a cover from another editor** (item details, shelf settings, collection, project, or game/app editor) now returns to that editor with the crop applied instead of closing it. Increased shelf previews and cards now show saved shelf crops after refresh or restart.
- **Games & Apps Edit buttons are no longer clipped.** Card actions wrap cleanly, so **Edit** stays fully visible beside the trash button at desktop and narrower widths.
- **Saving a thought while editing its note inline now saves reliably.** The Save button no longer slides out from under the click when the inline note closes. Close still discards your unsaved note text.
- **The top bar fits more window sizes.** Buttons and labels no longer clip at medium or narrow desktop widths; labels collapse to icons or counts hide as space gets tighter, and everything stays reachable.
- **Faster repeat loads and cleaner startup.** Removed a missing font request on every load, trimmed unused font entries and duplicate effect styles, and unchanged app files are reused on repeat loads. No features or saved data changed.
- **Accent color reaches tags and suggestions too.** Tag chips, suggestion boxes and chips, the shelf splitter highlight, and workflow Enable checkboxes now follow your accent color and update live.
- **Settings → Help** now opens the full Help pages, not only the welcome note.
- **Steam** is unchanged. **Email** remains a plan only: no mailbox is connected and **Connect** stays disabled.

### Known limitations

- **Devices:** direct control is still limited to Windows audio volume/mute and saved audio profiles. Blue VO!CE, SHIO extra settings, EPOMAKER configuration, and AULA/Razer/Logitech/Wooting lighting, DPI, or profiles are not controlled directly. beast does not bundle vendor tools, flash firmware, inspect vendor app files, use input hooks, or automate vendor windows. Only hardware connected to the test PC was tested; Blue Yeti, TRUTHEAR SHIO, EPOMAKER, Logitech, Wooting, and AULA hardware were not available for hardware testing. See `docs/DEVICES.md`.
- **Steam (optional):** needs your own Steam Web API key and SteamID64, stored only in Windows Credential Manager. No live Steam account was available for testing here; real playtime and friend data were not verified. Private profiles or friend lists can hide data.
- **Email** remains a plan only. No mailbox is connected, and Connect stays disabled until provider review and security checks are complete.
- **Installer** is unsigned for Windows SmartScreen, so Windows may show a warning.
- Reminders, global shortcuts, and close-to-tray work in the Windows desktop app; the browser version lists reminders but cannot show toasts.

### Install or update

Version 0.3.1 is published on GitHub Releases: <https://github.com/earlybird-debug/beast/releases/tag/v0.3.1>. Download `beast_0.3.1_x64-setup.exe` and run it. Existing library items, uploads, collections, shelves, projects, workflows, reminders, Games & Apps entries, device profiles, and backups are kept in `%LOCALAPPDATA%\com.beast.desktop\data`. Installed 0.2.0 builds can update from **Settings → Updates**. The installer is unsigned for Windows SmartScreen, so Windows may show a warning.

## 0.3.0 — 2026-12-16 (internal preview; included in 0.3.1)

### What's new

- **Command palette.** Open it from anywhere with a global shortcut (default `Ctrl+Alt+Space`) or from the top bar. Search saved items, projects, shelves, games, apps, reminders, workflows, and actions with fuzzy search. Each result shows its type.
- **Quick capture.** Press the quick-capture shortcut (default `Ctrl+Alt+C`) to bring up a small capture popover. It reads clipboard text, links, or an image, lets you check what will be saved, and lets you pick the Inbox or a collection. Your unsaved capture is never replaced without asking.
- **Project spaces.** Group related saved notes, links, images, folders, apps, and reminders in one place. Add next steps, see recent activity, and turn a project or game into a workspace without copying the original items.
- **Workflows.** Build a named routine from safe actions: open an app or game, open a folder, or open a web link. Preview the action list before running, and edit, reorder, disable, or delete steps. Workflows do not run shell commands.
- **Home panels.** Show or hide panels for favorites, recent items, projects, upcoming reminders, games, and device status, and move them up or down. Your opening shelves stay at the top of Home.
- **Devices & Peripherals.** See connected audio devices and peripherals with their model, connection type, and clear capability labels. Control volume and mute for Windows audio endpoints, and save or restore audio profiles. Other devices show whether they need manufacturer software or are status only.
- **Games & Apps extras.** Game cards can show Beast-tracked playtime for games launched through beast, optional Steam playtime and friend activity when you add your own Steam Web API key in Windows Credential Manager, and an optional per-game workspace.
- **Modules.** Hide areas you do not use, such as Reminders, Email, Projects, Workflows, Devices, or Games & Apps. Hidden modules keep their data.
- **User update log.** Settings → Updates links to this plain-language log. Release notes in the app come from the published update feed only.

### Improvements and fixes

- The icon crop editor now explains when a position slider has nothing to move, and disables that axis until you zoom in. At normal zoom a wide image can move left/right, while a square or portrait image may need zooming in first.
- The desktop build warns before replacing an unsaved capture.
- Games & Apps cards refresh their Beast-tracked playtime and last-played label as soon as a tracked session ends.
- The default app icon for new installs is the bundled Ichigo artwork (`desktop/src-tauri/icons/icon.ico`, `public/app-icon.png`). Settings → App icon can replace it; the `b.` logo is not the default installer icon.
- Cleaner project files and notes for publishing: every new build must be tested locally and approved before it is pushed or released.

### Known limitations and setup

- **Reminders** run only while beast is open or hidden in the tray. **Quit** stops them.
- **Global shortcuts** work in the Windows desktop app. The browser version keeps window-only shortcuts.
- **Device control:** Windows audio endpoints get direct volume and mute control. Choosing the Windows default playback or recording device opens Windows Sound settings. AULA, Razer, Logitech, and Wooting lighting/DPI/profile control needs the manufacturer app or a separate tool; beast does not bundle those tools. Exact supported models are shown in the Devices page.
- **Steam (optional):** needs your own Steam Web API key and SteamID64. The key is stored with Windows Credential Manager, never in beast's data file or backups. Private profiles or friend lists can hide friends, and beast shows that clearly.
- **Playtime tracking:** Steam games need Steam running and a matching game process to measure Beast-tracked time. Other launcher links may not expose a process to measure, so they show launch count and last launch time only.
- **Email** is still a plan only; no mailbox connects.
- **Installer** is unsigned for Windows SmartScreen, so Windows may show a warning.

### Install or update

0.3.0 was an internal preview. All of its features are included in the published 0.3.1 release. The in-app updater was tested separately from an older installed build to the published 0.2.0 release.
