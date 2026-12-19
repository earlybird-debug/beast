/* Beast server module: playlists. Split from server.js; behavior preserved. */
import path from 'node:path';

import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';

import { DATA_DIR, HttpError, MUSIC_PLAYLISTS_FILE, MUSIC_PLAYLIST_COVER_DIR, cleanLine, cleanText, validIsoDate } from './core.js';

/* ------------------------------------------------------------------ */
/* Beast local playlists (local files only; never Spotify)             */
/* ------------------------------------------------------------------ */

export let musicPlaylistsQueue = Promise.resolve();
export const MUSIC_PLAYLIST_NAME_MAX = 100;
export const MUSIC_PLAYLIST_DESC_MAX = 500;
export const MUSIC_PLAYLISTS_MAX = 200;
export const MUSIC_PLAYLIST_TRACKS_MAX = 1000;
export const MUSIC_PLAYLIST_ID_PATTERN = /^pl_[a-f0-9]{16}$/;
export const LOCAL_TRACK_ID_PATTERN = /^[a-f0-9]{24}$/;

export function normalizeMusicPlaylist(input, existing = null) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const now = new Date().toISOString();
  const existingId = existing?.id;
  const id = typeof existingId === 'string' && MUSIC_PLAYLIST_ID_PATTERN.test(existingId)
    ? existingId
    : `pl_${randomBytes(8).toString('hex')}`;
  const name = cleanLine(source.name ?? existing?.name ?? 'Untitled playlist', MUSIC_PLAYLIST_NAME_MAX);
  if (!name) throw new HttpError(400, 'Give the playlist a name.');
  const description = cleanText(source.description ?? existing?.description ?? '', MUSIC_PLAYLIST_DESC_MAX);
  const rawTracks = Array.isArray(source.trackIds) ? source.trackIds : existing?.trackIds || [];
  const trackIds = [];
  const seen = new Set();
  for (const raw of rawTracks) {
    if (typeof raw !== 'string' || !LOCAL_TRACK_ID_PATTERN.test(raw) || seen.has(raw)) continue;
    seen.add(raw);
    trackIds.push(raw);
    if (trackIds.length >= MUSIC_PLAYLIST_TRACKS_MAX) break;
  }
  return {
    id,
    name,
    description,
    trackIds,
    coverType: ['image/jpeg', 'image/png', 'image/webp'].includes(source.coverType) ? source.coverType : null,
    coverUpdatedAt: typeof source.coverUpdatedAt === 'string' ? validIsoDate(source.coverUpdatedAt, '') : existing?.coverUpdatedAt || '',
    createdAt: existing?.createdAt || validIsoDate(source.createdAt, now),
    updatedAt: typeof source.updatedAt === 'string' ? validIsoDate(source.updatedAt, existing?.updatedAt || now) : existing?.updatedAt || now,
  };
}

export async function readMusicPlaylists() {
  let raw;
  try {
    raw = await readFile(MUSIC_PLAYLISTS_FILE, 'utf8');
  } catch {
    return { version: 1, playlists: [] };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { version: 1, playlists: [] };
  }
  const playlists = [];
  const seen = new Set();
  for (const item of Array.isArray(parsed?.playlists) ? parsed.playlists : []) {
    try {
      const id = item?.id;
      if (typeof id !== 'string' || !MUSIC_PLAYLIST_ID_PATTERN.test(id) || seen.has(id)) continue;
      const playlist = normalizeMusicPlaylist(item, { ...item, id });
      seen.add(playlist.id);
      playlists.push(playlist);
      if (playlists.length >= MUSIC_PLAYLISTS_MAX) break;
    } catch {
      /* Skip a damaged playlist instead of losing the rest. */
    }
  }
  return { version: 1, playlists };
}

export async function writeMusicPlaylists(store) {
  await mkdir(DATA_DIR, { recursive: true });
  const temp = `${MUSIC_PLAYLISTS_FILE}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(temp, `${JSON.stringify({ version: 1, playlists: store.playlists }, null, 2)}\n`, 'utf8');
  await rename(temp, MUSIC_PLAYLISTS_FILE);
}

export function mutateMusicPlaylists(mutator, { afterWrite } = {}) {
  const run = musicPlaylistsQueue.then(async () => {
    const store = await readMusicPlaylists();
    const result = await mutator(store);
    await writeMusicPlaylists(store);
    if (afterWrite) await afterWrite(store);
    return result;
  });
  musicPlaylistsQueue = run.catch(() => {});
  return run;
}

export function musicPlaylistCoverPath(playlist) {
  const ext = playlist.coverType === 'image/png' ? 'png' : playlist.coverType === 'image/webp' ? 'webp' : 'jpg';
  return path.join(MUSIC_PLAYLIST_COVER_DIR, `${playlist.id}.${ext}`);
}

export function publicMusicPlaylist(playlist) {
  const coverUrl = playlist.coverType
    ? `/api/music-playlists/${playlist.id}/cover?v=${encodeURIComponent(playlist.coverUpdatedAt || playlist.updatedAt || '1')}`
    : '';
  return {
    id: playlist.id,
    name: playlist.name,
    description: playlist.description,
    source: 'local',
    trackIds: [...playlist.trackIds],
    coverUrl,
    createdAt: playlist.createdAt,
    updatedAt: playlist.updatedAt,
  };
}

export async function removePlaylistCoverFiles(id, keepExt = '') {
  for (const ext of ['jpg', 'png', 'webp']) {
    if (ext === keepExt) continue;
    await unlink(path.join(MUSIC_PLAYLIST_COVER_DIR, `${id}.${ext}`)).catch(() => {});
  }
}

export async function writePlaylistCover(playlist, buffer) {
  await mkdir(MUSIC_PLAYLIST_COVER_DIR, { recursive: true });
  const destination = musicPlaylistCoverPath(playlist);
  const temp = `${destination}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(temp, buffer);
  try {
    await rename(temp, destination);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
  return destination;
}

export function validatePlaylistTrackIds(raw, { allowEmpty = true } = {}) {
  if (!Array.isArray(raw) || raw.length > MUSIC_PLAYLIST_TRACKS_MAX || (!allowEmpty && raw.length === 0)) {
    throw new HttpError(400, 'Choose one or more tracks for this playlist.');
  }
  const ids = [];
  const seen = new Set();
  for (const value of raw) {
    if (typeof value !== 'string' || !LOCAL_TRACK_ID_PATTERN.test(value)) {
      throw new HttpError(400, 'Choose valid local tracks.');
    }
    if (seen.has(value)) continue;
    seen.add(value);
    ids.push(value);
  }
  return ids;
}

export function assertPlaylistTracksKnown(ids, localTracks, existingIds = []) {
  const known = new Set(localTracks.map((track) => track.id));
  for (const id of ids) {
    if (!known.has(id) && !existingIds.includes(id)) {
      throw new HttpError(400, 'That local track is no longer in your library.');
    }
  }
}

export function decodePlaylistCoverDataUrl(dataUrl) {
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ''));
  if (!match) throw new HttpError(400, 'Choose a PNG, JPEG, or WebP cover image.');
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (!buffer.length || buffer.length > 2 * 1024 * 1024) {
    throw new HttpError(400, 'That cover image is too large after cropping. Choose a smaller image.');
  }
  const coverType = match[1] === 'png' ? 'image/png' : match[1] === 'webp' ? 'image/webp' : 'image/jpeg';
  return { buffer, coverType };
}
