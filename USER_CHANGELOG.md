# Beast release notes

Short, plain-language notes for each release. Downloads and full details are on [GitHub Releases](https://github.com/earlybird-debug/beast/releases).

## 0.3.7 — 2026-12-19

- Fixed **Gmail folder and list display**: folders use friendly system label names and hide unknown system labels, folder counts now match Gmail, message rows show an attachment marker, and the header no longer shows a misleading total from Google's estimate.
- Improved **Gmail list loading**: summary rows use a lighter Gmail message format while still detecting attachments.
- **Email** remains a local/development feature. Google and Microsoft provider review is still pending; see [docs/EMAIL.md](docs/EMAIL.md).

[Download beast 0.3.7](https://github.com/earlybird-debug/beast/releases/tag/v0.3.7)

## 0.3.6 — 2026-12-19

- Added **Email** as a local/development feature in the Windows desktop app: connect Gmail and Outlook accounts with your own public OAuth client IDs, browse folders, search, read conversations, save attachments on demand, keep local drafts, and send only after reviewing and pressing **Send email**. Tokens and the optional Google Desktop client secret stay in Windows Credential Manager; remote images are blocked by default. Google and Microsoft provider review is still pending; see [docs/EMAIL.md](docs/EMAIL.md).
- Added **File capture**: attach a local file from the new File tab or drop it into capture. Files are stored in the local data folder (up to 50 MB each), can be downloaded from their card or inspector, and changing an item away from File cleans up the stored file.
- Added **Beast local playlists** in Listening: create, edit, delete, and cover local-only playlists, add single or multiple selected local tracks, reorder and remove tracks, double-click to play, and relink missing files. Local playlists never sync to Spotify; Spotify playlists stay in Spotify.
- Added configurable **shortcuts** for Email, Reminders, Listening, and opening shelves. Shelf shortcuts can be assigned, changed, disabled, removed, or reset, with conflict checks; optional Windows-wide shortcuts are validated before saving.
- Improved **Reminders**: edit titles, descriptions, dates, times, recurrence, and timer lengths (with the old schedule replaced); finished reminders support multi-select delete, clear finished, and Undo. Due alerts avoid duplicate notifications after sleep or restart. Choose a custom snooze length from 1 to 1440 minutes (default 10), and reminders that came due while Beast was closed are marked with a banner, a badge, and one grouped Windows notification at next launch.
- Added streaming **`.beastbackup` backups and snapshots** for large libraries over 200 MB without loading the whole backup into memory. Backups now include the local music folder index (folders, track metadata, and custom covers, not audio files); older `.json` backups remain importable.
- Improved **Beast local playlists**: drag and drop tracks to reorder them, relink tracks that are absent from the library, and use clearer keyboard and screen-reader labels.
- Improved **Email setup guidance** when Google blocks sign-in with **Access blocked** / **403 access_denied**, including the exact Test users step.
- Improved security and reliability: link previews now connect only to validated public addresses, OAuth client IDs are checked for the correct provider format, provider responses are size-limited, long remembered Email connections are stored safely in Windows Credential Manager, and local covers, playlists, reminders, and backup restores are written more safely.
- Fixed **Email** reliability: reconnecting with a different mailbox is rejected, overlapping sign-in attempts are blocked, malformed message headers no longer cause crashes, and large attachment downloads work reliably.
- Reduced unnecessary disk writes when deleting items without linked reminders or saving reminder links.
- Reorganized large server, Email, and Listening modules into smaller files and shared the test-server harness (internal maintainability; no behavior change).

[Download beast 0.3.6](https://github.com/earlybird-debug/beast/releases/tag/v0.3.6)

## 0.3.5 — 2026-12-18

- Added **Launch beast when Windows starts** in Settings → Data & privacy.
- Fixed capture drag-and-drop on shelves in the Windows desktop app. Dragging now reorders from any sort and switches the shelf to Manual order. Dragging images into capture dropzones works again on Windows too.
- Added playlist pinning in Listening: right-click a playlist and choose **Pin to top of library**. Pinned playlists stay at the top in Library and Home.
- Settings search now jumps to the matching page, scrolls to and highlights the option, and cycles matches with Enter. Page tabs show match counts.
- Improved the Listening layout with more room for playlists and the queue, including sidebar navigation.
- Games and apps launched from Beast now start outside Beast's process tree, so Riot Client, VALORANT, and other launched programs do not appear under Beast in Task Manager.
- Animated app icons in Games & Apps and Home panels use a still image in small icon slots to reduce memory use.
- Improved Listening details: the now-playing menu works from the keyboard, includes artist and album navigation, and Add to playlist waits for playlists to finish loading.
- **Spotify notice:** Spotify has not reviewed or approved Beast. Live Spotify features are unofficial and provided as-is. Use your own Spotify Developer app Client ID. Spotify's Personal access limit applies per Client ID, not to Beast overall: each app can be used by its owner plus up to five other Spotify users. See `docs/SPOTIFY.md`.

[Download beast 0.3.5](https://github.com/earlybird-debug/beast/releases/tag/v0.3.5)

## 0.3.4 — 2026-12-18

- Clarified that Spotify's five-user limit applies per Spotify Developer app Client ID, not to Beast overall. Each person can create their own Developer app and use their own Client ID.
- Fixed the in-app Spotify guide link so installed users can open `docs/SPOTIFY.md` from Listening and Settings.
- **Spotify notice:** Spotify has not reviewed or approved Beast. Live Spotify features are unofficial and provided as-is. Use your own Spotify Developer app Client ID. Spotify's Personal access limit applies per Client ID, not to Beast overall: each app can be used by its owner plus up to five other Spotify users. See `docs/SPOTIFY.md`.

[Download beast 0.3.4](https://github.com/earlybird-debug/beast/releases/tag/v0.3.4)

## 0.3.3 — 2026-12-18

- Added **Listening** for Spotify: connect your own Spotify Developer app Client ID to search, browse, play, and edit playlists inside Beast. Live playback needs the Windows desktop app and Spotify Premium.
- Added playlist detail and cover editing with zoom and framing, Liked Songs, add/remove playlist tracks, and removing a playlist from your Spotify library.
- Added song and playlist context menus, double-click to play, and a mini-player that stays available outside Listening.
- Added **Local files**: index and play music from folders you choose, with local covers and focus settings.
- Added drag-and-drop and keyboard reordering for library and collection cards.
- Improved Windows audio session naming so Beast audio appears as Beast in apps such as EarTrumpet.
- **Spotify notice:** Spotify has not reviewed or approved Beast. Live Spotify features are unofficial and provided as-is. Use your own Spotify Developer app Client ID. Spotify's Personal access limit applies per Client ID, not to Beast overall: each app can be used by its owner plus up to five other Spotify users. See `docs/SPOTIFY.md`.

[Download beast 0.3.3](https://github.com/earlybird-debug/beast/releases/tag/v0.3.3)

## 0.3.2 — 2026-12-17

- Added a **Beast** Start Menu shortcut so the running app can be restored from Windows Search.
- Closing the window still hides Beast in the tray by default; **Quit** fully exits.
- Added an optional Start Menu shortcut script for portable copies.
- Clarified close-to-tray behavior in Settings.

[Download beast 0.3.2](https://github.com/earlybird-debug/beast/releases/tag/v0.3.2)

## 0.3.1 — 2026-12-17

- Added **Adjust cover** framing for image items, shelves, collections, projects, and games/apps.
- Added navigation layouts, reorderable pages, and a Pages menu.
- Added split Settings pages, inline thought editing, accent colors across the interface, and optional snow and button-style previews.
- Added automatic snapshots and restore previews.
- Improved device cards, Games & Apps actions, and Help pages.

[Download beast 0.3.1](https://github.com/earlybird-debug/beast/releases/tag/v0.3.1)

## 0.3.0 — 2026-12-16

- Added the command palette, quick capture, project spaces, safe workflows, Home panels, Devices & Peripherals, Games & Apps extras, reminders and timers, and modular settings.
- Added signed in-app updates, local game discovery, and configurable global shortcuts.

[Download beast 0.3.0](https://github.com/earlybird-debug/beast/releases/tag/v0.3.0)

## 0.2.0 — 2026-12-15

- Added the Windows desktop app, automatic backups, Games & Apps catalog, custom app icon, and signed updates.
- Expanded capture, shelves, collections, and discovery.

[All releases](https://github.com/earlybird-debug/beast/releases)
