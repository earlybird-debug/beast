/* Hera server module: api. Split from server.js; behavior preserved. */
import path from 'node:path';

import { createReadStream, renameSync, unlinkSync, writeFileSync } from 'node:fs';

import { mkdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';

import { normalizeShortcuts, validateShortcutMap, validateDisabledShortcuts, globalShortcutConflict, inAppGlobalShortcutConflict } from '../public/js/shortcuts.js';
import { PINTEREST_COUNTRY_CODES } from '../public/js/pinterest-meta.js';
import { interpretItem, buildPlan, normalizeTopics, savedMatches, discoveryTaxonomySummary } from '../discovery.js';
import { BACKUP_ARCHIVE_EXTENSION, ArchiveFormatError, writeBackupArchive, readArchiveManifest } from '../backup-archive.js';

import { ALLOWED_TYPES, APP_ICON_FILE, APP_VERSION, BACKUP_DIR, BUTTON_STYLE_IDS, COLLECTION_COLORS, CONTEXT_MENU_DEFAULTS, DATA_DIR, FILES_DIR, HOME_PANEL_IDS, HUB_FILE, HttpError, LABEL_FONT_IDS, LAUNCHER_FILE, LAUNCHER_MEDIA_DIR, LIBRARY_FILE, LIMITS, MODULE_IDS, NAV_LAYOUT_IDS, NAV_PAGE_IDS, PINTEREST_CONFIG_FILE, REMINDERS_FILE, SEASONAL_EFFECT_IDS, SETTING_LIMITS, SHELF_SLOTS, SNAPSHOT_DIR, SPOTIFY_CLIENT_ID_PATTERN, SPOTIFY_MODES, UPLOAD_DIR, USER_CHANGELOG_FILE, cleanColor, cleanDisplayFilename, cleanLine, cleanShelfImage, cleanStoredFileRef, cleanTags, cleanText, fileContentDisposition, getBuildInfo, isValidId, mediaExists, mutateStore, normalizeCollection, normalizeCoverCrop, normalizeGlobalShortcutValue, normalizeItem, normalizeItemOrder, normalizeSettings, normalizeStoredFile, normalizeUrl, publicSettings, publicShelf, readBody, readJson, readStore, removeUnreferencedStoredFile, requireValidDate, sanitizeFileMime, sendError, sendJson, storedFileExists, storedFileMetaPath, storedFilePath, uploadFilename, validIsoDate } from './core.js';
import { fetchSteamStats, mutateHub, normalizeDeviceProfile, normalizeProject, normalizeWorkflow, readHubStore, scanPeripheralDevices, startPlaySession } from './hub.js';
import { removeUnreferencedImages } from './bootstrap.js';
import { REMINDER_KINDS, REMINDER_RECURRENCES, REMINDER_STATUSES, advanceReminderDue, clearReminderLinks, mutateReminders, normalizeReminder, parseReminderLink, readRemindersStore, reminderLinkExists, sortedReminders } from './reminders.js';
import { SPOTIFY_COVER_TTL, applySpotifyDemoCommand, spotifyCoverAllowed, spotifyCoverCache, spotifyDemoPayload } from './spotify.js';
import { LOCAL_AUDIO_TYPES, LOCAL_MUSIC_MAX_TRACKS, localCoverPath, localMusicId, makeLocalTrack, markLocalMusicRootMissing, mergeLocalMusicScan, mutateLocalMusic, parseLocalFilename, publicLocalMusic, publicLocalTrack, readLocalMusic, scanLocalMusicRoot, writeLocalCover } from './local-music.js';
import { MUSIC_PLAYLISTS_MAX, MUSIC_PLAYLIST_DESC_MAX, MUSIC_PLAYLIST_NAME_MAX, MUSIC_PLAYLIST_TRACKS_MAX, assertPlaylistTracksKnown, decodePlaylistCoverDataUrl, musicPlaylistCoverPath, mutateMusicPlaylists, normalizeMusicPlaylist, publicMusicPlaylist, readMusicPlaylists, removePlaylistCoverFiles, validatePlaylistTrackIds, writePlaylistCover } from './playlists.js';
import { downloadDiscoveryImage, fetchPreview, fetchPublic, sniffImageExtension } from './previews.js';
import { cleanupLauncherMedia, mutateLauncher, normalizeLauncherEntry, publicLauncherEntry, readLauncherStore } from './launcher.js';
import { safeDecode } from './static.js';
import { buildBackupPayload, collectArchiveSource, createSnapshot, extractArchiveMedia, importArchiveFile, importBackupPayload, isValidBackupObject, listSnapshots, previewSnapshot, readSnapshot, saveRequestToStagedArchive, stagedArchivePath, validateArchiveManifest } from './backup.js';
import { THUMB_TTL, cachedValue, cleanDiscoveryOcr, collectionForItem, discoveryCache, discoveryEnv, fetchPinterestJson, parseDiscoveryTopics, pinterestConfig, pinterestErrorMessage, pinterestState, pinterestStatus, planSummary, runDiscoverySearch, sanitizeImageFeatures, setCachedValue, thumbCache } from './discovery.js';
import { cleanRemoteImageUrl } from './previews.js';

/* ------------------------------------------------------------------ */
/* API routes                                                          */
/* ------------------------------------------------------------------ */

export async function handleApi(req, res, url) {
  const { pathname } = url;
  const method = req.method || 'GET';

  try {
    if (method === 'GET' && pathname === '/api/library') {
      const store = await readStore();
      sendJson(res, 200, {
        ok: true,
        ...store,
        shelf: publicShelf(store),
        settings: publicSettings(store),
        order: normalizeItemOrder(store.itemOrder, store),
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/order') {
      const body = await readJson(req, LIMITS.json);
      const scope = body.scope;
      if (scope !== 'library' && scope !== 'collection') {
        sendError(res, 400, 'Order scope must be library or collection.');
        return;
      }
      const collectionId = scope === 'collection' ? body.collectionId : null;
      if (scope === 'collection' && (typeof collectionId !== 'string' || !isValidId(collectionId))) {
        sendError(res, 400, 'Choose a valid collection.');
        return;
      }
      if (!Array.isArray(body.order) || body.order.length > 20000) {
        sendError(res, 400, 'Order must be a list of item ids.');
        return;
      }
      const ids = body.order;
      if (ids.some((id) => typeof id !== 'string' || !isValidId(id))) {
        sendError(res, 400, 'Order must contain valid item ids.');
        return;
      }
      if (new Set(ids).size !== ids.length) {
        sendError(res, 400, 'Order must not repeat items.');
        return;
      }
      const saved = await mutateStore((store) => {
        if (scope === 'collection' && !store.collections.some((collection) => collection.id === collectionId)) {
          throw new HttpError(404, 'That collection no longer exists.');
        }
        const expected = new Set(
          scope === 'library'
            ? store.items.map((item) => item.id)
            : store.items.filter((item) => item.collectionId === collectionId).map((item) => item.id)
        );
        if (ids.length !== expected.size || !ids.every((id) => expected.has(id))) {
          throw new HttpError(409, 'Items changed while sorting. Refresh, then try again.');
        }
        const order = normalizeItemOrder(store.itemOrder, store);
        if (scope === 'library') order.library = [...ids];
        else order.collections[collectionId] = [...ids];
        store.itemOrder = normalizeItemOrder(order, store);
        return store.itemOrder;
      });
      sendJson(res, 200, { ok: true, order: saved });
      return;
    }

    if (method === 'GET' && pathname === '/api/info') {
      sendJson(res, 200, {
        ok: true,
        version: APP_VERSION,
        build: getBuildInfo(),
        dataDir: DATA_DIR,
        libraryFile: LIBRARY_FILE,
        uploadsDir: UPLOAD_DIR,
        backupsDir: BACKUP_DIR,
        snapshotsDir: SNAPSHOT_DIR,
        launcherFile: LAUNCHER_FILE,
        launcherMediaDir: LAUNCHER_MEDIA_DIR,
        remindersFile: REMINDERS_FILE,
        hubFile: HUB_FILE,
        updateLogFile: USER_CHANGELOG_FILE,
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/update-log') {
      let content = '';
      try {
        content = await readFile(USER_CHANGELOG_FILE, 'utf8');
      } catch {
        content = '';
      }
      sendJson(res, 200, { ok: true, version: APP_VERSION, content });
      return;
    }

    if (method === 'GET' && pathname === '/api/hub') {
      const hub = await readHubStore();
      sendJson(res, 200, { ok: true, ...hub });
      return;
    }

    if (method === 'POST' && pathname === '/api/projects') {
      const body = await readJson(req, 128 * 1024);
      const project = await mutateHub((hub) => {
        if (hub.projects.length >= 100) throw new HttpError(400, 'You have reached the 100 project limit.');
        const created = normalizeProject(body);
        hub.projects.unshift(created);
        return created;
      });
      sendJson(res, 201, { ok: true, project });
      return;
    }

    const projectMatch = pathname.match(/^\/api\/projects\/([A-Za-z0-9_-]+)$/);
    if (projectMatch) {
      const id = projectMatch[1];
      if (method === 'PATCH') {
        const body = await readJson(req, 128 * 1024);
        let previousCover = null;
        const project = await mutateHub((hub) => {
          const index = hub.projects.findIndex((entry) => entry.id === id);
          if (index === -1) throw new HttpError(404, 'That project no longer exists.');
          const existing = hub.projects[index];
          previousCover = existing.cover || null;
          const merged = { ...existing, ...body };
          if (body.cover !== undefined && body.coverCrop === undefined && body.cover !== existing.cover) merged.coverCrop = null;
          const updated = normalizeProject(merged, existing);
          if (body.activity === undefined) {
            updated.activity = [{ at: new Date().toISOString(), text: 'Workspace updated' }, ...updated.activity].slice(0, 30);
          }
          hub.projects[index] = updated;
          return updated;
        });
        if (previousCover && previousCover !== project.cover) await removeUnreferencedImages([previousCover]);
        sendJson(res, 200, { ok: true, project });
        return;
      }
      if (method === 'DELETE') {
        let removedCover = null;
        await mutateHub((hub) => {
          const index = hub.projects.findIndex((entry) => entry.id === id);
          if (index === -1) throw new HttpError(404, 'That project no longer exists.');
          removedCover = hub.projects[index].cover || null;
          hub.projects.splice(index, 1);
        });
        if (removedCover) await removeUnreferencedImages([removedCover]);
        try {
          await clearReminderLinks((link) => link.type === 'project' && link.id === id);
        } catch {
          /* the project is gone even if cleaning reminder links failed */
        }
        sendJson(res, 200, { ok: true, id });
        return;
      }
    }

    if (method === 'POST' && pathname === '/api/workflows') {
      const body = await readJson(req, 128 * 1024);
      const workflow = await mutateHub((hub) => {
        if (hub.workflows.length >= 100) throw new HttpError(400, 'You have reached the 100 workflow limit.');
        const created = normalizeWorkflow(body);
        hub.workflows.push(created);
        return created;
      });
      sendJson(res, 201, { ok: true, workflow });
      return;
    }

    if (method === 'POST' && pathname === '/api/workflows/reorder') {
      const body = await readJson(req, 32 * 1024);
      if (!Array.isArray(body.order)) {
        sendError(res, 400, 'Workflow order must be a list.');
        return;
      }
      const workflows = await mutateHub((hub) => {
        const byId = new Map(hub.workflows.map((workflow) => [workflow.id, workflow]));
        const ordered = [];
        for (const id of body.order) {
          if (typeof id === 'string' && byId.has(id)) {
            ordered.push(byId.get(id));
            byId.delete(id);
          }
        }
        for (const workflow of hub.workflows) if (byId.has(workflow.id)) ordered.push(workflow);
        hub.workflows = ordered;
        return hub.workflows;
      });
      sendJson(res, 200, { ok: true, workflows });
      return;
    }

    const workflowMatch = pathname.match(/^\/api\/workflows\/([A-Za-z0-9_-]+)$/);
    if (workflowMatch) {
      const id = workflowMatch[1];
      if (method === 'PATCH') {
        const body = await readJson(req, 128 * 1024);
        const workflow = await mutateHub((hub) => {
          const index = hub.workflows.findIndex((entry) => entry.id === id);
          if (index === -1) throw new HttpError(404, 'That workflow no longer exists.');
          const existing = hub.workflows[index];
          const updated = normalizeWorkflow({ ...existing, ...body }, existing);
          hub.workflows[index] = updated;
          return updated;
        });
        sendJson(res, 200, { ok: true, workflow });
        return;
      }
      if (method === 'DELETE') {
        await mutateHub((hub) => {
          const index = hub.workflows.findIndex((entry) => entry.id === id);
          if (index === -1) throw new HttpError(404, 'That workflow no longer exists.');
          hub.workflows.splice(index, 1);
          for (const project of hub.projects) if (project.workflowId === id) project.workflowId = '';
        });
        sendJson(res, 200, { ok: true, id });
        return;
      }
    }

    if (method === 'POST' && pathname === '/api/device-profiles') {
      const body = await readJson(req, 128 * 1024);
      const profile = await mutateHub((hub) => {
        if (hub.deviceProfiles.length >= 20) throw new HttpError(400, 'You have reached the 20 device profile limit.');
        const created = normalizeDeviceProfile(body);
        hub.deviceProfiles.unshift(created);
        return created;
      });
      sendJson(res, 201, { ok: true, profile });
      return;
    }

    const deviceProfileMatch = pathname.match(/^\/api\/device-profiles\/([A-Za-z0-9_-]+)$/);
    if (deviceProfileMatch) {
      const id = deviceProfileMatch[1];
      if (method === 'PATCH') {
        const body = await readJson(req, 128 * 1024);
        const profile = await mutateHub((hub) => {
          const index = hub.deviceProfiles.findIndex((entry) => entry.id === id);
          if (index === -1) throw new HttpError(404, 'That device profile no longer exists.');
          const existing = hub.deviceProfiles[index];
          const updated = normalizeDeviceProfile({ ...existing, ...body }, existing);
          hub.deviceProfiles[index] = updated;
          return updated;
        });
        sendJson(res, 200, { ok: true, profile });
        return;
      }
      if (method === 'DELETE') {
        await mutateHub((hub) => {
          const index = hub.deviceProfiles.findIndex((entry) => entry.id === id);
          if (index === -1) throw new HttpError(404, 'That device profile no longer exists.');
          hub.deviceProfiles.splice(index, 1);
        });
        sendJson(res, 200, { ok: true, id });
        return;
      }
    }

    if (method === 'GET' && pathname === '/api/devices') {
      const force = url.searchParams.get('refresh') === '1';
      const result = await scanPeripheralDevices({ force });
      sendJson(res, 200, { ok: true, ...result });
      return;
    }

    if (method === 'POST' && pathname === '/api/steam/stats') {
      const body = await readJson(req, 32 * 1024);
      const result = await fetchSteamStats({ apiKey: body.apiKey, steamId: body.steamId });
      sendJson(res, 200, result);
      return;
    }

    if (method === 'GET' && pathname === '/api/spotify/mock') {
      sendJson(res, 200, spotifyDemoPayload());
      return;
    }

    if (method === 'POST' && pathname === '/api/spotify/mock/command') {
      const body = await readJson(req, 16 * 1024);
      sendJson(res, 200, applySpotifyDemoCommand(body));
      return;
    }

    if (method === 'GET' && pathname === '/api/local-music') {
      sendJson(res, 200, publicLocalMusic(await readLocalMusic()));
      return;
    }

    if (method === 'POST' && pathname === '/api/local-music/add') {
      const body = await readJson(req, 8 * 1024);
      const rawPath = cleanText(body.path, 2048);
      if (!rawPath) {
        sendError(res, 400, 'Choose a folder or audio file.');
        return;
      }
      const kind = body.kind === 'file' ? 'file' : body.kind === 'folder' ? 'folder' : null;
      const scan = await scanLocalMusicRoot(rawPath, kind);
      const next = await mutateLocalMusic(async (store) => {
        const merged = await mergeLocalMusicScan(store, scan);
        store.roots = merged.roots;
        store.tracks = merged.tracks;
        return merged;
      });
      sendJson(res, 200, { ...publicLocalMusic(next), added: scan.files.length });
      return;
    }

    if (method === 'POST' && pathname === '/api/local-music/rescan') {
      const next = await mutateLocalMusic(async (store) => {
        let current = store;
        for (const root of store.roots) {
          try {
            const scan = await scanLocalMusicRoot(root.path, root.kind);
            scan.root.addedAt = root.addedAt;
            current = await mergeLocalMusicScan(current, scan);
          } catch {
            current = markLocalMusicRootMissing(current, root);
          }
        }
        store.roots = current.roots;
        store.tracks = current.tracks;
        return current;
      });
      sendJson(res, 200, publicLocalMusic(next));
      return;
    }

    const localRelinkMatch = pathname.match(/^\/api\/local-music\/([a-f0-9]{24})\/relink$/);
    if (method === 'POST' && localRelinkMatch) {
      const id = localRelinkMatch[1];
      const body = await readJson(req, 8 * 1024);
      const rawPath = cleanText(body.path, 2048);
      if (!rawPath) {
        sendError(res, 400, 'Choose the moved audio file.');
        return;
      }
      const result = await mutateLocalMusic(async (store) => {
        const track = store.tracks.find((entry) => entry.id === id);
        if (!track) throw new HttpError(404, 'That local track is no longer in your library.');
        const resolved = path.resolve(rawPath);
        const info = await stat(resolved).catch(() => null);
        if (!info?.isFile()) throw new HttpError(400, 'That audio file does not exist.');
        const ext = path.extname(resolved).toLowerCase();
        if (!LOCAL_AUDIO_TYPES.has(ext)) {
          throw new HttpError(400, 'Hera plays MP3, M4A/AAC, WAV, FLAC, OGG, and Opus files.');
        }
        const lower = resolved.toLowerCase();
        if (store.tracks.some((entry) => entry.id !== id && entry.path.toLowerCase() === lower)) {
          throw new HttpError(409, 'That file is already in your library.');
        }
        const parsed = parseLocalFilename(resolved);
        track.path = resolved;
        track.ext = ext;
        track.size = info.size;
        track.missing = false;
        if (!track.title) track.title = parsed.title || path.basename(resolved, ext);
        if (!track.artist && parsed.artist) track.artist = parsed.artist;
        const covered = store.roots.some((root) => {
          const rootPath = root.path.toLowerCase();
          return root.kind === 'file' ? rootPath === lower : lower === rootPath || lower.startsWith(rootPath + path.sep);
        });
        if (!covered && store.roots.length < 100) {
          store.roots.push({ path: resolved, kind: 'file', addedAt: new Date().toISOString() });
        }
        return { localMusic: publicLocalMusic(store), track: publicLocalTrack(track) };
      });
      sendJson(res, 200, { ...result.localMusic, track: result.track });
      return;
    }

    const localMusicMediaMatch = pathname.match(/^\/api\/local-music\/([a-f0-9]{24})\/(cover|audio)$/);
    if ((method === 'GET' || method === 'HEAD') && localMusicMediaMatch) {
      const [, id, media] = localMusicMediaMatch;
      const store = await readLocalMusic();
      const track = store.tracks.find((entry) => entry.id === id);
      if (!track) {
        sendError(res, 404, 'That local track is no longer in your library.');
        return;
      }
      if (media === 'cover') {
        if (!track.hasCover) {
          sendError(res, 404, 'No custom cover is saved for that track.');
          return;
        }
        let data;
        try {
          data = await readFile(localCoverPath(track));
        } catch {
          sendError(res, 404, 'No custom cover is saved for that track.');
          return;
        }
        res.writeHead(200, {
          'Content-Type': track.coverType,
          'Content-Length': data.length,
          'Cache-Control': 'private, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Cross-Origin-Resource-Policy': 'same-origin',
        });
        res.end(method === 'HEAD' ? undefined : data);
        return;
      }
      if (track.missing) {
        sendError(res, 404, 'That local file is missing from its saved location. Relink it in Local music.');
        return;
      }
      const info = await stat(track.path).catch(() => null);
      if (!info?.isFile()) {
        sendError(res, 404, 'That local file is missing from its saved location. Relink it in Local music.');
        return;
      }
      const contentType = LOCAL_AUDIO_TYPES.get(track.ext) || 'application/octet-stream';
      const range = req.headers.range;
      let start = 0;
      let end = info.size - 1;
      let status = 200;
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
        if (!match) {
          res.writeHead(416, { 'Content-Range': `bytes */${info.size}` });
          res.end();
          return;
        }
        start = match[1] ? Number(match[1]) : 0;
        end = match[2] ? Number(match[2]) : info.size - 1;
        if (!match[1] && match[2]) {
          start = Math.max(0, info.size - Number(match[2]));
          end = info.size - 1;
        }
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= info.size) {
          res.writeHead(416, { 'Content-Range': `bytes */${info.size}` });
          res.end();
          return;
        }
        end = Math.min(end, info.size - 1);
        status = 206;
      }
      const headers = {
        'Content-Type': contentType,
        'Content-Length': end - start + 1,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Cross-Origin-Resource-Policy': 'same-origin',
      };
      if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
      res.writeHead(status, headers);
      if (method === 'HEAD') {
        res.end();
        return;
      }
      const stream = createReadStream(track.path, { start, end });
      stream.on('error', () => {
        if (!res.headersSent) sendError(res, 500, 'That local file could not be read.');
        else res.destroy();
      });
      stream.pipe(res);
      return;
    }

    const localCoverMatch = pathname.match(/^\/api\/local-music\/([a-f0-9]{24})\/cover$/);
    if (method === 'POST' && localCoverMatch) {
      const id = localCoverMatch[1];
      const body = await readJson(req, 2 * 1024 * 1024);
      const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(body.dataUrl || ''));
      if (!match) {
        sendError(res, 400, 'Choose a PNG, JPEG, or WebP cover image.');
        return;
      }
      const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
      if (!buffer.length || buffer.length > 900 * 1024) {
        sendError(res, 400, 'That cover image is too large after cropping. Choose a smaller image.');
        return;
      }
      const coverType = match[1] === 'png' ? 'image/png' : match[1] === 'webp' ? 'image/webp' : 'image/jpeg';
      let staleCoverPath = '';
      const track = await mutateLocalMusic(
        async (store) => {
          const entry = store.tracks.find((candidate) => candidate.id === id);
          if (!entry) throw new HttpError(404, 'That local track is no longer in your library.');
          const previousPath = localCoverPath(entry);
          const next = { ...entry, coverType };
          await writeLocalCover(next, buffer);
          if (previousPath !== localCoverPath(next)) staleCoverPath = previousPath;
          entry.coverType = coverType;
          entry.coverPosition = Number.isFinite(Number(body.position))
            ? Math.max(0, Math.min(100, Math.round(Number(body.position))))
            : entry.coverPosition;
          entry.hasCover = true;
          return publicLocalTrack(entry);
        },
        {
          afterWrite: async () => {
            if (staleCoverPath) await unlink(staleCoverPath).catch(() => {});
          },
        }
      );
      sendJson(res, 200, { ok: true, track });
      return;
    }

    if (method === 'GET' && pathname === '/api/music-playlists') {
      const store = await readMusicPlaylists();
      const playlists = [...store.playlists].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      sendJson(res, 200, { ok: true, playlists: playlists.map(publicMusicPlaylist) });
      return;
    }

    if (method === 'POST' && pathname === '/api/music-playlists') {
      const body = await readJson(req, 32 * 1024);
      const name = cleanLine(body.name, MUSIC_PLAYLIST_NAME_MAX);
      if (!name) {
        sendError(res, 400, 'Give the playlist a name.');
        return;
      }
      const description = cleanText(body.description ?? '', MUSIC_PLAYLIST_DESC_MAX);
      const created = await mutateMusicPlaylists((store) => {
        if (store.playlists.length >= MUSIC_PLAYLISTS_MAX) {
          throw new HttpError(400, 'You have reached the playlist limit. Delete an old playlist first.');
        }
        const playlist = normalizeMusicPlaylist({ name, description });
        store.playlists.push(playlist);
        return playlist;
      });
      sendJson(res, 201, { ok: true, playlist: publicMusicPlaylist(created) });
      return;
    }

    const playlistCoverMatch = pathname.match(/^\/api\/music-playlists\/(pl_[a-f0-9]{16})\/cover$/);
    if (playlistCoverMatch) {
      const id = playlistCoverMatch[1];
      if (method === 'GET' || method === 'HEAD') {
        const store = await readMusicPlaylists();
        const playlist = store.playlists.find((entry) => entry.id === id);
        if (!playlist) {
          sendError(res, 404, 'That playlist no longer exists.');
          return;
        }
        if (!playlist.coverType) {
          sendError(res, 404, 'No cover is saved for that playlist.');
          return;
        }
        let data;
        try {
          data = await readFile(musicPlaylistCoverPath(playlist));
        } catch {
          sendError(res, 404, 'No cover is saved for that playlist.');
          return;
        }
        res.writeHead(200, {
          'Content-Type': playlist.coverType,
          'Content-Length': data.length,
          'Cache-Control': 'private, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Cross-Origin-Resource-Policy': 'same-origin',
        });
        res.end(method === 'HEAD' ? undefined : data);
        return;
      }
      if (method === 'POST') {
        const body = await readJson(req, 4 * 1024 * 1024);
        const updated = await mutateMusicPlaylists(
          async (store) => {
            const playlist = store.playlists.find((entry) => entry.id === id);
            if (!playlist) throw new HttpError(404, 'That playlist no longer exists.');
            const { buffer, coverType } = decodePlaylistCoverDataUrl(body.dataUrl);
            playlist.coverType = coverType;
            await writePlaylistCover(playlist, buffer);
            const now = new Date().toISOString();
            playlist.coverUpdatedAt = now;
            playlist.updatedAt = now;
            return playlist;
          },
          {
            afterWrite: async (store) => {
              const saved = store.playlists.find((entry) => entry.id === id);
              if (!saved?.coverType) return;
              const ext = saved.coverType === 'image/png' ? 'png' : saved.coverType === 'image/webp' ? 'webp' : 'jpg';
              await removePlaylistCoverFiles(id, ext);
            },
          }
        );
        sendJson(res, 200, { ok: true, playlist: publicMusicPlaylist(updated) });
        return;
      }
      if (method === 'DELETE') {
        const updated = await mutateMusicPlaylists(
          async (store) => {
            const playlist = store.playlists.find((entry) => entry.id === id);
            if (!playlist) throw new HttpError(404, 'That playlist no longer exists.');
            playlist.coverType = null;
            playlist.coverUpdatedAt = '';
            playlist.updatedAt = new Date().toISOString();
            return playlist;
          },
          { afterWrite: async () => removePlaylistCoverFiles(id) }
        );
        sendJson(res, 200, { ok: true, playlist: publicMusicPlaylist(updated) });
        return;
      }
    }

    const playlistTracksMatch = pathname.match(/^\/api\/music-playlists\/(pl_[a-f0-9]{16})\/tracks$/);
    if (playlistTracksMatch && (method === 'POST' || method === 'PATCH')) {
      const id = playlistTracksMatch[1];
      const body = await readJson(req, 256 * 1024);
      const submitted = validatePlaylistTrackIds(body.trackIds, { allowEmpty: method === 'PATCH' });
      const updated = await mutateMusicPlaylists(async (store) => {
        const index = store.playlists.findIndex((entry) => entry.id === id);
        if (index === -1) throw new HttpError(404, 'That playlist no longer exists.');
        const playlist = store.playlists[index];
        const local = await readLocalMusic();
        assertPlaylistTracksKnown(submitted, local.tracks, playlist.trackIds);
        if (method === 'POST') {
          const next = [...playlist.trackIds];
          const seen = new Set(next);
          for (const trackId of submitted) {
            if (seen.has(trackId)) continue;
            next.push(trackId);
            seen.add(trackId);
          }
          if (next.length > MUSIC_PLAYLIST_TRACKS_MAX) {
            throw new HttpError(400, `A playlist can hold up to ${MUSIC_PLAYLIST_TRACKS_MAX} tracks.`);
          }
          playlist.trackIds = next;
        } else {
          playlist.trackIds = submitted;
        }
        playlist.updatedAt = new Date().toISOString();
        return playlist;
      });
      sendJson(res, 200, { ok: true, playlist: publicMusicPlaylist(updated) });
      return;
    }

    const playlistTrackRelinkMatch = pathname.match(/^\/api\/music-playlists\/(pl_[a-f0-9]{16})\/tracks\/([a-f0-9]{24})\/relink$/);
    if (method === 'POST' && playlistTrackRelinkMatch) {
      const [, id, oldTrackId] = playlistTrackRelinkMatch;
      const body = await readJson(req, 8 * 1024);
      const rawPath = cleanText(body.path, 2048);
      if (!rawPath) {
        sendError(res, 400, 'Choose the moved audio file.');
        return;
      }
      const resolved = path.resolve(rawPath);
      const info = await stat(resolved).catch(() => null);
      if (!info?.isFile()) {
        sendError(res, 400, 'That audio file does not exist.');
        return;
      }
      const ext = path.extname(resolved).toLowerCase();
      if (!LOCAL_AUDIO_TYPES.has(ext)) {
        sendError(res, 400, 'Hera plays MP3, M4A/AAC, WAV, FLAC, OGG, and Opus files.');
        return;
      }
      const lower = resolved.toLowerCase();
      let responsePayload = null;
      const updated = await mutateMusicPlaylists(async (store) => {
        const playlist = store.playlists.find((entry) => entry.id === id);
        if (!playlist) throw new HttpError(404, 'That playlist no longer exists.');
        if (!playlist.trackIds.includes(oldTrackId)) {
          throw new HttpError(404, 'That track is not in this playlist.');
        }
        const local = await mutateLocalMusic(async (localStore) => {
          const byPath = localStore.tracks.find((entry) => entry.id !== oldTrackId && entry.path.toLowerCase() === lower);
          const resolvedId = localMusicId(resolved);
          const byId = localStore.tracks.find((entry) => entry.id === resolvedId);
          let track = byPath || byId || null;
          if (track) {
            track.path = resolved;
            track.ext = ext;
            track.size = info.size;
            track.missing = false;
            if (!track.title) track.title = parseLocalFilename(resolved).title || path.basename(resolved, ext);
          } else {
            if (localStore.tracks.length >= LOCAL_MUSIC_MAX_TRACKS) {
              throw new HttpError(400, `Local music is limited to ${LOCAL_MUSIC_MAX_TRACKS} tracks. Remove an import before adding more.`);
            }
            track = await makeLocalTrack(resolved, null);
            localStore.tracks.push(track);
          }
          const covered = localStore.roots.some((root) => {
            const rootPath = root.path.toLowerCase();
            return root.kind === 'file' ? rootPath === lower : lower === rootPath || lower.startsWith(rootPath + path.sep);
          });
          if (!covered && localStore.roots.length < 100) {
            localStore.roots.push({ path: resolved, kind: 'file', addedAt: new Date().toISOString() });
          }
          return { trackId: track.id, track: publicLocalTrack(track), localMusic: publicLocalMusic(localStore) };
        });
        const nextIds = [];
        const seen = new Set();
        for (const trackId of playlist.trackIds) {
          const mapped = trackId === oldTrackId ? local.trackId : trackId;
          if (seen.has(mapped)) continue;
          seen.add(mapped);
          nextIds.push(mapped);
        }
        playlist.trackIds = nextIds;
        playlist.updatedAt = new Date().toISOString();
        responsePayload = {
          playlist: publicMusicPlaylist(playlist),
          track: local.track,
          localMusic: local.localMusic,
        };
        return playlist;
      });
      sendJson(res, 200, { ok: true, ...responsePayload });
      return;
    }

    const playlistTrackDeleteMatch = pathname.match(/^\/api\/music-playlists\/(pl_[a-f0-9]{16})\/tracks\/([a-f0-9]{24})$/);
    if (method === 'DELETE' && playlistTrackDeleteMatch) {
      const [, id, trackId] = playlistTrackDeleteMatch;
      const updated = await mutateMusicPlaylists((store) => {
        const playlist = store.playlists.find((entry) => entry.id === id);
        if (!playlist) throw new HttpError(404, 'That playlist no longer exists.');
        const index = playlist.trackIds.indexOf(trackId);
        if (index === -1) throw new HttpError(404, 'That track is not in this playlist.');
        playlist.trackIds.splice(index, 1);
        playlist.updatedAt = new Date().toISOString();
        return playlist;
      });
      sendJson(res, 200, { ok: true, playlist: publicMusicPlaylist(updated) });
      return;
    }

    const playlistMatch = pathname.match(/^\/api\/music-playlists\/(pl_[a-f0-9]{16})$/);
    if (playlistMatch) {
      const id = playlistMatch[1];
      if (method === 'PATCH') {
        const body = await readJson(req, 128 * 1024);
        const updated = await mutateMusicPlaylists((store) => {
          const index = store.playlists.findIndex((entry) => entry.id === id);
          if (index === -1) throw new HttpError(404, 'That playlist no longer exists.');
          const existing = store.playlists[index];
          const name = body.name === undefined ? existing.name : cleanLine(body.name, MUSIC_PLAYLIST_NAME_MAX);
          if (!name) throw new HttpError(400, 'Give the playlist a name.');
          const description = body.description === undefined ? existing.description : cleanText(body.description, MUSIC_PLAYLIST_DESC_MAX);
          const next = normalizeMusicPlaylist({ ...existing, name, description, updatedAt: new Date().toISOString() }, existing);
          next.id = existing.id;
          next.createdAt = existing.createdAt;
          store.playlists[index] = next;
          return next;
        });
        sendJson(res, 200, { ok: true, playlist: publicMusicPlaylist(updated) });
        return;
      }
      if (method === 'DELETE') {
        await mutateMusicPlaylists(
          (store) => {
            const index = store.playlists.findIndex((entry) => entry.id === id);
            if (index === -1) throw new HttpError(404, 'That playlist no longer exists.');
            store.playlists.splice(index, 1);
          },
          { afterWrite: async () => removePlaylistCoverFiles(id) }
        );
        sendJson(res, 200, { ok: true, id });
        return;
      }
    }

    if (method === 'GET' && pathname === '/api/spotify/cover') {
      const target = cleanRemoteImageUrl(url.searchParams.get('url') || '');
      if (!target) {
        sendError(res, 400, 'That image address is not valid.');
        return;
      }
      let parsed;
      try {
        parsed = new URL(target);
      } catch {
        sendError(res, 400, 'That image address is not valid.');
        return;
      }
      if (parsed.protocol !== 'https:' || !spotifyCoverAllowed(parsed.hostname)) {
        sendError(res, 403, 'That image source is not allowed.');
        return;
      }
      let entry = cachedValue(spotifyCoverCache, target, SPOTIFY_COVER_TTL);
      if (!entry) {
        try {
          const result = await fetchPublic(target, {
            timeoutMs: 7500,
            maxBytes: LIMITS.remoteImage,
            accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
          });
          if (!result.contentType.startsWith('image/')) throw new Error('That file is not an image.');
          entry = { buffer: result.buffer, contentType: result.contentType };
          setCachedValue(spotifyCoverCache, target, entry, 80);
        } catch {
          sendError(res, 502, 'That cover image could not be loaded.');
          return;
        }
      }
      res.writeHead(200, {
        'Content-Type': entry.contentType,
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Cross-Origin-Resource-Policy': 'same-origin',
      });
      res.end(entry.buffer);
      return;
    }

    if (method === 'GET' && pathname === '/api/reminders') {
      const store = await readRemindersStore();
      const settings = publicSettings(await readStore());
      sendJson(res, 200, {
        ok: true,
        reminders: sortedReminders(store.reminders),
        now: new Date().toISOString(),
        snoozeMinutes: settings.reminderSnoozeMinutes,
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/reminders') {
      const body = await readJson(req, 32 * 1024);
      const kind = body.kind === 'timer' ? 'timer' : 'reminder';
      const title = cleanLine(body.title || (kind === 'timer' ? 'Timer' : 'Reminder'), 120);
      if (!title) {
        sendError(res, 400, 'Give this reminder a name.');
        return;
      }
      const due = new Date(body.dueAt);
      if (typeof body.dueAt !== 'string' || Number.isNaN(due.getTime())) {
        sendError(res, 400, 'Choose a valid date and time.');
        return;
      }
      if (due.getTime() <= Date.now() + 250) {
        sendError(res, 400, 'Choose a date and time in the future.');
        return;
      }
      const link = parseReminderLink(body.link);
      if (!(await reminderLinkExists(link))) {
        sendError(res, 400, 'That linked item, shelf, or game no longer exists.');
        return;
      }
      const rawRecurrence = body.recurrence === undefined ? 'none' : body.recurrence;
      if (kind === 'reminder' && !REMINDER_RECURRENCES.has(rawRecurrence)) {
        sendError(res, 400, 'Choose a repeat schedule: none, daily, weekly, or monthly.');
        return;
      }
      let durationSeconds = 0;
      if (kind === 'timer') {
        if (body.durationSeconds !== undefined) {
          const seconds = Math.round(Number(body.durationSeconds));
          if (!Number.isFinite(seconds) || seconds < 1 || seconds > 86400) {
            sendError(res, 400, 'Choose a timer length between 1 second and 24 hours.');
            return;
          }
          durationSeconds = seconds;
        } else {
          durationSeconds = Math.min(86400, Math.max(1, Math.round((due.getTime() - Date.now()) / 1000)));
        }
      }
      const reminder = normalizeReminder({
        ...body,
        kind,
        title,
        dueAt: due.toISOString(),
        recurrence: kind === 'timer' ? 'none' : rawRecurrence,
        durationSeconds,
        link,
        status: 'upcoming',
      });
      await mutateReminders((store) => {
        if (store.reminders.length >= 500) {
          throw new HttpError(400, 'This reminder list is full. Remove an old reminder first.');
        }
        store.reminders.push(reminder);
      });
      sendJson(res, 201, { ok: true, reminder });
      return;
    }

    if (method === 'POST' && pathname === '/api/reminders/bulk-delete') {
      const body = await readJson(req, 32 * 1024);
      if (!Array.isArray(body.ids) || body.ids.length === 0 || body.ids.length > 500) {
        sendError(res, 400, 'Choose one or more reminders to delete.');
        return;
      }
      const ids = [];
      for (const id of body.ids) {
        if (typeof id !== 'string' || !isValidId(id)) {
          sendError(res, 400, 'Choose valid reminders to delete.');
          return;
        }
        if (ids.includes(id)) {
          sendError(res, 400, 'Reminder ids must not repeat.');
          return;
        }
        ids.push(id);
      }
      const result = await mutateReminders((store) => {
        const wanted = new Set(ids);
        const deleted = [];
        const skippedActive = [];
        store.reminders = store.reminders.filter((reminder) => {
          if (!wanted.has(reminder.id)) return true;
          if (reminder.status === 'upcoming') {
            skippedActive.push(reminder.id);
            return true;
          }
          deleted.push(reminder);
          return false;
        });
        return { deleted, skippedActive };
      });
      sendJson(res, 200, { ok: true, deleted: result.deleted, skippedActive: result.skippedActive });
      return;
    }

    if (method === 'POST' && pathname === '/api/reminders/restore') {
      const body = await readJson(req, 256 * 1024);
      if (!Array.isArray(body.reminders) || body.reminders.length === 0 || body.reminders.length > 500) {
        sendError(res, 400, 'Choose reminders to restore.');
        return;
      }
      const now = new Date().toISOString();
      const prepared = [];
      const seen = new Set();
      for (const raw of body.reminders) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          sendError(res, 400, 'Choose valid reminders to restore.');
          return;
        }
        if (typeof raw.id !== 'string' || !/^rem_[A-Za-z0-9_-]{1,60}$/.test(raw.id)) {
          sendError(res, 400, 'Choose valid reminders to restore.');
          return;
        }
        if (!REMINDER_KINDS.has(raw.kind) || !REMINDER_STATUSES.has(raw.status)) {
          sendError(res, 400, 'Choose valid reminders to restore.');
          return;
        }
        if (typeof raw.dueAt !== 'string' || Number.isNaN(new Date(raw.dueAt).getTime())) {
          sendError(res, 400, 'Choose valid reminders to restore.');
          return;
        }
        if (seen.has(raw.id)) continue;
        seen.add(raw.id);
        try {
          let link = raw.link === null || raw.link === undefined ? null : parseReminderLink(raw.link);
          if (link && !(await reminderLinkExists(link))) link = null;
          const title = cleanLine(raw.title, 120);
          if (!title) throw new HttpError(400, 'Give this reminder a name.');
          const restored = normalizeReminder(
            {
              ...raw,
              title,
              kind: raw.kind,
              status: raw.status,
              dueAt: new Date(raw.dueAt).toISOString(),
              link,
              description: raw.description,
              recurrence: raw.recurrence,
              durationSeconds: raw.durationSeconds,
            },
            { ...raw, id: raw.id, createdAt: validIsoDate(raw.createdAt, now) }
          );
          restored.id = raw.id;
          restored.createdAt = validIsoDate(raw.createdAt, restored.createdAt);
          prepared.push(restored);
        } catch (error) {
          sendError(res, 400, error?.message || 'Choose valid reminders to restore.');
          return;
        }
      }
      const restored = await mutateReminders((store) => {
        const existing = new Set(store.reminders.map((item) => item.id));
        const fresh = prepared.filter((item) => !existing.has(item.id));
        if (store.reminders.length + fresh.length > 500) {
          throw new HttpError(400, 'This reminder list is full. Remove an old reminder first.');
        }
        store.reminders.push(...fresh);
        return fresh;
      });
      sendJson(res, 200, { ok: true, restored });
      return;
    }

    const reminderActionMatch = pathname.match(/^\/api\/reminders\/([A-Za-z0-9_-]+)\/(action|notified)$/);
    if (reminderActionMatch) {
      const id = reminderActionMatch[1];
      const action = reminderActionMatch[2];
      const body = await readJson(req, 16 * 1024);
      if (action === 'notified') {
        if (method !== 'POST' || typeof body.dueAt !== 'string' || Number.isNaN(new Date(body.dueAt).getTime())) {
          sendError(res, 400, 'Choose a valid reminder time.');
          return;
        }
        const updated = await mutateReminders((store) => {
          const reminder = store.reminders.find((item) => item.id === id);
          if (!reminder) throw new HttpError(404, 'That reminder no longer exists.');
          if (reminder.status === 'upcoming' && reminder.dueAt === new Date(body.dueAt).toISOString()) {
            reminder.notifiedForDueAt = reminder.dueAt;
            reminder.updatedAt = new Date().toISOString();
          }
          return reminder;
        });
        sendJson(res, 200, { ok: true, reminder: updated });
        return;
      }
      if (method !== 'POST') {
        sendError(res, 404, 'Unknown API route.');
        return;
      }
      const requestedAction = typeof body.action === 'string' ? body.action : '';
      if (!['snooze', 'done', 'dismiss', 'reopen'].includes(requestedAction)) {
        sendError(res, 400, 'Choose Snooze, Done, Dismiss, or Reopen.');
        return;
      }
      const settings = publicSettings(await readStore());
      const fallbackMinutes = settings.reminderSnoozeMinutes;
      const rawMinutes = body.minutes === undefined || body.minutes === null ? fallbackMinutes : Number(body.minutes);
      const minutes = Math.min(1440, Math.max(1, Math.round(Number.isFinite(rawMinutes) && rawMinutes > 0 ? rawMinutes : fallbackMinutes)));
      const updated = await mutateReminders((store) => {
        const reminder = store.reminders.find((item) => item.id === id);
        if (!reminder) throw new HttpError(404, 'That reminder no longer exists.');
        const now = new Date();
        const stamp = now.toISOString();
        if (requestedAction === 'snooze') {
          if (reminder.status !== 'upcoming') throw new HttpError(400, 'Only upcoming reminders can be snoozed.');
          reminder.dueAt = new Date(now.getTime() + minutes * 60 * 1000).toISOString();
          reminder.notifiedForDueAt = '';
          reminder.missedAt = '';
          reminder.updatedAt = stamp;
        } else if (requestedAction === 'done') {
          if (reminder.recurrence && reminder.recurrence !== 'none') {
            reminder.dueAt = advanceReminderDue(reminder.dueAt, reminder.recurrence, now.getTime());
            reminder.notifiedForDueAt = '';
            reminder.missedAt = '';
            reminder.status = 'upcoming';
            reminder.completedAt = '';
            reminder.dismissedAt = '';
            reminder.updatedAt = stamp;
          } else {
            reminder.status = 'completed';
            reminder.completedAt = stamp;
            reminder.dismissedAt = '';
            reminder.missedAt = '';
            reminder.updatedAt = stamp;
          }
        } else if (requestedAction === 'dismiss') {
          reminder.status = 'dismissed';
          reminder.dismissedAt = stamp;
          reminder.missedAt = '';
          reminder.updatedAt = stamp;
        } else {
          reminder.status = 'upcoming';
          reminder.completedAt = '';
          reminder.dismissedAt = '';
          reminder.notifiedForDueAt = '';
          reminder.missedAt = '';
          if (new Date(reminder.dueAt).getTime() <= now.getTime()) {
            reminder.dueAt = new Date(now.getTime() + fallbackMinutes * 60 * 1000).toISOString();
          }
          reminder.updatedAt = stamp;
        }
        return reminder;
      });
      sendJson(res, 200, { ok: true, reminder: updated });
      return;
    }

    const reminderMatch = pathname.match(/^\/api\/reminders\/([A-Za-z0-9_-]+)$/);
    if (reminderMatch) {
      const id = reminderMatch[1];
      if (method === 'PATCH') {
        const body = await readJson(req, 32 * 1024);
        const updated = await mutateReminders(async (store) => {
          const index = store.reminders.findIndex((item) => item.id === id);
          if (index === -1) throw new HttpError(404, 'That reminder no longer exists.');
          const existing = store.reminders[index];
          const timeInputChanged =
            body.dueAt !== undefined || body.link !== undefined || body.durationSeconds !== undefined;
          if (existing.status !== 'upcoming' && timeInputChanged) {
            throw new HttpError(400, 'Reopen this reminder before changing its time, link, or timer length.');
          }
          let dueAt = existing.dueAt;
          let durationSeconds = existing.durationSeconds || 0;
          const now = Date.now();
          if (existing.kind === 'timer' && body.durationSeconds !== undefined) {
            const seconds = Math.round(Number(body.durationSeconds));
            if (!Number.isFinite(seconds) || seconds < 1 || seconds > 86400) {
              throw new HttpError(400, 'Choose a timer length between 1 second and 24 hours.');
            }
            durationSeconds = seconds;
            dueAt = new Date(now + seconds * 1000).toISOString();
          } else if (body.dueAt !== undefined) {
            const due = new Date(body.dueAt);
            if (typeof body.dueAt !== 'string' || Number.isNaN(due.getTime())) {
              throw new HttpError(400, 'Choose a valid date and time.');
            }
            if (due.getTime() <= now + 250) {
              throw new HttpError(400, 'Choose a date and time in the future.');
            }
            dueAt = due.toISOString();
          }
          const link = body.link === undefined ? existing.link : parseReminderLink(body.link);
          if (body.link !== undefined && !(await reminderLinkExists(link))) {
            throw new HttpError(400, 'That linked item, shelf, or game no longer exists.');
          }
          let recurrence = existing.recurrence || 'none';
          if (existing.kind === 'reminder' && body.recurrence !== undefined) {
            if (!REMINDER_RECURRENCES.has(body.recurrence)) {
              throw new HttpError(400, 'Choose a repeat schedule: none, daily, weekly, or monthly.');
            }
            recurrence = body.recurrence;
          }
          const next = normalizeReminder(
            {
              ...existing,
              title: body.title === undefined ? existing.title : body.title,
              description: body.description === undefined ? existing.description : body.description,
              dueAt,
              durationSeconds,
              recurrence: existing.kind === 'timer' ? 'none' : recurrence,
              link,
              notifiedForDueAt: dueAt === existing.dueAt ? existing.notifiedForDueAt : '',
              missedAt: dueAt === existing.dueAt ? existing.missedAt || '' : '',
              updatedAt: new Date().toISOString(),
            },
            existing
          );
          next.id = existing.id;
          next.createdAt = existing.createdAt;
          next.kind = existing.kind;
          store.reminders[index] = next;
          return next;
        });
        sendJson(res, 200, { ok: true, reminder: updated });
        return;
      }
      if (method === 'DELETE') {
        await mutateReminders((store) => {
          const index = store.reminders.findIndex((item) => item.id === id);
          if (index === -1) throw new HttpError(404, 'That reminder no longer exists.');
          store.reminders.splice(index, 1);
        });
        sendJson(res, 200, { ok: true, id });
        return;
      }
    }

    if (method === 'GET' && pathname === '/api/launcher') {
      const store = await readLauncherStore();
      sendJson(res, 200, { ok: true, entries: store.entries.map(publicLauncherEntry) });
      return;
    }

    if (method === 'POST' && pathname === '/api/launcher/media') {
      const kind = url.searchParams.get('kind') === 'icon' ? 'icon' : 'cover';
      const buffer = await readBody(req, LIMITS.launcherMedia);
      if (!buffer.length) {
        sendError(res, 400, 'That image file is empty.');
        return;
      }
      const ext = sniffImageExtension(buffer);
      if (!ext) {
        sendError(res, 415, 'Use a PNG, JPG, WebP, GIF, or AVIF image.');
        return;
      }
      await mkdir(LAUNCHER_MEDIA_DIR, { recursive: true });
      const name = `${kind}-${randomBytes(8).toString('hex')}.${ext}`;
      await writeFile(path.join(LAUNCHER_MEDIA_DIR, name), buffer);
      sendJson(res, 201, { ok: true, ref: `/launcher-media/${name}` });
      return;
    }

    if (method === 'POST' && pathname === '/api/launcher') {
      const body = await readJson(req, 64 * 1024);
      const entry = normalizeLauncherEntry(body);
      await mutateLauncher((store) => {
        store.entries.push(entry);
      });
      sendJson(res, 201, { ok: true, entry: publicLauncherEntry(entry) });
      return;
    }

    const launcherMatch = pathname.match(/^\/api\/launcher\/([A-Za-z0-9_-]+)(?:\/(launched))?$/);
    if (launcherMatch) {
      const id = launcherMatch[1];
      const action = launcherMatch[2] || '';
      if (method === 'PATCH' && !action) {
        const body = await readJson(req, 64 * 1024);
        let updated = null;
        await mutateLauncher((store) => {
          const index = store.entries.findIndex((entry) => entry.id === id);
          if (index < 0) throw new HttpError(404, 'That game or app entry no longer exists.');
          updated = normalizeLauncherEntry(body, store.entries[index]);
          store.entries[index] = updated;
        });
        await cleanupLauncherMedia();
        sendJson(res, 200, { ok: true, entry: publicLauncherEntry(updated) });
        return;
      }
      if (method === 'DELETE' && !action) {
        await mutateLauncher((store) => {
          const index = store.entries.findIndex((entry) => entry.id === id);
          if (index < 0) throw new HttpError(404, 'That game or app entry no longer exists.');
          store.entries.splice(index, 1);
        });
        try {
          await clearReminderLinks((link) => link.type === 'launcher' && link.id === id);
        } catch {
          /* the launcher entry is gone even if cleaning reminder links failed */
        }
        await cleanupLauncherMedia();
        sendJson(res, 200, { ok: true });
        return;
      }
      if (method === 'POST' && action === 'launched') {
        let updated = null;
        await mutateLauncher((store) => {
          const entry = store.entries.find((item) => item.id === id);
          if (!entry) throw new HttpError(404, 'That game or app entry no longer exists.');
          entry.lastLaunchedAt = new Date().toISOString();
          entry.launchCount = (Number.isInteger(entry.launchCount) ? entry.launchCount : 0) + 1;
          updated = entry;
        });
        startPlaySession(updated);
        sendJson(res, 200, { ok: true, entry: publicLauncherEntry(updated) });
        return;
      }
    }

    if (method === 'POST' && pathname === '/api/discover/interpret') {
      const body = await readJson(req, 256 * 1024);
      const itemId = cleanLine(body.itemId || '', 120);
      const store = await readStore();
      const item = store.items.find((entry) => entry.id === itemId);
      if (!item) {
        sendError(res, 404, 'That item is no longer here.');
        return;
      }
      const image = sanitizeImageFeatures(body.image);
      const ocrText = cleanDiscoveryOcr(body.ocrText);
      const seed = interpretItem({ item, store, image, ocrText, env: discoveryEnv() });
      const plan = buildPlan({ topics: seed.topics, image, ocrText, env: discoveryEnv() });
      const saved = savedMatches(store, item, plan);
      const collection = collectionForItem(item, store);
      sendJson(res, 200, {
        ok: true,
        itemId: item.id,
        collection: collection ? { id: collection.id, name: collection.name } : null,
        seed,
        saved,
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/discover/search') {
      const body = await readJson(req, 256 * 1024);
      const itemId = cleanLine(body.itemId || '', 120);
      const store = await readStore();
      const item = store.items.find((entry) => entry.id === itemId);
      if (!item) {
        sendError(res, 404, 'That item is no longer here.');
        return;
      }
      const image = sanitizeImageFeatures(body.image);
      const ocrText = cleanDiscoveryOcr(body.ocrText);
      let topics = parseDiscoveryTopics(body.topics);
      if (!topics.length && body.topics === undefined) {
        const seed = interpretItem({ item, store, image, ocrText, env: discoveryEnv() });
        topics = normalizeTopics(seed.topics);
      }
      const plan = buildPlan({ topics, image, ocrText, env: discoveryEnv() });
      const page = Math.min(20, Math.max(1, Math.round(Number(body.page) || 1)));
      const forcedSource = ['safebooru', 'openverse', 'pinterest'].includes(body.source) ? body.source : '';
      const external = await runDiscoverySearch({ plan, page, forcedSource });
      const saved = page === 1 ? savedMatches(store, item, plan) : [];
      const collection = collectionForItem(item, store);
      sendJson(res, 200, {
        ok: true,
        itemId: item.id,
        page,
        collection: collection ? { id: collection.id, name: collection.name } : null,
        plan: planSummary(plan),
        saved,
        results: external.results,
        external: external.results,
        provider: external.provider,
        providerLabel: external.providerLabel,
        queryLabel: external.queryLabel,
        cached: external.cached === true,
        warning: external.warning || '',
        ...(external.done === true ? { done: true } : {}),
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/discover') {
      /* Debug-friendly GET: interpret the saved item, then search its plan. */
      const itemId = url.searchParams.get('itemId') || '';
      const store = await readStore();
      const item = store.items.find((entry) => entry.id === itemId);
      if (!item) {
        sendError(res, 404, 'That item is no longer here.');
        return;
      }
      const seed = interpretItem({ item, store, image: null, ocrText: '', env: discoveryEnv() });
      const q = cleanLine(url.searchParams.get('q') || '', 180);
      let topics = parseDiscoveryTopics(url.searchParams.get('topics') || '');
      if (!topics.length) topics = q ? normalizeTopics([q]) : normalizeTopics(seed.topics);
      const plan = buildPlan({ topics, image: null, ocrText: '', env: discoveryEnv() });
      const page = Math.min(20, Math.max(1, Math.round(Number(url.searchParams.get('page')) || 1)));
      const forcedSource = ['safebooru', 'openverse', 'pinterest'].includes(url.searchParams.get('source')) ? url.searchParams.get('source') : '';
      const external = await runDiscoverySearch({ plan, page, forcedSource });
      const saved = page === 1 ? savedMatches(store, item, plan) : [];
      const collection = collectionForItem(item, store);
      sendJson(res, 200, {
        ok: true,
        itemId: item.id,
        page,
        collection: collection ? { id: collection.id, name: collection.name } : null,
        seed,
        plan: planSummary(plan),
        saved,
        results: external.results,
        external: external.results,
        provider: external.provider,
        providerLabel: external.providerLabel,
        queryLabel: external.queryLabel,
        cached: external.cached === true,
        warning: external.warning || '',
        ...(external.done === true ? { done: true } : {}),
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/discover/sources') {
      sendJson(res, 200, {
        ok: true,
        ...discoveryTaxonomySummary(),
        pinterestConfigured: Boolean(discoveryEnv().PINTEREST_ACCESS_TOKEN),
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/pinterest') {
      sendJson(res, 200, { ok: true, ...pinterestStatus() });
      return;
    }

    if (method === 'PUT' && pathname === '/api/pinterest') {
      if (String(process.env.PINTEREST_ACCESS_TOKEN || '').trim()) {
        sendError(res, 409, 'Pinterest is managed by PINTEREST_ACCESS_TOKEN. Remove that environment variable before saving a token here.');
        return;
      }
      const body = await readJson(req, 8 * 1024);
      const token = String(body.token || '').trim();
      if (token.length < 10 || token.length > 4096 || !/^[\x21-\x7e]+$/.test(token)) {
        sendError(res, 400, 'Paste a valid Pinterest access token.');
        return;
      }
      const requestedCountry = String(body.country || pinterestState.stored.country || 'US').trim().toUpperCase();
      if (!PINTEREST_COUNTRY_CODES.has(requestedCountry)) {
        sendError(res, 400, 'Choose a supported Pinterest country (AU, CA, GB, IE, NZ, or US).');
        return;
      }
      const next = { token, country: requestedCountry };
      const tempFile = `${PINTEREST_CONFIG_FILE}.${process.pid}.tmp`;
      try {
        writeFileSync(tempFile, JSON.stringify(next, null, 2), { mode: 0o600 });
        renameSync(tempFile, PINTEREST_CONFIG_FILE);
      } catch {
        try {
          unlinkSync(tempFile);
        } catch {
          /* Temp file may not exist if writing failed first. */
        }
        sendError(res, 500, 'Could not save the Pinterest token on this device.');
        return;
      }
      pinterestState.stored = next;
      pinterestState.verifiedToken = '';
      discoveryCache.clear();
      sendJson(res, 200, { ok: true, ...pinterestStatus() });
      return;
    }

    if (method === 'DELETE' && pathname === '/api/pinterest') {
      try {
        unlinkSync(PINTEREST_CONFIG_FILE);
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
      pinterestState.stored = { token: '', country: '' };
      if (!pinterestConfig().configured) pinterestState.verifiedToken = '';
      discoveryCache.clear();
      sendJson(res, 200, { ok: true, ...pinterestStatus() });
      return;
    }

    if (method === 'POST' && pathname === '/api/pinterest/check') {
      const config = pinterestConfig();
      if (!config.configured) {
        sendJson(res, 200, { ok: true, connected: false, message: 'Pinterest is not connected.', status: pinterestStatus() });
        return;
      }
      try {
        await fetchPinterestJson('/boards?page_size=1', config.token);
        pinterestState.verifiedToken = config.token;
        sendJson(res, 200, { ok: true, connected: true, message: 'Pinterest accepted the token.', status: pinterestStatus() });
      } catch (error) {
        if (pinterestState.verifiedToken === config.token) pinterestState.verifiedToken = '';
        sendJson(res, 200, { ok: true, connected: false, message: pinterestErrorMessage(error), status: pinterestStatus() });
      }
      return;
    }

    if (method === 'GET' && pathname === '/api/discover/thumb') {
      const target = cleanRemoteImageUrl(url.searchParams.get('url') || '');
      if (!target) {
        sendError(res, 400, 'That image address is not valid.');
        return;
      }
      let host;
      try {
        host = new URL(target).hostname.toLowerCase();
      } catch {
        sendError(res, 400, 'That image address is not valid.');
        return;
      }
      const allowed =
        host === 'api.openverse.org' ||
        host.endsWith('.openverse.org') ||
        host === 'images.unsplash.com' ||
        host === 'plus.unsplash.com' ||
        host === 'safebooru.org' ||
        host.endsWith('.safebooru.org') ||
        host === 'pinimg.com' ||
        host.endsWith('.pinimg.com');
      if (!allowed) {
        sendError(res, 403, 'That image source is not allowed.');
        return;
      }
      const cached = cachedValue(thumbCache, target, THUMB_TTL);
      let entry = cached;
      if (!entry) {
        try {
          const result = await fetchPublic(target, {
            timeoutMs: 7500,
            maxBytes: 4 * 1024 * 1024,
            accept: '*/*',
            headers: host.endsWith('safebooru.org') ? { referer: 'https://safebooru.org/' } : {},
          });
          if (!result.contentType.startsWith('image/')) throw new Error('That file is not an image.');
          entry = { buffer: result.buffer, contentType: result.contentType };
          setCachedValue(thumbCache, target, entry, 160);
        } catch {
          sendError(res, 502, 'That thumbnail could not be loaded.');
          return;
        }
      }
      res.writeHead(200, {
        'Content-Type': entry.contentType,
        'Cache-Control': 'public, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(entry.buffer);
      return;
    }

    if (method === 'POST' && pathname === '/api/discover/save') {
      const body = await readJson(req, 256 * 1024);
      const suggestion = body?.suggestion && typeof body.suggestion === 'object' ? body.suggestion : null;
      if (!suggestion) {
        sendError(res, 400, 'Choose a suggestion to save.');
        return;
      }
      const target = body.target === 'inbox' ? 'inbox' : 'shelf';
      const store = await readStore();
      const collectionId = target === 'shelf' ? body.collectionId || null : null;
      if (target === 'shelf' && !store.collections.some((collection) => collection.id === collectionId)) {
        sendError(res, 400, 'Choose a shelf collection first.');
        return;
      }
      const imageUrl = cleanRemoteImageUrl(suggestion.imageUrl || suggestion.image || '');
      if (!imageUrl) {
        sendError(res, 400, 'That suggestion has no image to save.');
        return;
      }
      let image;
      try {
        image = await downloadDiscoveryImage(imageUrl, suggestion.thumbnailUrl || '');
      } catch (error) {
        sendError(res, 502, error?.message || 'That image could not be downloaded. Try another suggestion.');
        return;
      }
      const saved = await mutateStore((current) => {
        if (target === 'shelf' && !current.collections.some((collection) => collection.id === collectionId)) {
          throw new HttpError(400, 'That collection no longer exists. Choose another.');
        }
        const created = normalizeItem(
          {
            type: 'image',
            title: cleanLine(suggestion.title || 'Discovery image', 180),
            note: cleanText(suggestion.note || '', 6000),
            url: normalizeUrl(suggestion.url || ''),
            source: cleanLine(suggestion.source || 'Discovery', 120),
            image,
            imageAlt: cleanLine(suggestion.title || '', 240),
            tags: cleanTags(Array.isArray(suggestion.tags) ? suggestion.tags : []),
            collectionId: target === 'shelf' ? collectionId : null,
            reviewStatus: target === 'shelf' ? 'reviewed' : 'inbox',
            dateSaved: new Date().toISOString(),
          },
          current.collections,
          null
        );
        created.starter = false;
        current.items.unshift(created);
        return created;
      });
      sendJson(res, 201, { ok: true, item: saved, target });
      return;
    }

    if (method === 'GET' && pathname === '/api/preview') {
      const settings = publicSettings(await readStore());
      if (settings.privacy.allowLinkPreviews === false) {
        sendJson(res, 200, { ok: false, error: 'External link previews are paused in Settings → Privacy.' });
        return;
      }
      const target = url.searchParams.get('url') || '';
      if (!normalizeUrl(target)) {
        sendJson(res, 200, { ok: false, error: 'That link does not look valid.' });
        return;
      }
      try {
        const preview = await fetchPreview(target);
        sendJson(res, 200, { ok: true, ...preview });
      } catch (error) {
        sendJson(res, 200, {
          ok: false,
          error: error?.message || 'This page did not share a preview. You can still save the link.',
        });
      }
      return;
    }

    if (method === 'GET' && pathname === '/api/app-icon') {
      try {
        const buffer = await readFile(APP_ICON_FILE);
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(buffer);
      } catch {
        sendError(res, 404, 'No custom app icon is saved.');
      }
      return;
    }

    if (method === 'POST' && pathname === '/api/app-icon') {
      const buffer = await readBody(req, 5 * 1024 * 1024);
      if (!buffer.length || sniffImageExtension(buffer) !== 'png') {
        sendError(res, 415, 'Use a PNG image for the app icon.');
        return;
      }
      await writeFile(APP_ICON_FILE, buffer);
      sendJson(res, 201, { ok: true, icon: '/api/app-icon' });
      return;
    }

    if (method === 'DELETE' && pathname === '/api/app-icon') {
      await unlink(APP_ICON_FILE).catch(() => {});
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === 'POST' && pathname === '/api/upload') {
      const buffer = await readBody(req, LIMITS.upload);
      if (!buffer.length) {
        sendError(res, 400, 'The image file is empty.');
        return;
      }
      const ext = sniffImageExtension(buffer);
      if (!ext) {
        sendError(res, 415, 'Use a real JPG, PNG, WebP, GIF, or AVIF image.');
        return;
      }
      const name = `upload-${randomBytes(8).toString('hex')}.${ext}`;
      await writeFile(path.join(UPLOAD_DIR, name), buffer);
      sendJson(res, 201, { ok: true, image: `/media/${name}` });
      return;
    }

    if (method === 'POST' && pathname === '/api/upload-file') {
      const buffer = await readBody(req, LIMITS.fileUpload);
      if (!buffer.length) {
        sendError(res, 400, 'That file is empty.');
        return;
      }
      const name = uploadFilename(req.headers['x-file-name'] || 'file');
      const extMatch = /\.([A-Za-z0-9]{1,10})$/.exec(name);
      const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : '.bin';
      const stored = `${randomBytes(16).toString('hex')}${ext}`;
      const mimeType = sanitizeFileMime(req.headers['content-type']);
      await mkdir(FILES_DIR, { recursive: true });
      await writeFile(storedFilePath(stored), buffer);
      await writeFile(
        storedFileMetaPath(stored),
        `${JSON.stringify({ name, mimeType, size: buffer.length, uploadedAt: new Date().toISOString() })}\n`,
        'utf8'
      ).catch(() => {});
      sendJson(res, 201, {
        ok: true,
        file: { name, stored, size: buffer.length, mimeType, url: `/api/files/${stored}` },
      });
      return;
    }

    const storedFileMatch = pathname.match(/^\/api\/files\/([^/]+)$/);
    if (storedFileMatch && (method === 'GET' || method === 'HEAD')) {
      const stored = cleanStoredFileRef(safeDecode(storedFileMatch[1]) || '');
      const filePath = stored ? storedFilePath(stored) : null;
      const info = filePath ? await stat(filePath).catch(() => null) : null;
      if (!stored || !info?.isFile()) {
        sendError(res, 404, 'That file is no longer available.');
        return;
      }
      let displayName = stored;
      try {
        const meta = JSON.parse(await readFile(storedFileMetaPath(stored), 'utf8'));
        if (meta && typeof meta.name === 'string') displayName = cleanDisplayFilename(meta.name);
      } catch {
        /* Use the stored file name when metadata is missing. */
      }
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': info.size,
        'Content-Disposition': fileContentDisposition(displayName),
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "sandbox; default-src 'none'",
        'Referrer-Policy': 'no-referrer',
        'Cross-Origin-Resource-Policy': 'same-origin',
      });
      if (method === 'HEAD') {
        res.end();
        return;
      }
      const stream = createReadStream(filePath);
      stream.on('error', () => {
        if (!res.headersSent) sendError(res, 500, 'That file could not be read.');
        else res.destroy();
      });
      stream.pipe(res);
      return;
    }

    const shelfMatch = pathname.match(/^\/api\/shelf\/([^/]+)$/);
    if (shelfMatch) {
      const slot = Number(shelfMatch[1]);
      if (!/^\d+$/.test(shelfMatch[1]) || !Number.isInteger(slot) || slot < 0 || slot >= SHELF_SLOTS) {
        sendError(res, 400, 'That opening shelf slot does not exist.');
        return;
      }

      if (method === 'PUT') {
        const body = await readJson(req, 64 * 1024);
        const image = cleanShelfImage(body.image);
        if (!image) {
          sendError(res, 400, 'Upload an image before adding it to the shelf.');
          return;
        }
        let previous = null;
        const shelf = await mutateStore((store) => {
          const current = publicShelf(store);
          previous = current[slot].image;
          current[slot] = { ...current[slot], image, coverCrop: null };
          store.shelf = current;
          return current;
        });
        if (previous && previous !== image) await removeUnreferencedImages([previous]);
        sendJson(res, 200, { ok: true, shelf });
        return;
      }

      if (method === 'PATCH') {
        const body = await readJson(req, 64 * 1024);
        let previousImage = null;
        const shelf = await mutateStore((store) => {
          const current = publicShelf(store);
          const existing = current[slot];
          const next = { ...existing };
          if (body.title !== undefined) next.title = cleanLine(body.title, 80);
          if (body.subtitle !== undefined) next.subtitle = cleanLine(body.subtitle, 140);
          if (body.collectionId !== undefined) {
            if (body.collectionId === null || body.collectionId === '') {
              next.collectionId = null;
            } else if (
              typeof body.collectionId === 'string' &&
              store.collections.some((collection) => collection.id === body.collectionId)
            ) {
              next.collectionId = body.collectionId;
            } else {
              throw new HttpError(400, 'That collection no longer exists. Choose another.');
            }
          }
          if (body.image !== undefined) {
            const image = cleanShelfImage(body.image);
            if (!image) throw new HttpError(400, 'Upload an image before adding it to the shelf.');
            previousImage = existing.image;
            next.image = image;
            if (body.coverCrop === undefined && image !== existing.image) next.coverCrop = null;
          }
          if (body.coverCrop !== undefined) next.coverCrop = normalizeCoverCrop(body.coverCrop);
          current[slot] = next;
          store.shelf = current;
          return current;
        });
        if (previousImage && previousImage !== shelf[slot].image) {
          await removeUnreferencedImages([previousImage]);
        }
        sendJson(res, 200, { ok: true, shelf, entry: shelf[slot] });
        return;
      }

      if (method === 'DELETE') {
        let removed = null;
        const shelf = await mutateStore((store) => {
          const current = publicShelf(store);
          removed = current[slot].image;
          current[slot] = { ...current[slot], image: null, coverCrop: null };
          store.shelf = current;
          return current;
        });
        if (removed) await removeUnreferencedImages([removed]);
        sendJson(res, 200, { ok: true, shelf });
        return;
      }
    }

    if (method === 'PATCH' && pathname === '/api/settings') {
      const body = await readJson(req, 16 * 1024);
      if (body.contextMenus !== undefined) {
        if (!body.contextMenus || typeof body.contextMenus !== 'object' || Array.isArray(body.contextMenus)) {
          sendError(res, 400, 'Context menu settings must be an object.');
          return;
        }
        const allowedMenus = { ...CONTEXT_MENU_DEFAULTS, image: [...CONTEXT_MENU_DEFAULTS.image, 'adjust'] };
        const cleanedMenus = {};
        for (const [menu, actions] of Object.entries(body.contextMenus)) {
          if (!Object.hasOwn(allowedMenus, menu)) {
            sendError(res, 400, 'Choose a valid context menu.');
            return;
          }
          if (!Array.isArray(actions) || actions.length > 20) {
            sendError(res, 400, 'Context menu actions must be a list.');
            return;
          }
          const cleaned = [];
          const seenActions = new Set();
          for (const action of actions) {
            if (typeof action !== 'string' || !allowedMenus[menu].includes(action)) {
              sendError(res, 400, 'Choose valid context menu actions.');
              return;
            }
            if (seenActions.has(action)) continue;
            seenActions.add(action);
            cleaned.push(action);
          }
          cleanedMenus[menu] = cleaned;
        }
        body.contextMenus = cleanedMenus;
      }
      if (body.shelfHeight !== undefined) {
        const value = Number(body.shelfHeight);
        const { min, max } = SETTING_LIMITS.shelfHeight;
        if (!Number.isFinite(value) || value < min || value > max) {
          sendError(res, 400, `Opening shelf panel height must be between ${min} and ${max} pixels.`);
          return;
        }
      }
      if (body.shelfShare !== undefined) {
        const value = Number(body.shelfShare);
        const { min, max } = SETTING_LIMITS.shelfShare;
        if (!Number.isFinite(value) || value < min || value > max) {
          sendError(res, 400, `Shelf image width must be between ${min}% and ${max}%.`);
          return;
        }
      }
      if (body.reduceMotion !== undefined && typeof body.reduceMotion !== 'boolean') {
        sendError(res, 400, 'The motion setting must be true or false.');
        return;
      }
      if (body.labelFont !== undefined && !LABEL_FONT_IDS.has(body.labelFont)) {
        sendError(res, 400, 'Choose a label font from the catalog.');
        return;
      }
      if (body.onboardingSeen !== undefined && typeof body.onboardingSeen !== 'boolean') {
        sendError(res, 400, 'The welcome setting must be true or false.');
        return;
      }
      if (body.closeToTray !== undefined && typeof body.closeToTray !== 'boolean') {
        sendError(res, 400, 'The tray setting must be true or false.');
        return;
      }
      if (body.launchOnStartup !== undefined && typeof body.launchOnStartup !== 'boolean') {
        sendError(res, 400, 'The startup setting must be true or false.');
        return;
      }
      if (body.reminderSnoozeMinutes !== undefined) {
        const value = Number(body.reminderSnoozeMinutes);
        if (!Number.isInteger(value) || value < 1 || value > 1440) {
          sendError(res, 400, 'Reminder snooze length must be a whole number of minutes from 1 to 1440.');
          return;
        }
        body.reminderSnoozeMinutes = value;
      }
      if (body.shortcuts !== undefined) {
        if (body.shortcuts && typeof body.shortcuts === 'object' && !Array.isArray(body.shortcuts)) {
          const current = publicSettings(await readStore());
          body.shortcuts = { ...current.shortcuts, ...body.shortcuts };
        }
        const checked = validateShortcutMap(body.shortcuts);
        if (!checked.ok) {
          sendError(res, 400, checked.error);
          return;
        }
        body.shortcuts = checked.shortcuts;
      }
      if (body.shortcutsDisabled !== undefined) {
        const checked = validateDisabledShortcuts(body.shortcutsDisabled);
        if (!checked.ok) {
          sendError(res, 400, checked.error);
          return;
        }
        body.shortcutsDisabled = checked.shortcutsDisabled;
      }
      if (body.globalShortcuts !== undefined) {
        if (!body.globalShortcuts || typeof body.globalShortcuts !== 'object' || Array.isArray(body.globalShortcuts)) {
          sendError(res, 400, 'Global shortcuts must be an object.');
          return;
        }
        const current = publicSettings(await readStore());
        const merged = { ...current.globalShortcuts };
        for (const key of ['commandPalette', 'quickCapture']) {
          if (body.globalShortcuts[key] === undefined) continue;
          const canonical = normalizeGlobalShortcutValue(body.globalShortcuts[key], null);
          if (!canonical) {
            sendError(res, 400, 'Use a shortcut like Ctrl+Alt+Space with at least one modifier (Ctrl, Alt, Shift, or Win) and a key.');
            return;
          }
          merged[key] = canonical;
          body.globalShortcuts[key] = canonical;
        }
        if (merged.commandPalette.toLowerCase() === merged.quickCapture.toLowerCase()) {
          sendError(res, 400, 'Choose different shortcuts for the command palette and quick capture.');
          return;
        }
      }
      if (
        body.shortcuts !== undefined ||
        body.shortcutsDisabled !== undefined ||
        body.globalShortcuts !== undefined
      ) {
        const current = publicSettings(await readStore());
        const candidateShortcuts = normalizeShortcuts(body.shortcuts !== undefined ? body.shortcuts : current.shortcuts);
        const candidateDisabled = new Set(
          body.shortcutsDisabled !== undefined ? body.shortcutsDisabled : current.shortcutsDisabled
        );
        const candidateGlobal =
          body.globalShortcuts !== undefined
            ? { ...current.globalShortcuts, ...body.globalShortcuts }
            : current.globalShortcuts;
        const inApp = {};
        for (const [actionId, combo] of Object.entries(candidateShortcuts || {})) {
          if (combo && !candidateDisabled.has(actionId)) inApp[actionId] = combo;
        }
        for (const [actionId, combo] of Object.entries(inApp)) {
          const conflict = inAppGlobalShortcutConflict(combo, actionId, candidateGlobal);
          if (conflict) {
            sendError(res, 400, conflict.message);
            return;
          }
        }
        for (const key of ['commandPalette', 'quickCapture']) {
          const conflict = globalShortcutConflict(candidateGlobal[key], key, candidateGlobal, inApp);
          if (conflict) {
            sendError(res, 400, conflict.message);
            return;
          }
        }
      }
      if (body.modules !== undefined) {
        if (!body.modules || typeof body.modules !== 'object' || Array.isArray(body.modules)) {
          sendError(res, 400, 'Module settings must be an object.');
          return;
        }
        for (const [key, value] of Object.entries(body.modules)) {
          if (!MODULE_IDS.includes(key) || typeof value !== 'boolean') {
            sendError(res, 400, 'Choose a valid module and on or off.');
            return;
          }
        }
      }
      if (body.navOrder !== undefined) {
        if (!Array.isArray(body.navOrder) || body.navOrder.length > NAV_PAGE_IDS.length) {
          sendError(res, 400, 'Navigation order must be a list.');
          return;
        }
        const seenPages = new Set();
        for (const pageId of body.navOrder) {
          if (typeof pageId !== 'string' || !NAV_PAGE_IDS.includes(pageId) || seenPages.has(pageId)) {
            sendError(res, 400, 'Choose a valid navigation page.');
            return;
          }
          seenPages.add(pageId);
        }
      }
      if (body.navLayout !== undefined && !NAV_LAYOUT_IDS.includes(body.navLayout)) {
        sendError(res, 400, 'Choose a horizontal top bar or a vertical side bar.');
        return;
      }
      if (body.hiddenPages !== undefined) {
        if (!Array.isArray(body.hiddenPages) || body.hiddenPages.length > NAV_PAGE_IDS.length) {
          sendError(res, 400, 'Hidden pages must be a list.');
          return;
        }
        const seenHidden = new Set();
        for (const pageId of body.hiddenPages) {
          if (typeof pageId !== 'string' || !NAV_PAGE_IDS.includes(pageId) || seenHidden.has(pageId)) {
            sendError(res, 400, 'Choose a valid page to hide.');
            return;
          }
          seenHidden.add(pageId);
        }
      }
      if (body.seasonalEffect !== undefined && !SEASONAL_EFFECT_IDS.includes(body.seasonalEffect)) {
        sendError(res, 400, 'Choose a valid seasonal effect.');
        return;
      }
      if (body.buttonStyle !== undefined && !BUTTON_STYLE_IDS.includes(body.buttonStyle)) {
        sendError(res, 400, 'Choose a valid button style.');
        return;
      }
      if (body.homePanels !== undefined) {
        if (!Array.isArray(body.homePanels) || body.homePanels.length > HOME_PANEL_IDS.length) {
          sendError(res, 400, 'Home panels must be a list.');
          return;
        }
        const seenPanels = new Set();
        for (const panel of body.homePanels) {
          if (!panel || typeof panel !== 'object' || !HOME_PANEL_IDS.includes(panel.id) || seenPanels.has(panel.id)) {
            sendError(res, 400, 'Choose a valid Home panel.');
            return;
          }
          if ('visible' in panel && typeof panel.visible !== 'boolean') {
            sendError(res, 400, 'Choose whether each Home panel is visible.');
            return;
          }
          seenPanels.add(panel.id);
        }
      }
      if (body.steam !== undefined) {
        if (!body.steam || typeof body.steam !== 'object' || Array.isArray(body.steam)) {
          sendError(res, 400, 'Steam settings must be an object.');
          return;
        }
        if (body.steam.steamId !== undefined) {
          const steamId = String(body.steam.steamId ?? '').trim();
          if (steamId && !/^\d{17}$/.test(steamId)) {
            sendError(res, 400, 'SteamID64 must be exactly 17 digits, or blank.');
            return;
          }
        }
      }
      if (body.spotify !== undefined) {
        if (!body.spotify || typeof body.spotify !== 'object' || Array.isArray(body.spotify)) {
          sendError(res, 400, 'Spotify settings must be an object.');
          return;
        }
        if (body.spotify.mode !== undefined && !SPOTIFY_MODES.includes(body.spotify.mode)) {
          sendError(res, 400, 'Choose Off, the in-app player, demo data, or the Soloist fallback.');
          return;
        }
        if (body.spotify.deviceName !== undefined) {
          const name = typeof body.spotify.deviceName === 'string' ? body.spotify.deviceName.trim() : null;
          if (name === null || !name || name.length > 40 || /[\u0000-\u001f\u007f]/.test(name)) {
            sendError(res, 400, 'Choose a device name from 1 to 40 printable characters.');
            return;
          }
        }
        if (body.spotify.sdkDeviceName !== undefined) {
          const name = typeof body.spotify.sdkDeviceName === 'string' ? body.spotify.sdkDeviceName.trim() : null;
          if (name === null || !name || name.length > 40 || /[\u0000-\u001f\u007f]/.test(name)) {
            sendError(res, 400, 'Choose a player device name from 1 to 40 printable characters.');
            return;
          }
        }
        if (body.spotify.clientId !== undefined) {
          if (typeof body.spotify.clientId !== 'string') {
            sendError(res, 400, 'Enter the 32-character Client ID from your Spotify Developer app, or leave it blank.');
            return;
          }
          const clientId = body.spotify.clientId.trim();
          if (clientId && !SPOTIFY_CLIENT_ID_PATTERN.test(clientId)) {
            sendError(res, 400, 'Enter the 32-character Client ID from your Spotify Developer app, not a Client Secret or password.');
            return;
          }
          body.spotify.clientId = clientId.toLowerCase();
        }
        if (body.spotify.soloistPath !== undefined) {
          const value = body.spotify.soloistPath;
          if (typeof value !== 'string' || value.length > 1024 || /[\u0000-\u001f\u007f]/.test(value)) {
            sendError(res, 400, 'Choose a valid soloist.exe path, or clear it.');
            return;
          }
        }
      }
      if (body.privacy !== undefined) {
        if (!body.privacy || typeof body.privacy !== 'object' || Array.isArray(body.privacy)) {
          sendError(res, 400, 'Privacy settings must be an object.');
          return;
        }
        if (body.privacy.allowLinkPreviews !== undefined && typeof body.privacy.allowLinkPreviews !== 'boolean') {
          sendError(res, 400, 'The link preview privacy setting must be true or false.');
          return;
        }
      }
      const settings = await mutateStore((store) => {
        store.settings = normalizeSettings(body, publicSettings(store));
        return store.settings;
      });
      sendJson(res, 200, { ok: true, settings });
      return;
    }

    if (method === 'POST' && pathname === '/api/items') {
      const body = await readJson(req, LIMITS.json);
      if (!ALLOWED_TYPES.has(body.type)) {
        sendError(res, 400, 'Choose a type: link, thought, image, or file.');
        return;
      }
      requireValidDate(body.dateSaved);
      if (body.type === 'link' && !normalizeUrl(body.url)) {
        sendError(res, 400, 'A link needs a valid web address.');
        return;
      }
      if (body.type === 'thought' && !cleanText(body.note) && !cleanLine(body.title)) {
        sendError(res, 400, 'Add a thought or a title first.');
        return;
      }
      if (body.type === 'image' && !mediaExists(body.image)) {
        sendError(res, 400, 'Upload an image before saving it.');
        return;
      }
      if (body.type === 'file') {
        const file = normalizeStoredFile(body.file);
        if (!file || !storedFileExists(file.stored)) {
          sendError(res, 400, 'Upload a file before saving it.');
          return;
        }
        body.file = file;
      }
      const item = await mutateStore((store) => {
        const created = normalizeItem(body, store.collections, null);
        created.starter = false;
        store.items.unshift(created);
        return created;
      });
      sendJson(res, 201, { ok: true, item });
      return;
    }

    const itemMatch = pathname.match(/^\/api\/items\/([^/]+)$/);
    if (itemMatch) {
      const id = safeDecode(itemMatch[1]);
      if (!id) {
        sendError(res, 400, 'Bad request.');
        return;
      }

      if (method === 'PATCH') {
        const body = await readJson(req, LIMITS.json);
        if (body.type !== undefined && !ALLOWED_TYPES.has(body.type)) {
          sendError(res, 400, 'Choose a type: link, thought, image, or file.');
          return;
        }
        requireValidDate(body.dateSaved);
        let replacedStoredFile = null;
        const updated = await mutateStore((store) => {
          const index = store.items.findIndex((item) => item.id === id);
          if (index === -1) throw new HttpError(404, 'That item no longer exists.');
          const existing = store.items[index];
          const nextType = body.type !== undefined ? body.type : existing.type;
          const merged = { ...existing, ...body };
          if (nextType === 'file') {
            const file = normalizeStoredFile(body.file !== undefined ? body.file : existing.file);
            if (!file || !storedFileExists(file.stored)) {
              throw new HttpError(400, 'Upload a file before saving it.');
            }
            merged.file = file;
          } else {
            delete merged.file;
          }
          if (body.image !== undefined && body.image !== existing.image && body.coverCrop === undefined) merged.coverCrop = null;
          const next = normalizeItem(merged, store.collections, existing);
          next.id = existing.id;
          next.createdAt = existing.createdAt;
          next.starter = false; // An edited starter item is now yours; it is kept when starters are removed.
          store.items[index] = next;
          if (existing.type === 'file' && (next.type !== 'file' || next.file?.stored !== existing.file?.stored)) {
            replacedStoredFile = existing.file?.stored || null;
          }
          return next;
        });
        if (replacedStoredFile) await removeUnreferencedStoredFile(replacedStoredFile);
        sendJson(res, 200, { ok: true, item: updated });
        return;
      }

      if (method === 'DELETE') {
        const removed = await mutateStore((store) => {
          const index = store.items.findIndex((item) => item.id === id);
          if (index === -1) throw new HttpError(404, 'That item no longer exists.');
          const removedItem = store.items.splice(index, 1)[0];
          const order = normalizeItemOrder(store.itemOrder, store);
          order.library = order.library.filter((entry) => entry !== id);
          for (const key of Object.keys(order.collections)) {
            order.collections[key] = order.collections[key].filter((entry) => entry !== id);
          }
          store.itemOrder = normalizeItemOrder(order, store);
          return removedItem;
        });
        await removeUnreferencedImages([removed.image]);
        if (removed.type === 'file') await removeUnreferencedStoredFile(removed.file?.stored);
        try {
          await clearReminderLinks((link) => link.type === 'item' && link.id === id);
        } catch {
          /* the item is gone even if cleaning reminder links failed */
        }
        sendJson(res, 200, { ok: true, id });
        return;
      }
    }

    if (method === 'POST' && pathname === '/api/collections') {
      const body = await readJson(req, 64 * 1024);
      const name = cleanLine(body.name, 60);
      if (!name) {
        sendError(res, 400, 'Give the collection a name.');
        return;
      }
      const created = await mutateStore((store) => {
        const color =
          cleanColor(body.color) || COLLECTION_COLORS[store.collections.length % COLLECTION_COLORS.length];
        const collection = normalizeCollection({ ...body, name, color }, null, color);
        store.collections.push(collection);
        return collection;
      });
      sendJson(res, 201, { ok: true, collection: created });
      return;
    }

    const collectionMatch = pathname.match(/^\/api\/collections\/([^/]+)$/);
    if (collectionMatch) {
      const id = safeDecode(collectionMatch[1]);
      if (!id) {
        sendError(res, 400, 'Bad request.');
        return;
      }

      if (method === 'PATCH') {
        const body = await readJson(req, 64 * 1024);
        let previousCover = null;
        const updated = await mutateStore((store) => {
          const index = store.collections.findIndex((collection) => collection.id === id);
          if (index === -1) throw new HttpError(404, 'That collection no longer exists.');
          const existing = store.collections[index];
          previousCover = existing.cover || null;
          const name = body.name === undefined ? existing.name : cleanLine(body.name, 60);
          if (!name) throw new HttpError(400, 'Give the collection a name.');
          const next = normalizeCollection({ ...body, name }, existing);
          next.id = existing.id;
          next.createdAt = existing.createdAt;
          store.collections[index] = next;
          return next;
        });
        if (previousCover && previousCover !== updated.cover) await removeUnreferencedImages([previousCover]);
        sendJson(res, 200, { ok: true, collection: updated });
        return;
      }

      if (method === 'DELETE') {
        const result = await mutateStore((store) => {
          const index = store.collections.findIndex((collection) => collection.id === id);
          if (index === -1) throw new HttpError(404, 'That collection no longer exists.');
          const removedCover = store.collections[index].cover || null;
          let moved = 0;
          for (const item of store.items) {
            if (item.collectionId === id) {
              item.collectionId = null;
              item.updatedAt = new Date().toISOString();
              moved += 1;
            }
          }
          store.shelf = publicShelf(store).map((entry) =>
            entry.collectionId === id ? { ...entry, collectionId: null } : entry
          );
          store.collections.splice(index, 1);
          if (store.itemOrder && typeof store.itemOrder === 'object') {
            const order = normalizeItemOrder(store.itemOrder, store);
            delete order.collections[id];
            store.itemOrder = normalizeItemOrder(order, store);
          }
          return { moved, removedCover };
        });
        if (result.removedCover) await removeUnreferencedImages([result.removedCover]);
        sendJson(res, 200, { ok: true, moved: result.moved });
        return;
      }
    }

    if (method === 'DELETE' && pathname === '/api/starter-items') {
      const result = await mutateStore((store) => {
        const removed = store.items.filter((item) => item.starter === true);
        store.items = store.items.filter((item) => item.starter !== true);
        return { removedCount: removed.length, images: removed.map((item) => item.image) };
      });
      await removeUnreferencedImages(result.images);
      sendJson(res, 200, { ok: true, removed: result.removedCount });
      return;
    }

    if (method === 'GET' && pathname === '/api/export') {
      const format = url.searchParams.get('format');
      if (format === 'archive' || format === 'herabackup' || format === 'beastbackup') {
        const { manifest, entries } = await collectArchiveSource();
        const filename = `hera-backup-${new Date().toISOString().slice(0, 10)}${BACKUP_ARCHIVE_EXTENSION}`;
        res.writeHead(200, {
          'Content-Type': 'application/gzip',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Cross-Origin-Resource-Policy': 'same-origin',
        });
        try {
          await writeBackupArchive(res, manifest, entries);
        } catch (error) {
          console.error('[backup]', error?.message || error);
          if (!res.writableEnded) res.destroy();
        }
        return;
      }
      const backup = await buildBackupPayload();
      const filename = `hera-backup-${new Date().toISOString().slice(0, 10)}.json`;
      const body = JSON.stringify(backup);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Cross-Origin-Resource-Policy': 'same-origin',
      });
      res.end(body);
      return;
    }

    if (method === 'GET' && pathname === '/api/snapshots') {
      const snapshots = await listSnapshots();
      sendJson(res, 200, { ok: true, snapshots });
      return;
    }

    if (method === 'POST' && pathname === '/api/snapshots') {
      const snapshot = await createSnapshot('manual');
      sendJson(res, 201, { ok: true, snapshot });
      return;
    }

    const snapshotPreviewMatch = pathname.match(/^\/api\/snapshots\/([^/]+)\/preview$/);
    if (method === 'GET' && snapshotPreviewMatch) {
      const id = safeDecode(snapshotPreviewMatch[1]);
      const { backup, meta } = await readSnapshot(id);
      const preview = await previewSnapshot(meta, backup);
      sendJson(res, 200, { ok: true, ...preview });
      return;
    }

    const snapshotRestoreMatch = pathname.match(/^\/api\/snapshots\/([^/]+)\/restore$/);
    if (method === 'POST' && snapshotRestoreMatch) {
      const id = safeDecode(snapshotRestoreMatch[1]);
      const snapshot = await readSnapshot(id);
      const imported = snapshot.archivePath
        ? await importArchiveFile(snapshot.archivePath, { safetyLabel: 'restore' })
        : await importBackupPayload(snapshot.backup, { safetyLabel: 'restore' });
      sendJson(res, 200, {
        ok: true,
        snapshotId: id,
        items: imported.items,
        collections: imported.collections,
        images: imported.images,
        files: imported.files || 0,
        musicPlaylists: imported.musicPlaylists || 0,
        launcherEntries: imported.launcherEntries || 0,
        reminders: imported.reminders || 0,
        projects: imported.projects || 0,
        workflows: imported.workflows || 0,
        deviceProfiles: imported.deviceProfiles || 0,
        localMusicTracks: imported.localMusicTracks || 0,
        localMusicFolders: imported.localMusicFolders || 0,
        safetyBackup: `backups/${imported.safetyName}`,
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/import/inspect') {
      const staged = await saveRequestToStagedArchive(req);
      try {
        const manifest = await readArchiveManifest(staged.path);
        const validated = validateArchiveManifest(manifest);
        let name = 'hera-backup.herabackup';
        const rawHeader = req.headers['x-file-name'];
        if (typeof rawHeader === 'string' && rawHeader) {
          try {
            name = cleanDisplayFilename(decodeURIComponent(rawHeader));
          } catch {
            name = cleanDisplayFilename(rawHeader);
          }
        }
        sendJson(res, 200, {
          ok: true,
          token: staged.token,
          name,
          size: staged.size,
          summary: validated.summary,
        });
      } catch (error) {
        await unlink(staged.path).catch(() => {});
        if (error instanceof ArchiveFormatError) throw new HttpError(400, error.message);
        throw error;
      }
      return;
    }

    if (method === 'POST' && pathname === '/api/import/cancel') {
      const body = await readJson(req, 4 * 1024);
      const staged = stagedArchivePath(body.token);
      await unlink(staged).catch(() => {});
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === 'POST' && pathname === '/api/import/commit') {
      const body = await readJson(req, 4 * 1024);
      const token = typeof body.token === 'string' ? body.token : '';
      const archivePath = stagedArchivePath(token);
      const info = await stat(archivePath).catch(() => null);
      if (!info?.isFile()) {
        throw new HttpError(404, 'That backup upload expired. Choose the backup file again.');
      }
      const extracted = await extractArchiveMedia(archivePath);
      try {
        const imported = await importBackupPayload(extracted.manifest, {
          safetyLabel: 'import',
          mediaFiles: extracted.mediaFiles,
        });
        await unlink(archivePath).catch(() => {});
        sendJson(res, 200, {
          ok: true,
          items: imported.items,
          collections: imported.collections,
          images: imported.images,
          files: imported.files || 0,
          musicPlaylists: imported.musicPlaylists || 0,
          launcherEntries: imported.launcherEntries || 0,
          reminders: imported.reminders || 0,
          projects: imported.projects || 0,
          workflows: imported.workflows || 0,
          deviceProfiles: imported.deviceProfiles || 0,
          localMusicTracks: imported.localMusicTracks || 0,
          localMusicFolders: imported.localMusicFolders || 0,
          safetyBackup: `backups/${imported.safetyName}`,
        });
      } finally {
        await rm(extracted.extractDir, { recursive: true, force: true }).catch(() => {});
      }
      return;
    }

    if (method === 'POST' && pathname === '/api/import') {
      const backup = await readJson(req, LIMITS.import);
      if (!isValidBackupObject(backup)) {
        sendError(res, 400, 'This file is not a hera backup.');
        return;
      }

      const imported = await importBackupPayload(backup, { safetyLabel: 'import' });

      sendJson(res, 200, {
        ok: true,
        items: imported.items,
        collections: imported.collections,
        images: imported.images,
        files: imported.files || 0,
        musicPlaylists: imported.musicPlaylists || 0,
        launcherEntries: imported.launcherEntries || 0,
        reminders: imported.reminders || 0,
        projects: imported.projects || 0,
        workflows: imported.workflows || 0,
        deviceProfiles: imported.deviceProfiles || 0,
        localMusicTracks: imported.localMusicTracks || 0,
        localMusicFolders: imported.localMusicFolders || 0,
        safetyBackup: `backups/${imported.safetyName}`,
      });
      return;
    }

    sendError(res, 404, 'Unknown API route.');
  } catch (error) {
    if (error instanceof HttpError) {
      sendError(res, error.status, error.message);
      return;
    }
    if (error instanceof ArchiveFormatError) {
      sendError(res, 400, error.message);
      return;
    }
    console.error(`[api] ${method} ${pathname}:`, error);
    sendError(res, 500, 'The local server could not finish that request.');
  }
}
