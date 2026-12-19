/* Beast server module: previews. Split from server.js; behavior preserved. */
import path from 'node:path';

import { writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';

import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { brotliDecompressSync, gunzipSync, inflateRawSync, inflateSync } from 'node:zlib';

import { BROWSER_UA, IMAGE_MIME_EXT, LIMITS, UPLOAD_DIR, cleanLine, cleanText, normalizeUrl } from './core.js';

/* ------------------------------------------------------------------ */
/* Link previews                                                       */
/* ------------------------------------------------------------------ */

function ipv6Bytes(ip) {
  let text = ip.toLowerCase().split('%')[0];
  if (text.includes('.')) {
    const lastColon = text.lastIndexOf(':');
    if (lastColon === -1) return null;
    const v4 = text.slice(lastColon + 1);
    if (net.isIP(v4) !== 4) return null;
    const parts = v4.split('.').map(Number);
    const high = ((parts[0] << 8) | parts[1]).toString(16);
    const low = ((parts[2] << 8) | parts[3]).toString(16);
    text = `${text.slice(0, lastColon)}:${high}:${low}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const parseGroups = (part) => (part ? part.split(':') : []);
  const head = parseGroups(halves[0]);
  const tail = halves.length === 2 ? parseGroups(halves[1]) : [];
  if (halves.length === 1 && head.length !== 8) return null;
  if (halves.length === 2 && head.length + tail.length >= 8) return null;
  const groups = [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail];
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  const bytes = [];
  for (const group of groups) {
    const value = parseInt(group, 16);
    bytes.push((value >> 8) & 0xff, value & 0xff);
  }
  return bytes;
}

export function isPrivateIp(ip) {
  const version = net.isIP(ip);
  if (version === 4) {
    const parts = ip.split('.').map(Number);
    const [a, b, c] = parts;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    return false;
  }
  if (version === 6) {
    const bytes = ipv6Bytes(ip);
    if (!bytes) return true;
    const embeddedV4 = (offset) => `${bytes[offset]}.${bytes[offset + 1]}.${bytes[offset + 2]}.${bytes[offset + 3]}`;
    if (bytes.slice(0, 12).every((byte) => byte === 0)) return isPrivateIp(embeddedV4(12));
    const mapped = bytes.slice(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff;
    if (mapped) return isPrivateIp(embeddedV4(12));
    const nat64 =
      bytes[0] === 0x00 &&
      bytes[1] === 0x64 &&
      bytes[2] === 0xff &&
      bytes[3] === 0x9b &&
      bytes.slice(4, 12).every((byte) => byte === 0);
    if (nat64) return isPrivateIp(embeddedV4(12));
    if ((bytes[0] & 0xfe) === 0xfc) return true;
    if (bytes[0] === 0xfe && (bytes[1] & 0x80) === 0x80) return true;
    if (bytes[0] === 0xff) return true;
    return false;
  }
  return true;
}

async function resolvePublicTarget(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('That link does not look valid.');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Only http and https links can be previewed.');
  }
  if (url.username || url.password) {
    throw new Error('Links with a username or password cannot be previewed.');
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const bracketed = host.startsWith('[') && host.endsWith(']');
  const hostname = bracketed ? host.slice(1, -1) : host;
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error('That address is not public.');
  }
  const literal = net.isIP(hostname);
  let addresses;
  if (literal) {
    addresses = [{ address: hostname, family: literal }];
  } else {
    try {
      addresses = await dns.lookup(hostname, { all: true, verbatim: true });
    } catch {
      throw new Error('That site could not be found.');
    }
    addresses.sort((a, b) => (a.family ?? 4) - (b.family ?? 4));
  }
  if (!addresses.length || addresses.some((entry) => isPrivateIp(entry.address))) {
    throw new Error('That address is not public.');
  }
  return { url, addresses, hostname, literal: Boolean(literal) };
}

export async function assertPublicUrl(raw) {
  return (await resolvePublicTarget(raw)).url;
}

function mapRequestError(error) {
  if (
    error?.name === 'TimeoutError' ||
    error?.name === 'AbortError' ||
    error?.code === 'ABORT_ERR' ||
    error?.code === 'ETIMEDOUT'
  ) {
    return new Error('The site took too long to answer.');
  }
  return new Error('The site could not be reached.');
}

function decodeResponseBody(raw, encoding, maxBytes) {
  const normalized = String(encoding || '').trim().toLowerCase();
  if (!normalized || normalized === 'identity') return raw;
  const options = { maxOutputLength: maxBytes };
  try {
    if (normalized === 'gzip' || normalized === 'x-gzip') return gunzipSync(raw, options);
    if (normalized === 'deflate') {
      try {
        return inflateSync(raw, options);
      } catch (error) {
        if (error?.code === 'ERR_BUFFER_TOO_LARGE') throw error;
        return inflateRawSync(raw, options);
      }
    }
    if (normalized === 'br') return brotliDecompressSync(raw, options);
  } catch (error) {
    if (error?.code === 'ERR_BUFFER_TOO_LARGE') throw new Error('That page is too large to preview.');
    throw new Error('That page could not be read.');
  }
  throw new Error('That page could not be read.');
}

function requestPublicTarget(url, addresses, { hostname, literal, timeoutMs, maxBytes, accept, headers }) {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      callback(value);
    };
    let req;
    try {
      req = transport.request(
        url,
        {
          method: 'GET',
          agent: false,
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            'user-agent': BROWSER_UA,
            accept,
            'accept-language': 'en-US,en;q=0.9',
            'accept-encoding': 'gzip, deflate, br',
            ...headers,
          },
          ...(url.protocol === 'https:' && !literal ? { servername: hostname } : {}),
          lookup: (host, options, callback) => {
            const family = typeof options === 'number' ? options : options?.family;
            const all = typeof options === 'object' && options?.all;
            let candidates = family === 4 || family === 6 ? addresses.filter((entry) => entry.family === family) : addresses;
            if (!candidates.length) candidates = addresses;
            if (all) callback(null, candidates.map((entry) => ({ address: entry.address, family: entry.family })));
            else callback(null, candidates[0].address, candidates[0].family);
          },
        },
        (res) => {
          const status = res.statusCode || 0;
          res.on('error', (error) => finish(reject, mapRequestError(error)));
          if ([301, 302, 303, 307, 308].includes(status)) {
            const location = res.headers.location;
            res.resume();
            if (!location) {
              finish(reject, new Error('The site sent an empty redirect.'));
              return;
            }
            let nextUrl;
            try {
              nextUrl = new URL(location, url.href).href;
            } catch {
              finish(reject, new Error('That link does not look valid.'));
              return;
            }
            finish(resolve, { redirect: nextUrl });
            return;
          }
          const contentType = String(res.headers['content-type'] || '')
            .split(';')[0]
            .trim()
            .toLowerCase();
          if (status < 200 || status >= 300) {
            const chunks = [];
            let total = 0;
            const statusError = () => {
              const error = new Error(`The site answered with status ${status}.`);
              error.status = status;
              error.responseText = Buffer.concat(chunks).toString('utf8').slice(0, 2000);
              return error;
            };
            res.on('data', (chunk) => {
              if (settled) return;
              const part = total < 2000 ? chunk.subarray(0, 2000 - total) : Buffer.alloc(0);
              if (part.length) {
                chunks.push(part);
                total += part.length;
              }
              if (total >= 2000) {
                finish(reject, statusError());
                res.destroy();
              }
            });
            res.on('end', () => finish(reject, statusError()));
            return;
          }
          const declaredLength = Number(res.headers['content-length'] || 0);
          if (declaredLength && declaredLength > maxBytes) {
            res.destroy();
            finish(reject, new Error('That page is too large to preview.'));
            return;
          }
          const chunks = [];
          let total = 0;
          res.on('data', (chunk) => {
            if (settled) return;
            total += chunk.length;
            if (total > maxBytes) {
              finish(reject, new Error('That page is too large to preview.'));
              res.destroy();
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            if (settled) return;
            try {
              const body = decodeResponseBody(Buffer.concat(chunks), res.headers['content-encoding'], maxBytes);
              finish(resolve, { buffer: body, contentType });
            } catch (error) {
              finish(reject, error);
            }
          });
        }
      );
    } catch (error) {
      finish(reject, mapRequestError(error));
      return;
    }
    req.on('error', (error) => finish(reject, mapRequestError(error)));
    req.end();
  });
}

export async function fetchPublic(raw, { timeoutMs = 7000, maxBytes = LIMITS.page, accept = 'text/html', headers = {} } = {}) {
  let current = raw;
  let authOrigin = '';
  let stripSensitive = false;
  for (let hop = 0; hop <= 4; hop += 1) {
    const { url, addresses, hostname, literal } = await resolvePublicTarget(current);
    if (!authOrigin) authOrigin = url.origin;
    if (url.origin !== authOrigin) stripSensitive = true;
    const hopHeaders = { ...headers };
    if (stripSensitive) {
      for (const name of Object.keys(hopHeaders)) {
        const lower = name.toLowerCase();
        if (lower === 'authorization' || lower === 'proxy-authorization' || lower === 'cookie') delete hopHeaders[name];
      }
    }
    const result = await requestPublicTarget(url, addresses, {
      hostname,
      literal,
      timeoutMs,
      maxBytes,
      accept,
      headers: hopHeaders,
    });
    if (result.redirect) {
      current = result.redirect;
      continue;
    }
    return { buffer: result.buffer, finalUrl: url.href, contentType: result.contentType };
  }
  throw new Error('The link redirected too many times.');
}

export const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  middot: '·',
  copy: '©',
  reg: '®',
  trade: '™',
};

export function decodeEntities(text) {
  return String(text || '').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, name) => {
    if (name[0] === '#') {
      const code =
        name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return match;
    }
    return NAMED_ENTITIES[name.toLowerCase()] ?? match;
  });
}

export function parseAttributes(tag) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match;
  while ((match = re.exec(tag))) {
    attrs[match[1].toLowerCase()] = decodeEntities(match[3] ?? match[4] ?? match[5] ?? '');
  }
  return attrs;
}

export function stripTags(html) {
  return decodeEntities(String(html || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

export function extractPageMetadata(html, finalUrl) {
  const meta = {};
  const metaRe = /<meta\b[^>]*>/gi;
  let match;
  while ((match = metaRe.exec(html))) {
    const attrs = parseAttributes(match[0]);
    const key = (attrs.property || attrs.name || attrs.itemprop || '').toLowerCase();
    if (key && attrs.content && meta[key] === undefined) {
      meta[key] = attrs.content;
    }
  }
  const titleTag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const documentTitle = titleTag ? stripTags(titleTag[1]) : '';
  const title = meta['og:title'] || meta['twitter:title'] || documentTitle || '';
  const description = meta['og:description'] || meta['twitter:description'] || meta.description || '';
  const siteName = meta['og:site_name'] || meta['application-name'] || '';
  let imageUrl = '';
  const rawImage =
    meta['og:image'] ||
    meta['og:image:secure_url'] ||
    meta['og:image:url'] ||
    meta['twitter:image'] ||
    meta['twitter:image:src'] ||
    '';
  if (rawImage) {
    try {
      imageUrl = new URL(rawImage, finalUrl).href;
    } catch {
      imageUrl = '';
    }
  }
  return {
    title: cleanLine(decodeEntities(title), 200),
    description: cleanText(decodeEntities(description), 420),
    siteName: cleanLine(decodeEntities(siteName), 120),
    imageUrl,
  };
}

export function sniffImageExtension(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'png';
  if (buffer.subarray(0, 4).toString('ascii') === 'GIF8') return 'gif';
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }
  if (buffer.subarray(4, 8).toString('ascii') === 'ftyp') return 'avif';
  return null;
}

export async function downloadPreviewImage(imageUrl, extraHeaders = {}) {
  const result = await fetchPublic(imageUrl, {
    timeoutMs: 6500,
    maxBytes: LIMITS.remoteImage,
    accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
    headers: extraHeaders,
  });
  if (result.contentType && !result.contentType.startsWith('image/')) {
    throw new Error('The preview file was not an image.');
  }
  const ext = IMAGE_MIME_EXT[result.contentType] || sniffImageExtension(result.buffer);
  if (!ext) throw new Error('That image type is not supported.');
  const name = `preview-${randomBytes(8).toString('hex')}.${ext}`;
  await writeFile(path.join(UPLOAD_DIR, name), result.buffer);
  return `/media/${name}`;
}

export async function downloadDiscoveryImage(imageUrl, thumbnailUrl = '') {
  const headersFor = (raw) => {
    try {
      const host = new URL(raw).hostname.toLowerCase();
      return host.endsWith('safebooru.org') ? { referer: 'https://safebooru.org/' } : {};
    } catch {
      return {};
    }
  };
  try {
    return await downloadPreviewImage(imageUrl, headersFor(imageUrl));
  } catch (firstError) {
    const thumb = cleanRemoteImageUrl(thumbnailUrl);
    if (!thumb) throw firstError;
    let result;
    try {
      result = await fetchPublic(thumb, {
        timeoutMs: 6500,
        maxBytes: LIMITS.remoteImage,
        accept: '*/*',
        headers: headersFor(thumb),
      });
    } catch {
      throw firstError;
    }
    if (!result.contentType || !result.contentType.startsWith('image/')) throw firstError;
    const ext = IMAGE_MIME_EXT[result.contentType] || sniffImageExtension(result.buffer);
    if (!ext) throw firstError;
    const name = `preview-${randomBytes(8).toString('hex')}.${ext}`;
    await writeFile(path.join(UPLOAD_DIR, name), result.buffer);
    return `/media/${name}`;
  }
}

export async function fetchPinterestOEmbed(originalUrl) {
  const endpoint = `https://www.pinterest.com/oembed.json?url=${encodeURIComponent(originalUrl)}`;
  const result = await fetchPublic(endpoint, {
    timeoutMs: 6000,
    maxBytes: 200 * 1024,
    accept: 'application/json',
  });
  const data = JSON.parse(result.buffer.toString('utf8'));
  return {
    title: stripTags(data.title || ''),
    description: stripTags(data.description || ''),
    siteName: cleanLine(data.provider_name || 'Pinterest', 80) || 'Pinterest',
    imageUrl: typeof data.thumbnail_url === 'string' ? data.thumbnail_url : '',
  };
}

export function isPinterestHost(host) {
  const clean = String(host || '').toLowerCase();
  return (
    clean === 'pinterest.com' ||
    clean.endsWith('.pinterest.com') ||
    /^pinterest\.[a-z]{2,3}(\.[a-z]{2})?$/.test(clean)
  );
}

export async function fetchPreview(rawUrl) {
  const original = normalizeUrl(rawUrl);
  if (!original) throw new Error('That link does not look valid.');
  const host = new URL(original).hostname.toLowerCase();
  const isPinterest = isPinterestHost(host);

  let metadata = { title: '', description: '', siteName: '', imageUrl: '' };
  let primaryError = null;

  try {
    const page = await fetchPublic(original, { maxBytes: LIMITS.page, timeoutMs: 7000 });
    if (!page.contentType.includes('html') && !page.contentType.includes('xml')) {
      throw new Error('That link is not a web page.');
    }
    metadata = extractPageMetadata(page.buffer.toString('utf8'), page.finalUrl);
  } catch (error) {
    primaryError = error;
  }

  if (isPinterest && (!metadata.title || !metadata.imageUrl)) {
    try {
      const extra = await fetchPinterestOEmbed(original);
      if (!metadata.title) metadata.title = extra.title;
      if (!metadata.description) metadata.description = extra.description;
      if (!metadata.imageUrl) metadata.imageUrl = extra.imageUrl;
      if (!metadata.siteName) metadata.siteName = extra.siteName;
    } catch {
      // The normal page metadata may still be enough.
    }
  }

  if (!metadata.title && !metadata.description && !metadata.imageUrl) {
    throw primaryError || new Error('This page did not share preview details.');
  }

  if (isPinterest && metadata.title.includes(' | ')) {
    metadata.title = metadata.title.split(' | ')[0].trim();
  }
  if (!metadata.siteName) metadata.siteName = host.replace(/^www\./, '');

  let localImage = null;
  if (metadata.imageUrl) {
    try {
      localImage = await downloadPreviewImage(metadata.imageUrl);
    } catch {
      localImage = null;
    }
  }

  return {
    title: cleanLine(metadata.title, 180),
    description: cleanText(metadata.description, 360),
    sourceName: cleanLine(metadata.siteName, 120),
    image: localImage,
    imageAlt: cleanLine(metadata.title || metadata.description || '', 240),
  };
}

export function cleanRemoteImageUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}
