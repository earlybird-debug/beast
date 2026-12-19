/* Keyboard shortcut catalog, validation, conflict checks, and key matching.
   Shared by the browser UI and the local server. No DOM access at module load. */

export const SHORTCUT_ACTIONS = [
  { id: 'capture', label: 'Open Capture', description: 'Start a new link, thought, image, or file.', defaultKey: 'c', scope: 'anywhere' },
  { id: 'home', label: 'Go to Home', description: 'Return to the opening shelves.', defaultKey: 'h', scope: 'anywhere' },
  { id: 'search', label: 'Search the Library', description: 'Jump to Library search.', defaultKey: '/', scope: 'anywhere' },
  { id: 'games', label: 'Open Games & Apps', description: 'Open the launch hub.', defaultKey: 'g', scope: 'anywhere' },
  { id: 'email', label: 'Open Email', description: 'Open your connected mailboxes.', defaultKey: 'e', scope: 'anywhere' },
  { id: 'reminders', label: 'Open Reminders', description: 'Open reminders and timers.', defaultKey: 'm', scope: 'anywhere' },
  { id: 'listening', label: 'Open Listening', description: 'Open local music and Spotify in Listening.', defaultKey: 'l', scope: 'anywhere' },
  { id: 'inboxNext', label: 'Inbox: next card', description: 'Focus the next card in Inbox.', defaultKey: 'j', scope: 'inbox' },
  { id: 'inboxPrev', label: 'Inbox: previous card', description: 'Focus the previous card in Inbox.', defaultKey: 'k', scope: 'inbox' },
  { id: 'inboxSelect', label: 'Inbox: select card', description: 'Select or unselect the focused card.', defaultKey: 'x', scope: 'inbox' },
  { id: 'inboxReview', label: 'Inbox: mark reviewed', description: 'Mark the focused card reviewed.', defaultKey: 'r', scope: 'inbox' },
];

export const SHELF_SHORTCUT_ACTIONS = Array.from({ length: 5 }, (_, slot) => ({
  id: `shelf:${slot}`,
  label: `Open shelf ${String(slot + 1).padStart(2, '0')}`,
  description: 'Open this opening shelf inside Beast. Starts unset so you can choose your own key.',
  defaultKey: '',
  scope: 'anywhere',
  optional: true,
  shelfSlot: slot,
}));

export const ALL_SHORTCUT_ACTIONS = [...SHORTCUT_ACTIONS, ...SHELF_SHORTCUT_ACTIONS];
export const SHORTCUT_ACTION_IDS = ALL_SHORTCUT_ACTIONS.map((action) => action.id);
export const SHORTCUT_DEFAULTS = Object.fromEntries(ALL_SHORTCUT_ACTIONS.map((action) => [action.id, action.defaultKey]));

/** Human-readable label for an action id or catalog entry, with optional live labels. */
export function shortcutLabel(actionOrId, labels = null) {
  const action = typeof actionOrId === 'string'
    ? ALL_SHORTCUT_ACTIONS.find((entry) => entry.id === actionOrId)
    : actionOrId;
  if (!action) return String(actionOrId || '');
  if (labels && typeof labels === 'object' && labels[action.id]) return String(labels[action.id]);
  return action.label;
}

/** Return catalog actions with optional live labels applied (for Settings and tests). */
export function allShortcutActions(labels = null) {
  return ALL_SHORTCUT_ACTIONS.map((action) => ({ ...action, label: shortcutLabel(action, labels) }));
}

const MODIFIER_ORDER = ['ctrl', 'alt', 'shift', 'meta'];
const KEY_PATTERN = /^[a-z0-9/.,;'\[\]=?-]$/;
const SPECIAL_KEYS = new Set([
  'escape', 'tab', 'enter', 'space', 'backspace', 'delete', 'insert',
  'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'home', 'end', 'pageup', 'pagedown',
  'contextmenu', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12',
]);

/** Return a canonical shortcut string, or null when the value is not a usable key. */
export function normalizeShortcutKey(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim().toLowerCase();
  if (!raw) return null;
  const parts = raw.split('+').map((part) => part.trim()).filter(Boolean);
  if (!parts.length) return null;
  const key = parts.pop();
  if (!key || !(KEY_PATTERN.test(key) || SPECIAL_KEYS.has(key))) return null;
  const mods = new Set();
  for (const part of parts) {
    const mod = part === 'control' ? 'ctrl' : part === 'cmd' || part === 'command' || part === 'win' ? 'meta' : part;
    if (!MODIFIER_ORDER.includes(mod)) return null;
    mods.add(mod);
  }
  return [...MODIFIER_ORDER.filter((mod) => mods.has(mod)), key].join('+');
}

export function formatShortcut(combo) {
  const normalized = normalizeShortcutKey(combo);
  if (!normalized) return 'Not set';
  const parts = normalized.split('+');
  const key = parts.pop();
  const labels = { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', meta: 'Meta' };
  const keyLabels = {
    arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→',
    escape: 'Esc', enter: 'Enter', tab: 'Tab', space: 'Space', backspace: 'Backspace',
    delete: 'Delete', insert: 'Insert', home: 'Home', end: 'End', pageup: 'Page Up', pagedown: 'Page Down',
    contextmenu: 'Menu',
  };
  const keyLabel = keyLabels[key] || (key.length === 1 ? key.toUpperCase() : key.toUpperCase());
  return [...parts.map((part) => labels[part] || part), keyLabel].join(' + ');
}

const RESERVED_BEAST = new Map([
  ['escape', 'Reserved by beast to close dialogs and leave a shelf.'],
  ['tab', 'Reserved by beast to move focus inside dialogs.'],
  ['enter', 'Reserved by beast to open the focused card.'],
  ['arrowup', 'Reserved by beast to move between cards and resize shelves.'],
  ['arrowdown', 'Reserved by beast to move between cards and resize shelves.'],
  ['arrowleft', 'Reserved by beast to resize shelves.'],
  ['arrowright', 'Reserved by beast to resize shelves.'],
  ['home', 'Reserved by beast to jump a shelf handle to its minimum.'],
  ['end', 'Reserved by beast to jump a shelf handle to its maximum.'],
  ['shift+f10', 'Reserved by beast to open the context menu.'],
  ['contextmenu', 'Reserved by beast to open the context menu.'],
]);

const TEXT_EDITING = new Set([
  'ctrl+a', 'ctrl+c', 'ctrl+v', 'ctrl+x', 'ctrl+z', 'ctrl+y', 'ctrl+shift+z',
  'ctrl+backspace', 'ctrl+delete', 'ctrl+insert', 'shift+insert', 'shift+delete',
  'ctrl+arrowleft', 'ctrl+arrowright', 'ctrl+arrowup', 'ctrl+arrowdown',
  'ctrl+shift+arrowleft', 'ctrl+shift+arrowright', 'ctrl+home', 'ctrl+end',
  'shift+arrowleft', 'shift+arrowright', 'shift+arrowup', 'shift+arrowdown',
  'alt+arrowleft', 'alt+arrowright',
]);

const SYSTEM_AND_BROWSER = new Set([
  'alt+tab', 'alt+f4', 'alt+space', 'ctrl+shift+esc', 'ctrl+alt+delete',
  'ctrl+w', 'ctrl+t', 'ctrl+n', 'ctrl+shift+n', 'ctrl+shift+t', 'ctrl+l',
  'ctrl+r', 'ctrl+shift+r', 'ctrl+f', 'ctrl+h', 'ctrl+j', 'ctrl+p', 'ctrl+s',
  'ctrl+u', 'ctrl+d', 'ctrl+shift+i', 'ctrl+shift+j', 'ctrl+shift+c', 'ctrl+shift+k',
  'ctrl+shift+m', 'ctrl+shift+o', 'ctrl+shift+p', 'ctrl+shift+s', 'ctrl+shift+w',
  'ctrl+plus', 'ctrl+-', 'ctrl+0', 'ctrl+tab', 'ctrl+shift+tab', 'ctrl+pageup', 'ctrl+pagedown',
  'ctrl+1', 'ctrl+2', 'ctrl+3', 'ctrl+4', 'ctrl+5', 'ctrl+6', 'ctrl+7', 'ctrl+8', 'ctrl+9',
  'f1', 'f5', 'f11', 'f12', 'alt+left', 'alt+right', 'alt+home',
]);

/** Explain why a shortcut cannot be used for an action, or return null when it is free. */
export function shortcutConflict(combo, actionId, shortcuts = SHORTCUT_DEFAULTS, disabledIds = null, labels = null) {
  const normalized = normalizeShortcutKey(combo);
  if (!normalized) {
    return { type: 'invalid', message: 'Use a letter, number, or punctuation key, with optional Ctrl, Alt, or Shift.' };
  }
  if (RESERVED_BEAST.has(normalized)) {
    return { type: 'beast', message: RESERVED_BEAST.get(normalized) };
  }
  if (TEXT_EDITING.has(normalized)) {
    return { type: 'text', message: 'Used for text editing in fields. Choose a different shortcut.' };
  }
  if (SYSTEM_AND_BROWSER.has(normalized)) {
    return { type: 'system', message: 'Used by Windows or the browser/WebView. Choose a different shortcut.' };
  }
  if (normalized.startsWith('meta+')) {
    return { type: 'system', message: 'Uses the Windows key, which Windows reserves for system actions.' };
  }
  const disabledSet = disabledIds instanceof Set ? disabledIds : new Set(Array.isArray(disabledIds) ? disabledIds : []);
  for (const action of ALL_SHORTCUT_ACTIONS) {
    if (action.id === actionId) continue;
    if (normalizeShortcutKey(shortcuts?.[action.id]) === normalized) {
      const disabledNote = disabledSet.has(action.id) ? ' (disabled for now)' : '';
      return {
        type: 'duplicate',
        message: `Already used by “${shortcutLabel(action, labels)}”${disabledNote}. Choose a different shortcut.`,
      };
    }
  }
  return null;
}

function freeFallback(used) {
  for (const key of 'abcdefghijklmnopqrstuvwxyz0123456789') {
    if (!used.has(key)) return key;
  }
  for (const key of 'abcdefghijklmnopqrstuvwxyz') {
    const combo = `alt+${key}`;
    if (!used.has(combo) && !shortcutConflict(combo, '__fallback__', {})) return combo;
  }
  return 'f2';
}

function isExplicitEmpty(source, id) {
  return Object.prototype.hasOwnProperty.call(source, id)
    && typeof source[id] === 'string'
    && source[id].trim() === '';
}

/** Repair missing or duplicate saved shortcuts without throwing. Explicit '' stays unset. */
export function normalizeShortcuts(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const result = {};
  const used = new Set();
  for (const action of ALL_SHORTCUT_ACTIONS) {
    let candidate = '';
    const hasValue = Object.prototype.hasOwnProperty.call(source, action.id);
    if (hasValue && isExplicitEmpty(source, action.id)) {
      candidate = '';
    } else {
      const normalized = normalizeShortcutKey(source[action.id]);
      if (normalized && !shortcutConflict(normalized, action.id, result)) {
        candidate = normalized;
      } else if (action.optional) {
        candidate = '';
      } else {
        const fallback = action.defaultKey;
        if (fallback && !used.has(fallback) && !shortcutConflict(fallback, action.id, result)) candidate = fallback;
        else candidate = freeFallback(used);
      }
    }
    if (candidate && (used.has(candidate) || shortcutConflict(candidate, action.id, result))) {
      candidate = action.optional ? '' : freeFallback(used);
    }
    result[action.id] = candidate;
    if (candidate) used.add(candidate);
  }
  return result;
}

/** Strict validation for saving from Settings. Empty values remove a shortcut. */
export function validateShortcutMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Shortcuts must be a list of actions and keys.' };
  }
  const result = {};
  for (const action of ALL_SHORTCUT_ACTIONS) {
    const hasValue = Object.prototype.hasOwnProperty.call(raw, action.id);
    const value = raw[action.id];
    if (!hasValue || value === undefined) {
      const fallback = action.defaultKey || '';
      if (fallback) {
        const conflict = shortcutConflict(fallback, action.id, result);
        if (conflict) return { ok: false, error: `${action.label}: ${conflict.message}` };
      }
      result[action.id] = fallback;
      continue;
    }
    if (typeof value === 'string' && value.trim() === '') {
      result[action.id] = '';
      continue;
    }
    const normalized = normalizeShortcutKey(value);
    if (!normalized) {
      return { ok: false, error: `Choose a valid shortcut for “${action.label}”, or remove it.` };
    }
    const conflict = shortcutConflict(normalized, action.id, result);
    if (conflict) return { ok: false, error: `${action.label}: ${conflict.message}` };
    result[action.id] = normalized;
  }
  return { ok: true, shortcuts: result };
}

export function normalizeDisabledShortcuts(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const result = [];
  for (const value of raw) {
    if (typeof value !== 'string' || !SHORTCUT_ACTION_IDS.includes(value) || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

export function validateDisabledShortcuts(raw) {
  if (raw === undefined || raw === null) return { ok: true, shortcutsDisabled: [] };
  if (!Array.isArray(raw)) return { ok: false, error: 'Disabled shortcuts must be a list of actions.' };
  const seen = new Set();
  const result = [];
  for (const value of raw) {
    if (typeof value !== 'string' || !SHORTCUT_ACTION_IDS.includes(value)) {
      return { ok: false, error: 'Choose a valid action to disable.' };
    }
    if (!seen.has(value)) {
      seen.add(value);
      result.push(value);
    }
  }
  return { ok: true, shortcutsDisabled: result };
}

export function eventToShortcut(event) {
  if (!event) return null;
  const rawKey = String(event.key || '');
  if (!rawKey || ['Control', 'Alt', 'Shift', 'Meta', 'OS', 'AltGraph', 'CapsLock'].includes(rawKey)) return null;
  let key = rawKey.length === 1 ? rawKey.toLowerCase() : rawKey.toLowerCase();
  if (key === ' ') key = 'space';
  if (key === 'esc') key = 'escape';
  if (key === 'del') key = 'delete';
  if (key === 'apps') key = 'contextmenu';
  const mods = [];
  if (event.ctrlKey) mods.push('ctrl');
  if (event.altKey) mods.push('alt');
  if (event.shiftKey) mods.push('shift');
  if (event.metaKey) mods.push('meta');
  return normalizeShortcutKey([...mods, key].join('+'));
}

export function shortcutMatches(event, combo) {
  const normalized = normalizeShortcutKey(combo);
  if (!normalized) return false;
  return eventToShortcut(event) === normalized;
}

/* ------------------------------------------------------------------ */
/* Optional Windows global shortcuts                                   */
/* ------------------------------------------------------------------ */

const GLOBAL_KEY_ALIASES = {
  up: 'arrowup',
  down: 'arrowdown',
  left: 'arrowleft',
  right: 'arrowright',
  esc: 'escape',
};

const GLOBAL_KEY_LABELS = {
  escape: 'Esc',
  space: 'Space',
  tab: 'Tab',
  enter: 'Enter',
  backspace: 'Backspace',
  delete: 'Delete',
  insert: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  arrowup: 'Up',
  arrowdown: 'Down',
  arrowleft: 'Left',
  arrowright: 'Right',
};

function parseGlobalShortcut(value) {
  if (typeof value !== 'string') return { ok: false, reason: 'invalid' };
  const trimmed = value.trim().toLowerCase();
  if (!trimmed || trimmed.length > 60) return { ok: false, reason: 'invalid' };
  const parts = trimmed.split('+').map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2) return { ok: false, reason: 'modifier' };
  const rawKey = parts.pop();
  const key = GLOBAL_KEY_ALIASES[rawKey] || rawKey;
  const isLetter = /^[a-z0-9]$/.test(key);
  const specialKey = Object.prototype.hasOwnProperty.call(GLOBAL_KEY_LABELS, key)
    || /^f(?:[1-9]|1[0-2])$/.test(key);
  if (!isLetter && !specialKey) return { ok: false, reason: 'invalid' };
  const mods = new Set();
  for (const part of parts) {
    const mod = part === 'control' ? 'ctrl' : part === 'super' || part === 'meta' || part === 'win' ? 'win' : part;
    if (!['ctrl', 'alt', 'shift', 'win'].includes(mod)) return { ok: false, reason: 'invalid' };
    mods.add(mod);
  }
  if (mods.has('win')) return { ok: false, reason: 'win' };
  if (!mods.has('ctrl') && !mods.has('alt') && !mods.has('shift')) return { ok: false, reason: 'modifier' };
  const keyLabel = isLetter ? key.toUpperCase() : GLOBAL_KEY_LABELS[key] || key.toUpperCase();
  const labels = { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift' };
  const canonical = [...['ctrl', 'alt', 'shift'].filter((mod) => mods.has(mod)).map((mod) => labels[mod]), keyLabel].join('+');
  const normalized = [...['ctrl', 'alt', 'shift'].filter((mod) => mods.has(mod)), key].join('+');
  return { ok: true, canonical, normalized, key };
}

/** Explain why a shortcut cannot be used as a Windows global shortcut, or return null. */
export function globalShortcutConflict(combo, key, otherGlobal = {}, inApp = {}) {
  const parsed = parseGlobalShortcut(combo);
  if (!parsed.ok) {
    if (parsed.reason === 'win') {
      return { type: 'system', message: 'Uses the Windows key, which Windows reserves for system actions. Choose Ctrl, Alt, or Shift instead.' };
    }
    if (parsed.reason === 'modifier') {
      return { type: 'invalid', message: 'Use at least one modifier (Ctrl, Alt, or Shift) plus a key, for example Ctrl+Alt+Space.' };
    }
    return { type: 'invalid', message: 'Use a global shortcut like Ctrl+Alt+Space: Ctrl, Alt, or Shift plus a letter, number, Space, Tab, arrow, or function key.' };
  }
  if (SYSTEM_AND_BROWSER.has(parsed.normalized) || SYSTEM_AND_BROWSER.has(parsed.normalized.replace(/escape$/, 'esc'))) {
    return { type: 'system', message: 'Used by Windows or the browser/WebView. Choose a different global shortcut.' };
  }
  if (TEXT_EDITING.has(parsed.normalized)) {
    return { type: 'text', message: 'Used for text editing in fields. A Windows-wide shortcut would block it in other apps too. Choose a different combination.' };
  }
  if (RESERVED_BEAST.has(parsed.normalized)) {
    return { type: 'beast', message: 'Reserved by beast. Choose a different global shortcut.' };
  }
  const globalLabels = { commandPalette: 'Command palette', quickCapture: 'Quick capture' };
  for (const [otherKey, otherCombo] of Object.entries(otherGlobal || {})) {
    if (otherKey === key || !otherCombo) continue;
    const other = parseGlobalShortcut(otherCombo);
    if (other.ok && other.normalized === parsed.normalized) {
      return { type: 'duplicate', message: `Already used by “${globalLabels[otherKey] || otherKey}”. Choose a different global shortcut.` };
    }
  }
  for (const [actionId, actionCombo] of Object.entries(inApp || {})) {
    if (!actionCombo) continue;
    if (normalizeShortcutKey(actionCombo) === parsed.normalized) {
      const action = ALL_SHORTCUT_ACTIONS.find((entry) => entry.id === actionId);
      return {
        type: 'conflict',
        message: `Already used by the inside-Beast shortcut for “${shortcutLabel(action || actionId)}”. Choose a different combination for Windows.`,
      };
    }
  }
  return null;
}

/** Explain why an inside-Beast shortcut collides with an active Windows global shortcut, or return null. */
export function inAppGlobalShortcutConflict(combo, actionId, globalShortcuts = {}) {
  const normalized = normalizeShortcutKey(combo);
  if (!normalized) return null;
  const globalLabels = { commandPalette: 'Command palette', quickCapture: 'Quick capture' };
  for (const [key, value] of Object.entries(globalShortcuts || {})) {
    if (!value) continue;
    const parsed = parseGlobalShortcut(value);
    if (parsed.ok && parsed.normalized === normalized) {
      return {
        type: 'global',
        message: `Already used by the Windows global shortcut for “${globalLabels[key] || key}”. Choose another key or change that global shortcut in Settings.`,
      };
    }
  }
  return null;
}

export const FIXED_SHORTCUT_REFERENCE = [
  { group: 'Dialogs and navigation', rows: [
    ['Esc', 'Close the top dialog, or go back from a shelf'],
    ['Tab / Shift+Tab', 'Move focus inside an open dialog'],
    ['Enter', 'Open the focused card'],
    ['Shift+F10 / Menu key', 'Open the context menu on a focused card or shelf'],
  ] },
  { group: 'Shelf handles', rows: [
    ['← → / ↑ ↓', 'Resize the focused handle'],
    ['Shift + arrows', 'Splitter step of 5%'],
    ['Home / End', 'Jump to minimum or maximum'],
    ['Double-click', 'Reset the handle to default'],
  ] },
  { group: 'Inbox', rows: [
    ['Enter', 'Open the focused card'],
  ] },
];
