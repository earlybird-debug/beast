# Secure in-app updater

Beast uses Tauri's updater plugin with signed update packages. It checks for a newer stable release only when you click **Check for updates** in **Settings → Updates**. It shows the current version, the available version, and the release notes, then lets you choose **Download and install**.

## How verification works

- The public signing key is stored in `desktop/src-tauri/tauri.conf.json` under `plugins.updater.pubkey`. It is safe to distribute with the app.
- The updater downloads the package from the configured GitHub Releases endpoint and verifies its signature against the bundled public key before running the installer. A package with a missing or invalid signature is rejected.
- The release endpoint is:

  ```text
  https://github.com/earlybird-debug/beast/releases/latest/download/latest.json
  ```

- If the public key or endpoint is missing or still contains a placeholder, **Settings → Updates** shows **Update setup is still required** and disables the check button. It never claims updates are active.
- The updater signature is separate from Windows code signing. The installer is unsigned, so Windows SmartScreen may warn on first launch.

## What happens during an install

1. **Check for updates** asks the release endpoint for the latest stable release and shows its notes.
2. **Download and install** downloads the installer and verifies its signature.
3. Beast stops its local server before the installer runs, so runtime files are not locked.
4. After the update, Beast restarts and shows a completion message. If the installer cannot start, the local server restarts on the same port so the app stays usable.

## Troubleshooting

- **No update is found:** the latest stable release is already installed, or the release feed could not be reached. Check your connection and try again.
- **Update setup is still required:** the build does not contain a usable updater key or endpoint. Use a published stable build.
- **SmartScreen warning:** the installer is not code-signed. Confirm that the download came from the GitHub Releases page, then use the Windows option to continue.
- **The update did not complete:** reopen Beast. Settings → Updates shows the current version, and a new check can be started.
- **Logs:** the desktop app writes startup and updater messages to `%LOCALAPPDATA%\com.beast.desktop\data\desktop.log`. Do not post logs that contain personal library paths or data.
- **Lost signing key:** existing installed copies only trust packages signed with the current key. A future release with a different key would need a manual reinstall once.
