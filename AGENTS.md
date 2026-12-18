# Agent notes for beast

## Start of every Beast task (mandatory)

- Read `AGENTS.md`, the relevant project brief and design notes (`PROJECT_BRIEF.md`, `DESIGN.md`, and docs for the area), and the current implementation. Check working-tree status instead of relying only on old chat history or summaries.
- Check and load relevant available project skills or procedures before changing files.
- Give each helper agent a self-contained task brief: goal, context, constraints, relevant files, file ownership, and acceptance checks.
- Use parallel agents only for independent work with non-overlapping file ownership. One lead agent integrates and reviews the final changes. An agent that finishes early may review another diff or run independent checks; it may edit another agent's area only after the lead coordinates ownership.
- Preserve user data and working features. Keep credentials, personal data, creator-only setup steps, and private screenshots out of tracked or public files.

## Publishing rule (mandatory)

- **Ask the user before any public action.** Do not commit/push to GitHub, create or edit releases, upload assets, edit the public repository, or otherwise publish a new build or change until the user has tested it locally and explicitly said to publish it.
- When the user approves a new published change or build, update GitHub wherever it applies: the public source repository (`earlybird-debug/beast`, `main`), the GitHub Release (`vX.Y.Z`), release assets (`beast_X.Y.Z_x64-setup.exe`, `.sig`, `latest.json`, `SHA256SUMS.txt`), release notes from `USER_CHANGELOG.md`, and any README/docs/release links that mention the version. Keep `review/public-repo` and release staging in sync.
- Never commit or publish local captures/library data, backups, email content, API/Steam credentials, signing keys, device serial numbers, private friend data, machine-specific paths, `.env` files, logs with personal data, or private review media.
- Use `USER_CHANGELOG.md` for GitHub release notes and the updater manifest. Keep developer notes in `CHANGELOG.md`.
- Before every push or release: check branch, remote, `git status`, staged files, and the full diff. Never force-push, rewrite history, change visibility, or delete a repository without explicit user approval.
- No new build is published until the user tests it. Local installers belong in local staging/build folders, not GitHub.

## Architecture

- **Local server:** `server.js` (plain Node, no framework) serves `public/` and the JSON API, persists `library.json`, `hub.json`, `settings`, uploads, and backups in `BEAST_DATA_DIR` (desktop uses `%LOCALAPPDATA%\com.beast.desktop\data`). `discovery.js` holds discovery taxonomy/scoring; `device-scan.ps1` is a read-only peripheral scan. Static/media responses send `ETag` + `Last-Modified` and answer matching `If-None-Match` with `304`; API requests reject cross-origin `Origin`/`Sec-Fetch-Site: cross-site` and responses add `Referrer-Policy: no-referrer` + `Cross-Origin-Resource-Policy: same-origin`. `data/backups/snapshots/` holds rolling automatic/manual snapshots separately from import safety copies (`/api/snapshots*`); `desktop/prepare.mjs` stages `build-info.json` (`builtAt` + source fingerprint) exposed via `/api/info` and Settings → Updates.
- **Browser UI:** `public/index.html` loads CSS in order `styles.css` → `nav.css` → `thought.css` → `effects.css` → `devices-extra.css`. Settings now renders 8 pages via `.settings-shell`/`.settings-pages`; all section ids remain and deep links open their page. JS is native ES modules with no build step: `app.js` is the router/shell, `core.js` holds settings defaults, API/preference helpers, and theme application, and feature modules live under `public/js/` (`views.js`, `navigation.js`, `settings.js`, `settings-extra.js`, `appearance.js`, `inspector.js`, `covers.js`, `onboarding.js`, etc.).
- **Desktop shell:** `desktop/` wraps the same server in Tauri 2 (Rust in `desktop/src-tauri/src/`); `desktop/prepare.mjs` stages server, public assets, docs, and `node.exe`. `main.rs` holds fixed port 47823 as the single-instance lock and activation channel (second launch restores/focuses the existing window); `desktop/src-tauri/nsis/installer-hooks.nsh` creates the **Beast** Start Menu shortcut; `scripts/portable-shortcut.ps1` optionally adds/removes one for portable copies.
- **Docs:** `README.md` and `docs/*` are public-facing and sanitized. Creator-only provider/setup details belong only in `review/creator-notes/` (gitignored/local, never in `review/public-repo`).

## Settings and data conventions

- Settings keys are validated on **both** sides: defaults/limits are in `server.js` (`DEFAULT_SETTINGS`, `normalizeSettings`, `PATCH /api/settings`) and `public/js/core.js` (defaults, `normalize*` helpers, `applyAppPreferences`). Add a key in both places and preserve it across partial PATCHes and imports.
- Current custom keys: `navOrder`, `hiddenModules`, `navLayout` (`top`/`side`), `hiddenPages` (array of page ids), `seasonalEffect` (`off`/`falling`/`caps`/`both`), `buttonStyle` (`current`/`experimental`), `accent`, `reduceMotion`.
- Page visibility: `pageVisible(id)` means module enabled and not in `hiddenPages`; `menuNavPages()` keeps nav-hidden pages reachable from the logo menu. Never delete data when hiding a page or disabling a module.
- Existing `library.json` / `hub.json` shapes and saved data are preserved; old settings without newer keys normalize to defaults. Do not bulk-alter or migrate away user data without explicit approval.
- Accent styling uses shared CSS tokens only: `--accent`, `--accent-hover`, `--accent-hi`, `--accent-ink`, `--accent-soft` (derived in `core.js` via `accentHighlight()` / `accentInk()`). Use `--accent-ink` on accent fills; never hardcode old navy hex/rgba accent values in CSS (use tokens or `color-mix(in srgb, var(--accent...) N%, transparent)`).
- New appearance features are opt-in and persisted; previews must not apply until the user clicks Apply. Respect `data-reduce-motion="true"` and `prefers-reduced-motion`.

## Feature ownership map

- Navigation layout, drag/keyboard reorder, page menu, nav right-click menu: `public/js/navigation.js`, `public/nav.css`, nav render helpers in `public/js/views.js`.
- Thought-on-shelf layout and inline editing: `public/js/inspector.js`, `public/js/covers.js`, `public/thought.css`.
- Seasonal snow, experimental button style, Appearance previews: `public/js/appearance.js`, `public/effects.css`.
- Settings dialog pages, search, reset behavior: `public/js/settings.js`, `public/js/appearance.js`, `public/js/settings-extra.js`, `public/styles.css`.
- Automatic snapshots and Backup & storage UI: `server.js` (`/api/snapshots*`), `public/js/data.js`; load-time build identity: `desktop/prepare.mjs`, `/api/info`, `public/js/updater.js`.
- Desktop per-app volume and saved-profile shortcut: `desktop/src-tauri/src/extras.rs`, `main.rs`, `permissions/extras.toml`, `public/js/devices.js`, `public/devices-extra.css`.
- Email stays plan-only until provider setup, OAuth implementation, and review are complete; **Connect** stays disabled. Local provider checklist: `review/creator-notes/EMAIL_PROVIDER_SETUP.md`. Steam behavior is unchanged.

## Commands and checks

- `npm run check` — syntax-checks `server.js`, `discovery.js`, and all browser modules (including `navigation.js`).
- `npm start` — local browser app on `http://127.0.0.1:4173` (override with `PORT`; use `HOST=127.0.0.1` and a temp `BEAST_DATA_DIR` for tests).
- Browser suites in `review/tools/` need a temp server and headless Chrome with remote debugging: `test-ui.mjs` (port 4188, CDP 9223), `test-hub.mjs` (port 4188, CDP 9223), `test-031.mjs` (port 4290, CDP 9230), `test-accent.mjs` (port 4195, CDP 9236; checks live accent changes across every route). Use fresh temp data dirs; never point tests at real user data.
- Builds: `npm --prefix desktop install` then `npm run desktop:build`; signed releases use `scripts/build-release.ps1` (only when publishing is approved). Do not bump versions, build installers, or publish unless requested.
