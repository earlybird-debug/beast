# Security

## Reporting a vulnerability

Please report security issues privately to the repository owner (earlybird-debug) or my Discord (equivalentexchange.) through GitHub's private vulnerability reporting instead of opening a public issue with exploit details.

## Secrets and local data

- Do not commit `data/`, `review/`, `desktop/dist/`, build output, or any file containing a Pinterest token, Unsplash key, or updater private key.
- The updater private key is stored outside the repository and encrypted with Windows DPAPI. See [docs/UPDATER.md](docs/UPDATER.md).
- The public updater key in `desktop/src-tauri/tauri.conf.json` is intentionally public.
- The local server binds to `127.0.0.1` and rejects unexpected `Host` headers. It is not designed to be exposed to a network.

## Supported versions

Security fixes are provided for the latest stable release.
