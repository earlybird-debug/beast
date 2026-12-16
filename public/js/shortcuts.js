/* Keyboard shortcut catalog, validation, conflict checks, and key matching.
   Shared by the browser UI and the local server. No DOM access at module load. */

export const SHORTCUT_ACTIONS = [
  { id: 'capture', label: 'Open Capture', description: 'Start a new link, thought, or image.', defaultKey: 'c', scope: 'anywhere' },
  { id: 'home', label: 'Go to Home', description: 'Return to the opening shelves.', defaultKey: 'h', scope: 'anywhere' },
  { id: 'search', label: 'Search the Library', description: 'Jump to Library search.', defaultKey: '/', scope: 'anywhere' },
  { id: 'games', label: 'Open Games & Apps', description: 'Open the launch hub.', defaultKey: 'g', scope: 'anywhere' },
  { id: 'inboxNext', label: 'Inbox: next card', description: 'Focus the next card in Inbox.', defaultKey: 'j', scope: 'inbox' },
  { id: 'inboxPrev', label: 'Inbox: previous card', description: 'Focus the previous card in Inbox.', defaultKey: 'k', scope: 'inbox' },
  { id: 'inboxSelect', label: 'Inbox: select card', description: 'Select or unselect the focused card.', defaultKey: 'x', scope: 'inbox' },
  { id: 'inboxReview', label: 'Inbox: mark reviewed', description: 'Mark the focused card reviewed.', defaultKey: 'r', scope: 'inbox' },
];

export const SHORTCUT_ACTION_IDS = SHORTCUT_ACTIONS.map((action) => action.id);
export const SHORTCUT_DEFAULTS = Object.fromEntries(SHORTCUT_ACTIONS.map((action) => [action.id, action.defaultKey]));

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
export function shortcutConflict(combo, actionId, shortcuts = SHORTCUT_DEFAULTS) {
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
  for (const action of SHORTCUT_ACTIONS) {
    if (action.id === actionId) continue;
    if (normalizeShortcutKey(shortcuts?.[action.id]) === normalized) {
      return { type: 'duplicate', message: `Already used by “${action.label}”. Choose a different shortcut.` };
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

/** Repair missing or duplicate saved shortcuts without throwing. */
export function normalizeShortcuts(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const result = {};
  const used = new Set();
  for (const action of SHORTCUT_ACTIONS) {
    let candidate = normalizeShortcutKey(source[action.id]);
    if (!candidate || shortcutConflict(candidate, action.id, result)) candidate = action.defaultKey;
    if (used.has(candidate) || shortcutConflict(candidate, action.id, result)) candidate = freeFallback(used);
    result[action.id] = candidate;
    used.add(candidate);
  }
  return result;
}

/** Strict validation for saving from Settings. */
export function validateShortcutMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Shortcuts must be a list of actions and keys.' };
  }
  const result = {};
  for (const action of SHORTCUT_ACTIONS) {
    const value = raw[action.id];
    if (value === undefined) {
      const conflict = shortcutConflict(action.defaultKey, action.id, result);
      if (conflict) return { ok: false, error: `${action.label}: ${conflict.message}` };
      result[action.id] = action.defaultKey;
      continue;
    }
    const normalized = normalizeShortcutKey(value);
    if (!normalized) {
      return { ok: false, error: `Choose a valid shortcut for “${action.label}”.` };
    }
    const conflict = shortcutConflict(normalized, action.id, result);
    if (conflict) return { ok: false, error: `${action.label}: ${conflict.message}` };
    result[action.id] = normalized;
  }
  return { ok: true, shortcuts: result };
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
