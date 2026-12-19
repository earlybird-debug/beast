# Listening (Spotify)

**Spotify has not reviewed or approved Beast.** Listening is an unofficial third-party feature included at your own risk. Spotify and the Spotify logo are trademarks of Spotify AB. Beast is not affiliated with, endorsed by, or approved by Spotify.

## Before you connect

- Live Spotify playback works only in the Windows desktop app and needs Spotify Premium.
- You must use your own Spotify Developer app **Client ID** (32 letters and numbers). It is not a password or a Client Secret. Beast does not include or share a Client ID.
- Do not use Beast to provide a public Spotify service, resell access, or redistribute Spotify credentials. Spotify's Personal access is intended for personal, non-commercial use. Its five-user limit applies to each Spotify Developer app (Client ID), not to Beast overall: one app can be used by its owner plus up to five other Spotify users. Each person can create their own Developer app and use their own Client ID. If several people share one Client ID, only the owner plus five other Spotify accounts can use it; a sixth account is blocked by Spotify at sign-in. Check Spotify's current Developer Terms and Developer Policy for your use case.
- Create a free Spotify Developer app at <https://developer.spotify.com/dashboard>. Add the Redirect URI exactly as `http://127.0.0.1:43879/callback` (use `127.0.0.1`, not `localhost`), and copy the Client ID.

## Setup

1. Open **Settings → Integrations → Listening**.
2. Choose **Spotify in Beast — in-app player (desktop, Premium, own Client ID)**.
3. Paste your 32-character Client ID and select **Save Client ID**.
4. Select **Connect Spotify** and approve access in your browser. Beast never asks for your Spotify password.
5. Open **Listening** and choose music to play.

Listening is off by default. Other modes are **Demo data** (synthetic preview with no account, audio, or Spotify requests) and **Soloist fallback** (a separate player that needs your own Soloist API key and an extracted `soloist.exe`).

### Permissions requested

`streaming`, `user-read-playback-state`, `user-modify-playback-state`, `user-read-email` and `user-read-private` (required by Spotify's Web Playback SDK), `playlist-read-private`, `playlist-read-collaborative`, `user-library-read`, `user-follow-read`, `user-library-modify`, `playlist-modify-public`, `playlist-modify-private`, and `ugc-image-upload`.

Beast does not show your email, profile details, or listening history.

## What it does

- Search Spotify and browse your playlists, saved songs, albums, and followed artists.
- Play tracks, albums, and playlists inside Beast with pause/resume, previous/next, seek, volume, shuffle, repeat, and add-to-queue.
- Like and unlike songs, add songs to playlists, remove songs from playlists, edit playlist names and descriptions, change playlist covers with zoom and framing, and remove a playlist from your library.
- Right-click songs and playlists for actions, double-click a song to play it, and use the mini-player outside Listening.
- Keep a separate **Beast queue** list in the app. Spotify's Web API lets Beast add to the real Spotify queue but not remove or reorder items in it.
- Index and play local music files from folders you choose through **Local files**. Local files are separate from Spotify and are not uploaded or synced. Create local-only **Beast playlists**, drag and drop tracks to reorder them, and relink tracks whose files moved or are absent from the library.

## Privacy and storage

- Your library, uploads, backups, reminders, and settings stay local. Beast has no accounts, analytics, or telemetry. Backups and snapshots include the local music folder index (folders, track metadata, and custom covers) and Beast local playlists/covers, but not local audio files.
- The **Client ID** is non-secret configuration saved in `library.json`.
- Spotify sign-in uses OAuth 2.0 with PKCE in your system browser. The refresh token is stored only in **Windows Credential Manager** under `beast:spotify-auth`. It is never shown to the page, written to `library.json`, backups, or logs.
- Short-lived access tokens stay in the desktop process and are passed to Spotify's Web Playback SDK at runtime.
- If you use Soloist, its key is stored separately in Windows Credential Manager under `beast:spotify-soloist-key`. Soloist receives the key as a startup argument, so local processes can see it while it runs. Beast does not download, bundle, mirror, or redistribute Soloist binaries.
- Spotify requests happen only when you connect or use Listening. Catalog data, cover art, and playback come from Spotify. Beast sends no Spotify data to an earlybird-debug server, analytics service, or sync service.
- **Disconnect** stops the in-app player and deletes the saved Spotify authorization from Windows Credential Manager. You can also remove Beast's access in your Spotify account settings.

## Limits

- Live playback needs the Windows desktop app, Spotify Premium, and an internet connection.
- Spotify's Personal access limit applies per Spotify Developer app (Client ID), not to Beast overall. Each app can be used by its owner plus up to five other Spotify users. If you share one Client ID, only five other Spotify accounts can use it; other people must create their own Developer app and Client ID.
- Search returns at most 10 items per type on the current access tier.
- Playlist tracks are available only for playlists you own or collaborate on. Top tracks, browse feeds, recommendations, and related-artist lists may not be available.
- Playlist cover uploads must be JPEG images no larger than 256 KB. Beast converts and crops your chosen image before upload.
- Spotify's API has no permanent-delete endpoint. **Delete playlist** in Beast removes the playlist from your Spotify library and tells you it can be restored from Spotify.
- Spotify can change or restrict its API, playback SDK, or access tiers at any time. Soloist builds expire after 90 days.
- Local audio files stay in your folders and are not copied into backups. After restoring on another PC or a fresh data folder, add your music folders again or relink missing tracks (track IDs are based on file paths) so Beast local playlist references resolve.

## Not approved by Spotify

Spotify has not reviewed, approved, or endorsed Beast. Live Spotify features are unofficial and provided as-is, with no guarantee of continued access. You are responsible for following Spotify's current [Developer Terms](https://developer.spotify.com/terms), [Developer Policy](https://developer.spotify.com/policy), and access-tier rules when you create your own Developer app and use Listening.
