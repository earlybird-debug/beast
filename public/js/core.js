/* Shared client state, local API helper, modal shell, confirm dialog, and toast. */

import { esc } from './utils.js';
import { hydrateImages, normalizeCropValue } from './covers.js';
import { LABEL_FONT_DEFAULT, labelFontStack, normalizeLabelFont } from './fonts.js';
import { SHORTCUT_DEFAULTS, normalizeShortcuts, normalizeDisabledShortcuts, formatShortcut } from './shortcuts.js';

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

export const CONTEXT_MENU_DEFAULTS = {
  shelf: ['open', 'edit', 'image', 'text', 'resize', 'assign'],
  card: ['open', 'pin', 'move', 'review', 'copy', 'delete', 'background'],
  image: ['open', 'source', 'replace', 'pin', 'move', 'review', 'copy', 'delete'],
  thought: ['open', 'pin', 'move', 'review', 'copy', 'delete', 'background'],
};
export const COLOR_PRESETS = ['#c98f6f', '#7fa392', '#c9ab6e', '#86a4b8', '#b08fa8', '#6f96a3', '#b59d7f', '#b66f55'];
export const GLOBAL_SHORTCUT_DEFAULTS = { commandPalette: 'Ctrl+Alt+Space', quickCapture: 'Ctrl+Alt+C' };
export const MODULE_IDS = ['projects', 'workflows', 'devices', 'reminders', 'email', 'games', 'spotify'];
export const MODULE_LABELS = {
  projects: 'Project spaces',
  workflows: 'Workflows',
  devices: 'Devices & Peripherals',
  reminders: 'Reminders & timers',
  email: 'Email',
  games: 'Games & Apps',
  spotify: 'Listening',
};
export const MODULE_DEFAULTS = Object.fromEntries(MODULE_IDS.map((id) => [id, true]));
export const HOME_PANEL_IDS = ['favorites', 'recent', 'projects', 'reminders', 'games', 'devices'];
export const HOME_PANEL_LABELS = {
  favorites: 'Favorites',
  recent: 'Recent items',
  projects: 'Projects',
  reminders: 'Upcoming reminders',
  games: 'Recent games & apps',
  devices: 'Device status',
};
export const HOME_PANEL_DEFAULTS = HOME_PANEL_IDS.map((id) => ({ id, visible: true }));
export const NAV_PAGE_IDS = ['home', 'library', 'inbox', 'collections', 'projects', 'workflows', 'devices', 'games', 'reminders', 'email', 'spotify'];
export const NAV_PAGE_LABELS = {
  home: 'Home',
  library: 'Library',
  inbox: 'Inbox',
  collections: 'Collections',
  projects: 'Projects',
  workflows: 'Workflows',
  devices: 'Devices',
  games: 'Games',
  reminders: 'Reminders',
  email: 'Email',
  spotify: 'Listening',
};
export const MODULE_ROUTES = { projects: 'projects', workflows: 'workflows', devices: 'devices', reminders: 'reminders', email: 'email', games: 'games', spotify: 'spotify' };
export const NAV_LAYOUT_IDS = ['top', 'side'];
export const SEASONAL_EFFECT_IDS = ['off', 'falling', 'caps', 'both'];
export const BUTTON_STYLE_IDS = ['current', 'experimental'];
export const SHELF_DEFAULTS = {
  shelfHeight: 300,
  shelfShare: 20,
  reduceMotion: false,
  labelFont: LABEL_FONT_DEFAULT,
  accent: '#29335c',
  captureBg: '#1c1c1c',
  cardDensity: 'comfortable',
  imageFit: 'cover',
  colorPresets: COLOR_PRESETS,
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
export const SHELF_LIMITS = {
  shelfHeight: { min: 220, max: 1600, step: 10 },
  shelfShare: { min: 15, max: 40, step: 1 },
};

export const state = {
  library: { items: [], collections: [], shelf: [], settings: { ...SHELF_DEFAULTS }, order: { library: [], collections: {} } },
  info: null,
  route: 'home',
  shelfSlot: null,
  shelfOrigin: 'home',
  shelfQuery: '',
  shelfReturn: null,
  filters: { q: '', type: 'all', status: 'all', collection: 'all', sort: 'newest' },
  shelfSort: 'newest',
  modal: null,
  confirm: null,
  toastTimer: null,
  selected: new Set(),
  settingsRevision: 0,
  launcher: { entries: [], loaded: false, error: '' },
  launcherFilter: 'all',
  reminders: { reminders: [], loaded: false, error: '', focusId: null },
  hub: { projects: [], workflows: [], deviceProfiles: [], loaded: false, error: '' },
  hubFocusProjectId: null,
  pendingReminderLink: '',
  audio: { devices: [], loaded: false, error: '', supported: true },
  peripherals: { devices: [], loaded: false, error: '', supported: true },
  steamStats: null,
  steamStatus: '',
  spotify: { mode: 'off', loaded: false, error: '' },
};

export function markSettingsWrite() {
  state.settingsRevision += 1;
}

function clampNumber(value, fallback, min, max) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(Math.min(max, Math.max(min, number))) : fallback;
}

function cleanHex(value, fallback) {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.trim()) ? value.trim().toLowerCase() : fallback;
}

function normalizeContextMenus(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const result = {};
  for (const key of Object.keys(CONTEXT_MENU_DEFAULTS)) {
    const list = Array.isArray(source[key]) ? source[key] : CONTEXT_MENU_DEFAULTS[key];
    result[key] = [...new Set(list.filter((id) => typeof id === 'string' && id))].slice(0, 20);
  }
  return result;
}

const GLOBAL_SHORTCUT_PATTERN = /^(?:(?:Ctrl|Alt|Shift|Win)\+){1,3}(?:[A-Z0-9]|Space|Tab|Enter|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Up|Down|Left|Right|F(?:[1-9]|1[0-2]))$/;

/** Return a canonical global shortcut string, or null when invalid. */
export function normalizeGlobalShortcutValue(value, fallback = null) {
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
    commandPalette: normalizeGlobalShortcutValue(
      source.commandPalette ?? base.commandPalette,
      GLOBAL_SHORTCUT_DEFAULTS.commandPalette
    ),
    quickCapture: normalizeGlobalShortcutValue(
      source.quickCapture ?? base.quickCapture,
      GLOBAL_SHORTCUT_DEFAULTS.quickCapture
    ),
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
  for (const id of NAV_PAGE_IDS) if (!seen.has(id)) result.push(id);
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

function normalizeChoice(raw, allowed, fallback) {
  return allowed.includes(raw) ? raw : fallback;
}

export function normalizeSteamSettings(raw, fallback = { steamId: '' }) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const rawId = String(source.steamId ?? fallback?.steamId ?? '').trim();
  return { steamId: /^\d{17}$/.test(rawId) ? rawId : '' };
}

export function normalizeSpotifySettings(raw, fallback = { mode: 'off', clientId: '', sdkDeviceName: 'hera', deviceName: 'hera', soloistPath: '' }) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const base = fallback && typeof fallback === 'object' && !Array.isArray(fallback) ? fallback : {};
  const requestedMode = source.mode ?? base.mode;
  const mode = ['off', 'sdk', 'mock', 'soloist'].includes(requestedMode) ? requestedMode : 'off';
  const cleanName = (value) => {
    const name = String(value ?? 'hera').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
    return name.toLowerCase() === 'beast' ? 'hera' : name;
  };
  const rawName = cleanName(source.deviceName ?? base.deviceName ?? 'hera');
  const rawSdkName = cleanName(source.sdkDeviceName ?? base.sdkDeviceName ?? 'hera');
  const rawClientId = String(source.clientId ?? base.clientId ?? '').trim();
  const clientId = /^[a-fA-F0-9]{32}$/.test(rawClientId) ? rawClientId.toLowerCase() : '';
  const rawPath = String(source.soloistPath ?? base.soloistPath ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 1024);
  return { mode, clientId, sdkDeviceName: rawSdkName || 'hera', deviceName: rawName || 'hera', soloistPath: rawPath };
}

export function normalizePrivacySettings(raw, fallback = { allowLinkPreviews: true }) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const value = source.allowLinkPreviews ?? fallback?.allowLinkPreviews;
  return { allowLinkPreviews: value !== false };
}

export function normalizeAppSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const presets = Array.isArray(source.colorPresets)
    ? source.colorPresets.map((value) => cleanHex(value, '')).filter(Boolean).slice(0, 8)
    : [];
  return {
    shelfHeight: clampNumber(source.shelfHeight, SHELF_DEFAULTS.shelfHeight, SHELF_LIMITS.shelfHeight.min, SHELF_LIMITS.shelfHeight.max),
    shelfShare: clampNumber(source.shelfShare, SHELF_DEFAULTS.shelfShare, SHELF_LIMITS.shelfShare.min, SHELF_LIMITS.shelfShare.max),
    reduceMotion: source.reduceMotion === true,
    labelFont: normalizeLabelFont(source.labelFont ?? SHELF_DEFAULTS.labelFont),
    accent: cleanHex(source.accent, SHELF_DEFAULTS.accent),
    captureBg: cleanHex(source.captureBg, SHELF_DEFAULTS.captureBg),
    cardDensity: source.cardDensity === 'compact' ? 'compact' : 'comfortable',
    imageFit: source.imageFit === 'contain' ? 'contain' : 'cover',
    colorPresets: presets.length ? presets : [...SHELF_DEFAULTS.colorPresets],
    contextMenus: normalizeContextMenus(source.contextMenus),
    shortcuts: normalizeShortcuts(source.shortcuts),
    shortcutsDisabled: normalizeDisabledShortcuts(source.shortcutsDisabled),
    onboardingSeen: source.onboardingSeen === true,
    closeToTray: source.closeToTray !== false,
    launchOnStartup: source.launchOnStartup === true,
    reminderSnoozeMinutes: clampNumber(source.reminderSnoozeMinutes, SHELF_DEFAULTS.reminderSnoozeMinutes, 1, 1440),
    globalShortcuts: normalizeGlobalShortcuts(source.globalShortcuts),
    modules: normalizeModules(source.modules),
    homePanels: normalizeHomePanels(source.homePanels),
    navOrder: normalizeNavOrder(source.navOrder),
    navLayout: normalizeChoice(source.navLayout, NAV_LAYOUT_IDS, SHELF_DEFAULTS.navLayout),
    hiddenPages: normalizeHiddenPages(source.hiddenPages),
    seasonalEffect: normalizeChoice(source.seasonalEffect, SEASONAL_EFFECT_IDS, SHELF_DEFAULTS.seasonalEffect),
    buttonStyle: normalizeChoice(source.buttonStyle, BUTTON_STYLE_IDS, SHELF_DEFAULTS.buttonStyle),
    steam: normalizeSteamSettings(source.steam),
    spotify: normalizeSpotifySettings(source.spotify),
    privacy: normalizePrivacySettings(source.privacy),
  };
}

export function moduleEnabled(id) {
  return normalizeAppSettings(state.library.settings).modules[id] !== false;
}

export function applyModuleVisibility() {
  const modules = normalizeAppSettings(state.library.settings).modules;
  document.querySelectorAll('[data-module]').forEach((el) => {
    if (el.closest('[data-page-menu]')) return;
    el.hidden = modules[el.dataset.module] === false;
  });
}

/** True when a module (and its nav page) is enabled. */
export function moduleVisible(id) {
  if (!MODULE_IDS.includes(id)) return true;
  return normalizeAppSettings(state.library.settings).modules[id] !== false;
}

export function navPageHidden(id) {
  return normalizeAppSettings(state.library.settings).hiddenPages.includes(id);
}

export function pageVisible(id) {
  if (!NAV_PAGE_IDS.includes(id)) return false;
  if (MODULE_ROUTES[id] && !moduleVisible(id)) return false;
  return !navPageHidden(id);
}

/** Pages for the logo menu: every module-enabled page, including pages hidden from the bar. */
export function menuNavPages() {
  const order = normalizeAppSettings(state.library.settings).navOrder;
  return order.filter((id) => NAV_PAGE_IDS.includes(id) && (MODULE_ROUTES[id] ? moduleVisible(id) : true));
}

export function orderedNavPages() {
  const order = normalizeAppSettings(state.library.settings).navOrder;
  return order.filter((id) => pageVisible(id));
}

export function isDesktop() {
  return typeof (window.__TAURI_INTERNALS__?.invoke || window.__TAURI__?.core?.invoke) === 'function';
}

export async function invokeTauri(command, args = {}) {
  const invoke = window.__TAURI_INTERNALS__?.invoke || window.__TAURI__?.core?.invoke;
  if (typeof invoke !== 'function') throw new Error('This action works in the hera desktop app.');
  return invoke(command, args);
}

export function formatPlaytime(ms) {
  const value = Number(ms) || 0;
  if (value < 60000) return value > 0 ? 'Under 1 min' : '0 min';
  const minutes = Math.round(value / 60000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

function lightenHex(hex, amount = 0.12) {
  const value = cleanHex(hex, SHELF_DEFAULTS.accent).slice(1);
  const parts = [0, 2, 4].map((index) => parseInt(value.slice(index, index + 2), 16));
  return `#${parts
    .map((part) => Math.min(255, Math.round(part + (255 - part) * amount)).toString(16).padStart(2, '0'))
    .join('')}`;
}

function darkenHex(hex, amount = 0.12) {
  const value = cleanHex(hex, SHELF_DEFAULTS.accent).slice(1);
  const parts = [0, 2, 4].map((index) => parseInt(value.slice(index, index + 2), 16));
  return `#${parts
    .map((part) => Math.max(0, Math.round(part + (5 - part) * amount)).toString(16).padStart(2, '0'))
    .join('')}`;
}

/** Lighten the accent for hover fills, but fall back to a darker shade when lightening would drop ink below AA. */
function accentHover(hex, ink) {
  const value = cleanHex(hex, SHELF_DEFAULTS.accent);
  const light = lightenHex(value, 0.12);
  if (contrastRatio(light, ink) >= 4.5) return light;
  for (const amount of [0.08, 0.16, 0.24, 0.32, 0.4]) {
    const dark = darkenHex(value, amount);
    if (contrastRatio(dark, ink) >= 4.5) return dark;
  }
  return value;
}

function hexToRgb(hex) {
  const value = cleanHex(hex, SHELF_DEFAULTS.accent).slice(1);
  return [0, 2, 4].map((index) => parseInt(value.slice(index, index + 2), 16));
}

function rgbToHsl(r, g, b) {
  const red = r / 255;
  const green = g / 255;
  const blue = b / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === red) h = (green - blue) / d + (green < blue ? 6 : 0);
  else if (max === green) h = (blue - red) / d + 2;
  else h = (red - green) / d + 4;
  return { h: h * 60, s, l };
}

function hslToHex(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let rgb;
  if (h < 60) rgb = [c, x, 0];
  else if (h < 120) rgb = [x, c, 0];
  else if (h < 180) rgb = [0, c, x];
  else if (h < 240) rgb = [0, x, c];
  else if (h < 300) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  return `#${rgb
    .map((part) => Math.min(255, Math.max(0, Math.round((part + m) * 255))).toString(16).padStart(2, '0'))
    .join('')}`;
}

function relativeLuminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((value) => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a, b) {
  const first = relativeLuminance(a);
  const second = relativeLuminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

/** Choose ink for accent fills: warm paper when it clears AA, else the stronger of white and near-black. */
function accentInk(hex) {
  const value = cleanHex(hex, SHELF_DEFAULTS.accent);
  if (contrastRatio(value, '#f2ecdf') >= 4.5) return '#f2ecdf';
  return contrastRatio(value, '#ffffff') >= contrastRatio(value, '#050505') ? '#ffffff' : '#050505';
}

/** Derive the readable accent tint used for small text, icons, links, focus rings, and borders. */
function accentHighlight(hex) {
  const [r, g, b] = hexToRgb(hex);
  const { h, s, l } = rgbToHsl(r, g, b);
  const light = Math.max(l, 0.78);
  const saturation = Math.min(0.85, Math.max(s, l < 0.55 ? 0.5 : s * 0.9));
  return hslToHex(h, saturation, light);
}

let snowTimer = null;
let snowFlakes = [];
let snowLast = 0;
let snowVisibilityBound = false;
// Soft flakes do not need full-resolution pixels. Rendering at half size cuts
// canvas fill and texture upload work by 4x while keeping the same drift.
const SNOW_RENDER_SCALE = 0.5;
const SNOW_FRAME_MS = 120;

function stopSnow() {
  if (snowTimer) clearInterval(snowTimer);
  snowTimer = null;
  snowLast = 0;
}

function seedSnow() {
  if (snowFlakes.length) return;
  for (let i = 0; i < 22; i += 1) {
    snowFlakes.push({
      x: ((i * 37 + 11) % 100) / 100,
      y: ((i * 23 + 7) % 100) / 100,
      size: 1.3 + ((i * 7) % 5) * 0.38,
      speed: 0.035 + ((i * 13) % 7) * 0.007,
      drift: 8 + ((i * 11) % 24),
      phase: ((i * 29) % 10) / 2.2,
      opacity: 0.3 + ((i * 13) % 5) * 0.09,
    });
  }
}

function resizeSnowCanvas() {
  const canvas = document.querySelector('.snow-canvas');
  if (!(canvas instanceof HTMLCanvasElement)) return;
  const width = Math.max(1, window.innerWidth);
  const height = Math.max(1, window.innerHeight);
  const pixelWidth = Math.max(1, Math.round(width * SNOW_RENDER_SCALE));
  const pixelHeight = Math.max(1, Math.round(height * SNOW_RENDER_SCALE));
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
}

function drawSnow() {
  const canvas = document.querySelector('.snow-canvas');
  if (!(canvas instanceof HTMLCanvasElement) || !canvas.isConnected) {
    stopSnow();
    return;
  }
  if (document.hidden) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    stopSnow();
    return;
  }
  const now = performance.now();
  const dt = snowLast ? Math.min(0.12, (now - snowLast) / 1000) : 0.066;
  snowLast = now;
  const width = window.innerWidth || 1;
  const height = window.innerHeight || 1;
  const scaleX = canvas.width / width || 1;
  const scaleY = canvas.height / height || 1;
  ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#ffffff';
  for (const flake of snowFlakes) {
    flake.y += flake.speed * dt;
    if (flake.y > 1.04) {
      flake.y = -0.04;
      flake.x = Math.random();
    }
    const px = flake.x * width + Math.sin(now / 2400 + flake.phase) * flake.drift;
    const py = flake.y * height;
    ctx.globalAlpha = flake.opacity * 0.2;
    ctx.beginPath();
    ctx.arc(px, py, flake.size * 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = flake.opacity;
    ctx.beginPath();
    ctx.arc(px, py, flake.size, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function startSnow() {
  if (snowTimer || document.hidden) return;
  seedSnow();
  resizeSnowCanvas();
  snowLast = 0;
  drawSnow();
  // 8 fps is enough for slow drifting snow and avoids the continuous
  // full-viewport compositor work of a display-rate CSS animation.
  snowTimer = setInterval(drawSnow, SNOW_FRAME_MS);
}

function syncSnowEffect(settings) {
  const falling = settings.seasonalEffect === 'falling' || settings.seasonalEffect === 'both';
  let layer = document.querySelector('.snow-layer');
  if (!falling) {
    if (layer) layer.remove();
    stopSnow();
    return;
  }
  if (!layer) {
    layer = document.createElement('div');
    layer.className = 'snow-layer';
    layer.setAttribute('aria-hidden', 'true');
    const canvas = document.createElement('canvas');
    canvas.className = 'snow-canvas';
    layer.appendChild(canvas);
    document.body.appendChild(layer);
  }
  if (!layer.querySelector('.snow-canvas')) {
    const canvas = document.createElement('canvas');
    canvas.className = 'snow-canvas';
    layer.replaceChildren(canvas);
  }
  const paused = settings.reduceMotion === true || document.hidden;
  layer.classList.toggle('is-paused', paused);
  if (paused) stopSnow();
  else startSnow();
  if (!snowVisibilityBound) {
    snowVisibilityBound = true;
    const syncVisibility = () => {
      const current = normalizeAppSettings(state.library.settings);
      const active = current.seasonalEffect === 'falling' || current.seasonalEffect === 'both';
      const snowLayer = document.querySelector('.snow-layer');
      const hide = current.reduceMotion === true || document.hidden;
      snowLayer?.classList.toggle('is-paused', hide);
      if (!active || hide) stopSnow();
      else startSnow();
    };
    document.addEventListener('visibilitychange', syncVisibility);
    window.addEventListener('resize', () => {
      if (snowTimer) resizeSnowCanvas();
    });
  }
}

export function normalizeShelfEntry(entry, collections = []) {
  const raw = typeof entry === 'string' ? { image: entry } : entry && typeof entry === 'object' ? entry : {};
  const image = typeof raw.image === 'string' && /^\/media\/[A-Za-z0-9._-]+$/.test(raw.image) ? raw.image : null;
  const collectionId =
    typeof raw.collectionId === 'string' && collections.some((collection) => collection.id === raw.collectionId)
      ? raw.collectionId
      : null;
  return {
    image,
    coverCrop: normalizeCropValue(raw.coverCrop),
    title: typeof raw.title === 'string' ? raw.title : '',
    subtitle: typeof raw.subtitle === 'string' ? raw.subtitle : '',
    collectionId,
  };
}

/** Push saved layout and motion preferences to CSS and expose the motion check used by animations. */
export function applyAppPreferences() {
  const settings = normalizeAppSettings(state.library.settings);
  state.library.settings = settings;
  document.documentElement.dataset.reduceMotion = settings.reduceMotion ? 'true' : 'false';
  document.documentElement.style.setProperty('--shelf-h', `${settings.shelfHeight}px`);
  document.documentElement.style.setProperty('--shelf-share', String(settings.shelfShare));
  document.documentElement.style.setProperty('--font-label', labelFontStack(settings.labelFont));
  const accentInkColor = accentInk(settings.accent);
  document.documentElement.style.setProperty('--accent', settings.accent);
  document.documentElement.style.setProperty('--accent-hover', accentHover(settings.accent, accentInkColor));
  document.documentElement.style.setProperty('--accent-hi', accentHighlight(settings.accent));
  document.documentElement.style.setProperty('--accent-ink', accentInkColor);
  document.documentElement.style.setProperty('--accent-soft', `color-mix(in srgb, ${settings.accent} 45%, transparent)`);
  document.documentElement.style.setProperty('--capture-bg', settings.captureBg);
  document.documentElement.dataset.cardDensity = settings.cardDensity;
  document.documentElement.dataset.imageFit = settings.imageFit;
  document.documentElement.dataset.navLayout = settings.navLayout === 'side' ? 'side' : 'top';
  document.documentElement.dataset.seasonalEffect = settings.seasonalEffect;
  document.documentElement.dataset.buttonStyle = settings.buttonStyle;
  syncSnowEffect(settings);
  updateShortcutHints(settings);
  document.querySelectorAll('[data-global-hint="commandPalette"]').forEach((hint) => {
    hint.textContent = settings.globalShortcuts.commandPalette;
  });
  document.querySelectorAll('[data-global-hint="quickCapture"]').forEach((hint) => {
    hint.textContent = settings.globalShortcuts.quickCapture;
  });
  applyModuleVisibility();
}

/** Paint shortcut hints in the current DOM. Safe to call after any view render. */
export function updateShortcutHints(settings = normalizeAppSettings(state.library.settings)) {
  const shortcuts = settings.shortcuts || {};
  const disabled = new Set(settings.shortcutsDisabled || []);
  document.querySelectorAll('[data-shortcut-hint]').forEach((hint) => {
    const id = hint.dataset.shortcutHint;
    if (!id || !Object.prototype.hasOwnProperty.call(shortcuts, id)) return;
    const combo = shortcuts[id];
    const off = disabled.has(id) || !combo;
    hint.textContent = off ? '' : formatShortcut(combo);
    hint.hidden = off;
    hint.title = off ? 'Shortcut disabled or not set' : `Shortcut: ${formatShortcut(combo)}`;
  });
  document.querySelectorAll('[data-shelf-shortcut]').forEach((hint) => {
    const slot = Number(hint.dataset.shelfShortcut);
    if (!Number.isInteger(slot) || slot < 0 || slot > 4) return;
    const id = `shelf:${slot}`;
    const combo = shortcuts[id] || '';
    const off = disabled.has(id) || !combo;
    hint.textContent = off ? '' : formatShortcut(combo);
    hint.hidden = off;
    if (off) hint.removeAttribute('title');
    else hint.title = `Press ${formatShortcut(combo)} inside Hera to open this shelf`;
  });
}

export function prefersReducedMotion() {
  // The saved Settings toggle is the single source of truth so turning it off always restores motion.
  return state.library.settings?.reduceMotion === true;
}

export async function api(path, { method = 'GET', body, headers = {}, acceptFail = false } = {}) {
  const options = { method, headers: { ...headers } };
  if (body !== undefined) {
    if (typeof body === 'string' || body instanceof Blob) {
      options.body = body;
    } else {
      options.body = JSON.stringify(body);
      options.headers['Content-Type'] = 'application/json';
    }
  }
  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new Error('The local server is not answering. Is hera still running?');
  }
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!response.ok) {
    throw new Error(data?.error || 'The local server could not finish that request.');
  }
  if (data && data.ok === false && !acceptFail) {
    throw new Error(data.error || 'Something went wrong.');
  }
  return data;
}

export function normalizeLibraryOrder(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const clean = (list) =>
    Array.isArray(list) ? [...new Set(list.filter((id) => typeof id === 'string' && id))] : [];
  const collections = {};
  const rawCollections =
    source.collections && typeof source.collections === 'object' && !Array.isArray(source.collections)
      ? source.collections
      : {};
  for (const [id, list] of Object.entries(rawCollections)) {
    if (!/^[A-Za-z0-9_-]{3,64}$/.test(id)) continue;
    collections[id] = clean(list);
  }
  return { library: clean(source.library), collections };
}

export async function refreshLibrary() {
  const revision = state.settingsRevision;
  const data = await api('/api/library');
  const collections = Array.isArray(data.collections) ? data.collections : [];
  const rawShelf = Array.isArray(data.shelf) ? data.shelf.slice(0, 5) : [];
  state.library = {
    items: Array.isArray(data.items) ? data.items : [],
    collections,
    shelf: Array.from({ length: 5 }, (_, index) => normalizeShelfEntry(rawShelf[index], collections)),
    settings: revision === state.settingsRevision ? normalizeAppSettings(data.settings) : state.library.settings,
    order: normalizeLibraryOrder(data.order),
  };
  applyAppPreferences();
  return state.library;
}

export async function loadInfo() {
  state.info = await api('/api/info');
  return state.info;
}

export function collectionById(id) {
  return state.library.collections.find((collection) => collection.id === id) || null;
}

export function collectionName(id) {
  return collectionById(id)?.name || 'Unsorted';
}

export function imageCount() {
  const refs = new Set(state.library.items.map((item) => item.image).filter(Boolean));
  for (const entry of state.library.shelf || []) if (entry?.image) refs.add(entry.image);
  return refs.size;
}

/* ------------------------------------------------------------------ */
/* Modals                                                              */
/* ------------------------------------------------------------------ */

export function setBodyModalState() {
  document.body.classList.toggle('modal-open', Boolean(state.modal || state.confirm));
}

const modalParents = [];

export function openBaseModal({ kind, html, onReady, onClose = null, initialFocus = null, trigger = null, beforeClose = null, stacked = false }) {
  if (state.confirm) closeConfirm({ restoreFocus: false });
  if (state.modal && !stacked) {
    if (closeBaseModal({ restoreFocus: false, all: true }) === false) return null;
  }
  const parent = stacked ? state.modal : null;
  if (parent) {
    parent.layer.inert = true;
    parent.layer.setAttribute('inert', '');
    parent.layer.setAttribute('aria-hidden', 'true');
    parent.layer.classList.add('is-covered');
  }

  const layer = document.createElement('div');
  layer.className = 'modal-layer';
  layer.dataset.modal = kind;
  layer.innerHTML = `<div class="modal-backdrop" data-close-modal></div>${html}`;
  $('#overlay-root').appendChild(layer);

  const controller = new AbortController();
  const active = {
    kind,
    layer,
    controller,
    trigger: trigger || document.activeElement,
    busy: false,
    onClose,
    beforeClose,
    parent: parent || null,
  };
  if (parent) modalParents.push(parent);
  state.modal = active;
  document.body.classList.add('modal-open');
  hydrateImages(layer);

  layer.querySelectorAll('[data-close-modal]').forEach((el) => {
    el.addEventListener(
      'click',
      () => {
        if (!state.modal?.busy) closeBaseModal();
      },
      { signal: controller.signal }
    );
  });

  onReady?.(layer, controller.signal, active);
  requestAnimationFrame(() => layer.classList.add('is-visible'));

  setTimeout(() => {
    if (state.modal !== active) return;
    const dialog = layer.querySelector('.modal');
    let target = null;
    if (typeof initialFocus === 'function') target = initialFocus(layer);
    else if (typeof initialFocus === 'string') target = layer.querySelector(initialFocus);
    if (!target) target = dialog;
    if (target) {
      if (target === dialog) dialog.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: true });
    }
  }, 20);

  return active;
}

export function closeBaseModal({ restoreFocus = true, force = false, all = false } = {}) {
  if (state.confirm) closeConfirm({ restoreFocus: false });
  const active = state.modal;
  if (!active) return true;
  if (!force && typeof active.beforeClose === 'function') {
    const proceed = active.beforeClose({ restoreFocus });
    if (!proceed) return false;
  }
  const parent = active.parent || null;
  if (parent) {
    const index = modalParents.lastIndexOf(parent);
    if (index >= 0) modalParents.splice(index, 1);
    parent.layer.inert = false;
    parent.layer.removeAttribute('inert');
    parent.layer.removeAttribute('aria-hidden');
    parent.layer.classList.remove('is-covered');
  }
  state.modal = parent;
  active.controller.abort();
  active.layer.remove();
  setBodyModalState();
  try {
    active.onClose?.();
  } catch {
    /* Closing must not fail because a cleanup callback did. */
  }
  if (state.modal && all) {
    closeBaseModal({ restoreFocus: false, force: true, all: true });
  }
  if (restoreFocus && !state.modal) {
    const trigger = active.trigger;
    if (trigger && trigger.isConnected && typeof trigger.focus === 'function') {
      trigger.focus({ preventScroll: true });
    } else {
      $('#main')?.focus({ preventScroll: true });
    }
  } else if (restoreFocus && state.modal) {
    const trigger = active.trigger;
    if (trigger && trigger.isConnected && typeof trigger.focus === 'function') {
      trigger.focus({ preventScroll: true });
    }
  }
  return true;
}

export function closeConfirm({ restoreFocus = true } = {}) {
  const active = state.confirm;
  if (!active) return;
  state.confirm = null;
  active.controller.abort();
  active.layer.remove();
  setBodyModalState();
  if (!active.confirmed) {
    try {
      active.onCancel?.();
    } catch {
      /* Cancelling a confirm must not fail because cleanup did. */
    }
  }
  if (restoreFocus) {
    const trigger = active.trigger;
    if (trigger && trigger.isConnected && typeof trigger.focus === 'function') {
      trigger.focus({ preventScroll: true });
    }
  }
}

export function openConfirm({
  eyebrow = 'Please confirm',
  title,
  bodyHtml,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = true,
  onConfirm,
  onCancel = null,
}) {
  if (state.confirm) closeConfirm({ restoreFocus: false });

  const layer = document.createElement('div');
  layer.className = 'modal-layer confirm-layer';
  layer.innerHTML = `
    <div class="modal-backdrop" data-confirm-cancel></div>
    <section class="modal confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-body">
      <p class="eyebrow">${esc(eyebrow)}</p>
      <h2 class="sheet-title" id="confirm-title">${esc(title)}</h2>
      <div class="confirm-body" id="confirm-body">${bodyHtml}</div>
      <p class="form-error" id="confirm-error" role="alert" hidden></p>
      <footer class="confirm-foot">
        <button type="button" class="btn btn-outline" data-confirm-cancel>${esc(cancelLabel)}</button>
        <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-accent'}" id="confirm-action">${esc(confirmLabel)}</button>
      </footer>
    </section>`;
  $('#overlay-root').appendChild(layer);

  const controller = new AbortController();
  const active = {
    layer,
    controller,
    trigger: document.activeElement,
    busy: false,
    confirmed: false,
    onCancel,
  };
  state.confirm = active;
  setBodyModalState();

  layer.querySelectorAll('[data-confirm-cancel]').forEach((el) => {
    el.addEventListener(
      'click',
      () => {
        if (state.confirm?.busy) return;
        closeConfirm();
      },
      { signal: controller.signal }
    );
  });

  const actionButton = layer.querySelector('#confirm-action');
  const cancelButton = layer.querySelector('[data-confirm-cancel]');
  const errorElement = layer.querySelector('#confirm-error');

  actionButton.addEventListener(
    'click',
    async () => {
      if (state.confirm?.busy) return;
      errorElement.hidden = true;
      state.confirm.busy = true;
      actionButton.disabled = true;
      if (cancelButton) cancelButton.disabled = true;
      const originalLabel = actionButton.textContent;
      actionButton.textContent = 'Working…';
      try {
        await onConfirm();
        active.confirmed = true;
        closeConfirm({ restoreFocus: false });
      } catch (error) {
        if (state.confirm === active) {
          active.busy = false;
          errorElement.textContent = error?.message || 'That did not work. Try again.';
          errorElement.hidden = false;
          actionButton.disabled = false;
          if (cancelButton) cancelButton.disabled = false;
          actionButton.textContent = originalLabel;
        }
      }
    },
    { signal: controller.signal }
  );

  requestAnimationFrame(() => layer.classList.add('is-visible'));
  setTimeout(() => {
    if (state.confirm !== active) return;
    const target = cancelButton || layer.querySelector('.modal');
    target?.focus({ preventScroll: true });
  }, 20);
}

export function getTopLayer() {
  return state.confirm?.layer || state.modal?.layer || null;
}

export function handleTabKey(event) {
  const layer = getTopLayer();
  if (!layer) return;
  const focusable = $$('a[href], button, input, select, textarea, [tabindex]', layer).filter(
    (el) =>
      !el.disabled &&
      el.tabIndex >= 0 &&
      el.type !== 'hidden' &&
      el.getClientRects().length > 0 &&
      !el.closest('[hidden], [aria-hidden="true"], [inert]') &&
      getComputedStyle(el).visibility !== 'hidden'
  );
  if (!focusable.length) {
    event.preventDefault();
    layer.querySelector('.modal')?.focus();
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  if (event.shiftKey) {
    if (active === first || !layer.contains(active)) {
      event.preventDefault();
      last.focus();
    }
  } else if (active === last || !layer.contains(active)) {
    event.preventDefault();
    first.focus();
  }
}

/* ------------------------------------------------------------------ */
/* Toast                                                               */
/* ------------------------------------------------------------------ */

export function hideToast() {
  const root = $('#toast-root');
  if (!root) return;
  root.classList.remove('is-visible');
  root.innerHTML = '';
  clearTimeout(state.toastTimer);
  state.toastTimer = null;
}

export function showToast(message, { actionLabel = '', onAction = null, duration = 4500 } = {}) {
  const root = $('#toast-root');
  if (!root) return;
  clearTimeout(state.toastTimer);
  root.innerHTML = `<div class="toast"><span class="toast-msg">${esc(message)}</span>${
    actionLabel
      ? `<button type="button" class="toast-action" id="toast-action">${esc(actionLabel)}</button>`
      : ''
  }</div>`;
  root.classList.add('is-visible');
  const actionButton = root.querySelector('#toast-action');
  if (actionButton) {
    actionButton.addEventListener(
      'click',
      () => {
        hideToast();
        onAction?.();
      },
      { once: true }
    );
  }
  state.toastTimer = setTimeout(hideToast, duration);
}
