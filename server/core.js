/* Hera server module: core. Split from server.js; behavior preserved. */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync, readdirSync } from 'node:fs';

import { open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';

import { LABEL_FONTS, LABEL_FONT_DEFAULT } from '../public/js/fonts.js';
import { SHORTCUT_DEFAULTS, normalizeShortcuts, normalizeDisabledShortcuts } from '../public/js/shortcuts.js';

const __dirname = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PUBLIC_DIR = path.join(__dirname, 'public');
export const DATA_DIR = process.env.HERA_DATA_DIR
  ? path.resolve(process.env.HERA_DATA_DIR)
  : process.env.BEAST_DATA_DIR
    ? path.resolve(process.env.BEAST_DATA_DIR)
    : process.env.COMMONPLACE_DATA_DIR
      ? path.resolve(process.env.COMMONPLACE_DATA_DIR)
      : path.join(__dirname, 'data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
export const BACKUP_DIR = path.join(DATA_DIR, 'backups');
export const SNAPSHOT_DIR = path.join(BACKUP_DIR, 'snapshots');
export const IMPORT_STAGING_DIR = path.join(BACKUP_DIR, '.staging');
export const IMPORT_STAGE_TTL_MS = 60 * 60 * 1000;
export const SERVER_STARTED_AT_MS = Date.now();
export const SNAPSHOT_AUTO_KEEP = 7;
export const SNAPSHOT_MANUAL_KEEP = 5;
export const SNAPSHOT_ID_PATTERN = /^(?:auto-\d{4}-\d{2}-\d{2}|manual-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)$/;
export const BUILD_INFO_FILE = path.join(__dirname, 'build-info.json');
export const LIBRARY_FILE = path.join(DATA_DIR, 'library.json');
export const LOCAL_MUSIC_FILE = path.join(DATA_DIR, 'local-music.json');
export const LOCAL_MUSIC_COVER_DIR = path.join(DATA_DIR, 'local-covers');
export const MUSIC_PLAYLISTS_FILE = path.join(DATA_DIR, 'music-playlists.json');
export const MUSIC_PLAYLIST_COVER_DIR = path.join(DATA_DIR, 'playlist-covers');
export const FILES_DIR = path.join(DATA_DIR, 'files');
export const APP_ICON_FILE = path.join(DATA_DIR, 'app-icon.png');
export const PINTEREST_CONFIG_FILE = path.join(DATA_DIR, 'pinterest.json');
export const LAUNCHER_FILE = path.join(DATA_DIR, 'launcher.json');
export const LAUNCHER_MEDIA_DIR = path.join(DATA_DIR, 'launcher-media');
export const REMINDERS_FILE = path.join(DATA_DIR, 'reminders.json');
export const HUB_FILE = path.join(DATA_DIR, 'hub.json');
export const USER_CHANGELOG_FILE = path.join(__dirname, 'USER_CHANGELOG.md');
export const DEVICE_SCAN_SCRIPT = path.join(__dirname, 'device-scan.ps1');
export const APP_VERSION = (() => {
  if (process.env.HERA_VERSION) return process.env.HERA_VERSION;
  try {
    return JSON.parse(readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version || '0.0.0';
  } catch {
    return '0.0.0';
  }
})();
const requestedPort = Number(process.env.PORT);
export const PORT =
  Number.isInteger(requestedPort) && requestedPort > 0 && requestedPort <= 65535 ? requestedPort : 4173;
export const HOST = process.env.HOST || '127.0.0.1';
if (!['127.0.0.1', 'localhost', '::1'].includes(HOST.toLowerCase())) {
  console.error('HOST must be a loopback address: 127.0.0.1, localhost, or ::1.');
  process.exit(1);
}

export const LIMITS = {
  json: 1024 * 1024,
  import: 200 * 1024 * 1024,
  importArchive: 4 * 1024 * 1024 * 1024,
  importUncompressed: 8 * 1024 * 1024 * 1024,
  manifest: 128 * 1024 * 1024,
  upload: 15 * 1024 * 1024,
  fileUpload: 50 * 1024 * 1024,
  launcherMedia: 15 * 1024 * 1024,
  page: 1600 * 1024,
  remoteImage: 6 * 1024 * 1024,
};

export const ALLOWED_TYPES = new Set(['link', 'thought', 'image', 'file']);
export const ALLOWED_STATUSES = new Set(['inbox', 'reviewed']);
export const COLLECTION_COLORS = ['#c98f6f', '#7fa392', '#c9ab6e', '#86a4b8', '#b08fa8', '#6f96a3', '#b59d7f', '#b66f55'];
export const SHELF_SLOTS = 5;
export const CONTEXT_MENU_DEFAULTS = {
  shelf: ['open', 'edit', 'image', 'text', 'resize', 'assign'],
  card: ['open', 'pin', 'move', 'review', 'copy', 'delete', 'background'],
  image: ['open', 'source', 'replace', 'pin', 'move', 'review', 'copy', 'delete'],
  thought: ['open', 'pin', 'move', 'review', 'copy', 'delete', 'background'],
};
export const GLOBAL_SHORTCUT_DEFAULTS = { commandPalette: 'Ctrl+Alt+Space', quickCapture: 'Ctrl+Alt+C' };
export const MODULE_IDS = ['projects', 'workflows', 'devices', 'reminders', 'email', 'games', 'spotify'];
export const MODULE_DEFAULTS = { projects: true, workflows: true, devices: true, reminders: true, email: true, games: true, spotify: true };
export const NAV_PAGE_IDS = ['home', 'library', 'inbox', 'collections', 'projects', 'workflows', 'devices', 'games', 'reminders', 'email', 'spotify'];
export const SPOTIFY_MODES = ['off', 'sdk', 'mock', 'soloist'];
export const NAV_LAYOUT_IDS = ['top', 'side'];
export const SEASONAL_EFFECT_IDS = ['off', 'falling', 'caps', 'both'];
export const BUTTON_STYLE_IDS = ['current', 'experimental'];
export const HOME_PANEL_IDS = ['favorites', 'recent', 'projects', 'reminders', 'games', 'devices'];
export const HOME_PANEL_DEFAULTS = HOME_PANEL_IDS.map((id) => ({ id, visible: true }));
export const GLOBAL_SHORTCUT_PATTERN = /^(?:(?:Ctrl|Alt|Shift|Win)\+){1,3}(?:[A-Z0-9]|Space|Tab|Enter|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Up|Down|Left|Right|F(?:[1-9]|1[0-2]))$/;
export const DEFAULT_SETTINGS = {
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
  shortcutsDisabled: [],
  onboardingSeen: false,
  closeToTray: true,
  launchOnStartup: false,
  reminderSnoozeMinutes: 10,
  globalShortcuts: GLOBAL_SHORTCUT_DEFAULTS,
  modules: MODULE_DEFAULTS,
  homePanels: HOME_PANEL_DEFAULTS,
  navOrder: [...NAV_PAGE_IDS],
  navLayout: 'top',
  hiddenPages: [],
  seasonalEffect: 'falling',
  buttonStyle: 'current',
  steam: { steamId: '' },
  spotify: { mode: 'off', clientId: '', sdkDeviceName: 'hera', deviceName: 'hera', soloistPath: '' },
  privacy: { allowLinkPreviews: true },
};

export function normalizeGlobalShortcutValue(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 60) return fallback;
  const parts = trimmed.split('+').map((part) => part.trim());
  const modifiers = new Set();
  for (const part of parts.slice(0, -1)) {
    const key = part.toLowerCase();
    if (key === 'ctrl' || key === 'control') modifiers.add('Ctrl');
    else if (key === 'alt') modifiers.add('Alt');
    else if (key === 'shift') modifiers.add('Shift');
    else if (key === 'win' || key === 'super' || key === 'meta') modifiers.add('Win');
    else return fallback;
  }
  const keyPart = parts[parts.length - 1] || '';
  const key = keyPart.length === 1 ? keyPart.toUpperCase() : keyPart.charAt(0).toUpperCase() + keyPart.slice(1);
  const order = ['Ctrl', 'Alt', 'Shift', 'Win'];
  const canonical = [...order.filter((item) => modifiers.has(item)), key].join('+');
  return GLOBAL_SHORTCUT_PATTERN.test(canonical) ? canonical : fallback;
}

export function normalizeGlobalShortcuts(raw, fallback = GLOBAL_SHORTCUT_DEFAULTS) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const base = fallback && typeof fallback === 'object' ? fallback : GLOBAL_SHORTCUT_DEFAULTS;
  return {
    commandPalette: normalizeGlobalShortcutValue(source.commandPalette ?? base.commandPalette, GLOBAL_SHORTCUT_DEFAULTS.commandPalette),
    quickCapture: normalizeGlobalShortcutValue(source.quickCapture ?? base.quickCapture, GLOBAL_SHORTCUT_DEFAULTS.quickCapture),
  };
}

export function normalizeModules(raw, fallback = MODULE_DEFAULTS) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const base = fallback && typeof fallback === 'object' ? fallback : MODULE_DEFAULTS;
  const result = {};
  for (const id of MODULE_IDS) {
    result[id] = typeof source[id] === 'boolean' ? source[id] : typeof base[id] === 'boolean' ? base[id] : true;
  }
  return result;
}

export function normalizeHomePanels(raw, fallback = HOME_PANEL_DEFAULTS) {
  const base = Array.isArray(fallback) ? fallback : HOME_PANEL_DEFAULTS;
  const source = Array.isArray(raw) ? raw : base;
  const seen = new Set();
  const result = [];
  for (const item of source) {
    const id = typeof item === 'string' ? item : item?.id;
    if (!HOME_PANEL_IDS.includes(id) || seen.has(id)) continue;
    seen.add(id);
    result.push({ id, visible: item?.visible !== false });
  }
  const baseVisible = new Map(base.map((panel) => [panel.id, panel?.visible !== false]));
  for (const id of HOME_PANEL_IDS) {
    if (!seen.has(id)) result.push({ id, visible: baseVisible.get(id) ?? false });
  }
  return result;
}

export function normalizeNavOrder(raw, fallback = NAV_PAGE_IDS) {
  const base = Array.isArray(fallback) ? fallback : NAV_PAGE_IDS;
  const source = Array.isArray(raw) ? raw : base;
  const seen = new Set();
  const result = [];
  for (const id of source) {
    if (typeof id !== 'string' || !NAV_PAGE_IDS.includes(id) || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  for (const id of NAV_PAGE_IDS) {
    if (!seen.has(id)) result.push(id);
  }
  return result;
}

export function normalizeHiddenPages(raw, fallback = []) {
  const base = Array.isArray(fallback) ? fallback : [];
  const source = Array.isArray(raw) ? raw : base;
  const seen = new Set();
  const result = [];
  for (const id of source) {
    if (typeof id !== 'string' || !NAV_PAGE_IDS.includes(id) || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

export function normalizeChoice(raw, allowed, fallback) {
  return allowed.includes(raw) ? raw : fallback;
}

export function normalizeSteamSettings(raw, fallback = { steamId: '' }) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const base = fallback && typeof fallback === 'object' ? fallback : { steamId: '' };
  const rawId = String(source.steamId ?? base.steamId ?? '').trim();
  return { steamId: /^\d{17}$/.test(rawId) ? rawId : '' };
}

export const SPOTIFY_CLIENT_ID_PATTERN = /^[a-fA-F0-9]{32}$/;

export function normalizeSpotifySettings(raw, fallback = { mode: 'off', clientId: '', sdkDeviceName: 'hera', deviceName: 'hera', soloistPath: '' }) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const base = fallback && typeof fallback === 'object' && !Array.isArray(fallback) ? fallback : {};
  const requestedMode = source.mode ?? base.mode;
  const mode = SPOTIFY_MODES.includes(requestedMode) ? requestedMode : 'off';
  const cleanName = (value) => {
    const name = String(value ?? 'hera').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
    return name.toLowerCase() === 'beast' ? 'hera' : name;
  };
  const rawName = cleanName(source.deviceName ?? base.deviceName ?? 'hera');
  const rawSdkName = cleanName(source.sdkDeviceName ?? base.sdkDeviceName ?? 'hera');
  const rawClientId = String(source.clientId ?? base.clientId ?? '').trim();
  const clientId = SPOTIFY_CLIENT_ID_PATTERN.test(rawClientId) ? rawClientId.toLowerCase() : '';
  const rawPath = String(source.soloistPath ?? base.soloistPath ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 1024);
  return { mode, clientId, sdkDeviceName: rawSdkName || 'hera', deviceName: rawName || 'hera', soloistPath: rawPath };
}

export function normalizePrivacySettings(raw, fallback = { allowLinkPreviews: true }) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const base = fallback && typeof fallback === 'object' ? fallback : { allowLinkPreviews: true };
  const value = source.allowLinkPreviews ?? base.allowLinkPreviews;
  return { allowLinkPreviews: value !== false };
}
export const LAUNCHER_KINDS = new Set(['program', 'shortcut', 'link']);
export const LAUNCHER_LINK_SCHEMES = new Set([
  'http:', 'https:', 'steam:', 'com.epicgames.launcher:', 'uplay:', 'origin:',
  'goggalaxy:', 'battlenet:', 'minecraft:', 'roblox:', 'discord:', 'ms-windows-store:',
]);
export const LAUNCHER_FILE_EXTENSIONS = new Set(['.exe', '.lnk', '.bat', '.cmd', '.url', '.appref-ms', '.com']);
export const LABEL_FONT_IDS = new Set(LABEL_FONTS.map((font) => font.id));
export const SETTING_LIMITS = {
  shelfHeight: { min: 220, max: 1600, step: 10 },
  shelfShare: { min: 15, max: 40, step: 1 },
  reminderSnoozeMinutes: { min: 1, max: 1440, step: 1 },
};
// Legacy app ids stay importable after the rename.
export const BACKUP_APPS = new Set(['hera', 'beast', 'commonplace']);
export const IMAGE_MIME_EXT = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};
export const EXT_MIME = {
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
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  // The official Web Playback SDK loads its script and player frame from sdk.scdn.co.
  "script-src 'self' https://sdk.scdn.co",
  "connect-src 'self'",
  "font-src 'self'",
  "media-src 'self' blob: https://*.scdn.co https://*.spotifycdn.com",
  "frame-src https://sdk.scdn.co",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');
export const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

export class HttpError extends Error {
  constructor(status, message, code = 'HTTP_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
    ...extraHeaders,
  });
  res.end(body);
}

/* ------------------------------------------------------------------ */
/* Build identity and local request security                           */
/* ------------------------------------------------------------------ */

function collectJsFilesSync(rootDir, relativeDir) {
  const files = [];
  let entries;
  try {
    entries = readdirSync(path.join(rootDir, ...relativeDir.split('/')), { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const relative = `${relativeDir}/${entry.name}`;
    if (entry.isDirectory()) files.push(...collectJsFilesSync(rootDir, relative));
    else if (entry.isFile() && entry.name.endsWith('.js')) files.push(relative);
  }
  return files;
}

export function sourceFingerprint(rootDir) {
  const relativeFiles = ['server.js', 'discovery.js', 'backup-archive.js', 'package.json', 'public/index.html'];
  try {
    for (const name of readdirSync(path.join(rootDir, 'server')).filter((entry) => entry.endsWith('.js')).sort()) {
      relativeFiles.push(`server/${name}`);
    }
  } catch {
    /* A partial source tree still gets a fingerprint from the files that exist. */
  }
  const publicDir = path.join(rootDir, 'public');
  try {
    for (const name of readdirSync(publicDir).filter((entry) => entry.endsWith('.css')).sort()) {
      relativeFiles.push(`public/${name}`);
    }
  } catch {
    /* A partial source tree still gets a fingerprint from the files that exist. */
  }
  relativeFiles.push(...collectJsFilesSync(rootDir, 'public/js'));
  const hash = createHash('sha256');
  for (const relative of relativeFiles) {
    hash.update(relative);
    hash.update('\0');
    try {
      hash.update(readFileSync(path.join(rootDir, ...relative.split('/'))));
    } catch {
      hash.update('missing');
    }
    hash.update('\0');
  }
  return hash.digest('hex');
}

export let cachedBuildInfo = null;
export function getBuildInfo() {
  if (cachedBuildInfo) return cachedBuildInfo;
  let packaged = null;
  try {
    packaged = JSON.parse(readFileSync(BUILD_INFO_FILE, 'utf8'));
  } catch {
    packaged = null;
  }
  const sourceHash =
    typeof packaged?.sourceHash === 'string' && /^[a-f0-9]{64}$/.test(packaged.sourceHash)
      ? packaged.sourceHash
      : sourceFingerprint(__dirname);
  const builtAt = typeof packaged?.builtAt === 'string' && !Number.isNaN(Date.parse(packaged.builtAt)) ? packaged.builtAt : '';
  cachedBuildInfo = { builtAt, sourceHash, packaged: Boolean(builtAt) };
  return cachedBuildInfo;
}

export function requestOriginAllowed(req) {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  if (typeof origin !== 'string' || !origin) return false;
  try {
    const parsed = new URL(origin);
    const host = String(req.headers.host || '').toLowerCase();
    return parsed.protocol === 'http:' && parsed.host.toLowerCase() === host;
  } catch {
    return false;
  }
}

export function requestCrossSite(req) {
  return String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site';
}

export function sendError(res, status, message) {
  sendJson(res, status, { ok: false, error: message });
}

export function cleanText(value, max = 4000) {
  if (typeof value !== 'string') return '';
  return value.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim().slice(0, max);
}

export function cleanLine(value, max = 240) {
  return cleanText(value, max).replace(/\s+/g, ' ');
}

export function cleanTags(value) {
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

export function cleanColor(value, fallback = null) {
  if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.trim())) {
    return value.trim().toLowerCase();
  }
  return fallback;
}

export function normalizeUrl(value) {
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

export function validIsoDate(value, fallback) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
}

export function requireValidDate(value) {
  if (value === undefined) return;
  if (typeof value !== 'string' || Number.isNaN(new Date(value).getTime())) {
    throw new HttpError(400, 'That date is not valid.');
  }
}

export function mediaName(value) {
  if (typeof value !== 'string' || !value.startsWith('/media/')) return null;
  const name = value.slice('/media/'.length);
  if (!name || name.includes('..') || !/^[A-Za-z0-9._-]+$/.test(name)) return null;
  return name;
}

export function cleanMediaPath(value) {
  const name = mediaName(value);
  return name ? `/media/${name}` : null;
}

export function mediaExists(value) {
  const name = mediaName(value);
  return Boolean(name && existsSync(path.join(UPLOAD_DIR, name)));
}

export const STORED_FILE_PATTERN = /^[a-f0-9]{32}\.[a-z0-9]{1,10}$/;

export function cleanStoredFileRef(value) {
  return typeof value === 'string' && STORED_FILE_PATTERN.test(value) ? value : null;
}

export function storedFilePath(stored) {
  const name = cleanStoredFileRef(stored);
  return name ? path.join(FILES_DIR, name) : null;
}

export function storedFileMetaPath(stored) {
  const name = cleanStoredFileRef(stored);
  return name ? path.join(FILES_DIR, `${name}.meta.json`) : null;
}

export function storedFileExists(stored) {
  const filePath = storedFilePath(stored);
  return Boolean(filePath && existsSync(filePath));
}

export function sanitizeFileMime(value) {
  const mime = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+(?:\s*;.*)?$/.test(mime) ? mime.slice(0, 120) : 'application/octet-stream';
}

export function cleanDisplayFilename(value) {
  let raw = typeof value === 'string' ? value : '';
  raw = raw.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\\/g, '/');
  raw = raw.split('/').filter((part) => part && part !== '.' && part !== '..').pop() || 'file';
  raw = raw.replace(/[:*?"<>|]/g, '_').slice(0, 180).trim();
  return raw || 'file';
}

export function uploadFilename(value) {
  let raw = typeof value === 'string' ? value.trim() : '';
  try {
    raw = decodeURIComponent(raw);
  } catch {
    /* Keep the raw header text when it is not percent-encoded. */
  }
  return cleanDisplayFilename(raw);
}

export function normalizeStoredFile(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const stored = cleanStoredFileRef(raw.stored);
  if (!stored) return null;
  const size = Number(raw.size);
  return {
    name: cleanDisplayFilename(typeof raw.name === 'string' ? raw.name : stored),
    stored,
    size: Number.isFinite(size) && size >= 0 ? Math.round(size) : 0,
    mimeType: sanitizeFileMime(raw.mimeType),
  };
}

export function fileContentDisposition(name) {
  const fallback = String(name || 'file')
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\]/g, '_')
    .slice(0, 180) || 'file';
  const encoded = encodeURIComponent(String(name || 'file')).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export async function removeUnreferencedStoredFile(stored) {
  const name = cleanStoredFileRef(stored);
  if (!name) return;
  try {
    const store = await readStore();
    if (store.items.some((item) => item.type === 'file' && item.file?.stored === name)) return;
    await unlink(storedFilePath(name)).catch(() => {});
    await unlink(storedFileMetaPath(name)).catch(() => {});
  } catch {
    /* Cleanup must never block a save. */
  }
}

export function cleanShelfImage(value) {
  const ref = cleanMediaPath(value);
  const name = mediaName(ref);
  if (!name || !/^(upload|preview)-/.test(name)) return null;
  return mediaExists(ref) ? ref : null;
}

/** Non-destructive cover crop in normalized source-image coordinates (0..1). */
export function normalizeCoverCrop(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  const x = Number(value.x);
  const y = Number(value.y);
  const w = Number(value.w);
  const h = Number(value.h);
  if (![x, y, w, h].every(Number.isFinite)) return null;
  const width = Math.round(Math.min(1, Math.max(0.05, w)) * 100000) / 100000;
  const height = Math.round(Math.min(1, Math.max(0.05, h)) * 100000) / 100000;
  const left = Math.round(Math.min(1 - width, Math.max(0, x)) * 100000) / 100000;
  const top = Math.round(Math.min(1 - height, Math.max(0, y)) * 100000) / 100000;
  return { x: left, y: top, w: width, h: height };
}

export function normalizeSettings(input, existing = null) {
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
    shortcuts: normalizeShortcuts(
      source.shortcuts && typeof source.shortcuts === 'object' && !Array.isArray(source.shortcuts)
        ? { ...(base.shortcuts || {}), ...source.shortcuts }
        : source.shortcuts ?? base.shortcuts ?? DEFAULT_SETTINGS.shortcuts
    ),
    shortcutsDisabled: normalizeDisabledShortcuts(source.shortcutsDisabled ?? base.shortcutsDisabled ?? DEFAULT_SETTINGS.shortcutsDisabled),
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
    launchOnStartup:
      typeof source.launchOnStartup === 'boolean'
        ? source.launchOnStartup
        : typeof base.launchOnStartup === 'boolean'
          ? base.launchOnStartup
          : DEFAULT_SETTINGS.launchOnStartup,
    reminderSnoozeMinutes: readNumber('reminderSnoozeMinutes'),
    globalShortcuts: normalizeGlobalShortcuts(
      source.globalShortcuts ?? base.globalShortcuts ?? DEFAULT_SETTINGS.globalShortcuts,
      normalizeGlobalShortcuts(base.globalShortcuts ?? DEFAULT_SETTINGS.globalShortcuts)
    ),
    modules: normalizeModules(
      source.modules ?? base.modules ?? DEFAULT_SETTINGS.modules,
      normalizeModules(base.modules ?? DEFAULT_SETTINGS.modules)
    ),
    homePanels: normalizeHomePanels(source.homePanels, base.homePanels ?? DEFAULT_SETTINGS.homePanels),
    navOrder: normalizeNavOrder(source.navOrder ?? base.navOrder ?? DEFAULT_SETTINGS.navOrder),
    navLayout: normalizeChoice(source.navLayout ?? base.navLayout, NAV_LAYOUT_IDS, DEFAULT_SETTINGS.navLayout),
    hiddenPages: normalizeHiddenPages(source.hiddenPages ?? base.hiddenPages ?? DEFAULT_SETTINGS.hiddenPages),
    seasonalEffect: normalizeChoice(
      source.seasonalEffect ?? base.seasonalEffect,
      SEASONAL_EFFECT_IDS,
      DEFAULT_SETTINGS.seasonalEffect
    ),
    buttonStyle: normalizeChoice(source.buttonStyle ?? base.buttonStyle, BUTTON_STYLE_IDS, DEFAULT_SETTINGS.buttonStyle),
    steam: normalizeSteamSettings(source.steam ?? base.steam ?? DEFAULT_SETTINGS.steam),
    spotify: normalizeSpotifySettings(source.spotify ?? base.spotify ?? DEFAULT_SETTINGS.spotify, base.spotify ?? DEFAULT_SETTINGS.spotify),
    privacy: normalizePrivacySettings(source.privacy ?? base.privacy ?? DEFAULT_SETTINGS.privacy),
  };
}

export function publicSettings(store) {
  return normalizeSettings(store?.settings, DEFAULT_SETTINGS);
}

/** One shelf shortcut: an image, a title/subtitle over it, and the collection it opens. */
export function normalizeShelfSlot(entry, collections = []) {
  const raw = typeof entry === 'string' ? { image: entry } : entry && typeof entry === 'object' ? entry : {};
  const image = cleanShelfImage(raw.image ?? null);
  const rawCollectionId = typeof raw.collectionId === 'string' ? raw.collectionId : null;
  const collectionId = collections.some((collection) => collection.id === rawCollectionId)
    ? rawCollectionId
    : null;
  return {
    image,
    coverCrop: normalizeCoverCrop(raw.coverCrop),
    title: cleanLine(raw.title ?? '', 80),
    subtitle: cleanLine(raw.subtitle ?? '', 140),
    collectionId,
  };
}

/** Opening shelf slots: always five entries, each with image, title, subtitle, and collectionId. */
export function publicShelf(store) {
  const raw = Array.isArray(store?.shelf) ? store.shelf : [];
  const collections = Array.isArray(store?.collections) ? store.collections : [];
  return Array.from({ length: SHELF_SLOTS }, (_, index) => normalizeShelfSlot(raw[index], collections));
}

/** Persisted manual order per scope: library plus one list per collection. Missing items are appended newest first. */
export function normalizeItemOrder(raw, store) {
  const items = Array.isArray(store?.items) ? store.items : [];
  const collections = Array.isArray(store?.collections) ? store.collections : [];
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const newestFirst = (a, b) =>
    new Date(b?.dateSaved || b?.createdAt || 0) - new Date(a?.dateSaved || a?.createdAt || 0) ||
    String(a?.id || '').localeCompare(String(b?.id || ''));
  const cleanList = (rawList, allowed) => {
    const list = [];
    const seen = new Set();
    for (const id of Array.isArray(rawList) ? rawList : []) {
      if (typeof id !== 'string' || !allowed.has(id) || seen.has(id)) continue;
      seen.add(id);
      list.push(id);
    }
    return list;
  };
  const libraryAllowed = new Set(items.map((item) => item.id));
  const library = cleanList(source.library, libraryAllowed);
  const librarySeen = new Set(library);
  library.push(...items.filter((item) => !librarySeen.has(item.id)).sort(newestFirst).map((item) => item.id));
  const rawCollections =
    source.collections && typeof source.collections === 'object' && !Array.isArray(source.collections)
      ? source.collections
      : {};
  const collectionsOrder = {};
  for (const collection of collections) {
    if (!collection?.id) continue;
    const colItems = items.filter((item) => item.collectionId === collection.id);
    const allowed = new Set(colItems.map((item) => item.id));
    const list = cleanList(rawCollections[collection.id], allowed);
    const seen = new Set(list);
    list.push(...colItems.filter((item) => !seen.has(item.id)).sort(newestFirst).map((item) => item.id));
    collectionsOrder[collection.id] = list;
  }
  return { library, collections: collectionsOrder };
}

export function usedImageRefs(store, hub = null) {
  const used = new Set(store.items.map((item) => item.image).filter(Boolean));
  for (const entry of publicShelf(store)) if (entry.image) used.add(entry.image);
  for (const collection of store.collections || []) if (collection?.cover) used.add(collection.cover);
  for (const project of hub?.projects || []) if (project?.cover) used.add(project.cover);
  return used;
}

export function makeId(prefix) {
  return `${prefix}_${randomBytes(6).toString('hex')}`;
}

export function titleFromNote(note) {
  const clean = cleanLine(note, 500);
  if (!clean) return 'Untitled thought';
  const words = clean.split(' ');
  let title = words.slice(0, 7).join(' ');
  if (words.length > 7) title = `${title.replace(/[,.;:!?]+$/, '')}…`;
  if (title.length > 72) title = `${title.slice(0, 70).trim()}…`;
  return title;
}

export function fallbackTitle(type, note, url) {
  if (type === 'thought') return titleFromNote(note);
  if (type === 'image') return 'Untitled image';
  if (type === 'file') return 'Untitled file';
  if (type === 'link' && url) {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return 'Untitled link';
    }
  }
  return 'Untitled item';
}

export function isValidId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{3,64}$/.test(value);
}

/* ------------------------------------------------------------------ */
/* Body parsing                                                        */
/* ------------------------------------------------------------------ */

export function readBody(req, limit) {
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

export async function readJson(req, limit = LIMITS.json) {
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

export let mutationQueue = Promise.resolve();

export async function readStore() {
  const raw = await readFile(LIBRARY_FILE, 'utf8');
  const store = JSON.parse(raw);
  if (!Array.isArray(store.items)) store.items = [];
  if (!Array.isArray(store.collections)) store.collections = [];
  if (!Array.isArray(store.shelf)) store.shelf = [];
  return store;
}

export async function writeStore(store) {
  const temp = `${LIBRARY_FILE}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(temp, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
  await rename(temp, LIBRARY_FILE);
}

export function mutateStore(mutator) {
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
/* Normalizers                                                         */
/* ------------------------------------------------------------------ */

export function normalizeCollection(input, existing = null, fallbackColor = COLLECTION_COLORS[0]) {
  const now = new Date().toISOString();
  const name = cleanLine(input?.name ?? existing?.name ?? '', 60);
  const cover = cleanShelfImage(input?.cover ?? existing?.cover ?? null);
  const coverChanged = Boolean(input && Object.prototype.hasOwnProperty.call(input, 'cover') && cover !== (existing?.cover || null));
  const coverCrop = input && Object.prototype.hasOwnProperty.call(input, 'coverCrop')
    ? normalizeCoverCrop(input.coverCrop)
    : coverChanged
      ? null
      : normalizeCoverCrop(existing?.coverCrop);
  return {
    id: existing?.id || makeId('col'),
    name,
    description: cleanText(input?.description ?? existing?.description ?? '', 320),
    color:
      cleanColor(input?.color, existing?.color || fallbackColor) ||
      existing?.color ||
      fallbackColor,
    cover,
    coverCrop,
    createdAt: existing?.createdAt || validIsoDate(input?.createdAt, now),
  };
}

export function normalizeItem(input, collections, existing = null, options = {}) {
  const now = new Date().toISOString();
  const type = ALLOWED_TYPES.has(input?.type) ? input.type : existing?.type || 'thought';
  const note = cleanText(input?.note ?? existing?.note ?? '', 6000);
  const url = normalizeUrl(input?.url ?? existing?.url ?? '');
  let image = cleanMediaPath(input?.image ?? existing?.image ?? null);
  if (image && !mediaExists(image)) image = null;
  const file = type === 'file' ? normalizeStoredFile(input?.file ?? existing?.file ?? null) : null;
  const collectionIdRaw =
    input && Object.prototype.hasOwnProperty.call(input, 'collectionId')
      ? input.collectionId
      : existing?.collectionId ?? null;
  const collectionId = collections.some((c) => c.id === collectionIdRaw) ? collectionIdRaw : null;
  const dateSaved = validIsoDate(input?.dateSaved ?? existing?.dateSaved, existing?.dateSaved || now);
  let title = cleanLine(input?.title ?? existing?.title ?? '', 180);
  if (!title) {
    title =
      type === 'file' && file
        ? cleanLine(file.name.replace(/\.[^.]+$/, '') || file.name, 180) || 'Untitled file'
        : fallbackTitle(type, note, url);
  }

  return {
    id: existing?.id || makeId('itm'),
    type,
    title,
    note,
    url,
    source: cleanLine(input?.source ?? existing?.source ?? '', 120),
    image,
    ...(file ? { file } : {}),
    coverCrop: input && Object.prototype.hasOwnProperty.call(input, 'coverCrop')
      ? normalizeCoverCrop(input.coverCrop)
      : normalizeCoverCrop(existing?.coverCrop),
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

/** Serialize a task with the library store mutation queue. */
export function enqueueStoreTask(task) {
  const run = mutationQueue.then(task);
  mutationQueue = run.catch(() => {});
  return run;
}
