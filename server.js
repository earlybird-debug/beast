import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReadStream, existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { LABEL_FONTS, LABEL_FONT_DEFAULT } from './public/js/fonts.js';
import { SHORTCUT_DEFAULTS, normalizeShortcuts, validateShortcutMap } from './public/js/shortcuts.js';
import { PINTEREST_COUNTRY_CODES } from './public/js/pinterest-meta.js';
import {
  interpretItem,
  buildPlan,
  normalizeTopics,
  scoreBooruPost,
  scoreOpenverseRow,
  scorePinterestPin,
  savedMatches,
  decodeHtml,
  discoveryTaxonomySummary,
} from './discovery.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = process.env.BEAST_DATA_DIR
  ? path.resolve(process.env.BEAST_DATA_DIR)
  : process.env.COMMONPLACE_DATA_DIR
    ? path.resolve(process.env.COMMONPLACE_DATA_DIR)
    : path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const LIBRARY_FILE = path.join(DATA_DIR, 'library.json');
const APP_ICON_FILE = path.join(DATA_DIR, 'app-icon.png');
const PINTEREST_CONFIG_FILE = path.join(DATA_DIR, 'pinterest.json');
const LAUNCHER_FILE = path.join(DATA_DIR, 'launcher.json');
const LAUNCHER_MEDIA_DIR = path.join(DATA_DIR, 'launcher-media');
const REMINDERS_FILE = path.join(DATA_DIR, 'reminders.json');
const APP_VERSION = (() => {
  if (process.env.BEAST_VERSION) return process.env.BEAST_VERSION;
  try {
    return JSON.parse(readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version || '0.0.0';
  } catch {
    return '0.0.0';
  }
})();
const requestedPort = Number(process.env.PORT);
const PORT =
  Number.isInteger(requestedPort) && requestedPort > 0 && requestedPort <= 65535 ? requestedPort : 4173;
const HOST = process.env.HOST || '127.0.0.1';

// The desktop launcher keeps a stdin pipe open. If the window process exits or
// crashes, the pipe closes and this server stops instead of staying orphaned.
if (process.env.BEAST_PARENT_WATCH === '1') {
  const stopWithParent = () => process.exit(0);
  process.stdin.on('end', stopWithParent);
  process.stdin.on('close', stopWithParent);
  process.stdin.on('error', stopWithParent);
  process.stdin.resume();
}

const LIMITS = {
  json: 1024 * 1024,
  import: 200 * 1024 * 1024,
  upload: 15 * 1024 * 1024,
  launcherMedia: 15 * 1024 * 1024,
  page: 1600 * 1024,
  remoteImage: 6 * 1024 * 1024,
};

const ALLOWED_TYPES = new Set(['link', 'thought', 'image']);
const ALLOWED_STATUSES = new Set(['inbox', 'reviewed']);
const COLLECTION_COLORS = ['#c98f6f', '#7fa392', '#c9ab6e', '#86a4b8', '#b08fa8', '#6f96a3', '#b59d7f', '#b66f55'];
const SHELF_SLOTS = 5;
const CONTEXT_MENU_DEFAULTS = {
  shelf: ['open', 'edit', 'image', 'text', 'resize', 'assign'],
  card: ['open', 'pin', 'move', 'review', 'copy', 'delete', 'background'],
  image: ['open', 'source', 'replace', 'pin', 'move', 'review', 'copy', 'delete'],
  thought: ['open', 'pin', 'move', 'review', 'copy', 'delete', 'background'],
};
const DEFAULT_SETTINGS = {
  shelfHeight: 300,
  shelfShare: 20,
  reduceMotion: false,
  labelFont: LABEL_FONT_DEFAULT,
  accent: '#29335c',
  captureBg: '#1c1c1c',
  cardDensity: 'comfortable',
  imageFit: 'cover',
  colorPresets: [...COLLECTION_COLORS],
  contextMenus: CONTEXT_MENU_DEFAULTS,
  shortcuts: SHORTCUT_DEFAULTS,
  onboardingSeen: false,
  closeToTray: true,
};
const LAUNCHER_KINDS = new Set(['program', 'shortcut', 'link']);
const LAUNCHER_LINK_SCHEMES = new Set([
  'http:', 'https:', 'steam:', 'com.epicgames.launcher:', 'uplay:', 'origin:',
  'goggalaxy:', 'battlenet:', 'minecraft:', 'roblox:', 'discord:', 'ms-windows-store:',
]);
const LAUNCHER_FILE_EXTENSIONS = new Set(['.exe', '.lnk', '.bat', '.cmd', '.url', '.appref-ms', '.com']);
const LABEL_FONT_IDS = new Set(LABEL_FONTS.map((font) => font.id));
const SETTING_LIMITS = {
  shelfHeight: { min: 220, max: 1600, step: 10 },
  shelfShare: { min: 15, max: 40, step: 1 },
};
const BACKUP_APPS = new Set(['beast', 'commonplace']);
const IMAGE_MIME_EXT = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};
const EXT_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

class HttpError extends Error {
  constructor(status, message, code = 'HTTP_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(res, status, message) {
  sendJson(res, status, { ok: false, error: message });
}

function cleanText(value, max = 4000) {
  if (typeof value !== 'string') return '';
  return value.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim().slice(0, max);
}

function cleanLine(value, max = 240) {
  return cleanText(value, max).replace(/\s+/g, ' ');
}

function cleanTags(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const tag = cleanLine(entry, 40).replace(/^#+/, '').toLowerCase();
    if (tag && !out.includes(tag)) out.push(tag);
    if (out.length >= 20) break;
  }
  return out;
}

function cleanColor(value, fallback = null) {
  if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.trim())) {
    return value.trim().toLowerCase();
  }
  return fallback;
}

function normalizeUrl(value) {
  let raw = cleanText(value, 2048);
  if (!raw) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    return url.href;
  } catch {
    return '';
  }
}

function validIsoDate(value, fallback) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
}

function requireValidDate(value) {
  if (value === undefined) return;
  if (typeof value !== 'string' || Number.isNaN(new Date(value).getTime())) {
    throw new HttpError(400, 'That date is not valid.');
  }
}

function mediaName(value) {
  if (typeof value !== 'string' || !value.startsWith('/media/')) return null;
  const name = value.slice('/media/'.length);
  if (!name || name.includes('..') || !/^[A-Za-z0-9._-]+$/.test(name)) return null;
  return name;
}

function cleanMediaPath(value) {
  const name = mediaName(value);
  return name ? `/media/${name}` : null;
}

function mediaExists(value) {
  const name = mediaName(value);
  return Boolean(name && existsSync(path.join(UPLOAD_DIR, name)));
}

function cleanShelfImage(value) {
  const ref = cleanMediaPath(value);
  const name = mediaName(ref);
  if (!name || !/^(upload|preview)-/.test(name)) return null;
  return mediaExists(ref) ? ref : null;
}

function normalizeSettings(input, existing = null) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const base = existing && typeof existing === 'object' ? existing : DEFAULT_SETTINGS;
  const readNumber = (key) => {
    const raw = source[key] ?? base[key] ?? DEFAULT_SETTINGS[key];
    const value = Number(raw);
    const { min, max, step } = SETTING_LIMITS[key];
    if (!Number.isFinite(value)) return DEFAULT_SETTINGS[key];
    const clamped = Math.min(max, Math.max(min, value));
    const rounded = Math.round(clamped / step) * step;
    return Math.min(max, Math.max(min, rounded));
  };
  const requestedFont = source.labelFont ?? base.labelFont;
  const presetSource = Array.isArray(source.colorPresets)
    ? source.colorPresets
    : Array.isArray(base.colorPresets)
      ? base.colorPresets
      : DEFAULT_SETTINGS.colorPresets;
  const presets = presetSource.map((value) => cleanColor(value, '')).filter(Boolean).slice(0, 8);
  const contextSource = source.contextMenus && typeof source.contextMenus === 'object' ? source.contextMenus : {};
  const contextBase = base.contextMenus && typeof base.contextMenus === 'object' ? base.contextMenus : {};
  const contextMenus = {};
  for (const key of Object.keys(CONTEXT_MENU_DEFAULTS)) {
    const fallback = Array.isArray(contextBase[key]) ? contextBase[key] : CONTEXT_MENU_DEFAULTS[key];
    const list = Array.isArray(contextSource[key]) ? contextSource[key] : fallback;
    contextMenus[key] = [...new Set(list.filter((id) => typeof id === 'string' && id))].slice(0, 20);
  }
  return {
    shelfHeight: readNumber('shelfHeight'),
    shelfShare: readNumber('shelfShare'),
    reduceMotion:
      typeof source.reduceMotion === 'boolean'
        ? source.reduceMotion
        : Boolean(base.reduceMotion ?? DEFAULT_SETTINGS.reduceMotion),
    labelFont: LABEL_FONT_IDS.has(requestedFont) ? requestedFont : DEFAULT_SETTINGS.labelFont,
    accent: cleanColor(source.accent, base.accent || DEFAULT_SETTINGS.accent),
    captureBg: cleanColor(source.captureBg, base.captureBg || DEFAULT_SETTINGS.captureBg),
    cardDensity: (source.cardDensity ?? base.cardDensity) === 'compact' ? 'compact' : 'comfortable',
    imageFit: (source.imageFit ?? base.imageFit) === 'contain' ? 'contain' : 'cover',
    colorPresets: presets.length ? presets : [...DEFAULT_SETTINGS.colorPresets],
    contextMenus,
    shortcuts: normalizeShortcuts(source.shortcuts ?? base.shortcuts ?? DEFAULT_SETTINGS.shortcuts),
    onboardingSeen:
      typeof source.onboardingSeen === 'boolean'
        ? source.onboardingSeen
        : Boolean(base.onboardingSeen ?? DEFAULT_SETTINGS.onboardingSeen),
    closeToTray:
      typeof source.closeToTray === 'boolean'
        ? source.closeToTray
        : typeof base.closeToTray === 'boolean'
          ? base.closeToTray
          : DEFAULT_SETTINGS.closeToTray,
  };
}

function publicSettings(store) {
  return normalizeSettings(store?.settings, DEFAULT_SETTINGS);
}

/** One shelf shortcut: an image, a title/subtitle over it, and the collection it opens. */
function normalizeShelfSlot(entry, collections = []) {
  const raw = typeof entry === 'string' ? { image: entry } : entry && typeof entry === 'object' ? entry : {};
  const image = cleanShelfImage(raw.image ?? null);
  const rawCollectionId = typeof raw.collectionId === 'string' ? raw.collectionId : null;
  const collectionId = collections.some((collection) => collection.id === rawCollectionId)
    ? rawCollectionId
    : null;
  return {
    image,
    title: cleanLine(raw.title ?? '', 80),
    subtitle: cleanLine(raw.subtitle ?? '', 140),
    collectionId,
  };
}

/** Opening shelf slots: always five entries, each with image, title, subtitle, and collectionId. */
function publicShelf(store) {
  const raw = Array.isArray(store?.shelf) ? store.shelf : [];
  const collections = Array.isArray(store?.collections) ? store.collections : [];
  return Array.from({ length: SHELF_SLOTS }, (_, index) => normalizeShelfSlot(raw[index], collections));
}

function usedImageRefs(store) {
  const used = new Set(store.items.map((item) => item.image).filter(Boolean));
  for (const entry of publicShelf(store)) if (entry.image) used.add(entry.image);
  return used;
}

function makeId(prefix) {
  return `${prefix}_${randomBytes(6).toString('hex')}`;
}

function titleFromNote(note) {
  const clean = cleanLine(note, 500);
  if (!clean) return 'Untitled thought';
  const words = clean.split(' ');
  let title = words.slice(0, 7).join(' ');
  if (words.length > 7) title = `${title.replace(/[,.;:!?]+$/, '')}…`;
  if (title.length > 72) title = `${title.slice(0, 70).trim()}…`;
  return title;
}

function fallbackTitle(type, note, url) {
  if (type === 'thought') return titleFromNote(note);
  if (type === 'image') return 'Untitled image';
  if (type === 'link' && url) {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return 'Untitled link';
    }
  }
  return 'Untitled item';
}

function isValidId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{3,64}$/.test(value);
}

/* ------------------------------------------------------------------ */
/* Body parsing                                                        */
/* ------------------------------------------------------------------ */

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        reject(new HttpError(413, 'That file is too large.', 'TOO_LARGE'));
        return;
      }
      resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

async function readJson(req, limit = LIMITS.json) {
  const buffer = await readBody(req, limit);
  if (!buffer.length) return {};
  let parsed;
  try {
    parsed = JSON.parse(buffer.toString('utf8'));
  } catch {
    throw new HttpError(400, 'That file is not valid JSON.', 'BAD_JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'That request must be a JSON object.', 'BAD_JSON');
  }
  return parsed;
}

/* ------------------------------------------------------------------ */
/* Library store                                                       */
/* ------------------------------------------------------------------ */

let mutationQueue = Promise.resolve();

async function readStore() {
  const raw = await readFile(LIBRARY_FILE, 'utf8');
  const store = JSON.parse(raw);
  if (!Array.isArray(store.items)) store.items = [];
  if (!Array.isArray(store.collections)) store.collections = [];
  if (!Array.isArray(store.shelf)) store.shelf = [];
  return store;
}

async function writeStore(store) {
  const temp = `${LIBRARY_FILE}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(temp, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
  await rename(temp, LIBRARY_FILE);
}

function mutateStore(mutator) {
  const run = mutationQueue.then(async () => {
    const store = await readStore();
    const result = await mutator(store);
    store.version = 1;
    store.updatedAt = new Date().toISOString();
    await writeStore(store);
    return result;
  });
  mutationQueue = run.catch(() => {});
  return run;
}

/* ------------------------------------------------------------------ */
/* Games & Apps launcher store                                         */
/* ------------------------------------------------------------------ */

let launcherQueue = Promise.resolve();

function cleanLauncherTarget(value) {
  return cleanText(value, 2048).replace(/^["']+|["']+$/g, '').trim();
}

function launcherMediaName(value) {
  if (typeof value !== 'string' || !value.startsWith('/launcher-media/')) return null;
  const name = value.slice('/launcher-media/'.length);
  if (!name || name.includes('..') || !/^(cover|icon)-[a-z0-9]+\.[a-z0-9]+$/.test(name)) return null;
  return name;
}

function cleanLauncherMediaRef(value) {
  const name = launcherMediaName(value);
  if (!name) return null;
  return existsSync(path.join(LAUNCHER_MEDIA_DIR, name)) ? `/launcher-media/${name}` : null;
}

function launcherKindFor(target, requested) {
  if (LAUNCHER_KINDS.has(requested)) return requested;
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^[a-z]:[\\/]/i.test(target)) return 'link';
  return /\.lnk$/i.test(target) ? 'shortcut' : 'program';
}

function launcherTargetStatus(entry) {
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

function normalizeLauncherEntry(input, existing = null) {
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
    cover: cleanLauncherMediaRef(source.cover ?? existing?.cover ?? null),
    icon: cleanLauncherMediaRef(source.icon ?? existing?.icon ?? null),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
    lastLaunchedAt: existing?.lastLaunchedAt || null,
    launchCount: Number.isInteger(existing?.launchCount) ? existing.launchCount : 0,
  };
}

function publicLauncherEntry(entry) {
  return { ...entry, ...launcherTargetStatus(entry) };
}

async function readLauncherStore() {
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

async function writeLauncherStore(store) {
  const temp = `${LAUNCHER_FILE}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(temp, `${JSON.stringify({ version: 1, entries: store.entries }, null, 2)}\n`, 'utf8');
  await rename(temp, LAUNCHER_FILE);
}

function mutateLauncher(mutator) {
  const run = launcherQueue.then(async () => {
    const store = await readLauncherStore();
    const result = await mutator(store);
    await writeLauncherStore(store);
    return result;
  });
  launcherQueue = run.catch(() => {});
  return run;
}

async function cleanupLauncherMedia() {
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

/* ------------------------------------------------------------------ */
/* Reminders and timers store                                          */
/* ------------------------------------------------------------------ */

let remindersQueue = Promise.resolve();
const REMINDER_KINDS = new Set(['reminder', 'timer']);
const REMINDER_STATUSES = new Set(['upcoming', 'completed', 'dismissed']);

function parseReminderLink(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HttpError(400, 'Choose a valid linked item, shelf, or game.');
  }
  const type = typeof raw.type === 'string' ? raw.type : '';
  if (!['item', 'shelf', 'launcher'].includes(type)) {
    throw new HttpError(400, 'Choose a valid linked item, shelf, or game.');
  }
  if (type === 'shelf') {
    const slot = Number(raw.id);
    if (!Number.isInteger(slot) || slot < 0 || slot >= SHELF_SLOTS) {
      throw new HttpError(400, 'Choose an opening shelf between 1 and 5.');
    }
    return { type, id: String(slot) };
  }
  if (typeof raw.id !== 'string' || !isValidId(raw.id)) {
    throw new HttpError(400, 'Choose a valid linked item, shelf, or game.');
  }
  return { type, id: raw.id };
}

async function reminderLinkExists(link) {
  if (!link) return true;
  if (link.type === 'shelf') return Number(link.id) >= 0 && Number(link.id) < SHELF_SLOTS;
  if (link.type === 'item') {
    const store = await readStore();
    return store.items.some((item) => item.id === link.id);
  }
  const launcher = await readLauncherStore();
  return launcher.entries.some((entry) => entry.id === link.id);
}

function normalizeReminder(input, existing = null) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const now = new Date().toISOString();
  const kind = REMINDER_KINDS.has(source.kind) ? source.kind : existing?.kind || 'reminder';
  const title = cleanLine(source.title ?? existing?.title ?? (kind === 'timer' ? 'Timer' : 'Reminder'), 120);
  if (!title) throw new HttpError(400, 'Give this reminder a name.');
  const dueValue = source.dueAt ?? existing?.dueAt;
  const due = new Date(dueValue);
  if (typeof dueValue !== 'string' || Number.isNaN(due.getTime())) {
    throw new HttpError(400, 'Choose a valid date and time.');
  }
  const status = REMINDER_STATUSES.has(source.status) ? source.status : existing?.status || 'upcoming';
  const link = source.link === undefined ? existing?.link || null : parseReminderLink(source.link);
  return {
    id: existing?.id || makeId('rem'),
    kind,
    title,
    dueAt: due.toISOString(),
    link,
    status,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
    completedAt: typeof source.completedAt === 'string' ? source.completedAt : existing?.completedAt || '',
    dismissedAt: typeof source.dismissedAt === 'string' ? source.dismissedAt : existing?.dismissedAt || '',
    notifiedForDueAt: typeof source.notifiedForDueAt === 'string' ? source.notifiedForDueAt : existing?.notifiedForDueAt || '',
  };
}

async function readRemindersStore() {
  let raw;
  try {
    raw = await readFile(REMINDERS_FILE, 'utf8');
  } catch {
    return { version: 1, reminders: [] };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { version: 1, reminders: [] };
  }
  const reminders = [];
  for (const item of Array.isArray(parsed?.reminders) ? parsed.reminders : []) {
    try {
      reminders.push(normalizeReminder(item, item));
    } catch {
      /* Skip a damaged reminder instead of losing the rest. */
    }
  }
  return { version: 1, reminders };
}

async function writeRemindersStore(store) {
  const temp = `${REMINDERS_FILE}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(temp, `${JSON.stringify({ version: 1, reminders: store.reminders }, null, 2)}\n`, 'utf8');
  await rename(temp, REMINDERS_FILE);
}

function mutateReminders(mutator) {
  const run = remindersQueue.then(async () => {
    const store = await readRemindersStore();
    const result = await mutator(store);
    await writeRemindersStore(store);
    return result;
  });
  remindersQueue = run.catch(() => {});
  return run;
}

function sortedReminders(reminders) {
  const upcoming = reminders
    .filter((reminder) => reminder.status === 'upcoming')
    .sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt));
  const finished = reminders
    .filter((reminder) => reminder.status !== 'upcoming')
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  return [...upcoming, ...finished];
}

async function ensureInitialized() {
  await mkdir(UPLOAD_DIR, { recursive: true });
  await mkdir(BACKUP_DIR, { recursive: true });
  await mkdir(LAUNCHER_MEDIA_DIR, { recursive: true });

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
async function migrateLibraryShape() {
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

async function cleanupOrphanUploads() {
  try {
    const store = await readStore();
    const used = usedImageRefs(store);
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

async function removeUnreferencedImages(paths) {
  if (!paths.length) return;
  const store = await readStore();
  const used = usedImageRefs(store);
  for (const ref of new Set(paths.filter(Boolean))) {
    if (used.has(ref)) continue;
    const name = mediaName(ref);
    if (!name) continue;
    await unlink(path.join(UPLOAD_DIR, name)).catch(() => {});
  }
}

/* ------------------------------------------------------------------ */
/* Normalizers                                                         */
/* ------------------------------------------------------------------ */

function normalizeCollection(input, existing = null, fallbackColor = COLLECTION_COLORS[0]) {
  const now = new Date().toISOString();
  const name = cleanLine(input?.name ?? existing?.name ?? '', 60);
  return {
    id: existing?.id || makeId('col'),
    name,
    description: cleanText(input?.description ?? existing?.description ?? '', 320),
    color:
      cleanColor(input?.color, existing?.color || fallbackColor) ||
      existing?.color ||
      fallbackColor,
    createdAt: existing?.createdAt || validIsoDate(input?.createdAt, now),
  };
}

function normalizeItem(input, collections, existing = null, options = {}) {
  const now = new Date().toISOString();
  const type = ALLOWED_TYPES.has(input?.type) ? input.type : existing?.type || 'thought';
  const note = cleanText(input?.note ?? existing?.note ?? '', 6000);
  const url = normalizeUrl(input?.url ?? existing?.url ?? '');
  let image = cleanMediaPath(input?.image ?? existing?.image ?? null);
  if (image && !mediaExists(image)) image = null;
  const collectionIdRaw = input?.collectionId ?? existing?.collectionId ?? null;
  const collectionId = collections.some((c) => c.id === collectionIdRaw) ? collectionIdRaw : null;
  const dateSaved = validIsoDate(input?.dateSaved ?? existing?.dateSaved, existing?.dateSaved || now);
  let title = cleanLine(input?.title ?? existing?.title ?? '', 180);
  if (!title) title = fallbackTitle(type, note, url);

  return {
    id: existing?.id || makeId('itm'),
    type,
    title,
    note,
    url,
    source: cleanLine(input?.source ?? existing?.source ?? '', 120),
    image,
    imageAlt: cleanLine(input?.imageAlt ?? existing?.imageAlt ?? '', 240),
    backgroundColor:
      input && Object.prototype.hasOwnProperty.call(input, 'backgroundColor')
        ? cleanColor(input.backgroundColor, null)
        : cleanColor(existing?.backgroundColor, existing?.backgroundColor || null),
    tags: cleanTags(input?.tags ?? existing?.tags ?? []),
    collectionId,
    reviewStatus: ALLOWED_STATUSES.has(input?.reviewStatus)
      ? input.reviewStatus
      : existing?.reviewStatus || 'inbox',
    dateSaved,
    createdAt: existing?.createdAt || validIsoDate(input?.createdAt, now),
    updatedAt: now,
    starter: options.preserveStarter ? Boolean(input?.starter ?? existing?.starter) : false,
    pinned: typeof input?.pinned === 'boolean' ? input.pinned : Boolean(existing?.pinned),
    hideSuggestions: Boolean(input?.hideSuggestions ?? existing?.hideSuggestions ?? false),
  };
}

/* ------------------------------------------------------------------ */
/* Link previews                                                       */
/* ------------------------------------------------------------------ */

function isPrivateIp(ip) {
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
    const lower = ip.toLowerCase().split('%')[0];
    if (lower === '::' || lower === '::1') return true;
    if (/^f[cd]/.test(lower) || /^fe[89ab]/.test(lower) || /^ff/.test(lower)) return true;
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIp(mapped[1]);
    return false;
  }
  return true;
}

async function assertPublicUrl(raw) {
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
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error('That address is not public.');
  }
  let addresses;
  if (net.isIP(host)) {
    addresses = [{ address: host }];
  } else {
    try {
      addresses = await dns.lookup(host, { all: true, verbatim: true });
    } catch {
      throw new Error('That site could not be found.');
    }
  }
  if (!addresses.length || addresses.some((entry) => isPrivateIp(entry.address))) {
    throw new Error('That address is not public.');
  }
  return url;
}

async function readBoundedResponseText(response, limit = 2000) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks = [];
  let total = 0;
  try {
    while (total < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      const size = Math.min(value.byteLength, limit - total);
      chunks.push(Buffer.from(value.subarray(0, size)));
      total += size;
      if (size < value.byteLength) break;
    }
    if (total >= limit) await reader.cancel().catch(() => {});
  } catch {
    /* keep whatever part was read */
  }
  return Buffer.concat(chunks).toString('utf8').slice(0, limit);
}

async function fetchPublic(raw, { timeoutMs = 7000, maxBytes = LIMITS.page, accept = 'text/html', headers = {} } = {}) {
  let current = raw;
  let authOrigin = '';
  let stripSensitive = false;
  for (let hop = 0; hop <= 4; hop += 1) {
    const url = await assertPublicUrl(current);
    if (!authOrigin) authOrigin = url.origin;
    if (url.origin !== authOrigin) stripSensitive = true;
    const hopHeaders = { ...headers };
    if (stripSensitive) {
      for (const name of Object.keys(hopHeaders)) {
        const lower = name.toLowerCase();
        if (lower === 'authorization' || lower === 'proxy-authorization' || lower === 'cookie') delete hopHeaders[name];
      }
    }
    let response;
    try {
      response = await fetch(url.href, {
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'user-agent': BROWSER_UA,
          accept,
          'accept-language': 'en-US,en;q=0.9',
          ...hopHeaders,
        },
      });
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw new Error('The site took too long to answer.');
      }
      throw new Error('The site could not be reached.');
    }

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw new Error('The site sent an empty redirect.');
      current = new URL(location, url.href).href;
      continue;
    }
    if (!response.ok) {
      const responseText = await readBoundedResponseText(response, 2000);
      const error = new Error(`The site answered with status ${response.status}.`);
      error.status = response.status;
      error.responseText = responseText;
      throw error;
    }
    const declaredLength = Number(response.headers.get('content-length') || 0);
    if (declaredLength && declaredLength > maxBytes) {
      throw new Error('That page is too large to preview.');
    }
    const reader = response.body?.getReader();
    const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!reader) {
      return { buffer: Buffer.alloc(0), finalUrl: url.href, contentType };
    }
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error('That page is too large to preview.');
      }
      chunks.push(Buffer.from(value));
    }
    return { buffer: Buffer.concat(chunks), finalUrl: url.href, contentType };
  }
  throw new Error('The link redirected too many times.');
}

const NAMED_ENTITIES = {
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

function decodeEntities(text) {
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

function parseAttributes(tag) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match;
  while ((match = re.exec(tag))) {
    attrs[match[1].toLowerCase()] = decodeEntities(match[3] ?? match[4] ?? match[5] ?? '');
  }
  return attrs;
}

function stripTags(html) {
  return decodeEntities(String(html || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function extractPageMetadata(html, finalUrl) {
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

function sniffImageExtension(buffer) {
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

async function downloadPreviewImage(imageUrl, extraHeaders = {}) {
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

async function downloadDiscoveryImage(imageUrl, thumbnailUrl = '') {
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

async function fetchPinterestOEmbed(originalUrl) {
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

function isPinterestHost(host) {
  const clean = String(host || '').toLowerCase();
  return (
    clean === 'pinterest.com' ||
    clean.endsWith('.pinterest.com') ||
    /^pinterest\.[a-z]{2,3}(\.[a-z]{2})?$/.test(clean)
  );
}

async function fetchPreview(rawUrl) {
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

/* ------------------------------------------------------------------ */
/* Discovery: seed interpretation, legal sources, strict relevance         */
/* ------------------------------------------------------------------ */

const DISCOVERY_TTL = 10 * 60 * 1000;
const THUMB_TTL = 60 * 60 * 1000;
const discoveryCache = new Map();
const thumbCache = new Map();

function cachedValue(map, key, ttl) {
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at > ttl) {
    map.delete(key);
    return null;
  }
  return entry.value;
}

function setCachedValue(map, key, value, max = 120) {
  if (map.size >= max) map.delete(map.keys().next().value);
  map.set(key, { value, at: Date.now() });
}

function cleanRemoteImageUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

function thumbnailProxy(url) {
  return `/api/discover/thumb?url=${encodeURIComponent(url)}`;
}

/* ------------------------------------------------------------------ */

const DISCOVERY_PAGE_LIMIT = 18;

function sanitizeImageFeatures(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const number = (value, min, max) => {
    const num = Number(value);
    return Number.isFinite(num) ? Math.round(Math.min(max, Math.max(min, num)) * 1000) / 1000 : null;
  };
  const width = number(raw.width, 1, 30000);
  const height = number(raw.height, 1, 30000);
  const orientation = ['portrait', 'landscape', 'square'].includes(raw.orientation) ? raw.orientation : '';
  return {
    width,
    height,
    aspect: width && height ? Math.round((width / height) * 1000) / 1000 : null,
    orientation,
    saturation: number(raw.saturation, 0, 1),
    brightness: number(raw.brightness, 0, 1),
    contrast: number(raw.contrast, 0, 1),
    monochrome: raw.monochrome === true,
  };
}

function cleanDiscoveryOcr(value) {
  return cleanLine(String(value || '').replace(/\s+/g, ' '), 500);
}

const PINTEREST_API = 'https://api.pinterest.com/v5';

function loadPinterestStored() {
  try {
    const raw = JSON.parse(readFileSync(PINTEREST_CONFIG_FILE, 'utf8'));
    const token = typeof raw?.token === 'string' ? raw.token.trim() : '';
    const country = typeof raw?.country === 'string' ? raw.country.trim().toUpperCase() : '';
    return { token, country: PINTEREST_COUNTRY_CODES.has(country) ? country : '' };
  } catch {
    return { token: '', country: '' };
  }
}

let pinterestStored = loadPinterestStored();
let pinterestVerifiedToken = '';

function pinterestConfig() {
  const envToken = String(process.env.PINTEREST_ACCESS_TOKEN || '').trim();
  const token = envToken || pinterestStored.token;
  /* The environment token is managed by environment variables; a saved token uses its own country. */
  const envCountry = String(process.env.PINTEREST_COUNTRY_CODE || '').trim().toUpperCase();
  const requestedCountry = envToken ? envCountry || 'US' : pinterestStored.country || 'US';
  return {
    token,
    configured: Boolean(token),
    source: envToken ? 'env' : pinterestStored.token ? 'settings' : 'none',
    country: PINTEREST_COUNTRY_CODES.has(requestedCountry) ? requestedCountry : 'US',
  };
}

function pinterestStatus() {
  const config = pinterestConfig();
  return {
    configured: config.configured,
    verified: Boolean(config.token && pinterestVerifiedToken === config.token),
    source: config.source,
    country: config.country,
    storedToken: Boolean(pinterestStored.token),
  };
}

function discoveryEnv() {
  const pinterest = pinterestConfig();
  return {
    UNSPLASH_ACCESS_KEY: String(process.env.UNSPLASH_ACCESS_KEY || '').trim(),
    PINTEREST_ACCESS_TOKEN: pinterest.token,
    PINTEREST_COUNTRY_CODE: pinterest.country,
  };
}

function planSummary(plan) {
  return {
    domain: plan.domain,
    source: plan.source,
    sourceLabel: plan.sourceLabel,
    availableSources: plan.availableSources,
    queries: plan.queries.map((query) => ({ tags: query.tags, label: query.label, kind: query.kind })),
    openverseQuery: plan.openverseQuery,
    options: plan.options || {},
    reasons: plan.reasons,
    topics: plan.topics.map((topic) => ({ label: topic.label, kind: topic.kind, tag: topic.tag || '', confidence: topic.confidence, inferred: topic.inferred === true })),
  };
}

async function fetchSafebooruPosts(queryTags, page) {
  const endpoint = `https://safebooru.org/index.php?page=dapi&s=post&q=index&json=1&limit=50&pid=${Math.max(0, page - 1)}&tags=${encodeURIComponent(queryTags)}`;
  const result = await fetchPublic(endpoint, {
    timeoutMs: 9000,
    maxBytes: 4 * 1024 * 1024,
    accept: 'application/json',
    headers: { referer: 'https://safebooru.org/', origin: 'https://safebooru.org' },
  });
  let data;
  try {
    data = JSON.parse(result.buffer.toString('utf8'));
  } catch {
    throw new Error('Safebooru returned an unreadable response.');
  }
  if (!Array.isArray(data)) return [];
  return data
    .filter((post) => post && Number.isFinite(Number(post.id)))
    .filter((post) => ['safe', 'general'].includes(String(post.rating || '').toLowerCase()))
    .map((post) => {
      const tags = decodeHtml(String(post.tags || '')).split(/\s+/).filter(Boolean);
      const thumbnail = cleanRemoteImageUrl(post.preview_url || post.sample_url || post.file_url || '');
      const full = cleanRemoteImageUrl(post.sample_url || post.file_url || post.preview_url || '');
      const sourceUrl = cleanRemoteImageUrl(decodeHtml(post.source || ''));
      const id = String(post.id);
      return {
        id: `safebooru:${id}`,
        provider: 'safebooru',
        postId: id,
        source: 'Safebooru',
        sourceDetail: `Safebooru post #${id}${post.owner ? ` · uploaded by ${cleanLine(post.owner, 60)}` : ''}`,
        title: '',
        description: '',
        thumbnail: thumbnail ? thumbnailProxy(thumbnail) : '',
        thumbnailUrl: thumbnail,
        imageUrl: full,
        url: `https://safebooru.org/index.php?page=post&s=view&id=${encodeURIComponent(id)}`,
        originalUrl: sourceUrl && sourceUrl !== full ? sourceUrl : '',
        creator: post.owner ? `Uploaded by ${cleanLine(post.owner, 60)}` : '',
        license: 'Fan art · artist keeps all rights',
        width: Number(post.width) || 0,
        height: Number(post.height) || 0,
        tags,
        saved: false,
      };
    })
    .filter((post) => post.thumbnailUrl && post.imageUrl);
}

async function searchOpenverseImages(plan, page) {
  if (!plan.openverseQuery) return [];
  const endpoint = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(
    plan.openverseQuery
  )}&page=${page}&page_size=20&license_type=all-cc&mature=false`;
  const result = await fetchPublic(endpoint, {
    timeoutMs: 8000,
    maxBytes: 3 * 1024 * 1024,
    accept: 'application/json',
  });
  let data;
  try {
    data = JSON.parse(result.buffer.toString('utf8'));
  } catch {
    throw new Error('Openverse returned an unreadable response.');
  }
  const rows = Array.isArray(data?.results) ? data.results : [];
  return rows
    .filter((row) => row && cleanRemoteImageUrl(row.thumbnail) && cleanRemoteImageUrl(row.url || row.thumbnail))
    .map((row) => {
      const relevance = scoreOpenverseRow(row, plan);
      if (relevance.tier === 'drop') return null;
      const thumbnail = cleanRemoteImageUrl(row.thumbnail);
      const full = cleanRemoteImageUrl(row.url || row.thumbnail);
      const landing = cleanRemoteImageUrl(row.foreign_landing_url || row.detail_url || '');
      const tagNames = (Array.isArray(row.tags) ? row.tags : [])
        .map((tag) => cleanLine(typeof tag === 'string' ? tag : tag?.name || '', 40))
        .filter(Boolean);
      const title = cleanLine(decodeHtml(row.title || ''), 160) || tagNames.slice(0, 3).join(', ') || 'Openverse image';
      return {
        id: `openverse:${row.id}`,
        provider: 'openverse',
        title,
        description: tagNames.slice(0, 8).join(', '),
        thumbnail: thumbnailProxy(thumbnail),
        thumbnailUrl: thumbnail,
        imageUrl: full,
        url: landing || full,
        originalUrl: landing || '',
        source: `Openverse${row.source ? ` · ${cleanLine(row.source, 60)}` : ''}`,
        sourceDetail: `Openverse${row.source ? ` · ${cleanLine(row.source, 60)}` : ''}`,
        creator: cleanLine(row.creator || '', 80),
        license: cleanLine([row.license, row.license_version, row.license === 'cc0' || row.license === 'pdm' ? '' : 'CC'].filter(Boolean).join(' '), 60),
        licenseUrl: cleanRemoteImageUrl(row.license_url || ''),
        width: Number(row.width) || 0,
        height: Number(row.height) || 0,
        tags: tagNames,
        saved: false,
        relevance,
        reason: relevance.matched.length ? `Matches ${relevance.matched.join(', ')}` : 'Related topic',
      };
    })
    .filter(Boolean);
}

async function searchUnsplashImages(plan, page) {
  const key = discoveryEnv().UNSPLASH_ACCESS_KEY;
  if (!key || plan.domain !== 'visual-design' || !plan.openverseQuery) return [];
  const endpoint = `https://api.unsplash.com/search/photos?query=${encodeURIComponent(
    plan.openverseQuery
  )}&per_page=20&page=${page}&content_filter=high`;
  const result = await fetchPublic(endpoint, {
    timeoutMs: 8000,
    maxBytes: 3 * 1024 * 1024,
    accept: 'application/json',
    headers: { authorization: `Client-ID ${key}` },
  });
  let data;
  try {
    data = JSON.parse(result.buffer.toString('utf8'));
  } catch {
    throw new Error('Unsplash returned an unreadable response.');
  }
  const rows = Array.isArray(data?.results) ? data.results : [];
  return rows
    .filter((row) => row?.urls?.small && row?.urls?.regular)
    .map((row) => {
      const title = cleanLine(row.alt_description || row.description || '', 160) || 'Unsplash photo';
      const tags = Array.isArray(row.tags) ? row.tags.map((tag) => tag.title || tag).filter(Boolean) : [];
      const relevance = scoreOpenverseRow({ title, tags }, plan);
      if (relevance.tier === 'drop') return null;
      const small = cleanRemoteImageUrl(row.urls.small);
      const regular = cleanRemoteImageUrl(row.urls.regular);
      const landing = cleanRemoteImageUrl(row.links?.html || '');
      return {
        id: `unsplash:${row.id}`,
        provider: 'unsplash',
        title,
        description: tags.slice(0, 8).join(', '),
        thumbnail: thumbnailProxy(small),
        thumbnailUrl: small,
        imageUrl: regular,
        url: landing,
        originalUrl: landing,
        source: `Unsplash · ${cleanLine(row.user?.name || 'Unsplash', 60)}`,
        sourceDetail: 'Unsplash',
        creator: cleanLine(row.user?.name || '', 80),
        license: 'Unsplash License',
        width: Number(row.width) || 0,
        height: Number(row.height) || 0,
        tags,
        saved: false,
        relevance,
        reason: relevance.matched.length ? `Matches ${relevance.matched.join(', ')}` : 'Related topic',
      };
    })
    .filter(Boolean);
}

function pinterestApiErrorInfo(error) {
  let code = '';
  let detail = '';
  try {
    const data = JSON.parse(error?.responseText || '{}');
    const message = data.message || data.error?.message || data.error || data.code || '';
    const extra = data.detail || data.error_description || data.error?.detail || '';
    code = cleanLine(typeof message === 'string' ? message : '', 100);
    detail = cleanLine(typeof extra === 'string' ? extra : '', 220);
  } catch {
    /* Non-JSON error body; the HTTP status still explains the failure. */
  }
  return { code, detail };
}

function pinterestErrorMessage(error) {
  const status = Number(error?.status) || 0;
  const info = pinterestApiErrorInfo(error);
  if (status === 401) {
    return 'Pinterest rejected the access token (401). Check the saved Pinterest token or PINTEREST_ACCESS_TOKEN and that it has pins:read and boards:read scopes.';
  }
  if (status === 429) {
    return 'Pinterest rate limit reached (429). Wait a few minutes and try again.';
  }
  if (/PINNER_DATA_ACCESS_DENIED/i.test(`${info.code} ${info.detail}`)) {
    return 'Pinterest denied Pinner data access (PINNER_DATA_ACCESS_DENIED). A business account or Pinterest approval is needed for this app.';
  }
  if (status === 403) {
    return `Pinterest refused this request (403${info.code ? `: ${info.code}` : ''}). Public Pin search needs approved partner beta access; your own Pins need a token with pins:read and boards:read scopes.`;
  }
  if (status) {
    return `Pinterest answered with status ${status}${info.code ? ` (${info.code})` : ''}${info.detail ? `: ${info.detail}` : ''}.`;
  }
  return 'Pinterest could not be reached right now.';
}

async function fetchPinterestJson(pathAndQuery, token) {
  const endpoint = `${PINTEREST_API}${pathAndQuery}`;
  const result = await fetchPublic(endpoint, {
    timeoutMs: 9000,
    maxBytes: 4 * 1024 * 1024,
    accept: 'application/json',
    headers: { authorization: `Bearer ${token}` },
  });
  let data;
  try {
    data = JSON.parse(result.buffer.toString('utf8') || '{}');
  } catch {
    throw new Error('Pinterest returned an unreadable response.');
  }
  if (!data || typeof data !== 'object') throw new Error('Pinterest returned an unreadable response.');
  return data;
}

function pinterestImages(pin) {
  const media = pin?.media && typeof pin.media === 'object' ? pin.media : {};
  const items = Array.isArray(media.items) ? media.items : [];
  const images =
    media.images && typeof media.images === 'object'
      ? media.images
      : items.find((item) => item && item.images && typeof item.images === 'object')?.images || {};
  const pick = (...keys) => {
    for (const key of keys) {
      const image = images[key];
      const url = cleanRemoteImageUrl(image?.url || image || '');
      if (url) return { url, width: Number(image?.width) || 0, height: Number(image?.height) || 0 };
    }
    return null;
  };
  const thumb = pick('400x300', '600x', '150x150', '1200x');
  const full = pick('1200x', '600x', '400x300', '150x150') || thumb;
  return { thumb, full };
}

function pinterestPinToCandidate(pin, plan, mode) {
  const id = cleanLine(String(pin?.id || ''), 40);
  if (!/^\d+$/.test(id)) return null;
  const relevance = scorePinterestPin(pin, plan);
  if (relevance.tier === 'drop') return null;
  const { thumb, full } = pinterestImages(pin);
  if (!thumb || !full) return null;
  const title = cleanLine(decodeHtml(pin.title || pin.alt_text || ''), 120) || `Pinterest pin #${id}`;
  const description = cleanText(decodeHtml(pin.description || pin.alt_text || ''), 320);
  const pinPage = `https://www.pinterest.com/pin/${id}/`;
  const externalLink = cleanRemoteImageUrl(pin.link || '');
  const creator = pin.board_owner?.username ? `@${cleanLine(pin.board_owner.username, 50)}` : '';
  const tags = relevance.matched.slice(0, 6);
  return {
    id: `pinterest:${id}`,
    provider: 'pinterest',
    postId: id,
    title,
    description,
    thumbnail: thumbnailProxy(thumb.url),
    thumbnailUrl: thumb.url,
    imageUrl: full.url,
    url: pinPage,
    originalUrl: externalLink && externalLink !== pinPage ? externalLink : '',
    source: 'Pinterest',
    sourceDetail: mode === 'partner' ? 'Pinterest · public Pin search (partner API)' : 'Pinterest · your Pins',
    creator,
    license: 'Pinterest Pin · creator keeps all rights',
    width: full.width || thumb.width || 0,
    height: full.height || thumb.height || 0,
    tags,
    saved: false,
    relevance,
    reason: relevance.matched.length ? `Matched ${relevance.matched.join(', ')}` : 'Related Pinterest Pin',
  };
}

async function searchPinterestPins(plan, page, env) {
  const query = plan.openverseQuery || '';
  const token = env.PINTEREST_ACCESS_TOKEN;
  if (!token) {
    throw new Error('Pinterest is not connected. Add a token in Settings → Pinterest or set PINTEREST_ACCESS_TOKEN on the beast server, then try again.');
  }
  if (!query) {
    throw new Error('Add a series, character, or specific topic chip before searching Pinterest.');
  }
  if (page > 1) return { results: [], mode: '', query, hadItems: 0, partnerError: null };

  let mode = 'partner';
  let data;
  let partnerError = null;
  try {
    const endpoint = `/search/partner/pins?term=${encodeURIComponent(query)}&country_code=${encodeURIComponent(
      env.PINTEREST_COUNTRY_CODE || 'US'
    )}&limit=18`;
    data = await fetchPinterestJson(endpoint, token);
  } catch (error) {
    const status = Number(error?.status) || 0;
    if (status === 401 || !(status === 403 || status === 404)) {
      throw new Error(pinterestErrorMessage(error));
    }
    partnerError = error;
    mode = 'own';
    try {
      data = await fetchPinterestJson(`/search/pins?query=${encodeURIComponent(query)}`, token);
    } catch (ownError) {
      const partnerReason =
        Number(partnerError?.status) === 403
          ? 'Pinterest public Pin search is closed or not enabled for this app'
          : 'Pinterest public Pin search is not available';
      throw new Error(`${partnerReason}. Searching your own Pins also failed: ${pinterestErrorMessage(ownError)}`);
    }
  }
  const items = Array.isArray(data?.items) ? data.items : [];
  const results = items.map((pin) => pinterestPinToCandidate(pin, plan, mode)).filter(Boolean);
  return { results, mode, query, hadItems: items.length, partnerError };
}

function dedupeDiscoveryRows(rows) {
  const seen = new Set();
  const result = [];
  for (const row of rows) {
    if (!row) continue;
    const keys = [row.id, row.thumbnailUrl, row.imageUrl, row.url].filter(Boolean);
    if (keys.some((key) => seen.has(key))) continue;
    keys.forEach((key) => seen.add(key));
    result.push(row);
  }
  return result;
}

function finalizeBooruRows(rows, plan) {
  const results = [];
  for (const row of rows) {
    const relevance = scoreBooruPost({ tags: row.tags, rating: 'safe' }, plan);
    if (relevance.tier === 'drop' || relevance.score < 28) continue;
    const humanTags = row.tags.map((tag) => tag.replace(/_/g, ' '));
    const matchedLabels = relevance.matched.length ? relevance.matched : humanTags.slice(0, 2);
    const titleCore = matchedLabels.slice(0, 2).join(' · ');
    results.push({
      ...row,
      title: `${titleCore || 'Fan art'}${row.postId ? ` #${row.postId}` : ''}`,
      description: humanTags.slice(0, 10).join(', '),
      relevance,
      reason: relevance.matched.length ? `Matched ${relevance.matched.join(', ')}` : 'Related fan art',
    });
  }
  return dedupeDiscoveryRows(results).sort((a, b) => b.relevance.score - a.relevance.score || Number(b.postId) - Number(a.postId));
}

async function runDiscoverySearch({ plan, page, forcedSource = '' }) {
  const safePage = Math.min(20, Math.max(1, Math.round(Number(page) || 1)));
  let source = ['safebooru', 'openverse', 'pinterest'].includes(forcedSource) ? forcedSource : plan.source;
  if (source === 'safebooru' && !plan.queries.length) source = 'none';
  if (source === 'openverse' && !plan.openverseQuery) source = 'none';
  if (forcedSource === 'pinterest' && !discoveryEnv().PINTEREST_ACCESS_TOKEN) {
    return {
      provider: 'pinterest',
      providerLabel: 'Pinterest (not connected)',
      queryLabel: '',
      results: [],
      cached: false,
      warning:
        'Pinterest is not connected. Add a token in Settings → Pinterest or set PINTEREST_ACCESS_TOKEN on the beast server, then try again. beast does not scrape Pinterest.',
    };
  }
  if (source === 'pinterest' && !plan.openverseQuery) source = 'none';
  if (source === 'none') {
    return {
      provider: 'none',
      providerLabel: plan.sourceLabel || 'No suitable automatic source',
      queryLabel: '',
      results: [],
      cached: false,
      warning: plan.reasons[0] || 'No suitable free source was matched to these topics.',
    };
  }
  const queryKey = JSON.stringify([
    source,
    safePage,
    plan.queries.map((query) => query.tags),
    plan.openverseQuery,
    plan.topics.map((topic) => `${topic.kind}:${topic.label}`),
    plan.domain,
  ]);
  const cached = cachedValue(discoveryCache, `v2|${queryKey}`, DISCOVERY_TTL);
  if (cached) return { ...cached, cached: true };

  const warnings = [];
  let results = [];
  let provider = source;
  let providerLabel =
    source === 'safebooru'
      ? 'Safebooru'
      : source === 'pinterest'
        ? 'Pinterest'
        : discoveryEnv().UNSPLASH_ACCESS_KEY
          ? 'Openverse + Unsplash'
          : 'Openverse';
  let queryLabel = '';

  if (source === 'safebooru') {
    const attempts = safePage === 1 ? plan.queries : plan.queries.slice(0, 1);
    for (const query of attempts) {
      queryLabel = query.label || query.tags;
      try {
        const posts = await fetchSafebooruPosts(query.tags, safePage);
        const scored = finalizeBooruRows(posts, plan);
        results = dedupeDiscoveryRows([...results, ...scored]);
        if (results.length >= 10) break;
      } catch (error) {
        warnings.push(error?.message || 'Safebooru is unavailable.');
      }
    }
    if (!results.length && !warnings.length) {
      warnings.push(
        `Safebooru had no safe posts that matched “${queryLabel || plan.topics.map((topic) => topic.label).join(', ')}” strongly enough. Remove a chip or try a different character or series.`
      );
    }
  } else if (source === 'openverse') {
    queryLabel = plan.openverseQuery;
    try {
      results = await searchOpenverseImages(plan, safePage);
    } catch (error) {
      warnings.push(error?.message || 'Openverse is unavailable.');
    }
    if (discoveryEnv().UNSPLASH_ACCESS_KEY) {
      try {
        const stock = await searchUnsplashImages(plan, safePage);
        results = dedupeDiscoveryRows([...results, ...stock]);
      } catch (error) {
        warnings.push(error?.message || 'Unsplash is unavailable.');
      }
    }
    if (!results.length && !warnings.length) {
      warnings.push(
        `Openverse returned no CC images that matched “${plan.openverseQuery}” beyond generic keywords. beast dropped unrelated results instead of filling the grid. Try broader or edited topics.`
      );
    }
  } else if (source === 'pinterest') {
    queryLabel = plan.openverseQuery || '';
    try {
      const pin = await searchPinterestPins(plan, safePage, discoveryEnv());
      results = pin.results;
      if (pin.mode === 'own') {
        providerLabel = 'Pinterest (your Pins)';
        if (pin.partnerError) {
          warnings.push('Pinterest public Pin search is not enabled for this token, so beast searched your own Pins instead.');
        }
      } else if (pin.mode === 'partner') {
        providerLabel = 'Pinterest (partner search)';
      }
      if (!results.length && !warnings.length) {
        warnings.push(
          pin.mode === 'own'
            ? `Pinterest searched your own Pins for “${queryLabel}” but found no Pins that matched these topics strongly enough. Public Pin search needs approved partner beta access; add matching Pins on Pinterest or ask Pinterest for access.`
            : `Pinterest returned no Pins that matched “${queryLabel}” strongly enough. Edit the topics and try again.`
        );
      }
    } catch (error) {
      warnings.push(error?.message || 'Pinterest is unavailable right now.');
    }
  }

  results = dedupeDiscoveryRows(results).slice(0, DISCOVERY_PAGE_LIMIT);
  const payload = {
    provider,
    providerLabel,
    queryLabel,
    results,
    warning: warnings[0] || '',
    ...(source === 'pinterest' ? { done: true } : {}),
  };
  if (results.length) setCachedValue(discoveryCache, `v2|${queryKey}`, payload, 80);
  return { ...payload, cached: false };
}

function collectionForItem(item, store) {
  return item?.collectionId
    ? (store.collections || []).find((entry) => entry.id === item.collectionId) || null
    : null;
}

function parseDiscoveryTopics(value) {
  if (Array.isArray(value)) return normalizeTopics(value);
  if (typeof value !== 'string' || !value.trim()) return [];
  const text = value.trim();
  if (text.startsWith('[')) {
    try {
      return normalizeTopics(JSON.parse(text));
    } catch {
      /* fall through to separator parsing */
    }
  }
  return normalizeTopics(text.split(/\s*[|,]\s*/).map((label) => ({ label, kind: 'custom' })));
}

/* ------------------------------------------------------------------ */
/* API routes                                                          */
/* ------------------------------------------------------------------ */

async function handleApi(req, res, url) {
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
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/info') {
      sendJson(res, 200, {
        ok: true,
        version: APP_VERSION,
        dataDir: DATA_DIR,
        libraryFile: LIBRARY_FILE,
        uploadsDir: UPLOAD_DIR,
        backupsDir: BACKUP_DIR,
        launcherFile: LAUNCHER_FILE,
        launcherMediaDir: LAUNCHER_MEDIA_DIR,
        remindersFile: REMINDERS_FILE,
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/reminders') {
      const store = await readRemindersStore();
      sendJson(res, 200, {
        ok: true,
        reminders: sortedReminders(store.reminders),
        now: new Date().toISOString(),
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
      const reminder = normalizeReminder({ ...body, kind, title, dueAt: due.toISOString(), link, status: 'upcoming' });
      await mutateReminders((store) => {
        if (store.reminders.length >= 500) {
          throw new HttpError(400, 'This reminder list is full. Remove an old reminder first.');
        }
        store.reminders.push(reminder);
      });
      sendJson(res, 201, { ok: true, reminder });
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
      const minutes = Math.min(1440, Math.max(1, Math.round(Number(body.minutes) || 10)));
      const updated = await mutateReminders((store) => {
        const reminder = store.reminders.find((item) => item.id === id);
        if (!reminder) throw new HttpError(404, 'That reminder no longer exists.');
        const now = new Date();
        const stamp = now.toISOString();
        if (requestedAction === 'snooze') {
          if (reminder.status !== 'upcoming') throw new HttpError(400, 'Only upcoming reminders can be snoozed.');
          reminder.dueAt = new Date(now.getTime() + minutes * 60 * 1000).toISOString();
          reminder.notifiedForDueAt = '';
          reminder.updatedAt = stamp;
        } else if (requestedAction === 'done') {
          reminder.status = 'completed';
          reminder.completedAt = stamp;
          reminder.dismissedAt = '';
          reminder.updatedAt = stamp;
        } else if (requestedAction === 'dismiss') {
          reminder.status = 'dismissed';
          reminder.dismissedAt = stamp;
          reminder.updatedAt = stamp;
        } else {
          reminder.status = 'upcoming';
          reminder.completedAt = '';
          reminder.dismissedAt = '';
          reminder.notifiedForDueAt = '';
          if (new Date(reminder.dueAt).getTime() <= now.getTime()) {
            reminder.dueAt = new Date(now.getTime() + 10 * 60 * 1000).toISOString();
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
          if (existing.status !== 'upcoming' && (body.dueAt !== undefined || body.link !== undefined)) {
            throw new HttpError(400, 'Reopen this reminder before changing its time or link.');
          }
          let dueAt = existing.dueAt;
          if (body.dueAt !== undefined) {
            const due = new Date(body.dueAt);
            if (typeof body.dueAt !== 'string' || Number.isNaN(due.getTime())) {
              throw new HttpError(400, 'Choose a valid date and time.');
            }
            if (due.getTime() <= Date.now() + 250) {
              throw new HttpError(400, 'Choose a date and time in the future.');
            }
            dueAt = due.toISOString();
          }
          const link = body.link === undefined ? existing.link : parseReminderLink(body.link);
          if (body.link !== undefined && !(await reminderLinkExists(link))) {
            throw new HttpError(400, 'That linked item, shelf, or game no longer exists.');
          }
          const next = normalizeReminder(
            {
              ...existing,
              title: body.title === undefined ? existing.title : body.title,
              dueAt,
              link,
              notifiedForDueAt: dueAt === existing.dueAt ? existing.notifiedForDueAt : '',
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
      const requestedCountry = String(body.country || pinterestStored.country || 'US').trim().toUpperCase();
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
      pinterestStored = next;
      pinterestVerifiedToken = '';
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
      pinterestStored = { token: '', country: '' };
      if (!pinterestConfig().configured) pinterestVerifiedToken = '';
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
        pinterestVerifiedToken = config.token;
        sendJson(res, 200, { ok: true, connected: true, message: 'Pinterest accepted the token.', status: pinterestStatus() });
      } catch (error) {
        if (pinterestVerifiedToken === config.token) pinterestVerifiedToken = '';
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
          current[slot] = { ...current[slot], image };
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
          }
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
          current[slot] = { ...current[slot], image: null };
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
      if (body.shortcuts !== undefined) {
        const checked = validateShortcutMap(body.shortcuts);
        if (!checked.ok) {
          sendError(res, 400, checked.error);
          return;
        }
        body.shortcuts = checked.shortcuts;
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
        sendError(res, 400, 'Choose a type: link, thought, or image.');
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
          sendError(res, 400, 'Choose a type: link, thought, or image.');
          return;
        }
        requireValidDate(body.dateSaved);
        const updated = await mutateStore((store) => {
          const index = store.items.findIndex((item) => item.id === id);
          if (index === -1) throw new HttpError(404, 'That item no longer exists.');
          const existing = store.items[index];
          const next = normalizeItem({ ...existing, ...body }, store.collections, existing);
          next.id = existing.id;
          next.createdAt = existing.createdAt;
          next.starter = false; // An edited starter item is now yours; it is kept when starters are removed.
          store.items[index] = next;
          return next;
        });
        sendJson(res, 200, { ok: true, item: updated });
        return;
      }

      if (method === 'DELETE') {
        const removed = await mutateStore((store) => {
          const index = store.items.findIndex((item) => item.id === id);
          if (index === -1) throw new HttpError(404, 'That item no longer exists.');
          return store.items.splice(index, 1)[0];
        });
        await removeUnreferencedImages([removed.image]);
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
        const updated = await mutateStore((store) => {
          const index = store.collections.findIndex((collection) => collection.id === id);
          if (index === -1) throw new HttpError(404, 'That collection no longer exists.');
          const existing = store.collections[index];
          const name = body.name === undefined ? existing.name : cleanLine(body.name, 60);
          if (!name) throw new HttpError(400, 'Give the collection a name.');
          const next = normalizeCollection({ ...body, name }, existing);
          next.id = existing.id;
          next.createdAt = existing.createdAt;
          store.collections[index] = next;
          return next;
        });
        sendJson(res, 200, { ok: true, collection: updated });
        return;
      }

      if (method === 'DELETE') {
        const result = await mutateStore((store) => {
          const index = store.collections.findIndex((collection) => collection.id === id);
          if (index === -1) throw new HttpError(404, 'That collection no longer exists.');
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
          return { moved };
        });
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
      const store = await readStore();
      const shelf = publicShelf(store);
      const settings = publicSettings(store);
      const images = {};
      const refs = new Set([
        ...store.items.map((item) => item.image).filter(Boolean),
        ...shelf.map((entry) => entry.image).filter(Boolean),
      ]);
      for (const ref of refs) {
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
      const launcherStore = await readLauncherStore();
      const launcherMedia = {};
      for (const entry of launcherStore.entries) {
        for (const ref of [entry.cover, entry.icon]) {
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
            // A missing cover or icon does not stop the backup.
          }
        }
      }
      const remindersStore = await readRemindersStore();
      const backup = {
        app: 'beast',
        version: 1,
        exportedAt: new Date().toISOString(),
        library: { ...store, shelf, settings },
        images,
        launcher: { entries: launcherStore.entries, media: launcherMedia },
        reminders: remindersStore.reminders,
      };
      const filename = `beast-backup-${new Date().toISOString().slice(0, 10)}.json`;
      const body = JSON.stringify(backup);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(body);
      return;
    }

    if (method === 'POST' && pathname === '/api/import') {
      const backup = await readJson(req, LIMITS.import);
      if (
        !BACKUP_APPS.has(backup.app) ||
        backup.version !== 1 ||
        !backup.library ||
        !Array.isArray(backup.library.items) ||
        !Array.isArray(backup.library.collections)
      ) {
        sendError(res, 400, 'This file is not a beast backup.');
        return;
      }

      // The whole import is one queued mutation so the safety copy, imported images,
      // and the library replacement cannot interleave with another write.
      const runImport = mutationQueue.then(async () => {
      await mkdir(BACKUP_DIR, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const safetyName = `library-before-import-${stamp}.json`;
      await copyFile(LIBRARY_FILE, path.join(BACKUP_DIR, safetyName));
      if (existsSync(LAUNCHER_FILE)) {
        await copyFile(LAUNCHER_FILE, path.join(BACKUP_DIR, `launcher-before-import-${stamp}.json`));
      }
      if (existsSync(REMINDERS_FILE)) {
        await copyFile(REMINDERS_FILE, path.join(BACKUP_DIR, `reminders-before-import-${stamp}.json`));
      }

      let importedImages = 0;
      const images = backup.images && typeof backup.images === 'object' ? backup.images : {};
      for (const [rawRef, entry] of Object.entries(images)) {
        const name = mediaName(rawRef);
        if (!name || !entry || typeof entry.data !== 'string') continue;
        let buffer;
        try {
          buffer = Buffer.from(entry.data, 'base64');
        } catch {
          continue;
        }
        if (!buffer.length || buffer.length > LIMITS.upload) continue;
        await writeFile(path.join(UPLOAD_DIR, name), buffer);
        importedImages += 1;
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
          typeof entry.collectionId === 'string'
            ? idMap.get(entry.collectionId) || entry.collectionId
            : null;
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

      const nextStore = {
        version: 1,
        updatedAt: new Date().toISOString(),
        collections: importedCollections,
        items: importedItems,
        shelf: importedShelf,
        settings: importedSettings,
      };
      await writeStore(nextStore);
      let importedLauncher = 0;
      if (backup.launcher && Array.isArray(backup.launcher.entries)) {
        await mkdir(LAUNCHER_MEDIA_DIR, { recursive: true });
        const media = backup.launcher.media && typeof backup.launcher.media === 'object' ? backup.launcher.media : {};
        for (const [rawRef, item] of Object.entries(media)) {
          const name = launcherMediaName(rawRef);
          if (!name || !item || typeof item.data !== 'string') continue;
          let buffer;
          try {
            buffer = Buffer.from(item.data, 'base64');
          } catch {
            continue;
          }
          if (!buffer.length || buffer.length > LIMITS.launcherMedia) continue;
          await writeFile(path.join(LAUNCHER_MEDIA_DIR, name), buffer);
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
        await writeRemindersStore({ reminders });
        importedReminders = reminders.length;
      }
      return {
        items: importedItems.length,
        collections: importedCollections.length,
        images: importedImages,
        launcherEntries: importedLauncher,
        reminders: importedReminders,
        safetyName,
      };
      });
      mutationQueue = runImport.catch(() => {});
      const imported = await runImport;

      sendJson(res, 200, {
        ok: true,
        items: imported.items,
        collections: imported.collections,
        images: imported.images,
        launcherEntries: imported.launcherEntries || 0,
        reminders: imported.reminders || 0,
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
    console.error(`[api] ${method} ${pathname}:`, error);
    sendError(res, 500, 'The local server could not finish that request.');
  }
}

/* ------------------------------------------------------------------ */
/* Static files                                                        */
/* ------------------------------------------------------------------ */

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

async function serveFile(res, filePath, cacheControl, method = 'GET') {
  let info;
  try {
    info = await stat(filePath);
  } catch {
    return false;
  }
  if (!info.isFile()) return false;
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': EXT_MIME[ext] || 'application/octet-stream',
    'Content-Length': info.size,
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  });
  if (method === 'HEAD') {
    res.end();
    return true;
  }
  createReadStream(filePath).pipe(res);
  return true;
}

async function serveStatic(req, res, url) {
  const method = req.method || 'GET';
  const decoded = safeDecode(url.pathname);
  if (decoded === null) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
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
    const served = await serveFile(res, path.join(LAUNCHER_MEDIA_DIR, name), 'public, max-age=86400', method);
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
    const served = await serveFile(res, path.join(UPLOAD_DIR, name), 'public, max-age=86400', method);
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
  const served = await serveFile(res, filePath, cache, method);
  if (!served) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}

/* ------------------------------------------------------------------ */
/* Server                                                              */
/* ------------------------------------------------------------------ */

function hostAllowed(header) {
  if (!header) return false;
  try {
    const hostname = new URL(`http://${header}`).hostname.toLowerCase();
    return ['127.0.0.1', 'localhost', '[::1]', HOST.toLowerCase()].includes(hostname);
  } catch {
    return false;
  }
}

const server = http.createServer(async (req, res) => {
  try {
    if (!hostAllowed(req.headers.host)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Host not allowed');
      return;
    }
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
      res.end('Method not allowed');
      return;
    }
    await serveStatic(req, res, url);
  } catch (error) {
    console.error('[server]', error);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('The local server could not finish that request.');
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`\nPort ${PORT} is already in use. Close the other app or start with another port:\n  PORT=4180 npm start\n`);
    process.exit(1);
  }
  console.error(error);
  process.exit(1);
});

await ensureInitialized();

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  beast is running.');
  console.log(`  Open:     http://${HOST}:${PORT}`);
  console.log(`  Data:     ${LIBRARY_FILE}`);
  console.log(`  Uploads:  ${UPLOAD_DIR}`);
  console.log(`  Backups:  ${BACKUP_DIR}`);
  console.log('');
});

const cleanupTimer = setInterval(cleanupOrphanUploads, 60 * 60 * 1000);
cleanupTimer.unref();
