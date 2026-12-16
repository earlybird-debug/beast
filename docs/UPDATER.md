# Secure in-app updater

beast uses Tauri's updater plugin with signed update packages. The app checks for a newer stable release only when the user clicks **Check for updates** in **Settings → Updates**. It shows the current version, the available version, and the release notes, then lets the user choose **Download and install**.

## How verification works

- The **public** signing key is stored in `desktop/src-tauri/tauri.conf.json` under `plugins.updater.pubkey`. It is safe to commit and is included in every build.
- The **private** signing key signs the release installer. It must never be committed, printed, logged, or uploaded to a release.
- The updater downloads the package from the release endpoint and verifies its signature against the public key before running the installer. A package with a missing or invalid signature is rejected.
- The release endpoint is:

  ```text
  https://github.com/earlybird-debug/beast/releases/latest/download/latest.json
  ```

- If the public key or endpoint is missing or still contains a placeholder, **Settings → Updates** shows **Update setup is still required** and disables the check button. It never claims updates are active.

## Where the private key is stored on this machine

The signing key was generated with the Tauri CLI and is stored outside the project folder:

```text
%LOCALAPPDATA%\beast-updater\beast.key.dpapi
%LOCALAPPDATA%\beast-updater\beast.key.pub
```

`beast.key.dpapi` is the private key encrypted with Windows DPAPI (`CurrentUser` scope). Only the same Windows user on the same machine can decrypt it. The plaintext key is not kept on disk. `beast.key.pub` is the public key and matches `plugins.updater.pubkey` in `tauri.conf.json`.

The project's `scripts/build-release.ps1` decrypts the key into a temporary file for the duration of the build, sets `TAURI_SIGNING_PRIVATE_KEY` only for that process, and deletes the temporary file in a `finally` block. It never prints the key.

## Back up the private key safely

A DPAPI-encrypted file is tied to this Windows user and machine. If the machine is lost or Windows is reinstalled, the DPAPI file cannot be decrypted. Make an offline backup now:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/backup-updater-key.ps1 -Destination "D:\beast-updater-backup"
```

This writes:

- `beast-updater.key` — the plaintext private signing key
- `beast-updater.key.pub` — the public key

Store that folder offline, for example on an encrypted USB drive or as an attachment in a password manager. Do not put it in a Git repository, cloud-synced folder you do not control, shared drive, or public release. Anyone with the private key can sign updates that existing beast installations will trust.

To restore the key on a new machine or Windows profile, encrypt it again with DPAPI:

```powershell
Add-Type -AssemblyName System.Security
$dir = Join-Path $env:LOCALAPPDATA 'beast-updater'
New-Item -ItemType Directory -Path $dir -Force | Out-Null
$bytes = [System.IO.File]::ReadAllBytes('D:\beast-updater-backup\beast-updater.key')
$protected = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[System.IO.File]::WriteAllBytes((Join-Path $dir 'beast.key.dpapi'), $protected)
Copy-Item 'D:\beast-updater-backup\beast-updater.key.pub' (Join-Path $dir 'beast.key.pub') -Force
```

Do not print the key or paste it into chat, issues, or logs.

## What happens if the private key is lost

**Losing the private key (or the password, if one is set) prevents future updates for existing installations.** The public key is embedded in every installed copy of beast. A new key pair would have a different public key, so existing installations would reject packages signed with it. Users would have to download and install a new build manually once; after that, the new build can carry a new public key. Keep the offline backup safe and test a restore before you need it.

## Publishing a stable release

1. Update the version consistently in `package.json`, `desktop/package.json`, `desktop/src-tauri/Cargo.toml`, and `desktop/src-tauri/tauri.conf.json`.
2. Update `CHANGELOG.md` and the release notes.
3. Build with the signing key:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-release.ps1
   ```

   This runs `prepare:runtime` and `tauri build`, producing the NSIS installer and its `.sig` signature in `desktop/src-tauri/target/release/bundle/nsis/`.

4. Create `latest.json` for the release with the helper (or write the same shape by hand):

   ```powershell
   node scripts/make-latest-json.mjs 0.2.0 `
     desktop/src-tauri/target/release/bundle/nsis/beast_0.2.0_x64-setup.exe.sig `
     beast_0.2.0_x64-setup.exe CHANGELOG.md latest.json
   ```

   The manifest has this shape:

   ```json
   {
     "version": "0.2.0",
     "notes": "Short change summary shown in the app.",
     "pub_date": "2026-12-16T00:00:00Z",
     "platforms": {
       "windows-x86_64": {
         "signature": "<exact base64 text in beast_0.2.0_x64-setup.exe.sig>",
         "url": "https://github.com/earlybird-debug/beast/releases/download/v0.2.0/beast_0.2.0_x64-setup.exe"
       }
     }
   }
   ```

   The `.sig` file contains the base64-encoded minisign signature; copy its exact text into `signature`. Do not include the private key anywhere in the release.

5. Publish a GitHub Release tagged `v0.2.0` (stable, not a draft or pre-release) and attach:
   - `beast_0.2.0_x64-setup.exe`
   - `beast_0.2.0_x64-setup.exe.sig`
   - `latest.json`
   - optional portable zip (if provided)

6. Verify that `https://github.com/earlybird-debug/beast/releases/latest/download/latest.json` returns the manifest. In an installed older build, open **Settings → Updates**, click **Check for updates**, and confirm the version, notes, download progress, and restart confirmation.

Only publish stable builds. Do not publish every in-progress edit.

## Completion confirmation

On Windows, the updater launches the NSIS installer in passive mode and exits beast. The installer restarts beast after installing. Before installing, beast writes `update-pending.json` in its data folder; on the next launch, if the running version matches the pending version, beast writes `update-complete.json` and shows a toast: **beast updated to version X.** The marker is removed after it is shown.

The updater plugin exits the process directly after it starts the Windows installer, so the normal window-close cleanup does not run. Beast stops the bundled Node server after the downloaded update is verified and before it calls install. It waits for the server process to exit so `node.exe` cannot keep runtime files locked while NSIS replaces them. If the installer cannot start, beast restarts the bundled server on the same local port before it reports the error, so the open window stays usable.

## Current setup status

- Public key: configured in `desktop/src-tauri/tauri.conf.json`.
- Release endpoint: configured to the GitHub Releases URL above.
- Private key: generated and stored encrypted with DPAPI at `%LOCALAPPDATA%\beast-updater\beast.key.dpapi`.
- Release: **v0.2.0 is published** at <https://github.com/earlybird-debug/beast/releases/tag/v0.2.0> with the installer, signature, `latest.json`, and checksums. The public `latest.json` feed was verified reachable and matches the staged manifest. An end-to-end update from an older installed build has not been exercised yet.
- Offline key backup: still recommended before relying on future releases; run `scripts/backup-updater-key.ps1` to a removable drive or password manager and keep it outside this machine.
