/* Beast server module: launcher. Split from server.js; behavior preserved. */
import path from 'node:path';

import { existsSync } from 'node:fs';

import { readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';

import net from 'node:net';

import { HttpError, LAUNCHER_FILE, LAUNCHER_FILE_EXTENSIONS, LAUNCHER_KINDS, LAUNCHER_LINK_SCHEMES, LAUNCHER_MEDIA_DIR, cleanLine, cleanText, makeId, normalizeCoverCrop } from './core.js';

/* ------------------------------------------------------------------ */
/* Games & Apps launcher store                                         */
/* ------------------------------------------------------------------ */

export let launcherQueue = Promise.resolve();

export function cleanLauncherTarget(value) {
  return cleanText(value, 2048).replace(/^["']+|["']+$/g, '').trim();
}

export function launcherMediaName(value) {
  if (typeof value !== 'string' || !value.startsWith('/launcher-media/')) return null;
  const name = value.slice('/launcher-media/'.length);
  if (!name || name.includes('..') || !/^(cover|icon)-[a-z0-9]+\.[a-z0-9]+$/.test(name)) return null;
  return name;
}

export function cleanLauncherMediaRef(value) {
  const name = launcherMediaName(value);
  if (!name) return null;
  return existsSync(path.join(LAUNCHER_MEDIA_DIR, name)) ? `/launcher-media/${name}` : null;
}

export function launcherKindFor(target, requested) {
  if (LAUNCHER_KINDS.has(requested)) return requested;
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^[a-z]:[\\/]/i.test(target)) return 'link';
  return /\.lnk$/i.test(target) ? 'shortcut' : 'program';
}

export function launcherTargetStatus(entry) {
  if (entry.kind === 'link') {
    try {
      const parsed = new URL(entry.target);
      if (!LAUNCHER_LINK_SCHEMES.has(parsed.protocol)) {
        return { targetMissing: true, targetError: 'This link type is not supported.' };
      }
      return { targetMissing: false, targetError: '' };
    } catch {
      return { targetMissing: true, targetError: 'This launcher link is not valid.' };
    }
  }
  if (!entry.target) return { targetMissing: true, targetError: 'No shortcut or program is set.' };
  if (!existsSync(entry.target)) {
    return { targetMissing: true, targetError: 'The shortcut or program no longer exists at this path.' };
  }
  return { targetMissing: false, targetError: '' };
}

export function normalizeLauncherEntry(input, existing = null) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const name = cleanLine(source.name ?? existing?.name ?? '', 80);
  if (!name) throw new HttpError(400, 'Give this game or app a name.');
  const target = cleanLauncherTarget(source.target ?? existing?.target ?? '');
  if (!target) throw new HttpError(400, 'Choose a shortcut, executable, or launcher link.');
  const kind = launcherKindFor(target, source.kind ?? existing?.kind);
  if (kind === 'link') {
    let parsed;
    try {
      parsed = new URL(target);
    } catch {
      throw new HttpError(400, 'That launcher link is not valid.');
    }
    if (!LAUNCHER_LINK_SCHEMES.has(parsed.protocol)) {
      throw new HttpError(400, 'Use an http(s) link or a supported launcher link (Steam, Epic, GOG, Battle.net, and similar).');
    }
  } else {
    const ext = path.extname(target).toLowerCase();
    if (!LAUNCHER_FILE_EXTENSIONS.has(ext)) {
      throw new HttpError(400, 'Choose a shortcut (.lnk) or executable (.exe, .bat, .cmd, .url, or .appref-ms).');
    }
  }
  const workingDir = cleanLauncherTarget(source.workingDir ?? existing?.workingDir ?? '');
  const cover = cleanLauncherMediaRef(source.cover ?? existing?.cover ?? null);
  const coverChanged = Boolean(source.cover !== undefined && cover !== (existing?.cover || null));
  const coverCrop = Object.prototype.hasOwnProperty.call(source, 'coverCrop')
    ? normalizeCoverCrop(source.coverCrop)
    : coverChanged
      ? null
      : normalizeCoverCrop(existing?.coverCrop);
  const now = new Date().toISOString();
  return {
    id: existing?.id || makeId('app'),
    name,
    category: cleanLine(source.category ?? existing?.category ?? 'Apps', 40) || 'Apps',
    favorite: typeof source.favorite === 'boolean' ? source.favorite : Boolean(existing?.favorite),
    target,
    kind,
    args: cleanLine(source.args ?? existing?.args ?? '', 500),
    workingDir,
    cover,
    coverCrop,
    icon: cleanLauncherMediaRef(source.icon ?? existing?.icon ?? null),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
    lastLaunchedAt: existing?.lastLaunchedAt || null,
    launchCount: Number.isInteger(existing?.launchCount) ? existing.launchCount : 0,
    playtimeMs: Math.max(0, Math.round(Number(source.playtimeMs ?? existing?.playtimeMs) || 0)),
    lastPlayedAt: typeof (source.lastPlayedAt ?? existing?.lastPlayedAt) === 'string' ? (source.lastPlayedAt ?? existing?.lastPlayedAt) : null,
  };
}

export function steamAppIdForTarget(target) {
  const match = /^steam:\/\/rungameid\/(\d+)/i.exec(String(target || ''));
  return match ? match[1] : '';
}

export function publicLauncherEntry(entry) {
  return { ...entry, ...launcherTargetStatus(entry), steamAppId: steamAppIdForTarget(entry.target) };
}

export async function readLauncherStore() {
  let raw;
  try {
    raw = await readFile(LAUNCHER_FILE, 'utf8');
  } catch {
    return { version: 1, entries: [] };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { version: 1, entries: [] };
  }
  const entries = [];
  for (const item of Array.isArray(parsed?.entries) ? parsed.entries : []) {
    try {
      entries.push(normalizeLauncherEntry(item, item));
    } catch {
      /* Skip a damaged entry instead of losing the whole catalog. */
    }
  }
  return { version: 1, entries };
}

export async function writeLauncherStore(store) {
  const temp = `${LAUNCHER_FILE}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(temp, `${JSON.stringify({ version: 1, entries: store.entries }, null, 2)}\n`, 'utf8');
  await rename(temp, LAUNCHER_FILE);
}

export function mutateLauncher(mutator) {
  const run = launcherQueue.then(async () => {
    const store = await readLauncherStore();
    const result = await mutator(store);
    await writeLauncherStore(store);
    return result;
  });
  launcherQueue = run.catch(() => {});
  return run;
}

export async function cleanupLauncherMedia() {
  try {
    const store = await readLauncherStore();
    const used = new Set();
    for (const entry of store.entries) {
      if (entry.cover) used.add(launcherMediaName(entry.cover));
      if (entry.icon) used.add(launcherMediaName(entry.icon));
    }
    const files = await readdir(LAUNCHER_MEDIA_DIR).catch(() => []);
    for (const name of files) {
      if (!/^(cover|icon)-/.test(name) || used.has(name)) continue;
      await unlink(path.join(LAUNCHER_MEDIA_DIR, name)).catch(() => {});
    }
  } catch {
    /* Cleanup must never block a save. */
  }
}
