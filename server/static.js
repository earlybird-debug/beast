/* Beast server module: static. Split from server.js; behavior preserved. */
import path from 'node:path';

import { createReadStream } from 'node:fs';

import { stat } from 'node:fs/promises';

import { CONTENT_SECURITY_POLICY, EXT_MIME, LAUNCHER_MEDIA_DIR, PUBLIC_DIR, UPLOAD_DIR } from './core.js';
import { launcherMediaName } from './launcher.js';

/* ------------------------------------------------------------------ */
/* Static files                                                        */
/* ------------------------------------------------------------------ */

export function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

export async function serveFile(req, res, filePath, cacheControl, method = 'GET') {
  let info;
  try {
    info = await stat(filePath);
  } catch {
    return false;
  }
  if (!info.isFile()) return false;
  const ext = path.extname(filePath).toLowerCase();
  const etag = `"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
  const ifNoneMatch = String(req?.headers?.['if-none-match'] || '');
  if (ifNoneMatch) {
    const matched = ifNoneMatch.split(',').some((value) => {
      const candidate = value.trim();
      return candidate === '*' || candidate.replace(/^W\//, '') === etag;
    });
    if (matched) {
      res.writeHead(304, {
        ETag: etag,
        'Cache-Control': cacheControl,
        'Referrer-Policy': 'no-referrer',
        'Cross-Origin-Resource-Policy': 'same-origin',
      });
      res.end();
      return true;
    }
  }
  res.writeHead(200, {
    'Content-Type': EXT_MIME[ext] || 'application/octet-stream',
    'Content-Length': info.size,
    'Cache-Control': cacheControl,
    ETag: etag,
    'Last-Modified': info.mtime.toUTCString(),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  });
  if (method === 'HEAD') {
    res.end();
    return true;
  }
  const stream = createReadStream(filePath);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
  return true;
}

export async function serveStatic(req, res, url) {
  const method = req.method || 'GET';
  const decoded = safeDecode(url.pathname);
      if (decoded === null) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Referrer-Policy': 'no-referrer' });
      res.end('Bad request');
      return;
    }

  if (decoded.startsWith('/launcher-media/')) {
    const name = decoded.slice('/launcher-media/'.length);
    if (!name || !launcherMediaName(`/launcher-media/${name}`)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const served = await serveFile(req, res, path.join(LAUNCHER_MEDIA_DIR, name), 'public, max-age=86400', method);
    if (!served) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    }
    return;
  }

  if (decoded.startsWith('/media/')) {
    const name = decoded.slice('/media/'.length);
    if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const served = await serveFile(req, res, path.join(UPLOAD_DIR, name), 'public, max-age=86400', method);
    if (!served) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    }
    return;
  }

  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const filePath = path.resolve(PUBLIC_DIR, relative);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const cache = ext === '.woff2' ? 'public, max-age=31536000, immutable' : 'no-cache';
  const served = await serveFile(req, res, filePath, cache, method);
  if (!served) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}
