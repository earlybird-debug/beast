/* Beast server module: bootstrap. Split from server.js; behavior preserved. */
import path from 'node:path';

import { existsSync } from 'node:fs';

import { copyFile, mkdir, readdir, stat, unlink } from 'node:fs/promises';

import { BACKUP_DIR, FILES_DIR, IMPORT_STAGING_DIR, LAUNCHER_MEDIA_DIR, LIBRARY_FILE, UPLOAD_DIR, mediaName, normalizeSettings, publicShelf, readStore, usedImageRefs, writeStore } from './core.js';
import { cleanupImportStaging } from './backup.js';
import { readHubStore } from './hub.js';

export async function ensureInitialized() {
  await mkdir(UPLOAD_DIR, { recursive: true });
  await mkdir(BACKUP_DIR, { recursive: true });
  await mkdir(LAUNCHER_MEDIA_DIR, { recursive: true });
  await mkdir(FILES_DIR, { recursive: true });
  await mkdir(IMPORT_STAGING_DIR, { recursive: true });
  await cleanupImportStaging();

  if (!existsSync(LIBRARY_FILE)) {
    await writeStore({
      version: 1,
      updatedAt: new Date().toISOString(),
      collections: [],
      items: [],
      shelf: [],
      settings: normalizeSettings(),
    });
  }

  await migrateLibraryShape();
  await cleanupOrphanUploads();
}

/** Upgrade old string-only shelf slots and add default settings. Saves a safety copy first. */
export async function migrateLibraryShape() {
  if (!existsSync(LIBRARY_FILE)) return;
  const store = await readStore();
  const needsShelf = !Array.isArray(store.shelf) || store.shelf.some((entry) => typeof entry === 'string');
  const needsSettings =
    !store.settings || typeof store.settings !== 'object' || Array.isArray(store.settings);
  if (!needsShelf && !needsSettings) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  await copyFile(LIBRARY_FILE, path.join(BACKUP_DIR, `library-before-shelf-shortcuts-${stamp}.json`));
  await writeStore({
    ...store,
    version: 1,
    updatedAt: new Date().toISOString(),
    shelf: publicShelf(store),
    settings: normalizeSettings(store.settings),
  });
}

export async function cleanupOrphanUploads() {
  try {
    const store = await readStore();
    const hub = await readHubStore().catch(() => null);
    const used = usedImageRefs(store, hub);
    const files = await readdir(UPLOAD_DIR);
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const name of files) {
      if (!/^(upload|preview)-/.test(name)) continue;
      const ref = `/media/${name}`;
      if (used.has(ref)) continue;
      const filePath = path.join(UPLOAD_DIR, name);
      const info = await stat(filePath).catch(() => null);
      if (info && info.mtimeMs < cutoff) {
        await unlink(filePath).catch(() => {});
      }
    }
  } catch {
    // Cleanup must never stop the app from starting.
  }
}

export async function removeUnreferencedImages(paths) {
  if (!paths.length) return;
  const store = await readStore();
  const hub = await readHubStore().catch(() => null);
  const used = usedImageRefs(store, hub);
  for (const ref of new Set(paths.filter(Boolean))) {
    if (used.has(ref)) continue;
    const name = mediaName(ref);
    if (!name) continue;
    await unlink(path.join(UPLOAD_DIR, name)).catch(() => {});
  }
}
