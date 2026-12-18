import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReadStream, existsSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import {
  copyFile,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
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
const SNAPSHOT_DIR = path.join(BACKUP_DIR, 'snapshots');
const SNAPSHOT_AUTO_KEEP = 7;
const SNAPSHOT_MANUAL_KEEP = 5;
const SNAPSHOT_ID_PATTERN = /^(?:auto-\d{4}-\d{2}-\d{2}|manual-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)$/;
const BUILD_INFO_FILE = path.join(__dirname, 'build-info.json');
const LIBRARY_FILE = path.join(DATA_DIR, 'library.json');
const LOCAL_MUSIC_FILE = path.join(DATA_DIR, 'local-music.json');
const LOCAL_MUSIC_COVER_DIR = path.join(DATA_DIR, 'local-covers');
const APP_ICON_FILE = path.join(DATA_DIR, 'app-icon.png');
const PINTEREST_CONFIG_FILE = path.join(DATA_DIR, 'pinterest.json');
const LAUNCHER_FILE = path.join(DATA_DIR, 'launcher.json');
const LAUNCHER_MEDIA_DIR = path.join(DATA_DIR, 'launcher-media');
const REMINDERS_FILE = path.join(DATA_DIR, 'reminders.json');
const HUB_FILE = path.join(DATA_DIR, 'hub.json');
const USER_CHANGELOG_FILE = path.join(__dirname, 'USER_CHANGELOG.md');
const DEVICE_SCAN_SCRIPT = path.join(__dirname, 'device-scan.ps1');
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
if (!['127.0.0.1', 'localhost', '::1'].includes(HOST.toLowerCase())) {
  console.error('HOST must be a loopback address: 127.0.0.1, localhost, or ::1.');
  process.exit(1);
}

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
const GLOBAL_SHORTCUT_DEFAULTS = { commandPalette: 'Ctrl+Alt+Space', quickCapture: 'Ctrl+Alt+C' };
const MODULE_IDS = ['projects', 'workflows', 'devices', 'reminders', 'email', 'games', 'spotify'];
const MODULE_DEFAULTS = { projects: true, workflows: true, devices: true, reminders: true, email: true, games: true, spotify: true };
const NAV_PAGE_IDS = ['home', 'library', 'inbox', 'collections', 'projects', 'workflows', 'devices', 'games', 'reminders', 'email', 'spotify'];
const SPOTIFY_MODES = ['off', 'sdk', 'mock', 'soloist'];
const NAV_LAYOUT_IDS = ['top', 'side'];
const SEASONAL_EFFECT_IDS = ['off', 'falling', 'caps', 'both'];
const BUTTON_STYLE_IDS = ['current', 'experimental'];
const HOME_PANEL_IDS = ['favorites', 'recent', 'projects', 'reminders', 'games', 'devices'];
const HOME_PANEL_DEFAULTS = HOME_PANEL_IDS.map((id) => ({ id, visible: true }));
const GLOBAL_SHORTCUT_PATTERN = /^(?:(?:Ctrl|Alt|Shift|Win)\+){1,3}(?:[A-Z0-9]|Space|Tab|Enter|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Up|Down|Left|Right|F(?:[1-9]|1[0-2]))$/;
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
  launchOnStartup: false,
  globalShortcuts: GLOBAL_SHORTCUT_DEFAULTS,
  modules: MODULE_DEFAULTS,
  homePanels: HOME_PANEL_DEFAULTS,
  navOrder: [...NAV_PAGE_IDS],
  navLayout: 'top',
  hiddenPages: [],
  seasonalEffect: 'falling',
  buttonStyle: 'current',
  steam: { steamId: '' },
  spotify: { mode: 'off', clientId: '', sdkDeviceName: 'beast', deviceName: 'beast', soloistPath: '' },
  privacy: { allowLinkPreviews: true },
};

function normalizeGlobalShortcutValue(value, fallback) {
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

function normalizeGlobalShortcuts(raw, fallback = GLOBAL_SHORTCUT_DEFAULTS) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const base = fallback && typeof fallback === 'object' ? fallback : GLOBAL_SHORTCUT_DEFAULTS;
  return {
    commandPalette: normalizeGlobalShortcutValue(source.commandPalette ?? base.commandPalette, GLOBAL_SHORTCUT_DEFAULTS.commandPalette),
    quickCapture: normalizeGlobalShortcutValue(source.quickCapture ?? base.quickCapture, GLOBAL_SHORTCUT_DEFAULTS.quickCapture),
  };
}

function normalizeModules(raw, fallback = MODULE_DEFAULTS) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const base = fallback && typeof fallback === 'object' ? fallback : MODULE_DEFAULTS;
  const result = {};
  for (const id of MODULE_IDS) {
    result[id] = typeof source[id] === 'boolean' ? source[id] : typeof base[id] === 'boolean' ? base[id] : true;
  }
  return result;
}

function normalizeHomePanels(raw, fallback = HOME_PANEL_DEFAULTS) {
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

function normalizeNavOrder(raw, fallback = NAV_PAGE_IDS) {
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

function normalizeHiddenPages(raw, fallback = []) {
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

function normalizeChoice(raw, allowed, fallback) {
  return allowed.includes(raw) ? raw : fallback;
}

function normalizeSteamSettings(raw, fallback = { steamId: '' }) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const base = fallback && typeof fallback === 'object' ? fallback : { steamId: '' };
  const rawId = String(source.steamId ?? base.steamId ?? '').trim();
  return { steamId: /^\d{17}$/.test(rawId) ? rawId : '' };
}

const SPOTIFY_CLIENT_ID_PATTERN = /^[a-fA-F0-9]{32}$/;

function normalizeSpotifySettings(raw, fallback = { mode: 'off', clientId: '', sdkDeviceName: 'beast', deviceName: 'beast', soloistPath: '' }) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const base = fallback && typeof fallback === 'object' && !Array.isArray(fallback) ? fallback : {};
  const requestedMode = source.mode ?? base.mode;
  const mode = SPOTIFY_MODES.includes(requestedMode) ? requestedMode : 'off';
  const rawName = String(source.deviceName ?? base.deviceName ?? 'beast').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  const rawSdkName = String(source.sdkDeviceName ?? base.sdkDeviceName ?? 'beast').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  const rawClientId = String(source.clientId ?? base.clientId ?? '').trim();
  const clientId = SPOTIFY_CLIENT_ID_PATTERN.test(rawClientId) ? rawClientId.toLowerCase() : '';
  const rawPath = String(source.soloistPath ?? base.soloistPath ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 1024);
  return { mode, clientId, sdkDeviceName: rawSdkName || 'beast', deviceName: rawName || 'beast', soloistPath: rawPath };
}

function normalizePrivacySettings(raw, fallback = { allowLinkPreviews: true }) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const base = fallback && typeof fallback === 'object' ? fallback : { allowLinkPreviews: true };
  const value = source.allowLinkPreviews ?? base.allowLinkPreviews;
  return { allowLinkPreviews: value !== false };
}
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
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
    ...extraHeaders,
  });
  res.end(body);
}

/* ------------------------------------------------------------------ */
/* Build identity and local request security                           */
/* ------------------------------------------------------------------ */

function sourceFingerprint(rootDir) {
  const relativeFiles = ['server.js', 'discovery.js', 'package.json', 'public/index.html'];
  const publicDir = path.join(rootDir, 'public');
  try {
    for (const name of readdirSync(publicDir).filter((entry) => entry.endsWith('.css')).sort()) {
      relativeFiles.push(`public/${name}`);
    }
  } catch {
    /* A partial source tree still gets a fingerprint from the files that exist. */
  }
  try {
    for (const name of readdirSync(path.join(publicDir, 'js')).filter((entry) => entry.endsWith('.js')).sort()) {
      relativeFiles.push(`public/js/${name}`);
    }
  } catch {
    /* The desktop runtime always includes public/js. */
  }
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

let cachedBuildInfo = null;
function getBuildInfo() {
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

function requestOriginAllowed(req) {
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

function requestCrossSite(req) {
  return String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site';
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

/** Non-destructive cover crop in normalized source-image coordinates (0..1). */
function normalizeCoverCrop(value) {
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
    launchOnStartup:
      typeof source.launchOnStartup === 'boolean'
        ? source.launchOnStartup
        : typeof base.launchOnStartup === 'boolean'
          ? base.launchOnStartup
          : DEFAULT_SETTINGS.launchOnStartup,
    globalShortcuts: normalizeGlobalShortcuts(source.globalShortcuts ?? base.globalShortcuts ?? DEFAULT_SETTINGS.globalShortcuts),
    modules: normalizeModules(source.modules ?? base.modules ?? DEFAULT_SETTINGS.modules),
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
    coverCrop: normalizeCoverCrop(raw.coverCrop),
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

/** Persisted manual order per scope: library plus one list per collection. Missing items are appended newest first. */
function normalizeItemOrder(raw, store) {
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

function usedImageRefs(store, hub = null) {
  const used = new Set(store.items.map((item) => item.image).filter(Boolean));
  for (const entry of publicShelf(store)) if (entry.image) used.add(entry.image);
  for (const collection of store.collections || []) if (collection?.cover) used.add(collection.cover);
  for (const project of hub?.projects || []) if (project?.cover) used.add(project.cover);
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

function steamAppIdForTarget(target) {
  const match = /^steam:\/\/rungameid\/(\d+)/i.exec(String(target || ''));
  return match ? match[1] : '';
}

function publicLauncherEntry(entry) {
  return { ...entry, ...launcherTargetStatus(entry), steamAppId: steamAppIdForTarget(entry.target) };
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
  if (!['item', 'shelf', 'launcher', 'project'].includes(type)) {
    throw new HttpError(400, 'Choose a valid linked item, shelf, game, or project.');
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
  if (link.type === 'project') {
    const hub = await readHubStore();
    return hub.projects.some((project) => project.id === link.id);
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

/* ------------------------------------------------------------------ */
/* Projects, workflows, device profiles, devices, Steam, playtime      */
/* ------------------------------------------------------------------ */

let hubQueue = Promise.resolve();
const PROJECT_KINDS = new Set(['project', 'game']);
const WORKFLOW_ACTION_TYPES = new Set(['open_app', 'open_folder', 'open_url']);
const WORKFLOW_APP_EXTENSIONS = new Set(['.exe', '.lnk', '.url', '.appref-ms']);

function runProcess(file, args, timeout = 9000, maxBuffer = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout, maxBuffer, windowsHide: true }, (error, stdout, stderr) => {
      if (error) reject(error);
      else resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function cleanIdList(value, max = 500) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string' || !isValidId(item) || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

function cleanHubPath(value) {
  return cleanText(value, 1024).replace(/^[\"']+|[\"']+$/g, '').trim();
}

function normalizeProject(input, existing = null) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const now = new Date().toISOString();
  const name = cleanLine(source.name ?? existing?.name ?? '', 80);
  if (!name) throw new HttpError(400, 'Give this project a name.');
  const kind = PROJECT_KINDS.has(source.kind) ? source.kind : existing?.kind || 'project';
  const sourceLocations = Array.isArray(source.locations) ? source.locations : existing?.locations || [];
  const locations = [];
  for (const raw of sourceLocations) {
    const filePath = cleanHubPath(raw?.path ?? raw);
    if (!filePath) continue;
    const type = raw?.type === 'folder' ? 'folder' : 'file';
    locations.push({
      id: existing?.locations?.find((item) => item.id === raw?.id)?.id || (isValidId(raw?.id) ? raw.id : makeId('loc')),
      name: cleanLine(raw?.name || path.basename(filePath) || filePath, 120),
      path: filePath,
      type,
    });
    if (locations.length >= 50) break;
  }
  const sourceSteps = Array.isArray(source.nextSteps) ? source.nextSteps : existing?.nextSteps || [];
  const nextSteps = [];
  for (const raw of sourceSteps) {
    const text = cleanLine(typeof raw === 'string' ? raw : raw?.text, 200);
    if (!text) continue;
    nextSteps.push({ id: isValidId(raw?.id) ? raw.id : makeId('step'), text, done: Boolean(raw?.done) });
    if (nextSteps.length >= 50) break;
  }
  const sourceActivity = Array.isArray(source.activity) ? source.activity : existing?.activity || [];
  const activity = [];
  for (const raw of sourceActivity) {
    const text = cleanLine(raw?.text, 200);
    if (!text) continue;
    activity.push({ at: validIsoDate(raw?.at, now), text });
    if (activity.length >= 30) break;
  }
  const gameId = typeof (source.gameId ?? existing?.gameId) === 'string' && isValidId(source.gameId ?? existing?.gameId) ? (source.gameId ?? existing?.gameId) : '';
  const workflowId = typeof (source.workflowId ?? existing?.workflowId) === 'string' && isValidId(source.workflowId ?? existing?.workflowId) ? (source.workflowId ?? existing?.workflowId) : '';
  const cover = cleanShelfImage(source.cover ?? existing?.cover ?? null);
  const coverChanged = Boolean(source.cover !== undefined && cover !== (existing?.cover || null));
  const coverCrop = Object.prototype.hasOwnProperty.call(source, 'coverCrop')
    ? normalizeCoverCrop(source.coverCrop)
    : coverChanged
      ? null
      : normalizeCoverCrop(existing?.coverCrop);
  return {
    id: existing?.id || makeId('prj'),
    name,
    description: cleanText(source.description ?? existing?.description ?? '', 2000),
    color: cleanColor(source.color ?? existing?.color, '#7fa392'),
    cover,
    coverCrop,
    kind,
    gameId,
    itemIds: source.itemIds !== undefined || !existing ? cleanIdList(source.itemIds, 500) : existing.itemIds || [],
    collectionIds: source.collectionIds !== undefined || !existing ? cleanIdList(source.collectionIds, 100) : existing.collectionIds || [],
    launcherIds: source.launcherIds !== undefined || !existing ? cleanIdList(source.launcherIds, 100) : existing.launcherIds || [],
    locations: sourceLocations === (existing?.locations || []) ? existing.locations || [] : locations,
    nextSteps: sourceSteps === (existing?.nextSteps || []) ? existing.nextSteps || [] : nextSteps,
    workflowId,
    activity:
      source.activity === undefined && existing?.activity
        ? existing.activity
        : activity.length
          ? activity
          : [{ at: now, text: existing ? 'Workspace updated' : 'Workspace created' }],
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
}

function normalizeWorkflowAction(raw, existing = null) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const type = WORKFLOW_ACTION_TYPES.has(source.type) ? source.type : '';
  if (!type) throw new HttpError(400, 'Choose a workflow action: open an app or game, open a folder, or open a link.');
  const label = cleanLine(source.label ?? existing?.label ?? '', 100);
  const launcherId = typeof (source.launcherId ?? existing?.launcherId) === 'string' && isValidId(source.launcherId ?? existing?.launcherId) ? (source.launcherId ?? existing?.launcherId) : '';
  let target = cleanHubPath(source.target ?? existing?.target ?? '');
  if (type === 'open_url') {
    target = normalizeUrl(target);
    if (!target) throw new HttpError(400, 'A workflow link must be a valid http or https address.');
  } else if (type === 'open_folder') {
    if (!target || /[\r\n\0]/.test(target)) throw new HttpError(400, 'Choose a folder for this workflow step.');
  } else if (type === 'open_app') {
    if (!target && !launcherId) throw new HttpError(400, 'Choose a game or app for this workflow step.');
    if (!launcherId && target) {
      const isUrl = /^[a-z][a-z0-9+.-]*:/i.test(target) && !/^[a-z]:[\\/]/i.test(target);
      if (isUrl) {
        try {
          const parsed = new URL(target);
          if (!LAUNCHER_LINK_SCHEMES.has(parsed.protocol)) throw new Error('unsupported');
          target = parsed.href;
        } catch {
          throw new HttpError(400, 'Use a supported app shortcut or link. Workflows do not run shell commands.');
        }
      } else {
        const ext = path.extname(target).toLowerCase();
        if (!WORKFLOW_APP_EXTENSIONS.has(ext)) {
          throw new HttpError(400, 'Workflows can open an .exe, .lnk, .url, or .appref-ms, a web link, or a folder. They do not run shell commands.');
        }
      }
    }
  }
  return {
    id: isValidId(source.id) ? source.id : existing?.id || makeId('act'),
    type,
    label,
    target,
    launcherId,
    enabled: source.enabled === undefined ? existing?.enabled !== false : source.enabled !== false,
  };
}

function normalizeWorkflow(input, existing = null) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const now = new Date().toISOString();
  const name = cleanLine(source.name ?? existing?.name ?? '', 80);
  if (!name) throw new HttpError(400, 'Give this workflow a name.');
  const rawActions = Array.isArray(source.actions) ? source.actions : existing?.actions || [];
  const actions = [];
  for (const raw of rawActions) {
    if (actions.length >= 40) break;
    actions.push(normalizeWorkflowAction(raw));
  }
  return {
    id: existing?.id || makeId('wfl'),
    name,
    description: cleanText(source.description ?? existing?.description ?? '', 800),
    enabled: source.enabled === undefined ? existing?.enabled !== false : source.enabled !== false,
    actions,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
}

function normalizeDeviceProfile(input, existing = null) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const now = new Date().toISOString();
  const name = cleanLine(source.name ?? existing?.name ?? '', 80);
  if (!name) throw new HttpError(400, 'Give this device profile a name.');
  const rawAudio = Array.isArray(source.audio) ? source.audio : existing?.audio || [];
  const audio = [];
  for (const raw of rawAudio) {
    const endpointId = cleanLine(raw?.endpointId, 500);
    if (!endpointId) continue;
    const volume = Number(raw?.volume);
    audio.push({
      endpointId,
      name: cleanLine(raw?.name ?? '', 200),
      direction: raw?.direction === 'capture' ? 'capture' : 'render',
      volume: Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 0.5,
      muted: Boolean(raw?.muted),
    });
    if (audio.length >= 40) break;
  }
  return {
    id: existing?.id || makeId('dpr'),
    name,
    audio,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
}

async function readHubStore() {
  let parsed = null;
  try {
    parsed = JSON.parse(await readFile(HUB_FILE, 'utf8'));
  } catch {
    parsed = null;
  }
  const projects = [];
  for (const raw of Array.isArray(parsed?.projects) ? parsed.projects : []) {
    try {
      projects.push(normalizeProject(raw, raw));
    } catch {
      /* skip a damaged project */
    }
  }
  const workflows = [];
  for (const raw of Array.isArray(parsed?.workflows) ? parsed.workflows : []) {
    try {
      workflows.push(normalizeWorkflow(raw, raw));
    } catch {
      /* skip a damaged workflow */
    }
  }
  const deviceProfiles = [];
  for (const raw of Array.isArray(parsed?.deviceProfiles) ? parsed.deviceProfiles : []) {
    try {
      deviceProfiles.push(normalizeDeviceProfile(raw, raw));
    } catch {
      /* skip a damaged device profile */
    }
  }
  return { version: 1, projects, workflows, deviceProfiles };
}

async function writeHubStore(store) {
  await mkdir(DATA_DIR, { recursive: true });
  const temp = `${HUB_FILE}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(
    temp,
    `${JSON.stringify({ version: 1, projects: store.projects, workflows: store.workflows, deviceProfiles: store.deviceProfiles }, null, 2)}\n`,
    'utf8'
  );
  await rename(temp, HUB_FILE);
}

function mutateHub(mutator) {
  const run = hubQueue.then(async () => {
    const store = await readHubStore();
    const result = await mutator(store);
    await writeHubStore(store);
    return result;
  });
  hubQueue = run.catch(() => {});
  return run;
}

let deviceScanCache = { at: 0, data: null };
async function scanPeripheralDevices({ force = false } = {}) {
  if (process.platform !== 'win32') {
    return { supported: false, devices: [], message: 'Device scanning is available on Windows.' };
  }
  if (!force && deviceScanCache.data && Date.now() - deviceScanCache.at < 10000) return deviceScanCache.data;
  if (!existsSync(DEVICE_SCAN_SCRIPT)) {
    return { supported: true, devices: [], error: 'The device scan helper is missing.' };
  }
  try {
    const { stdout } = await runProcess(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', DEVICE_SCAN_SCRIPT],
      12000
    );
    let parsed = [];
    try {
      parsed = JSON.parse(stdout.trim() || '[]');
    } catch {
      parsed = [];
    }
    const list = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
    const devices = list.slice(0, 80).map((item, index) => ({
      id: `dev-${index + 1}`,
      name: cleanLine(item?.name, 160),
      manufacturer: cleanLine(item?.manufacturer, 120),
      deviceClass: cleanLine(item?.deviceClass, 40),
      connection: cleanLine(item?.connection || 'Unknown', 40),
      vendorId: /^[0-9a-f]{4}$/i.test(String(item?.vendorId || '')) ? String(item.vendorId).toLowerCase() : '',
      productId: /^[0-9a-f]{4}$/i.test(String(item?.productId || '')) ? String(item.productId).toLowerCase() : '',
      status: cleanLine(item?.status || 'Present', 40),
    })).filter((item) => item.name);
    const data = { supported: true, devices, scannedAt: new Date().toISOString() };
    deviceScanCache = { at: Date.now(), data };
    return data;
  } catch (error) {
    return { supported: true, devices: [], error: 'Windows did not return the connected device list. Try again.' };
  }
}

async function fetchSteamJson(pathAndQuery) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);
  try {
    const response = await fetch(`https://api.steampowered.com${pathAndQuery}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json', 'User-Agent': 'beast-local' },
    });
    if (!response.ok) {
      const error = new Error(`steam_http_${response.status}`);
      error.steamStatus = response.status;
      throw error;
    }
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchSteamStats({ apiKey, steamId }) {
  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  const id = typeof steamId === 'string' ? steamId.trim() : '';
  if (!/^\d{17}$/.test(id)) throw new HttpError(400, 'Enter your 17-digit SteamID64.');
  if (key.length < 10 || key.length > 200 || /[\s&?]/.test(key)) {
    throw new HttpError(400, 'Enter a valid Steam Web API key.');
  }
  let ownedJson;
  try {
    ownedJson = await fetchSteamJson(
      `/IPlayerService/GetOwnedGames/v1/?key=${encodeURIComponent(key)}&steamid=${id}&include_appinfo=0&include_played_free_games=1`
    );
  } catch (error) {
    const status = error?.steamStatus;
    if (status === 401 || status === 403) {
      throw new HttpError(502, 'Steam rejected that Web API key or the profile is private. Check the key and SteamID64, then try again.');
    }
    throw new HttpError(502, 'Steam did not answer. Check your internet connection and try again.');
  }
  const rawGames = Array.isArray(ownedJson?.response?.games) ? ownedJson.response.games : [];
  const ownedGames = rawGames
    .map((game) => ({
      appid: String(game?.appid || ''),
      playtimeForever: Math.max(0, Number(game?.playtime_forever) || 0),
      playtimeTwoWeeks: Math.max(0, Number(game?.playtime_2weeks) || 0),
      lastPlayed: Math.max(0, Number(game?.rtime_last_played) || 0),
    }))
    .filter((game) => /^\d+$/.test(game.appid))
    .slice(0, 5000);
  const friends = { available: false, reason: '', onlineCount: 0, online: [], playingByAppId: {} };
  try {
    const friendJson = await fetchSteamJson(
      `/ISteamUser/GetFriendList/v1/?key=${encodeURIComponent(key)}&steamid=${id}&relationship=friend`
    );
    const ids = (Array.isArray(friendJson?.friendslist?.friends) ? friendJson.friendslist.friends : [])
      .map((friend) => String(friend?.steamid || ''))
      .filter((steamid) => /^\d{17}$/.test(steamid))
      .slice(0, 100);
    if (ids.length) {
      const summaries = await fetchSteamJson(
        `/ISteamUser/GetPlayerSummaries/v2/?key=${encodeURIComponent(key)}&steamids=${ids.join(',')}`
      );
      const players = Array.isArray(summaries?.response?.players) ? summaries.response.players : [];
      const online = [];
      const playingByAppId = {};
      for (const player of players) {
        const state = Number(player?.personastate) || 0;
        if (state <= 0) continue;
        const gameAppId = player?.gameid ? String(player.gameid) : '';
        online.push({
          name: cleanLine(player?.personaname, 60) || 'Steam friend',
          state,
          gameAppId: /^\d+$/.test(gameAppId) ? gameAppId : '',
          gameName: cleanLine(player?.gameextrainfo, 80),
        });
        if (/^\d+$/.test(gameAppId)) playingByAppId[gameAppId] = (playingByAppId[gameAppId] || 0) + 1;
      }
      online.sort((a, b) => Number(Boolean(b.gameAppId)) - Number(Boolean(a.gameAppId)) || a.name.localeCompare(b.name));
      friends.available = true;
      friends.onlineCount = online.length;
      friends.online = online.slice(0, 24);
      friends.playingByAppId = playingByAppId;
    } else {
      friends.available = true;
      friends.reason = 'No friends were returned by Steam.';
    }
  } catch (error) {
    friends.reason =
      error?.steamStatus === 401 || error?.steamStatus === 403
        ? 'Steam did not provide friends. Your Steam profile or friend list may be private.'
        : 'Steam did not answer the friends request. Friend activity is unavailable right now.';
  }
  return { ok: true, steamId: id, ownedGames, friends, fetchedAt: new Date().toISOString() };
}

/* Beast-tracked playtime: estimate time while a process launched through beast runs. */
const playSessions = new Map();
let playInterval = null;
let playPolling = false;

function normalizeProcessPath(value) {
  return String(value || '').replace(/\//g, '\\').replace(/\\+/g, '\\').replace(/\\+$/, '').toLowerCase();
}

async function resolvePlayMatch(entry) {
  const target = String(entry.target || '');
  if (entry.kind === 'link') {
    const appId = steamAppIdForTarget(target);
    if (!appId || process.platform !== 'win32') return null;
    return resolveSteamGameDir(appId);
  }
  const ext = path.extname(target).toLowerCase();
  if (ext === '.exe') return { type: 'exe', name: path.basename(target).toLowerCase() };
  if (ext === '.lnk' && process.platform === 'win32') {
    try {
      const script = `$w = New-Object -ComObject WScript.Shell; $s = $w.CreateShortcut('${target.replace(/'/g, "''")}'); [Console]::Out.Write($s.TargetPath)`;
      const { stdout } = await runProcess('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], 4000);
      const resolved = stdout.trim();
      if (resolved.toLowerCase().endsWith('.exe')) return { type: 'exe', name: path.basename(resolved).toLowerCase() };
    } catch {
      return null;
    }
  }
  return null;
}

async function resolveSteamGameDir(appId) {
  const roots = new Set();
  for (const key of ['HKCU\\Software\\Valve\\Steam', 'HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'HKLM\\SOFTWARE\\Valve\\Steam']) {
    try {
      const { stdout } = await runProcess('reg.exe', ['query', key, '/v', 'SteamPath'], 3000);
      const match = /SteamPath\s+REG_SZ\s+(.+)/i.exec(stdout);
      if (match) {
        const root = match[1].trim().replace(/^"|"$/g, '');
        if (root) roots.add(root);
      }
    } catch {
      /* keep looking */
    }
  }
  for (const env of ['ProgramFiles(x86)', 'ProgramFiles']) {
    if (process.env[env]) roots.add(path.join(process.env[env], 'Steam'));
  }
  const libraries = new Set();
  for (const root of roots) {
    libraries.add(root);
    for (const rel of ['steamapps/libraryfolders.vdf', 'config/libraryfolders.vdf', 'libraryfolders.vdf']) {
      try {
        const raw = await readFile(path.join(root, rel), 'utf8');
        for (const match of raw.matchAll(/"path"\s+"([^"]+)"/g)) {
          if (match[1]) libraries.add(match[1].replace(/\\\\/g, '\\'));
        }
      } catch {
        /* no library file at this location */
      }
    }
  }
  for (const lib of libraries) {
    try {
      const raw = await readFile(path.join(lib, 'steamapps', `appmanifest_${appId}.acf`), 'utf8');
      const match = /"installdir"\s+"([^"]+)"/i.exec(raw);
      if (match?.[1]) {
        const dir = path.join(lib, 'steamapps', 'common', match[1]);
        if (existsSync(dir)) return { type: 'dir', dir: normalizeProcessPath(dir) };
      }
    } catch {
      /* try the next library */
    }
  }
  return null;
}

async function processSnapshot() {
  if (process.platform !== 'win32') return [];
  const script =
    "Get-Process | ForEach-Object { $p = $null; try { $p = $_.Path } catch {}; [pscustomobject]@{ n = $_.ProcessName; p = $p } } | ConvertTo-Json -Compress";
  try {
    const { stdout } = await runProcess('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], 7000);
    const parsed = JSON.parse(stdout.trim() || '[]');
    const list = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
    return list
      .filter((proc) => proc?.n)
      .map((proc) => ({ name: String(proc.n).toLowerCase(), path: normalizeProcessPath(proc.p || '') }));
  } catch {
    return [];
  }
}

function processMatchesSession(snapshot, match) {
  if (!match) return false;
  if (match.type === 'exe') {
    const wanted = match.name.replace(/\.exe$/i, '');
    return snapshot.some((proc) => proc.name === wanted);
  }
  if (match.type === 'dir') {
    const prefix = `${match.dir}\\`;
    return snapshot.some((proc) => proc.path && proc.path.startsWith(prefix));
  }
  return false;
}

async function finishPlaySession(session, now) {
  playSessions.delete(session.entryId);
  const duration = Math.max(0, session.lastSeenAt - session.firstSeenAt);
  if (duration < 1500) return;
  try {
    await mutateLauncher((store) => {
      const entry = store.entries.find((item) => item.id === session.entryId);
      if (!entry) return;
      entry.playtimeMs = Math.max(0, Math.round(Number(entry.playtimeMs) || 0) + duration);
      entry.lastPlayedAt = new Date(session.lastSeenAt).toISOString();
      entry.updatedAt = new Date(now).toISOString();
    });
  } catch {
    /* playtime estimate is best-effort */
  }
}

async function pollPlaySessions() {
  if (playPolling || !playSessions.size) return;
  playPolling = true;
  try {
    const pending = Array.from(playSessions.values()).filter((session) => session.match);
    if (!pending.length) return;
    const snapshot = await processSnapshot();
    const now = Date.now();
    for (const session of pending) {
      if (!playSessions.has(session.entryId)) continue;
      const running = processMatchesSession(snapshot, session.match);
      if (running) {
        if (!session.firstSeenAt) session.firstSeenAt = now;
        session.lastSeenAt = now;
        session.misses = 0;
      } else if (session.firstSeenAt) {
        session.misses += 1;
        if (session.misses >= 2) await finishPlaySession(session, now);
      } else if (now - session.startedAt > 120000) {
        playSessions.delete(session.entryId);
      }
    }
  } finally {
    playPolling = false;
    if (!playSessions.size && playInterval) {
      clearInterval(playInterval);
      playInterval = null;
    }
  }
}

function startPlaySession(entry) {
  if (!entry?.id || playSessions.has(entry.id)) return;
  const session = {
    entryId: entry.id,
    startedAt: Date.now(),
    match: null,
    firstSeenAt: 0,
    lastSeenAt: 0,
    misses: 0,
  };
  resolvePlayMatch(entry)
    .then((match) => {
      if (!match || !playSessions.has(entry.id)) {
        if (playSessions.has(entry.id)) playSessions.delete(entry.id);
        return;
      }
      session.match = match;
      if (!playInterval) {
        playInterval = setInterval(() => {
          pollPlaySessions().catch(() => {});
        }, 6000);
        playInterval.unref?.();
      }
      setTimeout(() => {
        pollPlaySessions().catch(() => {});
      }, 1500).unref?.();
    })
    .catch(() => {
      playSessions.delete(entry.id);
    });
  playSessions.set(entry.id, session);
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

async function removeUnreferencedImages(paths) {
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

/* ------------------------------------------------------------------ */
/* Normalizers                                                         */
/* ------------------------------------------------------------------ */

function normalizeCollection(input, existing = null, fallbackColor = COLLECTION_COLORS[0]) {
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

function normalizeItem(input, collections, existing = null, options = {}) {
  const now = new Date().toISOString();
  const type = ALLOWED_TYPES.has(input?.type) ? input.type : existing?.type || 'thought';
  const note = cleanText(input?.note ?? existing?.note ?? '', 6000);
  const url = normalizeUrl(input?.url ?? existing?.url ?? '');
  let image = cleanMediaPath(input?.image ?? existing?.image ?? null);
  if (image && !mediaExists(image)) image = null;
  const collectionIdRaw =
    input && Object.prototype.hasOwnProperty.call(input, 'collectionId')
      ? input.collectionId
      : existing?.collectionId ?? null;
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
/* Backup, restore, and rolling snapshots                             */
/* ------------------------------------------------------------------ */

function isValidBackupObject(backup) {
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

async function collectBackupData({ includeMedia = true } = {}) {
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
  const remindersStore = await readRemindersStore();
  const backup = {
    app: 'beast',
    version: 1,
    exportedAt: new Date().toISOString(),
    library: {
      ...store,
      shelf,
      settings,
      itemOrder: normalizeItemOrder(store.itemOrder, store),
    },
    images,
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
  };
}

async function buildBackupPayload() {
  const { backup } = await collectBackupData({ includeMedia: true });
  return backup;
}

function countBackupContents(backup, overrides = {}) {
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
    launcherMedia:
      overrides.launcherMedia ??
      (launcher.media && typeof launcher.media === 'object' ? Object.keys(launcher.media).length : 0),
  };
}

function snapshotMeta(id, backup, sizeBytes, fallbackTime = Date.now()) {
  const kind = id.startsWith('auto-') ? 'auto' : 'manual';
  const createdAt =
    typeof backup?.snapshot?.createdAt === 'string' && !Number.isNaN(Date.parse(backup.snapshot.createdAt))
      ? backup.snapshot.createdAt
      : new Date(fallbackTime).toISOString();
  return { id, kind, createdAt, sizeBytes, counts: countBackupContents(backup) };
}

function snapshotFilePath(id) {
  if (typeof id !== 'string' || !SNAPSHOT_ID_PATTERN.test(id)) {
    throw new HttpError(404, 'That snapshot was not found.');
  }
  return path.join(SNAPSHOT_DIR, `${id}.json`);
}

async function listSnapshots() {
  let names = [];
  try {
    names = await readdir(SNAPSHOT_DIR);
  } catch {
    return [];
  }
  const snapshots = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -5);
    if (!SNAPSHOT_ID_PATTERN.test(id)) continue;
    try {
      const filePath = path.join(SNAPSHOT_DIR, name);
      const info = await stat(filePath);
      const backup = JSON.parse(await readFile(filePath, 'utf8'));
      if (!isValidBackupObject(backup)) continue;
      snapshots.push(snapshotMeta(id, backup, info.size, info.mtimeMs));
    } catch {
      /* Skip a damaged or partial snapshot instead of breaking the list. */
    }
  }
  snapshots.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || b.id.localeCompare(a.id));
  return snapshots;
}

async function readSnapshot(id) {
  const filePath = snapshotFilePath(id);
  let raw;
  let info;
  try {
    [raw, info] = await Promise.all([readFile(filePath, 'utf8'), stat(filePath)]);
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
    throw new HttpError(400, 'That snapshot file is not a valid beast backup.');
  }
  return { backup, meta: snapshotMeta(id, backup, info.size, info.mtimeMs) };
}

async function pruneSnapshots() {
  let names = [];
  try {
    names = await readdir(SNAPSHOT_DIR);
  } catch {
    return;
  }
  const auto = names.filter((name) => /^auto-\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort();
  const manual = names
    .filter((name) => /^manual-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.json$/.test(name))
    .sort();
  for (const name of auto.slice(0, Math.max(0, auto.length - SNAPSHOT_AUTO_KEEP))) {
    await unlink(path.join(SNAPSHOT_DIR, name)).catch(() => {});
  }
  for (const name of manual.slice(0, Math.max(0, manual.length - SNAPSHOT_MANUAL_KEEP))) {
    await unlink(path.join(SNAPSHOT_DIR, name)).catch(() => {});
  }
}

let snapshotQueue = Promise.resolve();
function runSnapshotTask(task) {
  const run = snapshotQueue.then(task);
  snapshotQueue = run.catch(() => {});
  return run;
}

function createSnapshot(kind = 'manual') {
  return runSnapshotTask(async () => {
    if (kind !== 'auto' && kind !== 'manual') throw new HttpError(400, 'Unknown snapshot type.');
    await mkdir(SNAPSHOT_DIR, { recursive: true });
    const now = new Date();
    const iso = now.toISOString();
    const id = kind === 'auto' ? `auto-${iso.slice(0, 10)}` : `manual-${iso.replace(/[:.]/g, '-')}`;
    const filePath = snapshotFilePath(id);
    if (kind === 'auto') {
      try {
        const info = await stat(filePath);
        const backup = JSON.parse(await readFile(filePath, 'utf8'));
        if (info.isFile() && isValidBackupObject(backup)) return snapshotMeta(id, backup, info.size, info.mtimeMs);
      } catch {
        /* The snapshot for today does not exist yet. */
      }
    }
    const backup = await buildBackupPayload();
    backup.snapshot = { id, kind, createdAt: iso };
    const raw = JSON.stringify(backup);
    const temp = `${filePath}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(temp, raw, 'utf8');
    await rename(temp, filePath);
    await pruneSnapshots();
    return snapshotMeta(id, backup, Buffer.byteLength(raw, 'utf8'));
  });
}

async function ensureDailySnapshot() {
  await mkdir(SNAPSHOT_DIR, { recursive: true });
  const id = `auto-${new Date().toISOString().slice(0, 10)}`;
  try {
    if ((await stat(snapshotFilePath(id))).isFile()) return null;
  } catch {
    /* Create today's snapshot below. */
  }
  return createSnapshot('auto');
}

function startSnapshotScheduler() {
  const tick = () => {
    ensureDailySnapshot().catch((error) => console.error('[snapshots]', error?.message || error));
  };
  tick();
  const timer = setInterval(tick, 15 * 60 * 1000);
  timer.unref?.();
}

function indexBackupEntries(list, labelFor) {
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

function diffBackupEntries(currentList, snapshotList, labelFor) {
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

function itemPreviewLabel(item) {
  return item.title || String(item.note || '').trim().slice(0, 48) || 'Untitled item';
}

async function previewSnapshot(meta, backup) {
  const currentData = await collectBackupData({ includeMedia: false });
  const currentBackup = currentData.backup;
  const currentCounts = countBackupContents(currentBackup, {
    images: currentData.imageRefs.length,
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
      images: { added: imageAdded, removed: imageRemoved, current: currentImages.size, snapshot: snapshotImages.size },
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

async function importBackupPayload(backup, { safetyLabel = 'import' } = {}) {
  const label = /^[a-z0-9-]{1,24}$/.test(safetyLabel) ? safetyLabel : 'import';
  const runImport = mutationQueue.then(async () => {
    await mkdir(BACKUP_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safetyName = `library-before-${label}-${stamp}.json`;
    await copyFile(LIBRARY_FILE, path.join(BACKUP_DIR, safetyName));
    for (const [sourcePath, prefix] of [
      [LAUNCHER_FILE, 'launcher'],
      [REMINDERS_FILE, 'reminders'],
      [HUB_FILE, 'hub'],
    ]) {
      if (existsSync(sourcePath)) {
        await copyFile(sourcePath, path.join(BACKUP_DIR, `${prefix}-before-${label}-${stamp}.json`));
      }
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
      await writeHubStore({ projects, workflows, deviceProfiles });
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
      await writeRemindersStore({ reminders });
      importedReminders = reminders.length;
    }
    return {
      items: importedItems.length,
      collections: importedCollections.length,
      images: importedImages,
      launcherEntries: importedLauncher,
      reminders: importedReminders,
      projects: importedProjects,
      workflows: importedWorkflows,
      deviceProfiles: importedDeviceProfiles,
      safetyName,
    };
  });
  mutationQueue = runImport.catch(() => {});
  return runImport;
}

/* ------------------------------------------------------------------ */
/* Spotify prototype: synthetic demo state + cover proxy              */
/* No Spotify account or audio is involved in demo mode.              */
/* ------------------------------------------------------------------ */

const SPOTIFY_COVER_TTL = 60 * 60 * 1000;
const spotifyCoverCache = new Map();
const SPOTIFY_DEMO_TRACKS = [
  { key: 'demo-slow-architecture', name: 'Slow Architecture', artist: 'Sample Ensemble', album: 'Paper Rooms', durationMs: 214000, tone: 0 },
  { key: 'demo-paper-lanterns', name: 'Paper Lanterns', artist: 'North Window', album: 'Quiet Drafts', durationMs: 187000, tone: 1 },
  { key: 'demo-afterglow', name: 'Afterglow', artist: 'Sample Ensemble', album: 'Paper Rooms', durationMs: 243000, tone: 2 },
  { key: 'demo-night-bus', name: 'Night Bus', artist: 'North Window', album: 'Quiet Drafts', durationMs: 201000, tone: 3 },
];

function createSpotifyDemoState() {
  const now = Date.now();
  return {
    order: SPOTIFY_DEMO_TRACKS.map((_, index) => index),
    orderPos: 0,
    status: 'paused',
    position: { position_ms: 36000, timestamp_ms: now, speed: 0 },
    volume: 62,
    is_active: true,
    logged_in: true,
    device_name: 'Beast Demo',
    options: { shuffle: false, repeat: 'off' },
  };
}

let spotifyDemoState = createSpotifyDemoState();

function spotifyDemoEntity(track) {
  const slug = track.key;
  return {
    uri: `spotify:track:${slug}`,
    entity_type: 'track',
    decorations: {
      identity: { name: track.name },
      parent: {
        entity: {
          uri: `spotify:album:${slug}-album`,
          entity_type: 'album',
          decorations: { identity: { name: track.album } },
        },
      },
      creators: [
        {
          entity: {
            uri: `spotify:artist:${slug}-artist`,
            entity_type: 'artist',
            decorations: { identity: { name: track.artist } },
          },
        },
      ],
      playback: { duration_ms: track.durationMs, content_ratings: [] },
    },
    mock: { tone: track.tone, demo: true },
  };
}

function spotifyDemoQueueEntry(track) {
  return { uid: `spotify:track:${track.key}`, source: 'context', item: spotifyDemoEntity(track) };
}

function spotifyDemoCurrent(state) {
  return SPOTIFY_DEMO_TRACKS[state.order[state.orderPos] ?? 0];
}

function spotifyDemoPositionAt(state, now) {
  const track = spotifyDemoCurrent(state);
  const anchor = state.position;
  const elapsed = anchor.speed === 1 ? Math.max(0, now - Number(anchor.timestamp_ms || now)) : 0;
  return Math.max(0, Math.min(track.durationMs, Number(anchor.position_ms || 0) + elapsed * (anchor.speed || 0)));
}

function advanceSpotifyDemo(state, now = Date.now()) {
  if (state.status !== 'playing') return;
  let pos = spotifyDemoPositionAt(state, now);
  let track = spotifyDemoCurrent(state);
  let guard = 0;
  while (pos >= track.durationMs && guard < 120) {
    guard += 1;
    if (state.options.repeat === 'track') {
      pos %= track.durationMs;
      break;
    }
    pos -= track.durationMs;
    state.orderPos = (state.orderPos + 1) % state.order.length;
    track = spotifyDemoCurrent(state);
  }
  state.position = { position_ms: Math.round(pos), timestamp_ms: now, speed: 1 };
}

function spotifyDemoSnapshot(state, now = Date.now()) {
  advanceSpotifyDemo(state, now);
  const track = spotifyDemoCurrent(state);
  const playing = state.status === 'playing';
  const actions = {};
  if (state.is_active) {
    actions[playing ? 'pause' : 'play'] = {};
    actions.skip_next = {};
    actions.skip_prev = {};
    actions.seek = {};
    actions.shuffle = {};
    actions.set_repeat = {};
  } else {
    actions.activate = {};
  }
  const previous = state.order
    .slice(0, state.orderPos)
    .reverse()
    .map((index) => spotifyDemoQueueEntry(SPOTIFY_DEMO_TRACKS[index]));
  const upcoming = state.order
    .slice(state.orderPos + 1)
    .map((index) => spotifyDemoQueueEntry(SPOTIFY_DEMO_TRACKS[index]));
  return {
    status: state.status,
    item: spotifyDemoEntity(track),
    context: {
      uri: 'spotify:playlist:beast-demo-queue',
      entity_type: 'playlist',
      decorations: { identity: { name: 'Beast demo queue' } },
    },
    position: { ...state.position },
    volume: state.volume,
    is_active: state.is_active,
    options: { shuffle: state.options.shuffle, repeat: state.options.repeat, playback_speed: 1, modes: {} },
    available_actions: actions,
    queue: { previous, upcoming },
  };
}

function spotifyDemoPayload() {
  const now = Date.now();
  const state = spotifyDemoSnapshot(spotifyDemoState, now);
  return {
    ok: true,
    backend: 'mock',
    demo: true,
    updatedAt: new Date(now).toISOString(),
    loggedIn: true,
    deviceName: spotifyDemoState.device_name,
    state,
  };
}

function applySpotifyDemoCommand(body) {
  const command = typeof body.command === 'string' ? body.command : '';
  const state = spotifyDemoState;
  const now = Date.now();
  advanceSpotifyDemo(state, now);
  const currentPosition = spotifyDemoPositionAt(state, now);
  const track = spotifyDemoCurrent(state);
  const resetPosition = () => {
    state.position = { position_ms: 0, timestamp_ms: Date.now(), speed: state.status === 'playing' ? 1 : 0 };
  };
  const shuffleOrder = (items) => {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  };

  if (command === 'play') {
    if (body.uri !== undefined) throw new HttpError(400, 'Demo mode does not load external Spotify URIs.');
    state.status = 'playing';
    state.position = { position_ms: Math.round(currentPosition), timestamp_ms: now, speed: 1 };
  } else if (command === 'pause') {
    state.status = 'paused';
    state.position = { position_ms: Math.round(currentPosition), timestamp_ms: now, speed: 0 };
  } else if (command === 'skip_next') {
    state.orderPos = (state.orderPos + 1) % state.order.length;
    resetPosition();
  } else if (command === 'skip_prev') {
    if (currentPosition > 3000) {
      resetPosition();
    } else {
      state.orderPos = (state.orderPos - 1 + state.order.length) % state.order.length;
      resetPosition();
    }
  } else if (command === 'seek') {
    const value = Number(body.positionMs);
    if (!Number.isFinite(value) || value < 0 || value > track.durationMs) {
      throw new HttpError(400, 'Choose a position inside the demo track.');
    }
    state.position = {
      position_ms: Math.round(value),
      timestamp_ms: now,
      speed: state.status === 'playing' ? 1 : 0,
    };
  } else if (command === 'set_volume') {
    const value = Number(body.volume);
    if (!Number.isFinite(value) || value < 0 || value > 100) throw new HttpError(400, 'Volume must be from 0 to 100.');
    state.volume = Math.round(value);
  } else if (command === 'set_shuffle') {
    if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'Shuffle must be on or off.');
    if (body.enabled !== state.options.shuffle) {
      const currentIndex = state.order[state.orderPos] ?? 0;
      if (body.enabled) {
        const others = state.order.filter((index) => index !== currentIndex);
        state.order = [currentIndex, ...shuffleOrder(others)];
        state.orderPos = 0;
      } else {
        state.order = SPOTIFY_DEMO_TRACKS.map((_, index) => index);
        state.orderPos = Math.max(0, state.order.indexOf(currentIndex));
      }
      state.options.shuffle = body.enabled;
    }
  } else if (command === 'set_repeat') {
    if (!['off', 'context', 'track'].includes(body.mode)) throw new HttpError(400, 'Repeat must be off, context, or track.');
    state.options.repeat = body.mode;
  } else if (command === 'activate') {
    state.is_active = true;
  } else if (command === 'deactivate') {
    state.is_active = false;
  } else if (command === 'get_state' || command === 'get_queue') {
    /* Query commands simply return the current demo snapshot. */
  } else {
    throw new HttpError(400, 'That demo command is not supported.');
  }
  advanceSpotifyDemo(state, Date.now());
  return spotifyDemoPayload();
}

function spotifyCoverAllowed(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return host === 'i.scdn.co' || host === 'mosaic.scdn.co' || host.endsWith('.scdn.co') || host.endsWith('.spotifycdn.com');
}

/* ------------------------------------------------------------------ */
/* Local music (user-chosen folders/files only)                        */
/* ------------------------------------------------------------------ */

const LOCAL_AUDIO_TYPES = new Map([
  ['.mp3', 'audio/mpeg'],
  ['.m4a', 'audio/mp4'],
  ['.aac', 'audio/aac'],
  ['.wav', 'audio/wav'],
  ['.flac', 'audio/flac'],
  ['.ogg', 'audio/ogg'],
  ['.oga', 'audio/ogg'],
  ['.opus', 'audio/ogg'],
]);
const LOCAL_MUSIC_MAX_TRACKS = 3000;
const LOCAL_MUSIC_MAX_DEPTH = 12;
const LOCAL_MUSIC_MAX_ENTRIES = 25000;

function localMusicId(filePath) {
  return createHash('sha256').update(path.resolve(filePath).toLowerCase()).digest('hex').slice(0, 24);
}

function normalizeLocalMusic(data) {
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
      const id = localMusicId(entry.path);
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
      });
      if (tracks.length >= 20000) break;
    }
  }
  return { roots, tracks };
}

async function readLocalMusic() {
  try {
    return normalizeLocalMusic(JSON.parse(await readFile(LOCAL_MUSIC_FILE, 'utf8')));
  } catch {
    return { roots: [], tracks: [] };
  }
}

async function writeLocalMusic(store) {
  await mkdir(DATA_DIR, { recursive: true });
  const temp = `${LOCAL_MUSIC_FILE}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(temp, JSON.stringify(store, null, 2), 'utf8');
  await rename(temp, LOCAL_MUSIC_FILE);
}

function localCoverPath(track) {
  const ext = track.coverType === 'image/png' ? 'png' : track.coverType === 'image/webp' ? 'webp' : 'jpg';
  return path.join(LOCAL_MUSIC_COVER_DIR, `${track.id}.${ext}`);
}

function publicLocalTrack(track) {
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
    coverUrl: track.hasCover ? `/api/local-music/${track.id}/cover?v=${track.coverPosition}` : '',
    src: `/api/local-music/${track.id}/audio`,
  };
}

function publicLocalMusic(store) {
  return {
    ok: true,
    roots: store.roots.map((root) => ({ kind: root.kind, label: path.basename(root.path) || root.path, addedAt: root.addedAt })),
    tracks: store.tracks.map(publicLocalTrack),
    formats: [...LOCAL_AUDIO_TYPES.keys()].map((ext) => ext.slice(1).toUpperCase()),
  };
}

function localSyncsafe(buffer, offset) {
  return ((buffer[offset] & 0x7f) << 21) | ((buffer[offset + 1] & 0x7f) << 14) | ((buffer[offset + 2] & 0x7f) << 7) | (buffer[offset + 3] & 0x7f);
}

function decodeId3Text(payload) {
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

async function readId3Tags(filePath) {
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

function parseLocalFilename(filePath) {
  const ext = path.extname(filePath);
  const base = path.basename(filePath, ext).replace(/[_]+/g, ' ').trim();
  const match = base.match(/^(.+?)\s+-\s+(.+)$/);
  if (match) return { artist: cleanLine(match[1], 160), title: cleanLine(match[2], 160) };
  return { artist: '', title: cleanLine(base, 160) };
}

async function makeLocalTrack(filePath, existing) {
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
  };
}

async function scanLocalMusicRoot(rootPath, kind) {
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

async function mergeLocalMusicScan(store, scan) {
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
  const replaced = new Map(nextTracks.map((track) => [track.id, track]));
  const merged = [];
  for (const track of kept) {
    if (!replaced.has(track.id)) merged.push(track);
  }
  merged.push(...nextTracks);
  if (merged.length > LOCAL_MUSIC_MAX_TRACKS) {
    throw new HttpError(400, `Local music is limited to ${LOCAL_MUSIC_MAX_TRACKS} tracks. Remove an import before adding more.`);
  }
  const roots = store.roots.filter((root) => root.path.toLowerCase() !== rootPath);
  roots.push({ ...scan.root, addedAt: store.roots.find((root) => root.path.toLowerCase() === rootPath)?.addedAt || scan.root.addedAt });
  return { roots, tracks: merged };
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
        order: normalizeItemOrder(store.itemOrder, store),
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/order') {
      const body = await readJson(req, LIMITS.json);
      const scope = body.scope;
      if (scope !== 'library' && scope !== 'collection') {
        sendError(res, 400, 'Order scope must be library or collection.');
        return;
      }
      const collectionId = scope === 'collection' ? body.collectionId : null;
      if (scope === 'collection' && (typeof collectionId !== 'string' || !isValidId(collectionId))) {
        sendError(res, 400, 'Choose a valid collection.');
        return;
      }
      if (!Array.isArray(body.order) || body.order.length > 20000) {
        sendError(res, 400, 'Order must be a list of item ids.');
        return;
      }
      const ids = body.order;
      if (ids.some((id) => typeof id !== 'string' || !isValidId(id))) {
        sendError(res, 400, 'Order must contain valid item ids.');
        return;
      }
      if (new Set(ids).size !== ids.length) {
        sendError(res, 400, 'Order must not repeat items.');
        return;
      }
      const saved = await mutateStore((store) => {
        if (scope === 'collection' && !store.collections.some((collection) => collection.id === collectionId)) {
          throw new HttpError(404, 'That collection no longer exists.');
        }
        const expected = new Set(
          scope === 'library'
            ? store.items.map((item) => item.id)
            : store.items.filter((item) => item.collectionId === collectionId).map((item) => item.id)
        );
        if (ids.length !== expected.size || !ids.every((id) => expected.has(id))) {
          throw new HttpError(409, 'Items changed while sorting. Refresh, then try again.');
        }
        const order = normalizeItemOrder(store.itemOrder, store);
        if (scope === 'library') order.library = [...ids];
        else order.collections[collectionId] = [...ids];
        store.itemOrder = normalizeItemOrder(order, store);
        return store.itemOrder;
      });
      sendJson(res, 200, { ok: true, order: saved });
      return;
    }

    if (method === 'GET' && pathname === '/api/info') {
      sendJson(res, 200, {
        ok: true,
        version: APP_VERSION,
        build: getBuildInfo(),
        dataDir: DATA_DIR,
        libraryFile: LIBRARY_FILE,
        uploadsDir: UPLOAD_DIR,
        backupsDir: BACKUP_DIR,
        snapshotsDir: SNAPSHOT_DIR,
        launcherFile: LAUNCHER_FILE,
        launcherMediaDir: LAUNCHER_MEDIA_DIR,
        remindersFile: REMINDERS_FILE,
        hubFile: HUB_FILE,
        updateLogFile: USER_CHANGELOG_FILE,
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/update-log') {
      let content = '';
      try {
        content = await readFile(USER_CHANGELOG_FILE, 'utf8');
      } catch {
        content = '';
      }
      sendJson(res, 200, { ok: true, version: APP_VERSION, content });
      return;
    }

    if (method === 'GET' && pathname === '/api/hub') {
      const hub = await readHubStore();
      sendJson(res, 200, { ok: true, ...hub });
      return;
    }

    if (method === 'POST' && pathname === '/api/projects') {
      const body = await readJson(req, 128 * 1024);
      const project = await mutateHub((hub) => {
        if (hub.projects.length >= 100) throw new HttpError(400, 'You have reached the 100 project limit.');
        const created = normalizeProject(body);
        hub.projects.unshift(created);
        return created;
      });
      sendJson(res, 201, { ok: true, project });
      return;
    }

    const projectMatch = pathname.match(/^\/api\/projects\/([A-Za-z0-9_-]+)$/);
    if (projectMatch) {
      const id = projectMatch[1];
      if (method === 'PATCH') {
        const body = await readJson(req, 128 * 1024);
        let previousCover = null;
        const project = await mutateHub((hub) => {
          const index = hub.projects.findIndex((entry) => entry.id === id);
          if (index === -1) throw new HttpError(404, 'That project no longer exists.');
          const existing = hub.projects[index];
          previousCover = existing.cover || null;
          const merged = { ...existing, ...body };
          if (body.cover !== undefined && body.coverCrop === undefined && body.cover !== existing.cover) merged.coverCrop = null;
          const updated = normalizeProject(merged, existing);
          if (body.activity === undefined) {
            updated.activity = [{ at: new Date().toISOString(), text: 'Workspace updated' }, ...updated.activity].slice(0, 30);
          }
          hub.projects[index] = updated;
          return updated;
        });
        if (previousCover && previousCover !== project.cover) await removeUnreferencedImages([previousCover]);
        sendJson(res, 200, { ok: true, project });
        return;
      }
      if (method === 'DELETE') {
        let removedCover = null;
        await mutateHub((hub) => {
          const index = hub.projects.findIndex((entry) => entry.id === id);
          if (index === -1) throw new HttpError(404, 'That project no longer exists.');
          removedCover = hub.projects[index].cover || null;
          hub.projects.splice(index, 1);
        });
        if (removedCover) await removeUnreferencedImages([removedCover]);
        try {
          const remindersStore = await readRemindersStore();
          let changed = false;
          for (const reminder of remindersStore.reminders) {
            if (reminder.link?.type === 'project' && reminder.link.id === id) {
              reminder.link = null;
              changed = true;
            }
          }
          if (changed) await writeRemindersStore(remindersStore);
        } catch {
          /* the project is gone even if cleaning reminder links failed */
        }
        sendJson(res, 200, { ok: true, id });
        return;
      }
    }

    if (method === 'POST' && pathname === '/api/workflows') {
      const body = await readJson(req, 128 * 1024);
      const workflow = await mutateHub((hub) => {
        if (hub.workflows.length >= 100) throw new HttpError(400, 'You have reached the 100 workflow limit.');
        const created = normalizeWorkflow(body);
        hub.workflows.push(created);
        return created;
      });
      sendJson(res, 201, { ok: true, workflow });
      return;
    }

    if (method === 'POST' && pathname === '/api/workflows/reorder') {
      const body = await readJson(req, 32 * 1024);
      if (!Array.isArray(body.order)) {
        sendError(res, 400, 'Workflow order must be a list.');
        return;
      }
      const workflows = await mutateHub((hub) => {
        const byId = new Map(hub.workflows.map((workflow) => [workflow.id, workflow]));
        const ordered = [];
        for (const id of body.order) {
          if (typeof id === 'string' && byId.has(id)) {
            ordered.push(byId.get(id));
            byId.delete(id);
          }
        }
        for (const workflow of hub.workflows) if (byId.has(workflow.id)) ordered.push(workflow);
        hub.workflows = ordered;
        return hub.workflows;
      });
      sendJson(res, 200, { ok: true, workflows });
      return;
    }

    const workflowMatch = pathname.match(/^\/api\/workflows\/([A-Za-z0-9_-]+)$/);
    if (workflowMatch) {
      const id = workflowMatch[1];
      if (method === 'PATCH') {
        const body = await readJson(req, 128 * 1024);
        const workflow = await mutateHub((hub) => {
          const index = hub.workflows.findIndex((entry) => entry.id === id);
          if (index === -1) throw new HttpError(404, 'That workflow no longer exists.');
          const existing = hub.workflows[index];
          const updated = normalizeWorkflow({ ...existing, ...body }, existing);
          hub.workflows[index] = updated;
          return updated;
        });
        sendJson(res, 200, { ok: true, workflow });
        return;
      }
      if (method === 'DELETE') {
        await mutateHub((hub) => {
          const index = hub.workflows.findIndex((entry) => entry.id === id);
          if (index === -1) throw new HttpError(404, 'That workflow no longer exists.');
          hub.workflows.splice(index, 1);
          for (const project of hub.projects) if (project.workflowId === id) project.workflowId = '';
        });
        sendJson(res, 200, { ok: true, id });
        return;
      }
    }

    if (method === 'POST' && pathname === '/api/device-profiles') {
      const body = await readJson(req, 128 * 1024);
      const profile = await mutateHub((hub) => {
        if (hub.deviceProfiles.length >= 20) throw new HttpError(400, 'You have reached the 20 device profile limit.');
        const created = normalizeDeviceProfile(body);
        hub.deviceProfiles.unshift(created);
        return created;
      });
      sendJson(res, 201, { ok: true, profile });
      return;
    }

    const deviceProfileMatch = pathname.match(/^\/api\/device-profiles\/([A-Za-z0-9_-]+)$/);
    if (deviceProfileMatch) {
      const id = deviceProfileMatch[1];
      if (method === 'PATCH') {
        const body = await readJson(req, 128 * 1024);
        const profile = await mutateHub((hub) => {
          const index = hub.deviceProfiles.findIndex((entry) => entry.id === id);
          if (index === -1) throw new HttpError(404, 'That device profile no longer exists.');
          const existing = hub.deviceProfiles[index];
          const updated = normalizeDeviceProfile({ ...existing, ...body }, existing);
          hub.deviceProfiles[index] = updated;
          return updated;
        });
        sendJson(res, 200, { ok: true, profile });
        return;
      }
      if (method === 'DELETE') {
        await mutateHub((hub) => {
          const index = hub.deviceProfiles.findIndex((entry) => entry.id === id);
          if (index === -1) throw new HttpError(404, 'That device profile no longer exists.');
          hub.deviceProfiles.splice(index, 1);
        });
        sendJson(res, 200, { ok: true, id });
        return;
      }
    }

    if (method === 'GET' && pathname === '/api/devices') {
      const force = url.searchParams.get('refresh') === '1';
      const result = await scanPeripheralDevices({ force });
      sendJson(res, 200, { ok: true, ...result });
      return;
    }

    if (method === 'POST' && pathname === '/api/steam/stats') {
      const body = await readJson(req, 32 * 1024);
      const result = await fetchSteamStats({ apiKey: body.apiKey, steamId: body.steamId });
      sendJson(res, 200, result);
      return;
    }

    if (method === 'GET' && pathname === '/api/spotify/mock') {
      sendJson(res, 200, spotifyDemoPayload());
      return;
    }

    if (method === 'POST' && pathname === '/api/spotify/mock/command') {
      const body = await readJson(req, 16 * 1024);
      sendJson(res, 200, applySpotifyDemoCommand(body));
      return;
    }

    if (method === 'GET' && pathname === '/api/local-music') {
      sendJson(res, 200, publicLocalMusic(await readLocalMusic()));
      return;
    }

    if (method === 'POST' && pathname === '/api/local-music/add') {
      const body = await readJson(req, 8 * 1024);
      const rawPath = cleanText(body.path, 2048);
      if (!rawPath) {
        sendError(res, 400, 'Choose a folder or audio file.');
        return;
      }
      const store = await readLocalMusic();
      const kind = body.kind === 'file' ? 'file' : body.kind === 'folder' ? 'folder' : null;
      const scan = await scanLocalMusicRoot(rawPath, kind);
      const next = await mergeLocalMusicScan(store, scan);
      await writeLocalMusic(next);
      sendJson(res, 200, { ...publicLocalMusic(next), added: scan.files.length });
      return;
    }

    if (method === 'POST' && pathname === '/api/local-music/rescan') {
      const store = await readLocalMusic();
      let next = store;
      for (const root of store.roots) {
        try {
          const scan = await scanLocalMusicRoot(root.path, root.kind);
          scan.root.addedAt = root.addedAt;
          next = await mergeLocalMusicScan(next, scan);
        } catch {
          next = { ...next, tracks: next.tracks.filter((track) => {
            const file = track.path.toLowerCase();
            const rootPath = root.path.toLowerCase();
            return root.kind === 'file' ? file !== rootPath : !(file === rootPath || file.startsWith(rootPath + path.sep));
          }) };
        }
      }
      await writeLocalMusic(next);
      sendJson(res, 200, publicLocalMusic(next));
      return;
    }

    const localMusicMediaMatch = pathname.match(/^\/api\/local-music\/([a-f0-9]{24})\/(cover|audio)$/);
    if ((method === 'GET' || method === 'HEAD') && localMusicMediaMatch) {
      const [, id, media] = localMusicMediaMatch;
      const store = await readLocalMusic();
      const track = store.tracks.find((entry) => entry.id === id);
      if (!track) {
        sendError(res, 404, 'That local track is no longer in your library.');
        return;
      }
      if (media === 'cover') {
        if (!track.hasCover) {
          sendError(res, 404, 'No custom cover is saved for that track.');
          return;
        }
        let data;
        try {
          data = await readFile(localCoverPath(track));
        } catch {
          sendError(res, 404, 'No custom cover is saved for that track.');
          return;
        }
        res.writeHead(200, {
          'Content-Type': track.coverType,
          'Content-Length': data.length,
          'Cache-Control': 'private, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Cross-Origin-Resource-Policy': 'same-origin',
        });
        res.end(method === 'HEAD' ? undefined : data);
        return;
      }
      const info = await stat(track.path).catch(() => null);
      if (!info?.isFile()) {
        sendError(res, 404, 'The local file is no longer available at its saved location.');
        return;
      }
      const contentType = LOCAL_AUDIO_TYPES.get(track.ext) || 'application/octet-stream';
      const range = req.headers.range;
      let start = 0;
      let end = info.size - 1;
      let status = 200;
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
        if (!match) {
          res.writeHead(416, { 'Content-Range': `bytes */${info.size}` });
          res.end();
          return;
        }
        start = match[1] ? Number(match[1]) : 0;
        end = match[2] ? Number(match[2]) : info.size - 1;
        if (!match[1] && match[2]) {
          start = Math.max(0, info.size - Number(match[2]));
          end = info.size - 1;
        }
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= info.size) {
          res.writeHead(416, { 'Content-Range': `bytes */${info.size}` });
          res.end();
          return;
        }
        end = Math.min(end, info.size - 1);
        status = 206;
      }
      const headers = {
        'Content-Type': contentType,
        'Content-Length': end - start + 1,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Cross-Origin-Resource-Policy': 'same-origin',
      };
      if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
      res.writeHead(status, headers);
      if (method === 'HEAD') {
        res.end();
        return;
      }
      const stream = createReadStream(track.path, { start, end });
      stream.on('error', () => {
        if (!res.headersSent) sendError(res, 500, 'That local file could not be read.');
        else res.destroy();
      });
      stream.pipe(res);
      return;
    }

    const localCoverMatch = pathname.match(/^\/api\/local-music\/([a-f0-9]{24})\/cover$/);
    if (method === 'POST' && localCoverMatch) {
      const id = localCoverMatch[1];
      const body = await readJson(req, 2 * 1024 * 1024);
      const store = await readLocalMusic();
      const track = store.tracks.find((entry) => entry.id === id);
      if (!track) {
        sendError(res, 404, 'That local track is no longer in your library.');
        return;
      }
      const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(body.dataUrl || ''));
      if (!match) {
        sendError(res, 400, 'Choose a PNG, JPEG, or WebP cover image.');
        return;
      }
      const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
      if (!buffer.length || buffer.length > 900 * 1024) {
        sendError(res, 400, 'That cover image is too large after cropping. Choose a smaller image.');
        return;
      }
      const coverType = match[1] === 'png' ? 'image/png' : match[1] === 'webp' ? 'image/webp' : 'image/jpeg';
      const previousPath = localCoverPath(track);
      track.coverType = coverType;
      const nextPath = localCoverPath(track);
      track.coverPosition = Number.isFinite(Number(body.position)) ? Math.max(0, Math.min(100, Math.round(Number(body.position)))) : track.coverPosition;
      await mkdir(LOCAL_MUSIC_COVER_DIR, { recursive: true });
      if (previousPath !== nextPath) await unlink(previousPath).catch(() => {});
      await writeFile(nextPath, buffer);
      track.hasCover = true;
      await writeLocalMusic(store);
      sendJson(res, 200, { ok: true, track: publicLocalTrack(track) });
      return;
    }

    if (method === 'GET' && pathname === '/api/spotify/cover') {
      const target = cleanRemoteImageUrl(url.searchParams.get('url') || '');
      if (!target) {
        sendError(res, 400, 'That image address is not valid.');
        return;
      }
      let parsed;
      try {
        parsed = new URL(target);
      } catch {
        sendError(res, 400, 'That image address is not valid.');
        return;
      }
      if (parsed.protocol !== 'https:' || !spotifyCoverAllowed(parsed.hostname)) {
        sendError(res, 403, 'That image source is not allowed.');
        return;
      }
      let entry = cachedValue(spotifyCoverCache, target, SPOTIFY_COVER_TTL);
      if (!entry) {
        try {
          const result = await fetchPublic(target, {
            timeoutMs: 7500,
            maxBytes: LIMITS.remoteImage,
            accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
          });
          if (!result.contentType.startsWith('image/')) throw new Error('That file is not an image.');
          entry = { buffer: result.buffer, contentType: result.contentType };
          setCachedValue(spotifyCoverCache, target, entry, 80);
        } catch {
          sendError(res, 502, 'That cover image could not be loaded.');
          return;
        }
      }
      res.writeHead(200, {
        'Content-Type': entry.contentType,
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Cross-Origin-Resource-Policy': 'same-origin',
      });
      res.end(entry.buffer);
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
        startPlaySession(updated);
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
          current[slot] = { ...current[slot], image, coverCrop: null };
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
            if (body.coverCrop === undefined && image !== existing.image) next.coverCrop = null;
          }
          if (body.coverCrop !== undefined) next.coverCrop = normalizeCoverCrop(body.coverCrop);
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
          current[slot] = { ...current[slot], image: null, coverCrop: null };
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
      if (body.launchOnStartup !== undefined && typeof body.launchOnStartup !== 'boolean') {
        sendError(res, 400, 'The startup setting must be true or false.');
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
      if (body.globalShortcuts !== undefined) {
        if (!body.globalShortcuts || typeof body.globalShortcuts !== 'object' || Array.isArray(body.globalShortcuts)) {
          sendError(res, 400, 'Global shortcuts must be an object.');
          return;
        }
        const current = publicSettings(await readStore());
        const merged = { ...current.globalShortcuts };
        for (const key of ['commandPalette', 'quickCapture']) {
          if (body.globalShortcuts[key] === undefined) continue;
          const canonical = normalizeGlobalShortcutValue(body.globalShortcuts[key], null);
          if (!canonical) {
            sendError(res, 400, 'Use a shortcut like Ctrl+Alt+Space with at least one modifier (Ctrl, Alt, Shift, or Win) and a key.');
            return;
          }
          merged[key] = canonical;
          body.globalShortcuts[key] = canonical;
        }
        if (merged.commandPalette.toLowerCase() === merged.quickCapture.toLowerCase()) {
          sendError(res, 400, 'Choose different shortcuts for the command palette and quick capture.');
          return;
        }
      }
      if (body.modules !== undefined) {
        if (!body.modules || typeof body.modules !== 'object' || Array.isArray(body.modules)) {
          sendError(res, 400, 'Module settings must be an object.');
          return;
        }
        for (const [key, value] of Object.entries(body.modules)) {
          if (!MODULE_IDS.includes(key) || typeof value !== 'boolean') {
            sendError(res, 400, 'Choose a valid module and on or off.');
            return;
          }
        }
      }
      if (body.navOrder !== undefined) {
        if (!Array.isArray(body.navOrder) || body.navOrder.length > NAV_PAGE_IDS.length) {
          sendError(res, 400, 'Navigation order must be a list.');
          return;
        }
        const seenPages = new Set();
        for (const pageId of body.navOrder) {
          if (typeof pageId !== 'string' || !NAV_PAGE_IDS.includes(pageId) || seenPages.has(pageId)) {
            sendError(res, 400, 'Choose a valid navigation page.');
            return;
          }
          seenPages.add(pageId);
        }
      }
      if (body.navLayout !== undefined && !NAV_LAYOUT_IDS.includes(body.navLayout)) {
        sendError(res, 400, 'Choose a horizontal top bar or a vertical side bar.');
        return;
      }
      if (body.hiddenPages !== undefined) {
        if (!Array.isArray(body.hiddenPages) || body.hiddenPages.length > NAV_PAGE_IDS.length) {
          sendError(res, 400, 'Hidden pages must be a list.');
          return;
        }
        const seenHidden = new Set();
        for (const pageId of body.hiddenPages) {
          if (typeof pageId !== 'string' || !NAV_PAGE_IDS.includes(pageId) || seenHidden.has(pageId)) {
            sendError(res, 400, 'Choose a valid page to hide.');
            return;
          }
          seenHidden.add(pageId);
        }
      }
      if (body.seasonalEffect !== undefined && !SEASONAL_EFFECT_IDS.includes(body.seasonalEffect)) {
        sendError(res, 400, 'Choose a valid seasonal effect.');
        return;
      }
      if (body.buttonStyle !== undefined && !BUTTON_STYLE_IDS.includes(body.buttonStyle)) {
        sendError(res, 400, 'Choose a valid button style.');
        return;
      }
      if (body.homePanels !== undefined) {
        if (!Array.isArray(body.homePanels) || body.homePanels.length > HOME_PANEL_IDS.length) {
          sendError(res, 400, 'Home panels must be a list.');
          return;
        }
        const seenPanels = new Set();
        for (const panel of body.homePanels) {
          if (!panel || typeof panel !== 'object' || !HOME_PANEL_IDS.includes(panel.id) || seenPanels.has(panel.id)) {
            sendError(res, 400, 'Choose a valid Home panel.');
            return;
          }
          seenPanels.add(panel.id);
        }
      }
      if (body.steam !== undefined) {
        if (!body.steam || typeof body.steam !== 'object' || Array.isArray(body.steam)) {
          sendError(res, 400, 'Steam settings must be an object.');
          return;
        }
        if (body.steam.steamId !== undefined) {
          const steamId = String(body.steam.steamId ?? '').trim();
          if (steamId && !/^\d{17}$/.test(steamId)) {
            sendError(res, 400, 'SteamID64 must be exactly 17 digits, or blank.');
            return;
          }
        }
      }
      if (body.spotify !== undefined) {
        if (!body.spotify || typeof body.spotify !== 'object' || Array.isArray(body.spotify)) {
          sendError(res, 400, 'Spotify settings must be an object.');
          return;
        }
        if (body.spotify.mode !== undefined && !SPOTIFY_MODES.includes(body.spotify.mode)) {
          sendError(res, 400, 'Choose Off, the in-app player, demo data, or the Soloist fallback.');
          return;
        }
        if (body.spotify.deviceName !== undefined) {
          const name = typeof body.spotify.deviceName === 'string' ? body.spotify.deviceName.trim() : null;
          if (name === null || !name || name.length > 40 || /[\u0000-\u001f\u007f]/.test(name)) {
            sendError(res, 400, 'Choose a device name from 1 to 40 printable characters.');
            return;
          }
        }
        if (body.spotify.sdkDeviceName !== undefined) {
          const name = typeof body.spotify.sdkDeviceName === 'string' ? body.spotify.sdkDeviceName.trim() : null;
          if (name === null || !name || name.length > 40 || /[\u0000-\u001f\u007f]/.test(name)) {
            sendError(res, 400, 'Choose a player device name from 1 to 40 printable characters.');
            return;
          }
        }
        if (body.spotify.clientId !== undefined) {
          if (typeof body.spotify.clientId !== 'string') {
            sendError(res, 400, 'Enter the 32-character Client ID from your Spotify Developer app, or leave it blank.');
            return;
          }
          const clientId = body.spotify.clientId.trim();
          if (clientId && !SPOTIFY_CLIENT_ID_PATTERN.test(clientId)) {
            sendError(res, 400, 'Enter the 32-character Client ID from your Spotify Developer app, not a Client Secret or password.');
            return;
          }
          body.spotify.clientId = clientId.toLowerCase();
        }
        if (body.spotify.soloistPath !== undefined) {
          const value = body.spotify.soloistPath;
          if (typeof value !== 'string' || value.length > 1024 || /[\u0000-\u001f\u007f]/.test(value)) {
            sendError(res, 400, 'Choose a valid soloist.exe path, or clear it.');
            return;
          }
        }
      }
      if (body.privacy !== undefined) {
        if (!body.privacy || typeof body.privacy !== 'object' || Array.isArray(body.privacy)) {
          sendError(res, 400, 'Privacy settings must be an object.');
          return;
        }
        if (body.privacy.allowLinkPreviews !== undefined && typeof body.privacy.allowLinkPreviews !== 'boolean') {
          sendError(res, 400, 'The link preview privacy setting must be true or false.');
          return;
        }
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
          const merged = { ...existing, ...body };
          if (body.image !== undefined && body.image !== existing.image && body.coverCrop === undefined) merged.coverCrop = null;
          const next = normalizeItem(merged, store.collections, existing);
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
          const removedItem = store.items.splice(index, 1)[0];
          const order = normalizeItemOrder(store.itemOrder, store);
          order.library = order.library.filter((entry) => entry !== id);
          for (const key of Object.keys(order.collections)) {
            order.collections[key] = order.collections[key].filter((entry) => entry !== id);
          }
          store.itemOrder = normalizeItemOrder(order, store);
          return removedItem;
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
        let previousCover = null;
        const updated = await mutateStore((store) => {
          const index = store.collections.findIndex((collection) => collection.id === id);
          if (index === -1) throw new HttpError(404, 'That collection no longer exists.');
          const existing = store.collections[index];
          previousCover = existing.cover || null;
          const name = body.name === undefined ? existing.name : cleanLine(body.name, 60);
          if (!name) throw new HttpError(400, 'Give the collection a name.');
          const next = normalizeCollection({ ...body, name }, existing);
          next.id = existing.id;
          next.createdAt = existing.createdAt;
          store.collections[index] = next;
          return next;
        });
        if (previousCover && previousCover !== updated.cover) await removeUnreferencedImages([previousCover]);
        sendJson(res, 200, { ok: true, collection: updated });
        return;
      }

      if (method === 'DELETE') {
        const result = await mutateStore((store) => {
          const index = store.collections.findIndex((collection) => collection.id === id);
          if (index === -1) throw new HttpError(404, 'That collection no longer exists.');
          const removedCover = store.collections[index].cover || null;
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
          if (store.itemOrder && typeof store.itemOrder === 'object') {
            const order = normalizeItemOrder(store.itemOrder, store);
            delete order.collections[id];
            store.itemOrder = normalizeItemOrder(order, store);
          }
          return { moved, removedCover };
        });
        if (result.removedCover) await removeUnreferencedImages([result.removedCover]);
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
      const backup = await buildBackupPayload();
      const filename = `beast-backup-${new Date().toISOString().slice(0, 10)}.json`;
      const body = JSON.stringify(backup);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Cross-Origin-Resource-Policy': 'same-origin',
      });
      res.end(body);
      return;
    }

    if (method === 'GET' && pathname === '/api/snapshots') {
      const snapshots = await listSnapshots();
      sendJson(res, 200, { ok: true, snapshots });
      return;
    }

    if (method === 'POST' && pathname === '/api/snapshots') {
      const snapshot = await createSnapshot('manual');
      sendJson(res, 201, { ok: true, snapshot });
      return;
    }

    const snapshotPreviewMatch = pathname.match(/^\/api\/snapshots\/([^/]+)\/preview$/);
    if (method === 'GET' && snapshotPreviewMatch) {
      const id = safeDecode(snapshotPreviewMatch[1]);
      const { backup, meta } = await readSnapshot(id);
      const preview = await previewSnapshot(meta, backup);
      sendJson(res, 200, { ok: true, ...preview });
      return;
    }

    const snapshotRestoreMatch = pathname.match(/^\/api\/snapshots\/([^/]+)\/restore$/);
    if (method === 'POST' && snapshotRestoreMatch) {
      const id = safeDecode(snapshotRestoreMatch[1]);
      const { backup } = await readSnapshot(id);
      const imported = await importBackupPayload(backup, { safetyLabel: 'restore' });
      sendJson(res, 200, {
        ok: true,
        snapshotId: id,
        items: imported.items,
        collections: imported.collections,
        images: imported.images,
        launcherEntries: imported.launcherEntries || 0,
        reminders: imported.reminders || 0,
        projects: imported.projects || 0,
        workflows: imported.workflows || 0,
        deviceProfiles: imported.deviceProfiles || 0,
        safetyBackup: `backups/${imported.safetyName}`,
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/import') {
      const backup = await readJson(req, LIMITS.import);
      if (!isValidBackupObject(backup)) {
        sendError(res, 400, 'This file is not a beast backup.');
        return;
      }

      const imported = await importBackupPayload(backup, { safetyLabel: 'import' });

      sendJson(res, 200, {
        ok: true,
        items: imported.items,
        collections: imported.collections,
        images: imported.images,
        launcherEntries: imported.launcherEntries || 0,
        reminders: imported.reminders || 0,
        projects: imported.projects || 0,
        workflows: imported.workflows || 0,
        deviceProfiles: imported.deviceProfiles || 0,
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

async function serveFile(req, res, filePath, cacheControl, method = 'GET') {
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
  createReadStream(filePath).pipe(res);
  return true;
}

async function serveStatic(req, res, url) {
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
      if (requestCrossSite(req) || !requestOriginAllowed(req)) {
        sendJson(res, 403, { ok: false, error: 'Cross-origin requests to the local API are not allowed.' });
        return;
      }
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
startSnapshotScheduler();

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  beast is running.');
  console.log(`  Open:     http://${HOST}:${PORT}`);
  console.log(`  Data:     ${LIBRARY_FILE}`);
  console.log(`  Uploads:  ${UPLOAD_DIR}`);
  console.log(`  Backups:  ${BACKUP_DIR}`);
  console.log(`  Snapshots: ${SNAPSHOT_DIR}`);
  console.log('');
});

const cleanupTimer = setInterval(cleanupOrphanUploads, 60 * 60 * 1000);
cleanupTimer.unref();
