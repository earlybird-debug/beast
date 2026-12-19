/* Hera server module: backup. Split from server.js; behavior preserved. */
import path from 'node:path';

import { createWriteStream, existsSync } from 'node:fs';
import { once } from 'node:events';
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';

import {
  BACKUP_ARCHIVE_FORMAT,
  BACKUP_ARCHIVE_VERSION,
  BACKUP_ARCHIVE_EXTENSION,
  LEGACY_BACKUP_ARCHIVE_FORMAT,
  LEGACY_BACKUP_ARCHIVE_EXTENSION,
  ARCHIVE_MANIFEST_NAME,
  ArchiveFormatError,
  ArchiveReader,
  isValidArchiveMediaName,
  writeBackupArchive,
  readArchiveManifest,
} from '../backup-archive.js';

import { mutateHub, normalizeDeviceProfile, normalizeProject, normalizeWorkflow, readHubStore } from './hub.js';
import { cleanupLauncherMedia, launcherMediaName, normalizeLauncherEntry, readLauncherStore, writeLauncherStore } from './launcher.js';
import { MUSIC_PLAYLISTS_MAX, MUSIC_PLAYLIST_ID_PATTERN, musicPlaylistCoverPath, mutateMusicPlaylists, normalizeMusicPlaylist, readMusicPlaylists, writePlaylistCover } from './playlists.js';
import { mutateReminders, normalizeReminder, parseReminderLink, readRemindersStore, reminderLinkExists } from './reminders.js';
import { localCoverPath, mutateLocalMusic, normalizeLocalMusic, readLocalMusic, writeLocalCover } from './local-music.js';
import { BACKUP_APPS, BACKUP_DIR, COLLECTION_COLORS, DEFAULT_SETTINGS, EXT_MIME, FILES_DIR, HUB_FILE, HttpError, IMPORT_STAGE_TTL_MS, IMPORT_STAGING_DIR, LAUNCHER_FILE, LAUNCHER_MEDIA_DIR, LIBRARY_FILE, LIMITS, LOCAL_MUSIC_COVER_DIR, LOCAL_MUSIC_FILE, MUSIC_PLAYLISTS_FILE, MUSIC_PLAYLIST_COVER_DIR, REMINDERS_FILE, SHELF_SLOTS, SNAPSHOT_AUTO_KEEP, SNAPSHOT_DIR, SNAPSHOT_ID_PATTERN, SNAPSHOT_MANUAL_KEEP, UPLOAD_DIR, cleanDisplayFilename, cleanMediaPath, cleanStoredFileRef, enqueueStoreTask, isValidId, makeId, mediaExists, mediaName, normalizeCollection, normalizeItem, normalizeItemOrder, normalizeSettings, normalizeShelfSlot, publicSettings, publicShelf, readStore, sanitizeFileMime, storedFileMetaPath, storedFilePath, writeStore } from './core.js';

const COVER_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/* ------------------------------------------------------------------ */
/* Backup, restore, and rolling snapshots                             */
/* ------------------------------------------------------------------ */

export function isValidBackupObject(backup) {
  return Boolean(
    backup &&
      typeof backup === 'object' &&
      !Array.isArray(backup) &&
      BACKUP_APPS.has(backup.app) &&
      backup.version === 1 &&
      backup.library &&
      Array.isArray(backup.library.items) &&
      Array.isArray(backup.library.collections)
  );
}

export async function collectBackupData({ includeMedia = true } = {}) {
  const store = await readStore();
  const shelf = publicShelf(store);
  const settings = publicSettings(store);
  const hubStore = await readHubStore();
  const imageRefs = new Set([
    ...store.items.map((item) => item.image).filter(Boolean),
    ...shelf.map((entry) => entry.image).filter(Boolean),
    ...store.collections.map((collection) => collection.cover).filter(Boolean),
    ...hubStore.projects.map((project) => project.cover).filter(Boolean),
  ]);
  const images = {};
  if (includeMedia) {
    for (const ref of imageRefs) {
      const name = mediaName(ref);
      if (!name) continue;
      try {
        const buffer = await readFile(path.join(UPLOAD_DIR, name));
        const ext = path.extname(name).toLowerCase();
        images[ref] = {
          mime: EXT_MIME[ext] || 'application/octet-stream',
          data: buffer.toString('base64'),
        };
      } catch {
        // A missing image does not stop the rest of the backup.
      }
    }
  }
  const launcherStore = await readLauncherStore();
  const launcherMediaRefs = new Set();
  const launcherMedia = {};
  for (const entry of launcherStore.entries) {
    for (const ref of [entry.cover, entry.icon]) {
      if (!ref) continue;
      launcherMediaRefs.add(ref);
      if (!includeMedia) continue;
      const name = launcherMediaName(ref);
      if (!name || launcherMedia[ref]) continue;
      try {
        const buffer = await readFile(path.join(LAUNCHER_MEDIA_DIR, name));
        const ext = path.extname(name).toLowerCase();
        launcherMedia[ref] = {
          mime: EXT_MIME[ext] || 'application/octet-stream',
          data: buffer.toString('base64'),
        };
      } catch {
        // A missing cover or icon does not stop the rest of the backup.
      }
    }
  }
  const musicPlaylistsStore = await readMusicPlaylists();
  const fileRefs = new Set();
  const files = {};
  for (const item of store.items) {
    if (item.type !== 'file') continue;
    const stored = cleanStoredFileRef(item.file?.stored);
    if (!stored) continue;
    fileRefs.add(stored);
    if (!includeMedia || files[stored]) continue;
    try {
      const buffer = await readFile(path.join(FILES_DIR, stored));
      files[stored] = {
        name: item.file?.name || stored,
        mime: item.file?.mimeType || 'application/octet-stream',
        data: buffer.toString('base64'),
      };
    } catch {
      // A missing stored file does not stop the rest of the backup.
    }
  }
  const playlistCoverRefs = musicPlaylistsStore.playlists.filter((playlist) => playlist.coverType).map((playlist) => playlist.id);
  const playlistCovers = {};
  if (includeMedia) {
    for (const playlist of musicPlaylistsStore.playlists) {
      if (!playlist.coverType) continue;
      try {
        const buffer = await readFile(musicPlaylistCoverPath(playlist));
        playlistCovers[playlist.id] = { mime: playlist.coverType, data: buffer.toString('base64') };
      } catch {
        // A missing cover does not stop the rest of the backup.
      }
    }
  }
  const remindersStore = await readRemindersStore();
  const backup = {
    app: 'hera',
    version: 1,
    exportedAt: new Date().toISOString(),
    library: {
      ...store,
      shelf,
      settings,
      itemOrder: normalizeItemOrder(store.itemOrder, store),
    },
    images,
    files,
    musicPlaylists: {
      playlists: musicPlaylistsStore.playlists.map((playlist) => ({
        id: playlist.id,
        name: playlist.name,
        description: playlist.description,
        trackIds: [...playlist.trackIds],
        coverType: playlist.coverType,
        coverUpdatedAt: playlist.coverUpdatedAt,
        createdAt: playlist.createdAt,
        updatedAt: playlist.updatedAt,
      })),
      covers: playlistCovers,
    },
    launcher: { entries: launcherStore.entries, media: launcherMedia },
    reminders: remindersStore.reminders,
    hub: {
      projects: hubStore.projects,
      workflows: hubStore.workflows,
      deviceProfiles: hubStore.deviceProfiles,
    },
  };
  return {
    backup,
    imageRefs: [...imageRefs],
    launcherMediaRefs: [...launcherMediaRefs],
    fileRefs: [...fileRefs],
    playlistCoverRefs,
  };
}

export async function buildBackupPayload() {
  const { backup } = await collectBackupData({ includeMedia: true });
  return backup;
}

/* ------------------------------------------------------------------ */
/* Streaming backup archives                                          */
/* ------------------------------------------------------------------ */

export function isPlainBackupObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export async function collectArchiveSource({ snapshot = null } = {}) {
  const skeleton = await collectBackupData({ includeMedia: false });
  const manifest = skeleton.backup;
  const localMusicStore = await readLocalMusic();
  manifest.localMusic = {
    roots: localMusicStore.roots,
    tracks: localMusicStore.tracks.map((track) => ({ ...track, hasCover: false })),
    covers: {},
  };
  manifest.archiveFormat = BACKUP_ARCHIVE_FORMAT;
  manifest.archiveVersion = BACKUP_ARCHIVE_VERSION;
  if (snapshot) manifest.snapshot = snapshot;
  manifest.images = {};
  manifest.files = {};
  manifest.musicPlaylists.covers = {};
  manifest.launcher.media = {};
  const entries = [];
  let counter = 0;
  const addMedia = async (kind, filePath) => {
    const info = await stat(filePath).catch(() => null);
    if (!info?.isFile() || !info.size) return null;
    const name = `media/${kind}/${String((counter += 1)).padStart(6, '0')}.bin`;
    entries.push({ name, path: filePath });
    return { archivePath: name, size: info.size };
  };
  const store = await readStore();
  const fileMeta = new Map();
  for (const item of store.items) {
    if (item.type === 'file' && item.file?.stored && !fileMeta.has(item.file.stored)) {
      fileMeta.set(item.file.stored, {
        name: cleanDisplayFilename(item.file.name || item.file.stored),
        mime: sanitizeFileMime(item.file.mimeType),
      });
    }
  }
  for (const ref of skeleton.imageRefs) {
    const name = mediaName(ref);
    if (!name) continue;
    const added = await addMedia('images', path.join(UPLOAD_DIR, name));
    if (!added) continue;
    const ext = path.extname(name).toLowerCase();
    manifest.images[ref] = { mime: EXT_MIME[ext] || 'application/octet-stream', ...added };
  }
  for (const stored of skeleton.fileRefs) {
    const clean = cleanStoredFileRef(stored);
    if (!clean) continue;
    const added = await addMedia('files', storedFilePath(clean));
    if (!added) continue;
    const meta = fileMeta.get(clean) || { name: clean, mime: 'application/octet-stream' };
    manifest.files[clean] = { name: meta.name, mime: meta.mime, ...added };
  }
  for (const playlist of manifest.musicPlaylists.playlists) {
    if (!playlist.coverType) continue;
    const added = await addMedia('playlistCovers', musicPlaylistCoverPath(playlist));
    if (!added) continue;
    manifest.musicPlaylists.covers[playlist.id] = { mime: playlist.coverType, ...added };
  }
  for (const track of localMusicStore.tracks) {
    if (!track.hasCover || !COVER_MIME_TYPES.includes(track.coverType)) continue;
    const added = await addMedia('localCovers', localCoverPath(track));
    if (!added) continue;
    manifest.localMusic.covers[track.id] = { mime: track.coverType, ...added };
  }
  for (const ref of skeleton.launcherMediaRefs) {
    const name = launcherMediaName(ref);
    if (!name) continue;
    const added = await addMedia('launcherMedia', path.join(LAUNCHER_MEDIA_DIR, name));
    if (!added) continue;
    const ext = path.extname(name).toLowerCase();
    manifest.launcher.media[ref] = { mime: EXT_MIME[ext] || 'application/octet-stream', ...added };
  }
  return { manifest, entries };
}

export function validateArchiveManifest(manifest) {
  if (!isValidBackupObject(manifest)) {
    throw new ArchiveFormatError('That file is not a valid Hera backup archive.');
  }
  const supportedFormat =
    manifest.archiveFormat === BACKUP_ARCHIVE_FORMAT || manifest.archiveFormat === LEGACY_BACKUP_ARCHIVE_FORMAT;
  if (!supportedFormat || manifest.archiveVersion !== BACKUP_ARCHIVE_VERSION) {
    throw new ArchiveFormatError('That file is not a supported Hera backup archive.');
  }
  const specs = [];
  const seenPaths = new Set();
  let totalBytes = 0;
  const addKind = (kind, media, { maxBytes, maxCount, validateKey, prefix }) => {
    if (!isPlainBackupObject(media)) {
      throw new ArchiveFormatError('That backup archive has invalid media details.');
    }
    const keys = Object.keys(media);
    if (keys.length > maxCount) throw new ArchiveFormatError('That backup archive has too many media files.');
    for (const key of keys) {
      const entry = media[key];
      if (!isPlainBackupObject(entry)) throw new ArchiveFormatError('That backup archive has invalid media details.');
      if (validateKey && !validateKey(key)) throw new ArchiveFormatError('That backup archive has invalid media details.');
      if (!isValidArchiveMediaName(entry.archivePath) || !entry.archivePath.startsWith(`media/${prefix}/`)) {
        throw new ArchiveFormatError('That backup archive has an unsafe media path.');
      }
      if (seenPaths.has(entry.archivePath)) throw new ArchiveFormatError('That backup archive has duplicate media entries.');
      seenPaths.add(entry.archivePath);
      if (!Number.isSafeInteger(entry.size) || entry.size <= 0 || entry.size > maxBytes) {
        throw new ArchiveFormatError('A file in that backup archive has an invalid size.');
      }
      totalBytes += entry.size;
      if (totalBytes > LIMITS.importUncompressed) {
        throw new ArchiveFormatError('That backup archive is too large when unpacked.');
      }
      specs.push({ name: entry.archivePath, kind, key, size: entry.size, maxBytes });
    }
  };
  addKind('images', manifest.images, {
    maxBytes: LIMITS.upload,
    maxCount: 50000,
    prefix: 'images',
    validateKey: (key) => Boolean(mediaName(key)),
  });
  addKind('files', manifest.files, {
    maxBytes: LIMITS.fileUpload,
    maxCount: 5000,
    prefix: 'files',
    validateKey: (key) => Boolean(cleanStoredFileRef(key)),
  });
  const covers = isPlainBackupObject(manifest.musicPlaylists) ? manifest.musicPlaylists.covers : null;
  addKind('playlistCovers', covers, {
    maxBytes: 2 * 1024 * 1024,
    maxCount: MUSIC_PLAYLISTS_MAX,
    prefix: 'playlistCovers',
    validateKey: (key) => typeof key === 'string' && /^pl_[a-f0-9]{16}$/.test(key),
  });
  if (isPlainBackupObject(manifest.localMusic)) {
    addKind('localCovers', isPlainBackupObject(manifest.localMusic.covers) ? manifest.localMusic.covers : {}, {
      maxBytes: 2 * 1024 * 1024,
      maxCount: 20000,
      prefix: 'localCovers',
      validateKey: (key) => typeof key === 'string' && /^[a-f0-9]{24}$/.test(key),
    });
  }
  const launcherMedia = isPlainBackupObject(manifest.launcher) ? manifest.launcher.media : null;
  addKind('launcherMedia', launcherMedia, {
    maxBytes: LIMITS.launcherMedia,
    maxCount: 5000,
    prefix: 'launcherMedia',
    validateKey: (key) => Boolean(launcherMediaName(key)),
  });
  const counts = countBackupContents(manifest);
  return {
    entries: specs,
    summary: {
      items: counts.items,
      collections: counts.collections,
      images: counts.images,
      files: counts.files,
      playlists: counts.playlists,
      playlistCovers: counts.playlistCovers,
      launcherEntries: counts.launcherEntries,
      launcherMedia: counts.launcherMedia,
      reminders: counts.reminders,
      projects: counts.projects,
      workflows: counts.workflows,
      deviceProfiles: counts.deviceProfiles,
      localMusicFolders: counts.localMusicFolders,
      localMusicTracks: counts.localMusicTracks,
      exportedAt: typeof manifest.exportedAt === 'string' ? manifest.exportedAt : '',
    },
  };
}

export async function cleanupImportStaging() {
  let names = [];
  try {
    names = await readdir(IMPORT_STAGING_DIR);
  } catch {
    return;
  }
  const cutoff = Date.now() - IMPORT_STAGE_TTL_MS;
  for (const name of names) {
    const full = path.join(IMPORT_STAGING_DIR, name);
    try {
      const info = await stat(full);
      if (info.mtimeMs < cutoff) await rm(full, { recursive: true, force: true });
    } catch {
      /* Ignore a staging file that vanished. */
    }
  }
}

export async function saveRequestToStagedArchive(req) {
  await mkdir(IMPORT_STAGING_DIR, { recursive: true });
  await cleanupImportStaging();
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > LIMITS.importArchive) {
    throw new HttpError(413, 'That backup archive is larger than 4 GB.');
  }
  const token = randomBytes(16).toString('hex');
  const finalPath = path.join(IMPORT_STAGING_DIR, `${token}${BACKUP_ARCHIVE_EXTENSION}`);
  const tempPath = `${finalPath}.part`;
  const output = createWriteStream(tempPath, { flags: 'wx' });
  let size = 0;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > LIMITS.importArchive) throw new HttpError(413, 'That backup archive is larger than 4 GB.');
      if (!output.write(chunk)) await once(output, 'drain');
    }
    output.end();
    await once(output, 'finish');
    if (!size) throw new HttpError(400, 'That backup archive is empty.');
    await rename(tempPath, finalPath);
  } catch (error) {
    output.destroy();
    await unlink(tempPath).catch(() => {});
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, 'That backup archive could not be uploaded.');
  }
  return { token, path: finalPath, size };
}

export function stagedArchivePath(token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token)) {
    throw new HttpError(400, 'That backup upload reference is not valid.');
  }
  return path.join(IMPORT_STAGING_DIR, `${token}${BACKUP_ARCHIVE_EXTENSION}`);
}

export async function extractArchiveMedia(archivePath) {
  const manifest = await readArchiveManifest(archivePath);
  const validated = validateArchiveManifest(manifest);
  const expected = new Map(validated.entries.map((entry) => [entry.name, entry]));
  const extractDir = path.join(IMPORT_STAGING_DIR, `extract-${randomBytes(8).toString('hex')}`);
  await mkdir(extractDir, { recursive: true });
  const mediaFiles = { images: {}, files: {}, playlistCovers: {}, launcherMedia: {}, localCovers: {} };
  const reader = new ArchiveReader(archivePath);
  const seen = new Set();
  let seenManifest = false;
  let fileIndex = 0;
  try {
    let entry;
    while ((entry = await reader.nextEntry())) {
      if (!seenManifest) {
        if (entry.name !== ARCHIVE_MANIFEST_NAME) {
          throw new ArchiveFormatError('That file is not a Hera backup archive.');
        }
        if (entry.size > LIMITS.manifest) throw new ArchiveFormatError('That backup manifest is too large.');
        await reader.readEntryBuffer(LIMITS.manifest);
        seenManifest = true;
        continue;
      }
      if (entry.name === ARCHIVE_MANIFEST_NAME) {
        throw new ArchiveFormatError('That backup archive has duplicate manifest entries.');
      }
      const spec = expected.get(entry.name);
      if (!spec) throw new ArchiveFormatError('That backup archive contains an unexpected file.');
      if (seen.has(entry.name)) throw new ArchiveFormatError('That backup archive has duplicate files.');
      if (entry.size !== spec.size) throw new ArchiveFormatError('That backup archive does not match its manifest.');
      fileIndex += 1;
      const destination = path.join(extractDir, `part-${String(fileIndex).padStart(6, '0')}.bin`);
      await reader.writeEntryToFile(destination, spec.maxBytes);
      mediaFiles[spec.kind][spec.key] = destination;
      seen.add(entry.name);
    }
    if (!seenManifest) throw new ArchiveFormatError('That file is not a Hera backup archive.');
    if (seen.size !== expected.size) throw new ArchiveFormatError('That backup archive is incomplete.');
    return { manifest, mediaFiles, extractDir };
  } catch (error) {
    await rm(extractDir, { recursive: true, force: true }).catch(() => {});
    if (error instanceof ArchiveFormatError) throw new HttpError(400, error.message);
    throw error;
  } finally {
    await reader.close();
  }
}

export async function importArchiveFile(archivePath, { safetyLabel = 'import', mediaFiles = null, manifest = null, extractDir = null } = {}) {
  let cleanupDir = extractDir;
  try {
    if (!manifest || !mediaFiles) {
      const extracted = await extractArchiveMedia(archivePath);
      manifest = extracted.manifest;
      mediaFiles = extracted.mediaFiles;
      cleanupDir = extracted.extractDir;
    }
    return await importBackupPayload(manifest, { safetyLabel, mediaFiles });
  } finally {
    if (cleanupDir) await rm(cleanupDir, { recursive: true, force: true }).catch(() => {});
  }
}

export function countBackupContents(backup, overrides = {}) {
  const library = backup?.library && typeof backup.library === 'object' ? backup.library : {};
  const hub = backup?.hub && typeof backup.hub === 'object' ? backup.hub : {};
  const launcher = backup?.launcher && typeof backup.launcher === 'object' ? backup.launcher : {};
  const shelf = Array.isArray(library.shelf) ? library.shelf : [];
  return {
    items: Array.isArray(library.items) ? library.items.length : 0,
    collections: Array.isArray(library.collections) ? library.collections.length : 0,
    shelves: shelf.length,
    shelfImages: shelf.filter((entry) => entry && entry.image).length,
    launcherEntries: Array.isArray(launcher.entries) ? launcher.entries.length : 0,
    projects: Array.isArray(hub.projects) ? hub.projects.length : 0,
    workflows: Array.isArray(hub.workflows) ? hub.workflows.length : 0,
    deviceProfiles: Array.isArray(hub.deviceProfiles) ? hub.deviceProfiles.length : 0,
    reminders: Array.isArray(backup?.reminders) ? backup.reminders.length : 0,
    images:
      overrides.images ?? (backup?.images && typeof backup.images === 'object' ? Object.keys(backup.images).length : 0),
    files:
      overrides.files ?? (backup?.files && typeof backup.files === 'object' ? Object.keys(backup.files).length : 0),
    localMusicFolders: Array.isArray(backup?.localMusic?.roots) ? backup.localMusic.roots.length : 0,
    localMusicTracks: Array.isArray(backup?.localMusic?.tracks) ? backup.localMusic.tracks.length : 0,
    playlists: Array.isArray(backup?.musicPlaylists?.playlists) ? backup.musicPlaylists.playlists.length : 0,
    playlistCovers:
      overrides.playlistCovers ??
      (backup?.musicPlaylists?.covers && typeof backup.musicPlaylists.covers === 'object'
        ? Object.keys(backup.musicPlaylists.covers).length
        : 0),
    launcherMedia:
      overrides.launcherMedia ??
      (launcher.media && typeof launcher.media === 'object' ? Object.keys(launcher.media).length : 0),
  };
}

export function snapshotMeta(id, backup, sizeBytes, fallbackTime = Date.now()) {
  const kind = id.startsWith('auto-') ? 'auto' : 'manual';
  const createdAt =
    typeof backup?.snapshot?.createdAt === 'string' && !Number.isNaN(Date.parse(backup.snapshot.createdAt))
      ? backup.snapshot.createdAt
      : new Date(fallbackTime).toISOString();
  return { id, kind, createdAt, sizeBytes, counts: countBackupContents(backup) };
}

export function snapshotIdFromFileName(name) {
  if (name.endsWith(BACKUP_ARCHIVE_EXTENSION)) return name.slice(0, -BACKUP_ARCHIVE_EXTENSION.length);
  if (name.endsWith(LEGACY_BACKUP_ARCHIVE_EXTENSION)) return name.slice(0, -LEGACY_BACKUP_ARCHIVE_EXTENSION.length);
  if (name.endsWith('.json')) return name.slice(0, -5);
  return '';
}

function isSnapshotArchiveName(name) {
  return name.endsWith(BACKUP_ARCHIVE_EXTENSION) || name.endsWith(LEGACY_BACKUP_ARCHIVE_EXTENSION);
}

export function snapshotArchivePath(id) {
  if (typeof id !== 'string' || !SNAPSHOT_ID_PATTERN.test(id)) {
    throw new HttpError(404, 'That snapshot was not found.');
  }
  return path.join(SNAPSHOT_DIR, `${id}${BACKUP_ARCHIVE_EXTENSION}`);
}

export function legacySnapshotArchivePath(id) {
  if (typeof id !== 'string' || !SNAPSHOT_ID_PATTERN.test(id)) {
    throw new HttpError(404, 'That snapshot was not found.');
  }
  return path.join(SNAPSHOT_DIR, `${id}${LEGACY_BACKUP_ARCHIVE_EXTENSION}`);
}

export function legacySnapshotFilePath(id) {
  if (typeof id !== 'string' || !SNAPSHOT_ID_PATTERN.test(id)) {
    throw new HttpError(404, 'That snapshot was not found.');
  }
  return path.join(SNAPSHOT_DIR, `${id}.json`);
}

export async function findSnapshotFile(id) {
  if (typeof id !== 'string' || !SNAPSHOT_ID_PATTERN.test(id)) {
    throw new HttpError(404, 'That snapshot was not found.');
  }
  for (const [kind, filePath] of [
    ['archive', snapshotArchivePath(id)],
    ['archive', legacySnapshotArchivePath(id)],
    ['json', legacySnapshotFilePath(id)],
  ]) {
    try {
      const info = await stat(filePath);
      if (info.isFile()) return { path: filePath, kind, info };
    } catch {
      /* Try the next snapshot format. */
    }
  }
  return null;
}

export async function listSnapshots() {
  let names = [];
  try {
    names = await readdir(SNAPSHOT_DIR);
  } catch {
    return [];
  }
  const snapshots = new Map();
  for (const name of names) {
    const id = snapshotIdFromFileName(name);
    if (!SNAPSHOT_ID_PATTERN.test(id)) continue;
    try {
      const filePath = path.join(SNAPSHOT_DIR, name);
      const info = await stat(filePath);
      if (!info.isFile()) continue;
      let meta;
      if (isSnapshotArchiveName(name)) {
        const manifest = await readArchiveManifest(filePath);
        validateArchiveManifest(manifest);
        meta = snapshotMeta(id, manifest, info.size, info.mtimeMs);
      } else {
        const backup = JSON.parse(await readFile(filePath, 'utf8'));
        if (!isValidBackupObject(backup)) continue;
        meta = snapshotMeta(id, backup, info.size, info.mtimeMs);
      }
      if (!snapshots.has(id) || isSnapshotArchiveName(name)) snapshots.set(id, meta);
    } catch {
      /* Skip a damaged or partial snapshot instead of breaking the list. */
    }
  }
  const list = [...snapshots.values()];
  list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || b.id.localeCompare(a.id));
  return list;
}

export async function readSnapshot(id) {
  const found = await findSnapshotFile(id);
  if (!found) throw new HttpError(404, 'That snapshot was not found.');
  if (found.kind === 'archive') {
    let manifest;
    try {
      manifest = await readArchiveManifest(found.path);
      validateArchiveManifest(manifest);
    } catch (error) {
      if (error instanceof ArchiveFormatError) throw new HttpError(400, 'That snapshot archive could not be read.');
      throw error;
    }
    return {
      backup: manifest,
      meta: snapshotMeta(id, manifest, found.info.size, found.info.mtimeMs),
      archivePath: found.path,
    };
  }
  let raw;
  try {
    raw = await readFile(found.path, 'utf8');
  } catch {
    throw new HttpError(404, 'That snapshot was not found.');
  }
  let backup;
  try {
    backup = JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'That snapshot file could not be read.');
  }
  if (!isValidBackupObject(backup)) {
    throw new HttpError(400, 'That snapshot file is not a valid hera backup.');
  }
  return { backup, meta: snapshotMeta(id, backup, found.info.size, found.info.mtimeMs), archivePath: null };
}

export async function pruneSnapshots() {
  let names = [];
  try {
    names = await readdir(SNAPSHOT_DIR);
  } catch {
    return;
  }
  const byId = new Map();
  for (const name of names) {
    const id = snapshotIdFromFileName(name);
    if (!SNAPSHOT_ID_PATTERN.test(id)) continue;
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id).push(name);
  }
  const autoIds = [...byId.keys()].filter((id) => id.startsWith('auto-')).sort();
  const manualIds = [...byId.keys()].filter((id) => id.startsWith('manual-')).sort();
  const keep = new Set([
    ...autoIds.slice(Math.max(0, autoIds.length - SNAPSHOT_AUTO_KEEP)),
    ...manualIds.slice(Math.max(0, manualIds.length - SNAPSHOT_MANUAL_KEEP)),
  ]);
  for (const [id, files] of byId) {
    if (keep.has(id)) continue;
    for (const name of files) await unlink(path.join(SNAPSHOT_DIR, name)).catch(() => {});
  }
}

export let snapshotQueue = Promise.resolve();
export function runSnapshotTask(task) {
  const run = snapshotQueue.then(task);
  snapshotQueue = run.catch(() => {});
  return run;
}

export function createSnapshot(kind = 'manual') {
  return runSnapshotTask(async () => {
    if (kind !== 'auto' && kind !== 'manual') throw new HttpError(400, 'Unknown snapshot type.');
    await mkdir(SNAPSHOT_DIR, { recursive: true });
    const now = new Date();
    const iso = now.toISOString();
    const id = kind === 'auto' ? `auto-${iso.slice(0, 10)}` : `manual-${iso.replace(/[:.]/g, '-')}`;
    const archivePath = snapshotArchivePath(id);
    if (kind === 'auto') {
      const existing = await findSnapshotFile(id).catch(() => null);
      if (existing) {
        try {
          if (existing.kind === 'archive') {
            const manifest = await readArchiveManifest(existing.path);
            validateArchiveManifest(manifest);
            return snapshotMeta(id, manifest, existing.info.size, existing.info.mtimeMs);
          }
          const backup = JSON.parse(await readFile(existing.path, 'utf8'));
          if (isValidBackupObject(backup)) return snapshotMeta(id, backup, existing.info.size, existing.info.mtimeMs);
        } catch {
          /* Replace a damaged snapshot for today. */
        }
      }
    }
    const snapshot = { id, kind, createdAt: iso };
    const { manifest, entries } = await collectArchiveSource({ snapshot });
    const temp = `${archivePath}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      await writeBackupArchive(createWriteStream(temp, { flags: 'wx' }), manifest, entries);
      await rename(temp, archivePath);
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
    await pruneSnapshots();
    const info = await stat(archivePath);
    return snapshotMeta(id, manifest, info.size, info.mtimeMs ?? Date.now());
  });
}

export async function ensureDailySnapshot() {
  await mkdir(SNAPSHOT_DIR, { recursive: true });
  const id = `auto-${new Date().toISOString().slice(0, 10)}`;
  if (await findSnapshotFile(id).catch(() => null)) return null;
  return createSnapshot('auto');
}

export function startSnapshotScheduler() {
  const tick = () => {
    ensureDailySnapshot().catch((error) => console.error('[snapshots]', error?.message || error));
  };
  tick();
  const timer = setInterval(tick, 15 * 60 * 1000);
  timer.unref?.();
}

export function indexBackupEntries(list, labelFor) {
  const map = new Map();
  for (const entry of Array.isArray(list) ? list : []) {
    if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' || !entry.id) continue;
    let label = '';
    try {
      label = String(labelFor(entry) || entry.id).slice(0, 80);
    } catch {
      label = entry.id;
    }
    map.set(entry.id, { signature: JSON.stringify(entry), label });
  }
  return map;
}

export function diffBackupEntries(currentList, snapshotList, labelFor) {
  const current = indexBackupEntries(currentList, labelFor);
  const target = indexBackupEntries(snapshotList, labelFor);
  const added = [];
  const removed = [];
  const changed = [];
  for (const [id, entry] of target) {
    if (!current.has(id)) added.push(entry.label);
    else if (current.get(id).signature !== entry.signature) changed.push(entry.label);
  }
  for (const [id, entry] of current) {
    if (!target.has(id)) removed.push(entry.label);
  }
  return {
    added: added.length,
    removed: removed.length,
    changed: changed.length,
    examples: {
      added: added.slice(0, 3),
      removed: removed.slice(0, 3),
      changed: changed.slice(0, 3),
    },
  };
}

export function itemPreviewLabel(item) {
  return item.title || String(item.note || '').trim().slice(0, 48) || 'Untitled item';
}

export async function previewSnapshot(meta, backup) {
  const currentData = await collectBackupData({ includeMedia: false });
  const currentBackup = currentData.backup;
  const currentCounts = countBackupContents(currentBackup, {
    images: currentData.imageRefs.length,
    files: currentData.fileRefs.length,
    playlistCovers: currentData.playlistCoverRefs.length,
    launcherMedia: currentData.launcherMediaRefs.length,
  });
  const snapshotCounts = countBackupContents(backup);
  const currentShelf = Array.isArray(currentBackup.library.shelf) ? currentBackup.library.shelf : [];
  const snapshotShelf = Array.isArray(backup.library.shelf) ? backup.library.shelf : [];
  let shelfChanged = 0;
  for (let index = 0; index < SHELF_SLOTS; index += 1) {
    if (JSON.stringify(currentShelf[index] || null) !== JSON.stringify(snapshotShelf[index] || null)) shelfChanged += 1;
  }
  const currentImages = new Set(currentData.imageRefs);
  const snapshotImages = new Set(backup.images && typeof backup.images === 'object' ? Object.keys(backup.images) : []);
  const imageAdded = [...snapshotImages].filter((ref) => !currentImages.has(ref)).length;
  const imageRemoved = [...currentImages].filter((ref) => !snapshotImages.has(ref)).length;
  const currentLauncherMedia = new Set(currentData.launcherMediaRefs);
  const snapshotLauncherMedia = new Set(
    backup.launcher?.media && typeof backup.launcher.media === 'object' ? Object.keys(backup.launcher.media) : []
  );
  const launcherMediaAdded = [...snapshotLauncherMedia].filter((ref) => !currentLauncherMedia.has(ref)).length;
  const launcherMediaRemoved = [...currentLauncherMedia].filter((ref) => !snapshotLauncherMedia.has(ref)).length;
  const currentFiles = new Set(currentData.fileRefs);
  const snapshotFiles = new Set(backup.files && typeof backup.files === 'object' ? Object.keys(backup.files) : []);
  const fileAdded = [...snapshotFiles].filter((ref) => !currentFiles.has(ref)).length;
  const fileRemoved = [...currentFiles].filter((ref) => !snapshotFiles.has(ref)).length;
  const currentPlaylistCovers = new Set(currentData.playlistCoverRefs);
  const snapshotPlaylistCovers = new Set(
    backup.musicPlaylists?.covers && typeof backup.musicPlaylists.covers === 'object'
      ? Object.keys(backup.musicPlaylists.covers)
      : []
  );
  const playlistCoverAdded = [...snapshotPlaylistCovers].filter((id) => !currentPlaylistCovers.has(id)).length;
  const playlistCoverRemoved = [...currentPlaylistCovers].filter((id) => !snapshotPlaylistCovers.has(id)).length;
  const currentSettings = JSON.stringify(currentBackup.library.settings || null);
  const snapshotSettings = JSON.stringify(backup.library.settings || null);
  return {
    snapshot: meta,
    current: { counts: currentCounts },
    next: { counts: snapshotCounts },
    changes: {
      items: diffBackupEntries(currentBackup.library.items, backup.library.items, itemPreviewLabel),
      collections: diffBackupEntries(currentBackup.library.collections, backup.library.collections, (entry) => entry.name || 'Untitled collection'),
      shelves: { changed: shelfChanged },
      projects: diffBackupEntries(currentBackup.hub.projects, backup.hub?.projects, (entry) => entry.name || 'Untitled project'),
      workflows: diffBackupEntries(currentBackup.hub.workflows, backup.hub?.workflows, (entry) => entry.name || 'Untitled workflow'),
      deviceProfiles: diffBackupEntries(
        currentBackup.hub.deviceProfiles,
        backup.hub?.deviceProfiles,
        (entry) => entry.name || 'Untitled audio profile'
      ),
      launcherEntries: diffBackupEntries(
        currentBackup.launcher.entries,
        backup.launcher?.entries,
        (entry) => entry.name || 'Untitled game or app'
      ),
      reminders: diffBackupEntries(currentBackup.reminders, backup.reminders, (entry) => entry.title || 'Untitled reminder'),
      musicPlaylists: diffBackupEntries(
        currentBackup.musicPlaylists?.playlists,
        backup.musicPlaylists?.playlists,
        (entry) => entry.name || 'Untitled playlist'
      ),
      images: { added: imageAdded, removed: imageRemoved, current: currentImages.size, snapshot: snapshotImages.size },
      files: { added: fileAdded, removed: fileRemoved, current: currentFiles.size, snapshot: snapshotFiles.size },
      playlistCovers: {
        added: playlistCoverAdded,
        removed: playlistCoverRemoved,
        current: currentPlaylistCovers.size,
        snapshot: snapshotPlaylistCovers.size,
      },
      launcherMedia: {
        added: launcherMediaAdded,
        removed: launcherMediaRemoved,
        current: currentLauncherMedia.size,
        snapshot: snapshotLauncherMedia.size,
      },
      settings: { changed: currentSettings !== snapshotSettings },
    },
  };
}

export async function importBackupPayload(backup, { safetyLabel = 'import', mediaFiles = null } = {}) {
  const label = /^[a-z0-9-]{1,24}$/.test(safetyLabel) ? safetyLabel : 'import';
  const streamedFiles = mediaFiles && typeof mediaFiles === 'object' ? mediaFiles : {};
  const runImport = enqueueStoreTask(async () => {
    await mkdir(BACKUP_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safetyName = `library-before-${label}-${stamp}.json`;
    await copyFile(LIBRARY_FILE, path.join(BACKUP_DIR, safetyName));
    for (const [sourcePath, prefix] of [
      [LAUNCHER_FILE, 'launcher'],
      [REMINDERS_FILE, 'reminders'],
      [HUB_FILE, 'hub'],
      [MUSIC_PLAYLISTS_FILE, 'music-playlists'],
      [LOCAL_MUSIC_FILE, 'local-music'],
    ]) {
      if (existsSync(sourcePath)) {
        await copyFile(sourcePath, path.join(BACKUP_DIR, `${prefix}-before-${label}-${stamp}.json`));
      }
    }

    let importedImages = 0;
    const images = backup.images && typeof backup.images === 'object' ? backup.images : {};
    for (const [rawRef, entry] of Object.entries(images)) {
      const name = mediaName(rawRef);
      if (!name || !entry) continue;
      const destination = path.join(UPLOAD_DIR, name);
      if (typeof entry.data === 'string') {
        let buffer;
        try {
          buffer = Buffer.from(entry.data, 'base64');
        } catch {
          continue;
        }
        if (!buffer.length || buffer.length > LIMITS.upload) continue;
        await writeFile(destination, buffer);
        importedImages += 1;
      } else if (streamedFiles.images?.[rawRef]) {
        const source = streamedFiles.images[rawRef];
        const info = await stat(source).catch(() => null);
        if (!info?.isFile() || !info.size || info.size > LIMITS.upload) continue;
        await mkdir(UPLOAD_DIR, { recursive: true });
        await copyFile(source, destination);
        importedImages += 1;
      }
    }

    let importedFiles = 0;
    const backupFiles =
      backup.files && typeof backup.files === 'object' && !Array.isArray(backup.files) ? backup.files : {};
    if (Object.keys(backupFiles).length) {
      await mkdir(FILES_DIR, { recursive: true });
      for (const [rawStored, entry] of Object.entries(backupFiles)) {
        const stored = cleanStoredFileRef(rawStored);
        if (!stored || !entry) continue;
        let size = 0;
        if (typeof entry.data === 'string') {
          let buffer;
          try {
            buffer = Buffer.from(entry.data, 'base64');
          } catch {
            continue;
          }
          if (!buffer.length || buffer.length > LIMITS.fileUpload) continue;
          await writeFile(storedFilePath(stored), buffer);
          size = buffer.length;
        } else if (streamedFiles.files?.[stored]) {
          const source = streamedFiles.files[stored];
          const info = await stat(source).catch(() => null);
          if (!info?.isFile() || !info.size || info.size > LIMITS.fileUpload) continue;
          await copyFile(source, storedFilePath(stored));
          size = info.size;
        } else {
          continue;
        }
        const mimeType = sanitizeFileMime(entry.mime);
        const name = cleanDisplayFilename(typeof entry.name === 'string' ? entry.name : stored);
        await writeFile(
          storedFileMetaPath(stored),
          `${JSON.stringify({ name, mimeType, size, uploadedAt: new Date().toISOString() })}\n`,
          'utf8'
        ).catch(() => {});
        importedFiles += 1;
      }
    }

    const idMap = new Map();
    const usedCollectionIds = new Set();
    const importedCollections = [];
    backup.library.collections.forEach((raw, index) => {
      let candidateId = isValidId(raw?.id) && !usedCollectionIds.has(raw.id) ? raw.id : null;
      if (!candidateId) candidateId = makeId('col');
      usedCollectionIds.add(candidateId);
      if (raw?.id && raw.id !== candidateId) idMap.set(raw.id, candidateId);
      const fallbackColor = COLLECTION_COLORS[index % COLLECTION_COLORS.length];
      const collection = normalizeCollection({ ...raw, id: candidateId }, null, fallbackColor);
      collection.id = candidateId;
      importedCollections.push(collection);
    });

    const importedShelf = Array.from({ length: SHELF_SLOTS }, (_, index) => {
      const rawEntry = Array.isArray(backup.library.shelf) ? backup.library.shelf[index] : null;
      const entry = rawEntry && typeof rawEntry === 'object' ? rawEntry : { image: rawEntry };
      const mappedCollectionId =
        typeof entry.collectionId === 'string' ? idMap.get(entry.collectionId) || entry.collectionId : null;
      return normalizeShelfSlot({ ...entry, collectionId: mappedCollectionId }, importedCollections);
    });
    const importedSettings = normalizeSettings(
      backup.library.settings || backup.settings || null,
      DEFAULT_SETTINGS
    );

    const usedItemIds = new Set();
    const importedItems = [];
    backup.library.items.forEach((raw) => {
      let candidateId = isValidId(raw?.id) && !usedItemIds.has(raw.id) ? raw.id : makeId('itm');
      usedItemIds.add(candidateId);
      const rawCollectionId = raw?.collectionId;
      const mappedCollectionId = idMap.get(rawCollectionId) || rawCollectionId;
      const input = { ...raw, id: candidateId, collectionId: mappedCollectionId };
      let image = cleanMediaPath(raw?.image);
      if (image && !mediaExists(image)) image = null;
      const item = normalizeItem({ ...input, image }, importedCollections, null, {
        preserveStarter: true,
      });
      item.id = candidateId;
      importedItems.push(item);
    });

    const rawOrder =
      backup.library.itemOrder && typeof backup.library.itemOrder === 'object'
        ? backup.library.itemOrder
        : {};
    const mappedOrder = {
      library: Array.isArray(rawOrder.library) ? rawOrder.library : [],
      collections: {},
    };
    if (rawOrder.collections && typeof rawOrder.collections === 'object') {
      for (const [rawCollectionId, list] of Object.entries(rawOrder.collections)) {
        mappedOrder.collections[idMap.get(rawCollectionId) || rawCollectionId] = Array.isArray(list) ? list : [];
      }
    }
    const nextStore = {
      version: 1,
      updatedAt: new Date().toISOString(),
      collections: importedCollections,
      items: importedItems,
      shelf: importedShelf,
      settings: importedSettings,
      itemOrder: normalizeItemOrder(mappedOrder, {
        items: importedItems,
        collections: importedCollections,
      }),
    };
    await writeStore(nextStore);
    let importedLauncher = 0;
    if (backup.launcher && Array.isArray(backup.launcher.entries)) {
      await mkdir(LAUNCHER_MEDIA_DIR, { recursive: true });
      const media = backup.launcher.media && typeof backup.launcher.media === 'object' ? backup.launcher.media : {};
      for (const [rawRef, item] of Object.entries(media)) {
        const name = launcherMediaName(rawRef);
        if (!name || !item) continue;
        const destination = path.join(LAUNCHER_MEDIA_DIR, name);
        if (typeof item.data === 'string') {
          let buffer;
          try {
            buffer = Buffer.from(item.data, 'base64');
          } catch {
            continue;
          }
          if (!buffer.length || buffer.length > LIMITS.launcherMedia) continue;
          await writeFile(destination, buffer);
        } else if (streamedFiles.launcherMedia?.[rawRef]) {
          const source = streamedFiles.launcherMedia[rawRef];
          const info = await stat(source).catch(() => null);
          if (!info?.isFile() || !info.size || info.size > LIMITS.launcherMedia) continue;
          await copyFile(source, destination);
        }
      }
      const entries = [];
      for (const raw of backup.launcher.entries) {
        try {
          entries.push(normalizeLauncherEntry(raw, raw));
        } catch {
          /* Skip an invalid launcher entry in an older or damaged backup. */
        }
      }
      await writeLauncherStore({ entries });
      await cleanupLauncherMedia();
      importedLauncher = entries.length;
    }
    let importedProjects = 0;
    let importedWorkflows = 0;
    let importedDeviceProfiles = 0;
    if (backup.hub && typeof backup.hub === 'object') {
      const launcherStore = await readLauncherStore();
      const launcherIds = new Set(launcherStore.entries.map((entry) => entry.id));
      const workflows = [];
      for (const raw of Array.isArray(backup.hub.workflows) ? backup.hub.workflows : []) {
        try {
          const workflow = normalizeWorkflow(raw, raw);
          workflow.actions = workflow.actions.filter((action) => {
            if (action.launcherId && !launcherIds.has(action.launcherId)) {
              if (!action.target) return false;
              action.launcherId = '';
            }
            return true;
          });
          workflows.push(workflow);
        } catch {
          /* Skip a damaged workflow in an older or damaged backup. */
        }
      }
      const workflowIds = new Set(workflows.map((workflow) => workflow.id));
      const projects = [];
      for (const raw of Array.isArray(backup.hub.projects) ? backup.hub.projects : []) {
        try {
          const project = normalizeProject(raw, raw);
          project.itemIds = project.itemIds
            .map((itemId) => idMap.get(itemId) || itemId)
            .filter((itemId) => importedItems.some((item) => item.id === itemId));
          project.collectionIds = project.collectionIds
            .map((collectionId) => idMap.get(collectionId) || collectionId)
            .filter((collectionId) => importedCollections.some((collection) => collection.id === collectionId));
          project.launcherIds = project.launcherIds.filter((launcherId) => launcherIds.has(launcherId));
          if (project.gameId && !launcherIds.has(project.gameId)) project.gameId = '';
          if (project.workflowId && !workflowIds.has(project.workflowId)) project.workflowId = '';
          projects.push(project);
        } catch {
          /* Skip a damaged project in an older or damaged backup. */
        }
      }
      const deviceProfiles = [];
      for (const raw of Array.isArray(backup.hub.deviceProfiles) ? backup.hub.deviceProfiles : []) {
        try {
          deviceProfiles.push(normalizeDeviceProfile(raw, raw));
        } catch {
          /* Skip a damaged device profile in an older or damaged backup. */
        }
      }
      await mutateHub((hub) => {
        hub.projects = projects;
        hub.workflows = workflows;
        hub.deviceProfiles = deviceProfiles;
      });
      importedProjects = projects.length;
      importedWorkflows = workflows.length;
      importedDeviceProfiles = deviceProfiles.length;
    }
    let importedReminders = 0;
    if (Array.isArray(backup.reminders)) {
      const reminders = [];
      for (const raw of backup.reminders) {
        try {
          const rawLink = raw?.link && typeof raw.link === 'object' ? raw.link : null;
          let link = parseReminderLink(rawLink);
          if (link?.type === 'item') {
            link = { type: 'item', id: idMap.get(link.id) || link.id };
          }
          if (link && !(await reminderLinkExists(link))) link = null;
          const reminder = normalizeReminder({ ...raw, link }, raw);
          reminders.push(reminder);
        } catch {
          /* Skip an invalid reminder in an older or damaged backup. */
        }
      }
      await mutateReminders((store) => {
        store.reminders = reminders;
      });
      importedReminders = reminders.length;
    }
    let importedLocalMusicTracks = 0;
    let importedLocalMusicFolders = 0;
    if (backup.localMusic && typeof backup.localMusic === 'object' && !Array.isArray(backup.localMusic)) {
      const local = normalizeLocalMusic(backup.localMusic);
      const localCovers =
        backup.localMusic.covers &&
        typeof backup.localMusic.covers === 'object' &&
        !Array.isArray(backup.localMusic.covers)
          ? backup.localMusic.covers
          : {};
      const tracks = [];
      await mutateLocalMusic(
        async (store) => {
          await mkdir(LOCAL_MUSIC_COVER_DIR, { recursive: true });
          for (const track of local.tracks) {
            const info = await stat(track.path).catch(() => null);
            const exists = Boolean(info?.isFile());
            const cover = localCovers[track.id] && typeof localCovers[track.id] === 'object' ? localCovers[track.id] : null;
            const mime = COVER_MIME_TYPES.includes(cover?.mime) ? cover.mime : null;
            let hasCover = false;
            if (mime) {
              if (typeof cover.data === 'string') {
                const buffer = Buffer.from(cover.data, 'base64');
                if (buffer.length && buffer.length <= 2 * 1024 * 1024) {
                  await writeLocalCover({ ...track, coverType: mime }, buffer);
                  hasCover = true;
                }
              } else if (streamedFiles.localCovers?.[track.id]) {
                const source = streamedFiles.localCovers[track.id];
                const coverInfo = await stat(source).catch(() => null);
                if (coverInfo?.isFile() && coverInfo.size && coverInfo.size <= 2 * 1024 * 1024) {
                  await writeLocalCover({ ...track, coverType: mime }, await readFile(source));
                  hasCover = true;
                }
              }
            }
            tracks.push({
              ...track,
              coverType: mime || track.coverType,
              size: exists ? info.size : track.size,
              hasCover,
              missing: !exists,
            });
          }
          store.roots = local.roots;
          store.tracks = tracks;
          return tracks;
        },
        {
          afterWrite: async () => {
            const usedFiles = new Set(
              tracks.filter((track) => track.hasCover).map((track) => path.basename(localCoverPath(track)))
            );
            const names = await readdir(LOCAL_MUSIC_COVER_DIR).catch(() => []);
            for (const name of names) {
              if (!usedFiles.has(name)) await unlink(path.join(LOCAL_MUSIC_COVER_DIR, name)).catch(() => {});
            }
          },
        }
      );
      importedLocalMusicTracks = tracks.length;
      importedLocalMusicFolders = local.roots.length;
    }
    let importedPlaylists = 0;
    if (
      backup.musicPlaylists &&
      typeof backup.musicPlaylists === 'object' &&
      !Array.isArray(backup.musicPlaylists)
    ) {
      const rawPlaylists = Array.isArray(backup.musicPlaylists.playlists) ? backup.musicPlaylists.playlists : [];
      const covers =
        backup.musicPlaylists.covers &&
        typeof backup.musicPlaylists.covers === 'object' &&
        !Array.isArray(backup.musicPlaylists.covers)
          ? backup.musicPlaylists.covers
          : {};
      await mutateMusicPlaylists(
        async (playlistStore) => {
          await mkdir(MUSIC_PLAYLIST_COVER_DIR, { recursive: true });
          const usedPlaylistIds = new Set();
          const playlistIdMap = new Map();
          const playlists = [];
          for (const raw of rawPlaylists) {
            try {
              const proposed =
                typeof raw?.id === 'string' && MUSIC_PLAYLIST_ID_PATTERN.test(raw.id) ? raw.id : null;
              const existing = proposed && !usedPlaylistIds.has(proposed) ? { ...raw, id: proposed } : null;
              const playlist = normalizeMusicPlaylist(raw, existing);
              usedPlaylistIds.add(playlist.id);
              if (proposed && proposed !== playlist.id) playlistIdMap.set(proposed, playlist.id);
              playlists.push(playlist);
              if (playlists.length >= MUSIC_PLAYLISTS_MAX) break;
            } catch {
              /* Skip a damaged local playlist in an older or damaged backup. */
            }
          }
          for (const playlist of playlists) {
            const originalId =
              [...playlistIdMap.entries()].find(([, mapped]) => mapped === playlist.id)?.[0] || playlist.id;
            const coverKey = covers[originalId] ? originalId : covers[playlist.id] ? playlist.id : '';
            const cover = coverKey ? covers[coverKey] : null;
            const coverUpdatedAt = playlist.coverUpdatedAt || playlist.updatedAt || new Date().toISOString();
            playlist.coverType = null;
            playlist.coverUpdatedAt = '';
            if (!cover) continue;
            const mime = COVER_MIME_TYPES.includes(cover.mime) ? cover.mime : null;
            if (!mime) continue;
            playlist.coverType = mime;
            if (typeof cover.data === 'string') {
              let buffer;
              try {
                buffer = Buffer.from(cover.data, 'base64');
              } catch {
                playlist.coverType = null;
                continue;
              }
              if (!buffer.length || buffer.length > 2 * 1024 * 1024) {
                playlist.coverType = null;
                continue;
              }
              await writePlaylistCover(playlist, buffer);
            } else if (coverKey && streamedFiles.playlistCovers?.[coverKey]) {
              const source = streamedFiles.playlistCovers[coverKey];
              const info = await stat(source).catch(() => null);
              if (!info?.isFile() || !info.size || info.size > 2 * 1024 * 1024) {
                playlist.coverType = null;
                continue;
              }
              await writePlaylistCover(playlist, await readFile(source));
            } else {
              playlist.coverType = null;
              continue;
            }
            playlist.coverUpdatedAt = coverUpdatedAt;
          }
          playlistStore.playlists = playlists;
          importedPlaylists = playlists.length;
          return playlists;
        },
        {
          afterWrite: async (playlistStore) => {
            const usedFiles = new Set(
              playlistStore.playlists
                .filter((playlist) => playlist.coverType)
                .map((playlist) => path.basename(musicPlaylistCoverPath(playlist)))
            );
            const names = await readdir(MUSIC_PLAYLIST_COVER_DIR).catch(() => []);
            for (const name of names) {
              if (!usedFiles.has(name)) await unlink(path.join(MUSIC_PLAYLIST_COVER_DIR, name)).catch(() => {});
            }
          },
        }
      );
    }
    return {
      items: importedItems.length,
      collections: importedCollections.length,
      images: importedImages,
      files: importedFiles,
      musicPlaylists: importedPlaylists,
      launcherEntries: importedLauncher,
      reminders: importedReminders,
      projects: importedProjects,
      workflows: importedWorkflows,
      deviceProfiles: importedDeviceProfiles,
      localMusicTracks: importedLocalMusicTracks,
      localMusicFolders: importedLocalMusicFolders,
      safetyName,
    };
  });
  return runImport;
}
