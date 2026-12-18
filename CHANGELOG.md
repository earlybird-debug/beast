# Changelog

## 0.3.2 — 2026-12-17 (published)

### Added

- **Reopen from Windows Search / Start Menu (`main.rs`, `installer-hooks.nsh`, `tauri.conf.json`):** fixed loopback port 47823 remains the single-instance lock. The running instance now accepts an activation handshake (`activate` -> `beast-instance <pid>` -> `go`) on a listener thread; a second launch connects, calls `AllowSetForegroundWindow(pid)`, and exits without starting a window, server, or background process. The running instance waits briefly for its main window, then shows, unminimizes, focuses, and calls `BringWindowToTop`/`SetForegroundWindow`. After Quit, the port is released and the next launch starts normally. Tray menu item renamed **Open Beast**; Settings copy explains X hides vs Quit exits.
- **Beast Start Menu shortcut (`desktop/src-tauri/nsis/installer-hooks.nsh`):** NSIS post-install hook deletes old `beast.lnk` and creates `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Beast.lnk` pointing at `$INSTDIR\beast-desktop.exe` with AUMID `com.beast.desktop`, including silent in-app updates; post-uninstall removes it only when it targets this install. Runtime custom-icon updater still refreshes it.
- **Portable shortcut helper (`scripts/portable-shortcut.ps1`):** optional `-PortableDir` adds `Beast.lnk`; `-Remove` removes it only if it targets that portable copy; refuses to overwrite a shortcut for another target.
- **AGENTS.md:** added mandatory start-of-task guidance (read docs/current code, check working tree, load relevant skills, self-contained helper briefs, parallel only with non-overlapping ownership, lead integration/review, preserve data and keep secrets/private material out of public files). Added `AGENTS.md` and `desktop/src-tauri/nsis` to `scripts/export-public.mjs`.

### Verified

- `npm run check` exit 0; `cargo check --release` exit 0.
- Signed 0.3.2 installer built (`scripts/build-release.ps1`): `beast_0.3.2_x64-setup.exe` 30,688,916 bytes, SHA-256 `b2a74eade1bb7c9ae8f6578ad3936e684fb2683cdf8a5db723bb323468864a75`; `.sig` SHA-256 `8589bb70e6467a758ad80703f2c13954f62d10d54a691904b94dd8b1f11fe171`; build-info `builtAt` `2026-12-17T23:56:01.980Z`, sourceHash `97e51e0b1270ec882669c58010299c657a7fed57fcb4ffe49c35c1673c971663`. Generated `installer.nsi` includes `nsis/installer-hooks.nsh`.
- Silent install exit 0; installed DisplayVersion 0.3.2; installed runtime `server.js`/`settings.js`/`build-info.json` match build; Start Menu `Beast.lnk` exists (old `beast.lnk` absent), target `%LOCALAPPDATA%\beast\beast-desktop.exe`, AUMID `com.beast.desktop` (`Get-StartApps` shows `Beast`), icon updated to `app-icon.ico`.
- Real packaged Windows flow on installed 0.3.2: closed with X -> hidden, process/server stayed alive; Windows Search (Win key, typed Beast, Enter) -> same PID 10612, same node 18812, same port 64378, window visible/focused, log "Asked the running beast window to open."; repeated hide + Search reopen -> same result; minimized then Search reopen -> restored (minimized false), focused, same PID/ports; tray **Open Beast** real click -> visible/focused same PID; tray **Quit** real click -> process/node gone, port 47823 and server port released; Search after Quit -> fresh PID 18204, new node 5748, new port 56380, visible/focused, version 0.3.2. No duplicate window/server at any step.
- Portable shortcut flow: refreshed `desktop/dist/portable` from 0.3.2 build; script refused to overwrite installed shortcut; after temporarily backing up installed shortcut, script added `Beast.lnk` -> portable exe, launched portable 0.3.2, hide + shortcut relaunch restored same PID 3796/port 60247, tray Quit stopped it, `-Remove` deleted shortcut; installed `Beast.lnk` restored.
- Saved data: pre-install backup in `%LOCALAPPDATA%\Temp\beast-pre-0.3.2-data`; `library.json`, `hub.json`, `launcher.json`, `reminders.json`, `app-icon.png`, `app-icon.ico`, `pinterest.json` hashes unchanged; only `desktop.log` and normal startup snapshot `backups/snapshots/auto-2026-12-18.json` added.
- Not verified: full uninstall of 0.3.2 (hook cleanup path not exercised), and in-app update from 0.3.1 to 0.3.2 was not run end-to-end (same signed channel; installer silent update path exercised locally).

### Published release (2026-12-17)

- Public source pushed to `earlybird-debug/beast` `main`; tag `v0.3.2`; stable latest GitHub Release with `beast_0.3.2_x64-setup.exe`, `.sig`, `latest.json`, and `SHA256SUMS.txt`.
- `latest.json` SHA-256 `f39b58d90a6ceec413f6c527677ba18d5962f10565f3e1cbbc4b5472c89fc06c`; `SHA256SUMS.txt` SHA-256 `f543a55df0c763b5aa08b6ea5ae8003f850f0afbcec5f96e1cda18e2d6ffa20a`; release notes extracted from `USER_CHANGELOG.md`.

## 0.3.1 — 2026-12-17 (published)

### Follow-up pass — settings pages, snow, snapshots, large-data paging, audio, security

#### Added

- **Settings pages (`settings.js`, `settings-extra.js`, `styles.css`):** Settings now has 8 pages (**Opening shelves**, **Appearance**, **Navigation**, **Modules & Home**, **Shortcuts & menus**, **Integrations**, **Data & privacy**, **Updates & help**) with a left page rail, independently scrolling page panels, keyboard arrow/Home/End navigation, search across all pages with grouped matches/counts and Clear, and preserved deep links/focus behavior (all section aliases and `{slot}` open their page). At ≤820 px the rail becomes horizontal scrollable page tabs. Every section ID and control remains intact.
- **Automatic rolling snapshots (`server.js`, `data.js`):** startup + daily automatic snapshots are stored separately in `data/backups/snapshots/` (newest 7 auto + 5 manual kept) and include library/settings, hub projects/workflows/device profiles, launcher entries + media, reminders, and uploads. **Backup & storage** now lists snapshots, has **Backup now**, and **Preview & restore** shows current vs snapshot counts and item/collection/project/workflow/device-profile/launcher/reminder/shelf/image/settings changes before confirmation; restore saves normal pre-restore safety copies first. APIs: `GET/POST /api/snapshots`, `GET /api/snapshots/:id/preview`, `POST /api/snapshots/:id/restore`.
- **Desktop app audio (`extras.rs`, `main.rs`, `devices.js`, `devices-extra.css`):** **Devices → App volume** lists active Windows app audio sessions with per-app volume sliders and mute buttons, refreshed on demand. Saved audio profiles can be assigned a global shortcut in the Audio profiles section; the shortcut is saved in `data/audio-profile-shortcut.json`, re-registered at startup, rejects invalid/conflicting shortcuts, and applies the profile's volume/mute state directly in Rust even when the window is hidden or in the tray. Browser mode shows clear unavailable notes for both.
- **Build identity (`desktop/prepare.mjs`, `server.js`, `updater.js`):** `prepare.mjs` writes `build-info.json` (`builtAt` + deterministic SHA-256 source fingerprint) into the staged runtime; `/api/info` returns `build`; **Settings → Updates** shows `Build <date/time> · <hash8>` (or `Source run · <hash8>` for dev runs).

#### Fixed

- **Snow did not show up (`effects.css`):** `.snow-layer` sat at z-index 30 below `.app-shell` (z-index 40), and the OS `prefers-reduced-motion: reduce` rule hid it completely. The layer is now z-index 45 with `contain: layout paint`, brighter flakes, and chosen snow keeps falling even when Windows reduced motion is on; the in-app **Reduce motion** setting still hides it.
- **Snow-cap redesign:** caps are now layered, asymmetric, lumpy snow piles hugging the top edge with soft puffs and slight corner overhang (pseudo-elements `::before` + `::after`), matching the Appearance preview; option label is now **Snow piled on buttons**.
- **Darker sidebar:** `.side-nav-panel` now uses a near-black `#060808 → #020303` gradient with a subtle border and inner edge shadow.
- **Remaining accent literal:** `.confirm-body code` / `.data-modal code` now uses an accent `color-mix` background instead of fixed teal.
- **Local API security:** `/api/*` rejects requests with a mismatched `Origin` header and `Sec-Fetch-Site: cross-site` (403) while same-origin browser and no-Origin Node/curl clients still work; API/static/media responses add `Referrer-Policy: no-referrer` and `Cross-Origin-Resource-Policy: same-origin`; existing Host allowlist, CSP, and ETag/304 behavior remain. Tauri `app.security.csp` stays null because the window loads the external localhost server URL; the server CSP applies to the document.

#### Optimized

- **Large-library performance (`views.js`, `cards.js`, `launcher.js`):** measured with 5,000 items, 220 collections, 1,667 inbox items, and 280 launcher entries. Library route 5,873 → 192 ms (DOM nodes 128,382 → 2,441), Inbox 2,187 → 106 ms, shelf 0 921 → 138 ms, Games & Apps 188 → 66 ms, Library search 7,173 → 124 ms, Collections ~260 → ~140 ms; cold Home load ~0.48 s stayed unchanged. Library/Inbox/shelf collection/Games lists show 60 items at a time with **Show more**; search/filter resets paging and still covers the whole library; Collections precomputes per-collection items; card stagger delay is capped.
- **Accent test (`review/tools/test-accent.mjs`):** new reusable automated test changes through `#29335c`, `#b5651d`, and `#e8c547` live in Appearance and checks tokens, contrast ≥4.5, capture button, brand dot, tag chips, suggestion chips/boxes, splitter grip, data-modal code chip, and every route (`home`, `library`, `inbox`, `collections`, `projects`, `workflows`, `devices`, `games`, `reminders`, `email`).

#### Verified (follow-up pass)

- `npm run check` exit 0; `cargo check` in `desktop/src-tauri` exit 0.
- Existing suites after integration: `test-hub.mjs` 81/81, `test-ui.mjs` 44/44, `test-031.mjs` 79/79.
- `test-accent.mjs` 52/52; backend snapshots/security/build checks 23/23 + 6/6 + 7/7; snow/sidebar checks 11/11; Settings page checks (mapping, keyboard, deep links, search/clear/no-match, 1440/1100/720/480 fit, no exceptions); performance checks above incl. Show more expanding 60→120 and small-data unchanged; Devices browser checks and mocked desktop interactions pass.
- Visual screenshots inspected for falling snow, topbar/sidebar snow piles, sidebar dark surface, Settings Appearance page, and 480 px Settings tabs. Snow still animates when Windows reduced motion is on; transform changed over time.
- Code-signing check: no genuinely free trusted Windows certificate option; SignPath Foundation is only a possible future OSS application (currently artwork licensing/CI requirements not met); self-signed does not remove SmartScreen. Skipped for now.
- Final local rebuild/reinstall: signed `beast_0.3.1_x64-setup.exe` 30,680,033 bytes, SHA-256 `379353557c911edf8d88dac03f9d0a416653fd9d32e840420d7b7e659749960f`; build-info `builtAt` `2026-12-17T04:12:47.640Z`, `sourceHash` `ab1100ac7b9be6be4214921034b450dd8614f8fe870177913af17c49aa81d2c9`; silent install exit 0; installed runtime files match staged runtime hashes; real desktop data hashes unchanged. Read-only installed-app check: Updates shows `Build 2026-12-16 20:12 · ab1100ac`, 8 Settings pages, darker sidebar gradient, seasonal **Both** preview shows 10 flakes and snow piles without applying (saved effect stayed off), `audio_list_sessions` returned 20 sessions with `id`/`name`/`processId`/`volume`/`muted`, `audio_profile_shortcut_status` returned `ok`, no exceptions; `test-desktop-031.mjs` 16/16 on the installed app with data unchanged.
- Not verified: real desktop volume/mute writes and applying a saved profile shortcut with a hidden window were not exercised (no writes to user audio), and not every edge case was tested in Chrome.

#### Published release (2026-12-17)

- Public source pushed to `earlybird-debug/beast` `main` as release commit for **v0.3.1**; tag `v0.3.1`; stable latest GitHub Release with `beast_0.3.1_x64-setup.exe`, `.sig`, `latest.json`, and `SHA256SUMS.txt`.
- Final signed installer from `scripts/build-release.ps1`: 30,694,287 bytes, SHA-256 `bfd584a545bccb3b351f3fdb6363873a7bf69be0a6d4ab6407db944b9075e49e`; signature SHA-256 `f8eef82248c1cc1320459b7cc833379f298529cb532f588337c3aaed8563a79f`; `latest.json` SHA-256 `c8e2194b3da129d66878c82e07e8d749fcb4602866678f75056a326c24eea64f`. Build info: `builtAt` `2026-12-17T05:02:15.902Z`, `sourceHash` `ab1100ac7b9be6be4214921034b450dd8614f8fe870177913af17c49aa81d2c9`. Bundled `USER_CHANGELOG.md` matches the release notes extracted from `USER_CHANGELOG.md`; `latest.json` signature matches `.sig` byte-for-byte.

### Added

- **Configurable navigation (`public/js/navigation.js`, `public/nav.css`):** new **Settings → Navigation** section with top-bar/sidebar layout choice, drag ordering plus accessible **Move up / Move down**, per-page show/hide, and **Restore hidden pages**. Default top bar now shows every visible page; nav labels collapse to icons with titles/aria-labels at 761–1800 px, action labels and the palette key hint hide at 1461–2040 px, and 761–900 px tightens nav padding/gaps and hides count badges so nothing overflows. Sidebar uses grouped **Pages** / **Workspace** links with the active page filled by the accent token and collapses at ≤900 px; mobile bottom nav returns at ≤760 px. The **b. beast** logo menu lists all module-enabled pages including nav-hidden pages (hidden tag) so nothing becomes unreachable. Nav items have a Beast right-click menu (**Move earlier**, **Move later**, **Hide page**) without touching text-field context menus. Preferences persist as `settings.navLayout` (`top`/`side`) and `settings.hiddenPages` (array of page ids).
- **Accent token consistency:** `core.js` derives `--accent`, `--accent-hover`, `--accent-hi`, `--accent-soft`, and a contrast-checked `--accent-ink` from `settings.accent`; `--accent-ink` uses warm paper when AA contrast ≥4.5, otherwise the stronger of white/black. Replaced all 69 hardcoded accent rgba/hex values in `styles.css` with `color-mix(in srgb, var(--accent...) N%, transparent)`. Live preview, save, reset, and restart persistence remain.
- **Seasonal effect (`public/effects.css`, `public/js/appearance.js`):** **Appearance → Seasonal effect** offers **Off** (default), **Gentle falling snow**, **Snow piled on buttons**, or **Both**, with an inline preview before **Apply**. Falling snow is 22 lightweight CSS-animated flakes in a `pointer-events: none` layer at z-index 45; caps use layered `::before`/`::after` snow piles on accent/primary and capture controls. Chosen snow still falls under Windows reduced motion; the in-app **Reduce motion** setting hides it. Saved as `settings.seasonalEffect`.
- **Experimental button style (`public/effects.css`, `public/js/appearance.js`):** **Appearance → Button style** previews current vs experimental side by side before opting in (**Apply**, **Use current buttons**; turning off is explicit). Scoped to `html[data-button-style="experimental"]`: filled accent active/primary, quiet outlined secondary, subtle hover/selected highlights, compact icons/labels/kbd badges, 5–6 px radii, restrained depth, small hover lift and pressed state; keyboard focus and reduced-motion rules are kept. Saved as `settings.buttonStyle` (`current` default / `experimental`).
- **Thought-on-shelf layout and inline editing (`public/thought.css`, `public/js/inspector.js`, `public/js/covers.js`):** `.inspector-visual--thought` is a flex column; title/headline sit in flow above a dedicated `.thought-note-area` with the note as primary readable content, wrapping and scrolling independently. Clicking the note preview or pressing Enter/Space on it opens an inline `<textarea>` with an edit hint. Typing stays synced with the right-hand editor and preview; the right editor also updates the inline textarea. Esc/Ctrl+Enter/blur exits edit mode, **Close** discards, **Save changes** persists.
- **Docs:** `README.md`, `PROJECT_BRIEF.md`, `DESIGN.md`, `AGENTS.md`, `USER_CHANGELOG.md`, and local-only creator notes updated. Email remains plan-only; creator setup stays out of public/tracked docs.

### Fixed

- **Games & Apps Edit button clipping:** `.launcher-actions` now wraps (`.btn { flex: 0 1 auto }`, accent Launch grows, `.launcher-remove { margin-left: auto }`), so **Edit** stays fully visible beside the trash action at desktop and 1024 px.
- Restored visibility of the note preview while inline editing and removed the temporary textarea cleanly on exit.
- **Save while editing a thought inline:** clicking **Save changes** during inline note editing could miss because closing the inline editor on mousedown moved the footer button about 94 px before mouseup. The inline editor now stays mounted while focus/pointer moves to the action bar and closes after the click, so **Save changes** persists and **Close** discards as labelled.
- **Top bar overflow:** removed clipped controls at 1721–2040 px (action labels/palette hint now hidden 1461–2040 px) and 761–900 px (compact nav gap/padding, hidden count badges); measured no horizontal overflow at 761–2040 px.
- **Accent consistency leftovers:** `.tag-chip`, `.suggest-box` / `.suggest-chip`, and the splitter grip hover background now use accent tokens/`color-mix` instead of fixed teal/navy; `.workflow-inline-check input` uses `accent-color: var(--accent-hi)`. Verified accent `#29335c` → `#b5651d` updates computed colors live.
- **Post-audit fixes:** the compact bottom bar now renders Home, the first two visible non-Home pages, and Capture so hiding/reordering pages reflows it; context-menu **Move earlier / Move later** moves relative to visible pages (no hidden-page no-op) and restores focus to the moved item or Pages menu button; thought inline-edit focus ring uses dark ink (`#050505`) for contrast on paper; `--accent-hover` falls back to a darker shade when lightening would drop ink contrast below AA, and experimental/sidebar accent gradients darken instead of lightening so checked ink stays ≥4.5:1.
- `test-hub.mjs` and `test-031.mjs` updated for intentional nav changes (all visible pages in top bar; Navigation settings selector).

### Optimized

- **Missing font preload (also fixed):** `public/index.html` preloaded nonexistent `/fonts/dm-sans-500.woff2` on every load (404); it now preloads `/fonts/dm-sans-400.woff2`.
- **Label font catalog:** `public/js/fonts.js` derives `LABEL_FONTS` from `LABEL_FONT_GROUPS` instead of duplicating the list and drops nonexistent 500-weight font file paths; 18,001 → 9,456 bytes with identical font ids, names, and order.
- **Effect styles:** `public/effects.css` deduplicates shared experimental button-style and preview selectors and uses `:is()` for snow caps; 17,074 → 15,296 bytes.
- **Conditional caching:** static, media, and launcher-media responses from `server.js` send `ETag` and `Last-Modified`; matching `If-None-Match` requests return `304` with no body (repeat browser loads reuse unchanged CSS/JS/fonts).
- **Dead code cleanup:** removed obsolete top-nav nth-child hiding rules and old bottom-nav grid templates from `styles.css`, unused imports/dynamic imports in `settings-extra.js`, and the unused parameter in `navigation.js`.

### Verified

- `npm run check` passes (server and all browser modules including `navigation.js`).
- Focused browser/API pass: 53/53 checks (fresh temp server + headless Chrome) covering nav settings/API validation, top and sidebar layouts, compact/narrow reflow (1470/1100/820/700/720 px), logo menu incl. hidden pages, hide/restore, move up/down, drag reorder, nav right-click menu and text-field right-click preservation; accent live change/contrast/persistence/reset; thought desktop/narrow layout, keyboard inline edit, bidirectional sync, Esc/close/save; seasonal preview/apply/off/reduced motion/persistence; button-style preview/apply/restore/persistence; Games Edit visibility at 1470/1280/1024; Email plan-only/Connect disabled; no browser exceptions.
- Existing suites: `test-ui.mjs` 44/44, `test-hub.mjs` 81/81, `test-031.mjs` 79/79.
- Not verified: physical device/touch, browsers other than Chrome, and full visual inspection inside the rebuilt Windows Tauri/WebView2 window (installed files and served assets match source; layout verified in Chrome).
- Post-audit regression checks: `npm run check` plus 10/10 targeted browser checks for bottom-bar hide/reorder reflow, context-menu move past a hidden page, focus restore, ink/hover contrast on a borderline accent, gradient direction, and thought focus ring; existing suites re-run after the fixes (UI 44/44, hub 81/81, 0.3.1 79/79).
- Performance/fix pass (fresh temp data + headless Chrome): layout/network diagnostic on all 10 routes (top and sidebar) found zero overflow at 761–2060 px and 0 failed requests after the preload fix; feature regression 20/20 (thought inline edit typing/Escape/reopen/Save/Close/blur; Games Edit visible/clickable @1470 and 1024 and opens editor; seasonal preview→apply→persist→reset; button-style preview→apply→persist→reset; Navigation layout switch and persistence; no browser exceptions); `test-hub.mjs` 81/81, `test-ui.mjs` 44/44, `test-031.mjs` 79/79 after all edits; `curl` confirmed conditional GET `304`/0 bytes vs `200`/235,205 bytes for `styles.css`.
- Not re-verified visually by screenshot after the CSS refactor (layout, computed styles, and controls were checked in headless Chrome instead); Steam unchanged and Email still plan-only.
- Narrow Games Edit checks (23/23): Edit button fully visible and clickable at 1470/1280/1024/900/820/768/700/600/560/530/520/480 px in top layout and 1024/901 px sidebar; no document/card overflow or text clipping. Accent live change updated `--accent-hi` and computed tag/suggest colors without reload.
- Local desktop rebuild/reinstall (2026-12-17, pre-release test): `scripts/build-release.ps1` built signed `beast_0.3.1_x64-setup.exe` (30,665,503 bytes; SHA-256 `f0fc51c4cac19d1bb72336bf2cb34df52745cc1ffa4fecdc965b83adad39fbb2`), silent install exit 0; installed runtime key files (`index.html`, `styles.css`, `effects.css`, `nav.css`, `thought.css`, `navigation.js`, `inspector.js`, `appearance.js`, `fonts.js`, `settings-extra.js`, `server.js`) match source SHA-256; real desktop data file hashes unchanged; app relaunched and its bundled server returned 200 for new CSS/JS with `styles.css` served hash matching source. Local staging `review/local-0.3.1/` updated; temporary data-hash snapshots removed.

## 0.3.1 — 2026-12-17 (earlier pass; included in published release)

### Added

- **Shared non-destructive cover framing** (`public/js/cover-adjust.js`, `covers.js`): drag frame/image pan, corner resize handles, zoom slider, keyboard arrows/`+`/`-`/Shift, live destination-aspect preview, **Reset position**, and save/reset. Normalized crop `{x,y,w,h}` is stored per destination: `item.coverCrop`, `shelf[].coverCrop`, `launcher[].coverCrop`, and new `collection.coverCrop` / `project.coverCrop`. Source files are unchanged. Wired into item inspector + image context menu, shelf editor, collection editor, project editor, and launcher editor.
- **Optional collection and project covers** (`server.js`, `public/js/collections.js`, `projects.js`, `views.js`): upload/replace/remove/adjust with `/api/upload`; collection cards use 5:2 covers and project cards/detail pages use 16:7 covers. Image reference cleanup/export includes collection and project covers.
- **Pages menu and nav organization** (`public/index.html`, `public/js/views.js`, `app.js`, `core.js`, `server.js`, `settings-extra.js`): brand control is a marked **Pages** button that opens a menu with all available pages, counts, active page, and **Reorder or hide pages**. Top nav shows Home plus first 3 ordered pages and compacts on narrower widths. Bottom nav keeps Home/Library/Inbox/Capture. Settings → Modules adds drag-and-drop and accessible Move up/down ordering persisted in `settings.navOrder`; hidden modules retain data.
- **Six Help pages restored** (`public/js/onboarding.js`, `styles.css`): page 1 keeps the exact Welcome markup, copy, and IDs; pages 2–6 are a Help tour (Capture, opening shelves, Inbox & Library, Games & Apps, Make it yours) with Back/Next, dots, Skip, Close, arrow keys, and responsive art.
- **Exact-model device support routing** (`public/js/devices.js`, `docs/DEVICES.md`): concise summary + actions + expandable **Device support details** for Blue Yeti/G HUB, TRUTHEAR SHIO vs wired IEMs, EPOMAKER (USB/2.4 GHz/Bluetooth/generic), Razer, Logitech, Wooting, AULA, Xbox/Microsoft, and unknown devices. Desktop `manufacturer_app_status` and `open_manufacturer_app` (`extras.rs`, permissions, `main.rs`) detect G HUB, Synapse, and Wootility in allowlisted install paths and open the app or official page.
- **User-facing device and sanitized email docs**: new `docs/DEVICES.md`; `docs/EMAIL.md` rewritten user-first. Account-specific provider setup and verification steps are kept in local-only notes outside the public repository.

### Changed

- Device card layout stacks title and badges, uses `minmax(min(100%, 372px), 1fr)` grid (340px at ≤1120px, single column at ≤720px), removes character-by-character word breaks, puts facts in stacked rows inside `<details>`, and lets global button labels wrap.
- Modal shell (`core.js`) supports stacked dialogs (`stacked: true`): cover adjust opens above the current editor, makes the parent inert, restores it on close, and non-stacked opens close the full stack. Fixes editors staying open with updated crops after saving.
- `normalizeShelfEntry` in `core.js` keeps `coverCrop`; shelf tiles and Settings preview apply saved crops.
- Saved crops render through CSS `object-view-box` with `object-fit: cover` (and a fallback for browsers without support) in cards, shelf tiles, the tall shelf page, inspector visuals, collection/project/launcher covers, and editor previews. The chosen area is no longer stretched when a container has a different shape; the adjuster fits and scales small source images up so the frame and handles stay usable.
- Settings → Help copy now says **Open Help pages** and describes all six pages.
- Version bumped to **0.3.1** in `package.json`, `desktop/package.json`, `desktop/src-tauri/Cargo.toml`, `desktop/src-tauri/tauri.conf.json`.

### Verified

- `npm run check` passed (now includes `public/js/cover-adjust.js`).
- `cargo test --release --manifest-path desktop/src-tauri/Cargo.toml -- --nocapture`: 10/10 passed, including the new `manufacturer_app_status` / `open_manufacturer_app` command compilation and validation paths.
- `node review/tools/test-031.mjs`: 79/79 checks passed on temp server data (port 4290): device cards at 1470/1100/900/720/480 px with no title character-wrapping, overflow, or clipped buttons; expandable support details; Pages menu active page/counts; Move up/down + drag-and-drop order persistence; hide/show module data retention; narrow nav keeps Home/Capture; shared cover adjuster for item, shelf, collection, project, and launcher covers with mouse drag, touch pan, corner resize, keyboard, zoom, Reset position, crop persistence per destination, live preview, original upload byte-identical, and reload persistence; small 128 px source scales to 435 px in the frame workspace; rendered crops use `object-fit: cover` + computed `object-view-box` insets on item card, inspector visual, opening shelf tile, tall shelf stage, collection card, project card/detail, and launcher card (no `fill` stretch); 6 Help pages with exact Welcome page 1, navigation dots, Back/Next/Close/Skip, arrow keys, and 480 px layout.
- `node review/tools/test-hub.mjs`: 81/81 passed (updated for Pages menu/nav selectors).
- `node review/tools/test-ui.mjs`: 44/44 passed (updated for Pages menu navigation and sanitized Email copy without creator setup notes).
- `node review/tools/test-desktop-031.mjs`: 16/16 passed on the installed 0.3.1 desktop build using real data without edits: version 0.3.1, 4 real Windows audio endpoints with direct volume/mute controls, 12 real peripheral cards readable at 1280 px with no overflow, code-level `manufacturer_app_status` available (all three apps not installed in allowlisted paths), unknown `open_manufacturer_app` key rejected, Pages menu active/close, Help page 1 → 2, Settings nav rows (10) and module toggles (6), library/hub data unchanged.
- Local signed release build (`scripts/build-release.ps1`) succeeded after the crop-rendering fix: `beast_0.3.1_x64-setup.exe` (30,642,012 bytes; SHA-256 `1456fcf78661c04ba3aea1c2ae82dec0dca3e3d3326f95a9e28648e4fa1e341b`) and `.sig` staged in `review/local-0.3.1/`. Silent install exit 0; installed ProductVersion 0.3.1; bundled runtime code matches source (ignoring line endings). Real data was backed up to `review/backup/pre-0.3.1-data` before install; after install and checks only `desktop.log` differed (library, hub, launcher, reminders, uploads unchanged).
- Exposure audit (`review/tools/audit-public.mjs`) of `review/public-repo`: no secrets, private keys, tokens, `.env`, user data, `review/`, or machine paths. Older 0.2.0 commits keep the creator-oriented provider-requirements text (no credentials) in history; history is not rewritten, and the published `docs/EMAIL.md` is the sanitized user-facing version.
- Hardware limits: physical Blue Yeti, TRUTHEAR SHIO, EPOMAKER, Logitech, Wooting, and AULA hardware were not available; only this PC's real Windows audio endpoints and detected peripherals (including Razer Viper V2 Pro + generic Razer/HID interfaces) were tested. Manufacturer app shortcuts were not clicked to launch an external app or browser. Steam remains optional with no live account tested; Email remains a plan only.

## 0.3.0 — 2026-12-16 (internal preview; included in 0.3.1)

### Added

- **Command palette** (`public/js/palette.js`): keyboard-first palette with configurable global shortcut (default `Ctrl+Alt+Space`), fuzzy search with metadata fallback, clear result types, and actions for opening captures/projects/shelves/games/apps, starting capture/reminder/timer, opening Settings sections, and running workflows. Large-library search stays responsive with incremental scoring and a 60-result cap.
- **Quick capture** (`public/js/quick-capture.js`): clipboard-aware popover opened from `Ctrl+Alt+C` or the Home foot; reads clipboard link/text/image through the desktop `clipboard_read` command (`arboard`) or browser clipboard fallback, previews the exact content and destination, reuses the existing capture API, and guards unsaved edits with a discard confirmation.
- **Projects and workflows** (`public/js/projects.js`, `workflows.js`, `hub.js`): `hub.json` stores project spaces and safe workflows. Projects reference existing items and games without duplicating them and add next steps and activity. Workflows support app/game, folder, and URL actions only with preview, edit, reorder, disable, and delete; no shell action exists. Hub data is included in backups.
- **Home panels** (`public/js/home-panels.js`): optional panels for favorites, recent items, projects, upcoming reminders, games, and device status with hide/show ordering persisted in settings while the opening shelves remain first.
- **Devices & Peripherals** (`public/js/devices.js`, `device-scan.ps1`, `extras.rs`): Windows Core Audio endpoint listing (`audio_list_devices`), direct volume/mute writes (`audio_set_volume`, `audio_set_mute`), save/restore/delete audio profiles, and read-only PowerShell PnP scanning (name, maker, class, connection, status, VID/PID; no serials or full paths; capped at 80). Capability labels are exactly **Direct control**, **Status only**, **Requires manufacturer software**, and **Unsupported**; unsupported controls link to Windows/manufacturer settings. No vendor SDKs, firmware writes, or input hooks.
- **Games & Apps extras** (`public/js/launcher.js`, `steam.js`, `projects.js`): desktop playtime watcher measures launched targets and saves `playtimeMs`/`lastPlayedAt`; cards and Home panel show Beast-tracked time and recent play; per-game workspaces reference existing apps/folders/links/notes/reminders. Optional Steam stats use official Web API endpoints, user key stored only in Windows Credential Manager (`beast:steam-api-key` via `secret_set`/`secret_get`/`secret_delete`), fetched only on explicit action, kept in memory, and explain private/unavailable data.
- **Modular settings** (`public/js/settings-extra.js`, `settings.js`): module visibility (hidden modules fall back and keep data), global shortcut manager with Windows registration conflict reporting, Steam integration setup, privacy/data-flow details, and a Settings → Updates link to the plain-language update log.
- **User update log** (`USER_CHANGELOG.md`): separate from this file; staged into desktop runtime, served by `/api/update-log`, shown in Settings → Updates, and extracted for release notes with `scripts/release-notes-from-user-changelog.mjs`.
- **Publishing rule:** ask before any public push/release; after approval update GitHub wherever necessary for the new published build. Recorded in `AGENTS.md`, `review/PUBLISH.md`, and README.

### Changed

- Version 0.3.0 was an internal preview later included in 0.3.1.
- Desktop permissions add `allow-extras` covering clipboard, project path picker, folder/settings open, credential store, audio, and global shortcuts; new crates `tauri-plugin-global-shortcut` and `arboard`.
- `prepare.mjs` and public export include `device-scan.ps1` and `USER_CHANGELOG.md`; `npm run check` covers the new browser modules.
- Default app icon remains bundled Ichigo artwork (`desktop/src-tauri/icons/icon.ico`, `public/app-icon.png`, `desktop/app-icon.png` from `ichigocourage.jpg`). Icon editor axes without overflow are disabled with an explanation; initial state recalculates both sliders.
- `NOTICE` lists the new dependencies and license notes for device projects reviewed as reference only (AULA Toolkit GPL-3.0-or-later, OpenRazer GPL-2.0-or-later, Solaar GPL-2.0 Linux-only, Wooting Analog SDK MPL-2.0 input-only, Logitech G SDK proprietary). No vendor code is bundled.

### Fixed

- SteamID64 validation now requires exactly 17 digits or a blank value.
- Unrelated settings PATCHes no longer reset Home panel order/visibility to defaults.
- Palette fuzzy search now matches subtitle and keyword metadata.
- Plain sentence clipboard text is saved as a thought rather than misdetected as a URL; link and image clipboard previews are explicit.
- Games & Apps cards now add the Last played label and re-render after a tracked session when `loadLauncher()` refreshes an already-mounted view.
- Workflow editor explicitly states that shell commands are not supported; project icon typo fixed.
- Icon position sliders start disabled until an image is chosen and an axis has overflow.

### Verified

- `npm run check` passed.
- `node review/tools/test-hub.mjs`: 81/81 browser/API checks on temp data (port 4188).
- `node review/tools/test-desktop-hub.mjs`: 39/39 packaged desktop hub checks (global shortcuts, clipboard quick capture, audio reads/writes, profiles, peripherals, Credential Manager storage with leak checks, playtime tracking).
- `node review/tools/test-desktop-clicks.mjs`: 14/14 real mouse-click checks on tray **Reminders**, **Open beast**, **Quit**, and toast **Snooze 10 min**, **Done**, **Open** actions.
- `node review/tools/test-update-e2e.mjs`: 16/16 end-to-end update checks from a temporary signed installed 0.1.9 build to the published 0.2.0 GitHub release: feed check, download, signature verification, installer, automatic restart at 0.2.0, completion toast, and up-to-date re-check.
- Local signed 0.3.0 NSIS installer built; not uploaded separately (superseded by 0.3.1). No physical AULA/Razer/Logitech/Wooting hardware control or live Steam account was tested.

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
- The Email tab is a plan only; mailbox connection stays disabled until provider review, the privacy policy, and security checks are complete.
