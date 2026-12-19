/* Streaming Hera backup archives: gzip-compressed ustar files.
   The manifest is a single JSON entry first; media bytes follow as separate
   entries so exports, imports, and snapshots never hold all media in memory. */

import { createReadStream, createWriteStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip, createGunzip } from 'node:zlib';

export const BACKUP_ARCHIVE_FORMAT = 'hera-backup-archive';
export const BACKUP_ARCHIVE_VERSION = 1;
export const BACKUP_ARCHIVE_EXTENSION = '.herabackup';
export const LEGACY_BACKUP_ARCHIVE_FORMAT = 'beast-backup-archive';
export const LEGACY_BACKUP_ARCHIVE_EXTENSION = '.beastbackup';
export const ARCHIVE_MANIFEST_NAME = 'manifest.json';
export const ARCHIVE_MANIFEST_MAX_BYTES = 128 * 1024 * 1024;
const TAR_BLOCK = 512;
const MEDIA_NAME_PATTERN = /^media\/(images|files|playlistCovers|launcherMedia|localCovers)\/[A-Za-z0-9_-]{1,64}\.bin$/;

export class ArchiveFormatError extends Error {}

export function isValidArchiveMediaName(name) {
  return typeof name === 'string' && MEDIA_NAME_PATTERN.test(name);
}

function tarHeader(name, size, mtimeSeconds = Math.floor(Date.now() / 1000)) {
  if (typeof name !== 'string' || !/^[\x20-\x7e]{1,100}$/.test(name)) {
    throw new ArchiveFormatError('The backup archive entry name is not valid.');
  }
  if (!Number.isSafeInteger(size) || size < 0 || size > 0o77777777777) {
    throw new ArchiveFormatError('That file is too large for the backup archive.');
  }
  if (!Number.isFinite(mtimeSeconds) || mtimeSeconds < 0) mtimeSeconds = 0;
  const header = Buffer.alloc(TAR_BLOCK, 0);
  header.write(name, 0, 100, 'ascii');
  header.write('0000644\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  header.write(`${Math.min(0o77777777777, Math.floor(mtimeSeconds)).toString(8).padStart(11, '0')}\0`, 136, 12, 'ascii');
  header.fill(0x20, 148, 156);
  header.write('0', 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  header.write('hera', 265, 4, 'ascii');
  header.write('hera', 297, 4, 'ascii');
  let checksum = 0;
  for (let index = 0; index < TAR_BLOCK; index += 1) checksum += header[index];
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return header;
}

function paddingFor(size) {
  const remainder = size % TAR_BLOCK;
  return remainder === 0 ? 0 : TAR_BLOCK - remainder;
}

async function* tarStream(manifestBuffer, mediaEntries) {
  yield tarHeader(ARCHIVE_MANIFEST_NAME, manifestBuffer.length);
  yield manifestBuffer;
  const manifestPad = paddingFor(manifestBuffer.length);
  if (manifestPad) yield Buffer.alloc(manifestPad);

  for (const entry of mediaEntries) {
    if (!isValidArchiveMediaName(entry.name)) {
      throw new ArchiveFormatError('The backup archive entry name is not valid.');
    }
    let info;
    try {
      info = await stat(entry.path);
    } catch {
      throw new ArchiveFormatError(`A backup file could not be read: ${entry.name}`);
    }
    if (!info.isFile()) throw new ArchiveFormatError(`A backup file could not be read: ${entry.name}`);
    const size = info.size;
    yield tarHeader(entry.name, size, Math.floor(info.mtimeMs / 1000));
    let remaining = size;
    if (remaining > 0) {
      const stream = createReadStream(entry.path, { highWaterMark: 64 * 1024 });
      try {
        for await (const chunk of stream) {
          if (remaining <= 0) break;
          const piece = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
          remaining -= piece.length;
          if (piece.length) yield piece;
        }
      } finally {
        stream.destroy();
      }
      // If a file shrank while exporting, pad the entry so the tar stays valid.
      if (remaining > 0) yield Buffer.alloc(remaining);
    }
    const pad = paddingFor(size);
    if (pad) yield Buffer.alloc(pad);
  }
  yield Buffer.alloc(TAR_BLOCK * 2);
}

export async function writeBackupArchive(writable, manifest, mediaEntries = []) {
  const manifestBuffer = Buffer.from(JSON.stringify(manifest), 'utf8');
  if (manifestBuffer.length > ARCHIVE_MANIFEST_MAX_BYTES) {
    throw new ArchiveFormatError('The backup manifest is too large.');
  }
  await pipeline(
    Readable.from(tarStream(manifestBuffer, mediaEntries)),
    createGzip(),
    writable
  );
}

function parseTarHeader(header) {
  let storedChecksum = header.subarray(148, 156).toString('ascii').replace(/\0.*$/, '').trim();
  if (!/^[0-7]+$/.test(storedChecksum)) throw new ArchiveFormatError('The backup archive is damaged.');
  storedChecksum = parseInt(storedChecksum, 8);
  let unsigned = 0;
  let signed = 0;
  for (let index = 0; index < TAR_BLOCK; index += 1) {
    const byte = index >= 148 && index < 156 ? 0x20 : header[index];
    unsigned += byte;
    signed += byte > 127 ? byte - 256 : byte;
  }
  if (storedChecksum !== unsigned && storedChecksum !== signed) {
    throw new ArchiveFormatError('The backup archive is damaged.');
  }
  const typeFlag = header[156] === 0 ? '0' : String.fromCharCode(header[156]);
  if (typeFlag === '5') {
    return { directory: true, name: '', size: 0 };
  }
  if (typeFlag !== '0') throw new ArchiveFormatError('The backup archive contains an unsupported entry.');
  const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
  const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
  const name = prefix ? `${prefix}/${rawName}` : rawName;
  const sizeText = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
  if (!/^[0-7]+$/.test(sizeText)) throw new ArchiveFormatError('The backup archive is damaged.');
  if (header[124] & 0x80) throw new ArchiveFormatError('The backup archive contains an unsupported entry size.');
  const size = parseInt(sizeText, 8);
  if (!Number.isSafeInteger(size) || size < 0) throw new ArchiveFormatError('The backup archive is damaged.');
  return { directory: false, name, size };
}

export class ArchiveReader {
  constructor(filePath) {
    this.source = createReadStream(filePath, { highWaterMark: 64 * 1024 });
    this.gunzip = createGunzip();
    this.pipelineError = null;
    this.pipelineDone = pipeline(this.source, this.gunzip).catch((error) => {
      this.pipelineError = error;
    });
    this.iterator = this.gunzip[Symbol.asyncIterator]();
    this.buffer = Buffer.alloc(0);
    this.streamDone = false;
    this.entry = null;
    this.closed = false;
  }

  async _pull() {
    if (this.streamDone) return false;
    let next;
    try {
      next = await this.iterator.next();
    } catch (error) {
      this.streamDone = true;
      throw new ArchiveFormatError('That backup archive could not be read.');
    }
    if (next.done) {
      this.streamDone = true;
      if (this.pipelineError) throw new ArchiveFormatError('That backup archive could not be read.');
      return false;
    }
    const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value);
    if (!chunk.length) return this._pull();
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    return true;
  }

  async _take(maxBytes) {
    if (!this.buffer.length && !(await this._pull())) return null;
    const take = Math.min(this.buffer.length, maxBytes);
    const piece = this.buffer.subarray(0, take);
    this.buffer = this.buffer.subarray(take);
    return piece;
  }

  async _readExactByteCount(count) {
    const chunks = [];
    let total = 0;
    while (total < count) {
      const piece = await this._take(count - total);
      if (!piece) throw new ArchiveFormatError('That backup archive is damaged or incomplete.');
      chunks.push(Buffer.from(piece));
      total += piece.length;
    }
    return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total);
  }

  async _skipExact(count) {
    let remaining = count;
    while (remaining > 0) {
      const piece = await this._take(Math.min(remaining, 64 * 1024));
      if (!piece) throw new ArchiveFormatError('That backup archive is damaged or incomplete.');
      remaining -= piece.length;
    }
  }

  async _finishCurrent() {
    if (!this.entry) return;
    const { remaining, pad } = this.entry;
    if (remaining > 0) await this._skipExact(remaining);
    if (pad > 0) await this._skipExact(pad);
    this.entry = null;
  }

  async nextEntry() {
    if (this.closed) throw new ArchiveFormatError('The backup archive is closed.');
    await this._finishCurrent();
    let header;
    try {
      header = await this._readExactByteCount(TAR_BLOCK);
    } catch (error) {
      if (this.streamDone && this.buffer.length === 0) {
        if (this.pipelineError) throw new ArchiveFormatError('That backup archive could not be read.');
        return null;
      }
      throw error;
    }
    if (header.every((byte) => byte === 0)) return null;
    const parsed = parseTarHeader(header);
    if (parsed.directory) return this.nextEntry();
    if (!parsed.name || parsed.name.includes('\0') || parsed.name.split('/').includes('..')) {
      throw new ArchiveFormatError('The backup archive contains an unsafe entry.');
    }
    this.entry = {
      name: parsed.name,
      size: parsed.size,
      remaining: parsed.size,
      pad: paddingFor(parsed.size),
    };
    return { name: parsed.name, size: parsed.size };
  }

  async readEntryBuffer(maxBytes) {
    if (!this.entry) throw new ArchiveFormatError('There is no archive entry to read.');
    if (this.entry.size > maxBytes) throw new ArchiveFormatError('That archive entry is too large.');
    const chunks = [];
    let total = 0;
    while (this.entry.remaining > 0) {
      const piece = await this._take(Math.min(this.entry.remaining, 64 * 1024));
      if (!piece) throw new ArchiveFormatError('That backup archive is damaged or incomplete.');
      chunks.push(Buffer.from(piece));
      total += piece.length;
      this.entry.remaining -= piece.length;
    }
    if (this.entry.pad > 0) await this._skipExact(this.entry.pad);
    this.entry = null;
    return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total);
  }

  async writeEntryToFile(destinationPath, maxBytes) {
    if (!this.entry) throw new ArchiveFormatError('There is no archive entry to extract.');
    if (this.entry.size > maxBytes) throw new ArchiveFormatError('A file in that backup is too large.');
    const output = createWriteStream(destinationPath, { flags: 'wx' });
    let written = 0;
    try {
      while (this.entry.remaining > 0) {
        const piece = await this._take(Math.min(this.entry.remaining, 64 * 1024));
        if (!piece) throw new ArchiveFormatError('That backup archive is damaged or incomplete.');
        this.entry.remaining -= piece.length;
        written += piece.length;
        if (!output.write(piece)) {
          await new Promise((resolve, reject) => {
            output.once('drain', resolve);
            output.once('error', reject);
          });
        }
      }
      await new Promise((resolve, reject) => {
        output.once('error', reject);
        output.end(resolve);
      });
      if (this.entry.pad > 0) await this._skipExact(this.entry.pad);
      const size = this.entry.size;
      this.entry = null;
      return size;
    } catch (error) {
      output.destroy();
      try {
        await import('node:fs/promises').then(({ unlink }) => unlink(destinationPath));
      } catch {
        /* Ignore cleanup errors. */
      }
      if (error instanceof ArchiveFormatError) throw error;
      throw new ArchiveFormatError('That backup archive could not be extracted.');
    }
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    try {
      await this.iterator.return?.();
    } catch {
      /* Ignore iterator shutdown errors. */
    }
    this.source.destroy();
    this.gunzip.destroy();
    await this.pipelineDone.catch(() => {});
  }
}

export async function readArchiveManifest(filePath) {
  const reader = new ArchiveReader(filePath);
  try {
    const entry = await reader.nextEntry();
    if (!entry || entry.name !== ARCHIVE_MANIFEST_NAME) {
      throw new ArchiveFormatError('That file is not a Hera backup archive.');
    }
    const buffer = await reader.readEntryBuffer(ARCHIVE_MANIFEST_MAX_BYTES);
    let manifest;
    try {
      manifest = JSON.parse(buffer.toString('utf8'));
    } catch {
      throw new ArchiveFormatError('That backup archive has an invalid manifest.');
    }
    return manifest;
  } finally {
    await reader.close();
  }
}
