/* Shared client state, local API helper, modal shell, confirm dialog, and toast. */

import { esc } from './utils.js';
import { hydrateImages } from './covers.js';
import { LABEL_FONT_DEFAULT, labelFontStack, normalizeLabelFont } from './fonts.js';
import { SHORTCUT_DEFAULTS, normalizeShortcuts, formatShortcut } from './shortcuts.js';

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

export const CONTEXT_MENU_DEFAULTS = {
  shelf: ['open', 'edit', 'image', 'text', 'resize', 'assign'],
  card: ['open', 'pin', 'move', 'review', 'copy', 'delete', 'background'],
  image: ['open', 'source', 'replace', 'pin', 'move', 'review', 'copy', 'delete'],
  thought: ['open', 'pin', 'move', 'review', 'copy', 'delete', 'background'],
};
export const COLOR_PRESETS = ['#c98f6f', '#7fa392', '#c9ab6e', '#86a4b8', '#b08fa8', '#6f96a3', '#b59d7f', '#b66f55'];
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
  onboardingSeen: false,
  closeToTray: true,
};
export const SHELF_LIMITS = {
  shelfHeight: { min: 220, max: 1600, step: 10 },
  shelfShare: { min: 15, max: 40, step: 1 },
};

export const state = {
  library: { items: [], collections: [], shelf: [], settings: { ...SHELF_DEFAULTS } },
  info: null,
  route: 'home',
  shelfSlot: null,
  shelfOrigin: 'home',
  shelfQuery: '',
  shelfReturn: null,
  filters: { q: '', type: 'all', status: 'all', collection: 'all', sort: 'newest' },
  modal: null,
  confirm: null,
  toastTimer: null,
  selected: new Set(),
  settingsRevision: 0,
  launcher: { entries: [], loaded: false },
  launcherFilter: 'all',
  reminders: { reminders: [], loaded: false, error: '', focusId: null },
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
    onboardingSeen: source.onboardingSeen === true,
    closeToTray: source.closeToTray !== false,
  };
}

function lightenHex(hex, amount = 0.12) {
  const value = cleanHex(hex, SHELF_DEFAULTS.accent).slice(1);
  const parts = [0, 2, 4].map((index) => parseInt(value.slice(index, index + 2), 16));
  return `#${parts
    .map((part) => Math.min(255, Math.round(part + (255 - part) * amount)).toString(16).padStart(2, '0'))
    .join('')}`;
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
  document.documentElement.style.setProperty('--accent', settings.accent);
  document.documentElement.style.setProperty('--accent-hover', lightenHex(settings.accent));
  document.documentElement.style.setProperty('--accent-soft', `color-mix(in srgb, ${settings.accent} 45%, transparent)`);
  document.documentElement.style.setProperty('--capture-bg', settings.captureBg);
  document.documentElement.dataset.cardDensity = settings.cardDensity;
  document.documentElement.dataset.imageFit = settings.imageFit;
  document.querySelectorAll('[data-shortcut-hint="capture"]').forEach((hint) => {
    hint.textContent = formatShortcut(settings.shortcuts.capture);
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
    throw new Error('The local server is not answering. Is beast still running?');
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

export function openBaseModal({ kind, html, onReady, onClose = null, initialFocus = null, trigger = null }) {
  if (state.confirm) closeConfirm({ restoreFocus: false });
  if (state.modal) closeBaseModal({ restoreFocus: false });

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
  };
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

export function closeBaseModal({ restoreFocus = true } = {}) {
  if (state.confirm) closeConfirm({ restoreFocus: false });
  const active = state.modal;
  if (!active) return;
  state.modal = null;
  active.controller.abort();
  active.layer.remove();
  setBodyModalState();
  try {
    active.onClose?.();
  } catch {
    /* Closing must not fail because a cleanup callback did. */
  }
  if (restoreFocus) {
    const trigger = active.trigger;
    if (trigger && trigger.isConnected && typeof trigger.focus === 'function') {
      trigger.focus({ preventScroll: true });
    } else {
      $('#main')?.focus({ preventScroll: true });
    }
  }
}

export function closeConfirm({ restoreFocus = true } = {}) {
  const active = state.confirm;
  if (!active) return;
  state.confirm = null;
  active.controller.abort();
  active.layer.remove();
  setBodyModalState();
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
