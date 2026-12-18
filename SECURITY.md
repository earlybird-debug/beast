# Security

## Reporting a vulnerability

Please report security issues through [GitHub private vulnerability reporting](https://github.com/earlybird-debug/beast/security/advisories/new) instead of opening a public issue with exploit details.

## Secrets and local data

- Do not commit `data/`, `review/`, build output, release keys, or any file containing a personal token or key.
- Beast stores your library locally and keeps optional third-party keys in Windows Credential Manager on desktop.
- The local server binds to loopback only and rejects unexpected `Host` headers and cross-site browser API requests. It is not designed to be exposed to a network.
- Never include real library data, access tokens, or private screenshots in a bug report.

## Supported versions

Security fixes are provided for the latest stable release.
