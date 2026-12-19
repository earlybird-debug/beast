/* Beast server module: localMusic. Split from server.js; behavior preserved. */
import path from 'node:path';

import { mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';

import { DATA_DIR, HttpError, LOCAL_MUSIC_COVER_DIR, LOCAL_MUSIC_FILE, cleanLine, validIsoDate } from './core.js';

/* Local music (user-chosen folders/files only)                        */
/* ------------------------------------------------------------------ */

export const LOCAL_AUDIO_TYPES = new Map([
  ['.mp3', 'audio/mpeg'],
  ['.m4a', 'audio/mp4'],
  ['.aac', 'audio/aac'],
  ['.wav', 'audio/wav'],
  ['.flac', 'audio/flac'],
  ['.ogg', 'audio/ogg'],
  ['.oga', 'audio/ogg'],
  ['.opus', 'audio/ogg'],
]);
export const LOCAL_MUSIC_MAX_TRACKS = 3000;
export const LOCAL_MUSIC_MAX_DEPTH = 12;
export const LOCAL_MUSIC_MAX_ENTRIES = 25000;

export function localMusicId(filePath) {
  return createHash('sha256').update(path.resolve(filePath).toLowerCase()).digest('hex').slice(0, 24);
}

export function normalizeLocalMusic(data) {
  const roots = [];
  if (Array.isArray(data?.roots)) {
    for (const entry of data.roots) {
      if (!entry || typeof entry.path !== 'string' || !entry.path.trim()) continue;
      if (!['folder', 'file'].includes(entry.kind)) continue;
      roots.push({
        path: path.resolve(entry.path),
        kind: entry.kind,
        addedAt: validIsoDate(entry.addedAt, new Date().toISOString()),
      });
      if (roots.length >= 100) break;
    }
  }
  const tracks = [];
  const seen = new Set();
  if (Array.isArray(data?.tracks)) {
    for (const entry of data.tracks) {
      if (!entry || typeof entry.path !== 'string') continue;
      const ext = path.extname(entry.path).toLowerCase();
      if (!LOCAL_AUDIO_TYPES.has(ext)) continue;
      const id = typeof entry.id === 'string' && /^[a-f0-9]{24}$/.test(entry.id) ? entry.id : localMusicId(entry.path);
      if (seen.has(id)) continue;
      seen.add(id);
      tracks.push({
        id,
        path: path.resolve(entry.path),
        title: cleanLine(entry.title, 160) || path.basename(entry.path, ext),
        artist: cleanLine(entry.artist, 160),
        album: cleanLine(entry.album, 160),
        ext,
        size: Number(entry.size) || 0,
        addedAt: validIsoDate(entry.addedAt, new Date().toISOString()),
        hasCover: Boolean(entry.hasCover),
        coverType: ['image/png', 'image/jpeg', 'image/webp'].includes(entry.coverType) ? entry.coverType : 'image/jpeg',
        coverPosition: Number.isFinite(Number(entry.coverPosition)) ? Math.max(0, Math.min(100, Math.round(Number(entry.coverPosition)))) : 50,
        missing: Boolean(entry.missing),
      });
      if (tracks.length >= 20000) break;
    }
  }
  return { roots, tracks };
}

export async function readLocalMusic() {
  try {
    return normalizeLocalMusic(JSON.parse(await readFile(LOCAL_MUSIC_FILE, 'utf8')));
  } catch {
    return { roots: [], tracks: [] };
  }
}

export async function writeLocalMusic(store) {
  await mkdir(DATA_DIR, { recursive: true });
  const temp = `${LOCAL_MUSIC_FILE}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(temp, JSON.stringify(store, null, 2), 'utf8');
  await rename(temp, LOCAL_MUSIC_FILE);
}

export let localMusicQueue = Promise.resolve();

export function mutateLocalMusic(mutator, { afterWrite } = {}) {
  const run = localMusicQueue.then(async () => {
    const store = await readLocalMusic();
    const result = await mutator(store);
    await writeLocalMusic(store);
    if (afterWrite) await afterWrite(store);
    return result;
  });
  localMusicQueue = run.catch(() => {});
  return run;
}

export async function writeLocalCover(track, buffer) {
  await mkdir(LOCAL_MUSIC_COVER_DIR, { recursive: true });
  const destination = localCoverPath(track);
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

export function localCoverPath(track) {
  const ext = track.coverType === 'image/png' ? 'png' : track.coverType === 'image/webp' ? 'webp' : 'jpg';
  return path.join(LOCAL_MUSIC_COVER_DIR, `${track.id}.${ext}`);
}

export function publicLocalTrack(track) {
  return {
    id: track.id,
    source: 'local',
    title: track.title,
    artist: track.artist,
    album: track.album,
    ext: track.ext,
    format: ({ '.mp3': 'MP3', '.m4a': 'M4A', '.aac': 'AAC', '.wav': 'WAV', '.flac': 'FLAC', '.ogg': 'OGG', '.oga': 'OGG', '.opus': 'OPUS' })[track.ext] || '',
    size: track.size,
    addedAt: track.addedAt,
    hasCover: track.hasCover,
    coverPosition: track.coverPosition,
    missing: Boolean(track.missing),
    coverUrl: track.hasCover ? `/api/local-music/${track.id}/cover?v=${track.coverPosition}` : '',
    src: `/api/local-music/${track.id}/audio`,
  };
}

export function publicLocalMusic(store) {
  return {
    ok: true,
    roots: store.roots.map((root) => ({ kind: root.kind, label: path.basename(root.path) || root.path, addedAt: root.addedAt })),
    tracks: store.tracks.map(publicLocalTrack),
    formats: [...LOCAL_AUDIO_TYPES.keys()].map((ext) => ext.slice(1).toUpperCase()),
  };
}

export function localSyncsafe(buffer, offset) {
  return ((buffer[offset] & 0x7f) << 21) | ((buffer[offset + 1] & 0x7f) << 14) | ((buffer[offset + 2] & 0x7f) << 7) | (buffer[offset + 3] & 0x7f);
}

export function decodeId3Text(payload) {
  if (!payload?.length) return '';
  const encoding = payload[0];
  const body = payload.subarray(1);
  let text = '';
  if (encoding === 0) text = body.toString('latin1');
  else if (encoding === 1) {
    if (body[0] === 0xff && body[1] === 0xfe) text = body.subarray(2).toString('utf16le');
    else if (body[0] === 0xfe && body[1] === 0xff) {
      const swapped = Buffer.from(body.subarray(2));
      swapped.swap16();
      text = swapped.toString('utf16le');
    } else text = body.toString('utf16le');
  } else if (encoding === 2) {
    const swapped = Buffer.from(body);
    if (swapped.length % 2 === 0) swapped.swap16();
    text = swapped.toString('utf16le');
  } else text = body.toString('utf8');
  return text.replace(/\u0000/g, '').trim();
}

export async function readId3Tags(filePath) {
  let handle = null;
  try {
    handle = await open(filePath, 'r');
    const head = Buffer.alloc(10);
    const { bytesRead } = await handle.read(head, 0, 10, 0);
    if (bytesRead < 10 || head.toString('latin1', 0, 3) !== 'ID3') return {};
    const version = head[3];
    if (version !== 3 && version !== 4) return {};
    const size = localSyncsafe(head, 6);
    if (!size || size > 24 * 1024 * 1024) return {};
    const readSize = Math.min(size, 512 * 1024);
    const buffer = Buffer.alloc(readSize);
    await handle.read(buffer, 0, readSize, 10);
    const tags = {};
    let offset = 0;
    while (offset + 10 <= buffer.length) {
      const id = buffer.toString('latin1', offset, offset + 4);
      if (!/^[A-Z0-9]{4}$/.test(id)) break;
      const frameSize = version === 4 ? localSyncsafe(buffer, offset + 4) : buffer.readUInt32BE(offset + 4);
      if (frameSize <= 0 || offset + 10 + frameSize > buffer.length) break;
      if (id === 'TIT2' || id === 'TPE1' || id === 'TALB') {
        const value = decodeId3Text(buffer.subarray(offset + 10, offset + 10 + frameSize));
        if (value) {
          if (id === 'TIT2') tags.title = cleanLine(value, 160);
          if (id === 'TPE1') tags.artist = cleanLine(value, 160);
          if (id === 'TALB') tags.album = cleanLine(value, 160);
        }
      }
      offset += 10 + frameSize;
      if (tags.title && tags.artist && tags.album) break;
    }
    return tags;
  } catch {
    return {};
  } finally {
    await handle?.close().catch(() => {});
  }
}

export function parseLocalFilename(filePath) {
  const ext = path.extname(filePath);
  const base = path.basename(filePath, ext).replace(/[_]+/g, ' ').trim();
  const match = base.match(/^(.+?)\s+-\s+(.+)$/);
  if (match) return { artist: cleanLine(match[1], 160), title: cleanLine(match[2], 160) };
  return { artist: '', title: cleanLine(base, 160) };
}

export async function makeLocalTrack(filePath, existing) {
  const ext = path.extname(filePath).toLowerCase();
  const info = await stat(filePath);
  const tags = ext === '.mp3' ? await readId3Tags(filePath) : {};
  const parsed = parseLocalFilename(filePath);
  return {
    id: existing?.id || localMusicId(filePath),
    path: path.resolve(filePath),
    title: cleanLine(tags.title, 160) || parsed.title || path.basename(filePath, ext),
    artist: cleanLine(tags.artist, 160) || parsed.artist,
    album: cleanLine(tags.album, 160),
    ext,
    size: info.size,
    addedAt: existing?.addedAt || new Date().toISOString(),
    hasCover: Boolean(existing?.hasCover),
    coverType: existing?.coverType || 'image/jpeg',
    coverPosition: existing?.coverPosition ?? 50,
    missing: false,
  };
}

export async function scanLocalMusicRoot(rootPath, kind) {
  const resolved = path.resolve(String(rootPath || '').trim());
  if (!resolved) throw new HttpError(400, 'Choose a folder or audio file.');
  const info = await stat(resolved).catch(() => null);
  if (!info) throw new HttpError(400, 'That folder or file does not exist.');
  if (kind === 'file' || info.isFile()) {
    if (!info.isFile()) throw new HttpError(400, 'Choose an audio file, not a folder.');
    const ext = path.extname(resolved).toLowerCase();
    if (!LOCAL_AUDIO_TYPES.has(ext)) {
      throw new HttpError(400, 'Beast plays MP3, M4A/AAC, WAV, FLAC, OGG, and Opus files.');
    }
    return { root: { path: resolved, kind: 'file', addedAt: new Date().toISOString() }, files: [resolved] };
  }
  if (!info.isDirectory()) throw new HttpError(400, 'Choose a folder or audio file.');
  if (resolved === path.parse(resolved).root) {
    throw new HttpError(400, 'Choose a music folder, not an entire drive.');
  }
  const files = [];
  let entriesSeen = 0;
  const stack = [{ dir: resolved, depth: 0 }];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = await readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      entriesSeen += 1;
      if (entriesSeen > LOCAL_MUSIC_MAX_ENTRIES || files.length >= LOCAL_MUSIC_MAX_TRACKS) {
        throw new HttpError(400, `That folder is too large. Beast scans at most ${LOCAL_MUSIC_MAX_TRACKS} audio files per import.`);
      }
      const full = path.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (current.depth < LOCAL_MUSIC_MAX_DEPTH) stack.push({ dir: full, depth: current.depth + 1 });
      } else if (entry.isFile() && LOCAL_AUDIO_TYPES.has(path.extname(entry.name).toLowerCase())) {
        files.push(full);
      }
    }
  }
  return { root: { path: resolved, kind: 'folder', addedAt: new Date().toISOString() }, files };
}

export async function mergeLocalMusicScan(store, scan) {
  const rootPath = scan.root.path.toLowerCase();
  const isUnderRoot = (filePath) => {
    const lower = filePath.toLowerCase();
    return scan.root.kind === 'file' ? lower === rootPath : lower === rootPath || lower.startsWith(rootPath + path.sep);
  };
  const existingByPath = new Map(store.tracks.map((track) => [track.path.toLowerCase(), track]));
  const nextTracks = [];
  const foundPaths = new Set();
  for (const filePath of scan.files) {
    const key = path.resolve(filePath).toLowerCase();
    if (foundPaths.has(key)) continue;
    foundPaths.add(key);
    try {
      nextTracks.push(await makeLocalTrack(filePath, existingByPath.get(key)));
    } catch {
      /* Skip files that disappear during the scan. */
    }
  }
  const kept = store.tracks.filter((track) => !isUnderRoot(track.path) && track.path.toLowerCase() !== rootPath);
  const existingUnderRoot = store.tracks.filter((track) => isUnderRoot(track.path) || track.path.toLowerCase() === rootPath);
  const nextIds = new Set(nextTracks.map((track) => track.id));
  const nextPaths = new Set(nextTracks.map((track) => track.path.toLowerCase()));
  const missingOld = existingUnderRoot
    .filter((track) => !nextIds.has(track.id) && !nextPaths.has(track.path.toLowerCase()))
    .map((track) => (track.missing ? track : { ...track, missing: true }));
  const merged = [];
  const seenIds = new Set();
  for (const track of [...kept, ...missingOld, ...nextTracks]) {
    if (seenIds.has(track.id)) continue;
    seenIds.add(track.id);
    merged.push(track);
  }
  if (merged.length > LOCAL_MUSIC_MAX_TRACKS) {
    throw new HttpError(400, `Local music is limited to ${LOCAL_MUSIC_MAX_TRACKS} tracks. Remove an import before adding more.`);
  }
  const roots = store.roots.filter((root) => root.path.toLowerCase() !== rootPath);
  roots.push({ ...scan.root, addedAt: store.roots.find((root) => root.path.toLowerCase() === rootPath)?.addedAt || scan.root.addedAt });
  return { roots, tracks: merged };
}

export function markLocalMusicRootMissing(store, root) {
  const rootPath = root.path.toLowerCase();
  return {
    ...store,
    tracks: store.tracks.map((track) => {
      const lower = track.path.toLowerCase();
      const inside = root.kind === 'file' ? lower === rootPath : lower === rootPath || lower.startsWith(rootPath + path.sep);
      return inside && !track.missing ? { ...track, missing: true } : track;
    }),
  };
}
