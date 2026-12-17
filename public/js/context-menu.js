/* App-specific right-click menus, plus the Settings editor for their actions. */

import {
  state,
  api,
  openBaseModal,
  closeBaseModal,
  openConfirm,
  showToast,
  CONTEXT_MENU_DEFAULTS,
  normalizeAppSettings,
  markSettingsWrite,
} from './core.js';
import { esc, icon, safeColor, localImageSrc } from './utils.js';
import { refreshAfterWrite } from './views.js';
import { openInspector } from './inspector.js';
import { prepareImageFile } from './capture-fields.js';
import { openCoverAdjuster } from './cover-adjust.js';

export const CONTEXT_ACTIONS = {
  shelf: [
    ['open', 'Open shelf'],
    ['edit', 'Edit shelf'],
    ['image', 'Change shelf image'],
    ['text', 'Change shelf text'],
    ['resize', 'Resize shelf'],
    ['assign', 'Assign collection'],
  ],
  card: [
    ['open', 'Open item'],
    ['pin', 'Pin or unpin'],
    ['move', 'Move to collection'],
    ['review', 'Mark reviewed'],
    ['copy', 'Copy source link'],
    ['delete', 'Delete item'],
    ['background', 'Change card background'],
  ],
  image: [
    ['open', 'Open item'],
    ['source', 'Open source'],
    ['replace', 'Replace image'],
    ['adjust', 'Adjust cover'],
    ['pin', 'Pin or unpin'],
    ['move', 'Move to collection'],
    ['review', 'Mark reviewed'],
    ['copy', 'Copy source link'],
    ['delete', 'Delete item'],
  ],
  thought: [
    ['open', 'Open item'],
    ['pin', 'Pin or unpin'],
    ['move', 'Move to collection'],
    ['review', 'Mark reviewed'],
    ['copy', 'Copy source link'],
    ['delete', 'Delete item'],
    ['background', 'Change card background'],
  ],
};

const CONTEXT_LABELS = {
  shelf: 'Shelf',
  card: 'Capture card',
  image: 'Image capture',
  thought: 'Capture without an image',
};

let menuElement = null;
let menuCleanup = null;

function closeMenu() {
  menuCleanup?.();
  menuCleanup = null;
  menuElement?.remove();
  menuElement = null;
}

function actionLabel(type, id) {
  return CONTEXT_ACTIONS[type]?.find(([key]) => key === id)?.[1] || id;
}

function menuActions(type, item) {
  const settings = normalizeAppSettings(state.library.settings);
  const configured = [...(settings.contextMenus[type] || CONTEXT_MENU_DEFAULTS[type] || [])];
  if (type === 'image' && item?.image && configured.includes('replace') && !configured.includes('adjust')) {
    configured.splice(configured.indexOf('replace') + 1, 0, 'adjust');
  }
  return configured.filter((id) => {
    if (!CONTEXT_ACTIONS[type]?.some(([key]) => key === id)) return false;
    if (type === 'image' && id === 'replace') return Boolean(item?.image);
    if (type === 'image' && id === 'adjust') return Boolean(item?.image);
    if (type === 'image' && id === 'source') return Boolean(item?.url);
    if ((type === 'thought' || type === 'card') && id === 'background') return !item?.image;
    if (type === 'card' && id === 'copy') return Boolean(item?.url || item?.source || item?.title);
    return true;
  });
}

function positionMenu(menu, x, y) {
  const rect = menu.getBoundingClientRect();
  const pad = 8;
  const left = Math.min(Math.max(pad, x), window.innerWidth - rect.width - pad);
  const top = Math.min(Math.max(pad, y), window.innerHeight - rect.height - pad);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

function showMenu(type, item, x, y) {
  closeMenu();
  const actions = menuActions(type, item);
  if (!actions.length) return;
  const menu = document.createElement('div');
  menu.className = 'context-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', `${CONTEXT_LABELS[type]} actions`);
  menu.innerHTML = actions
    .map(
      (id) =>
        `<button type="button" class="context-menu-item" role="menuitem" data-ctx-action="${esc(id)}">${esc(actionLabel(type, id))}</button>`
    )
    .join('');
  document.body.appendChild(menu);
  menuElement = menu;
  positionMenu(menu, x, y);

  const buttons = Array.from(menu.querySelectorAll('[data-ctx-action]'));
  const focusAt = (index) => {
    const button = buttons[(index + buttons.length) % buttons.length];
    if (!button) return;
    try {
      button.focus({ preventScroll: true });
    } catch {
      button.focus();
    }
  };
  focusAt(0);

  const onKey = (event) => {
    const current = buttons.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      closeMenu();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusAt(current + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      focusAt(current - 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      focusAt(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      focusAt(buttons.length - 1);
    }
  };
  const onPointer = (event) => {
    if (!menu.contains(event.target)) closeMenu();
  };
  const onScroll = (event) => {
    /* Scrolling inside a tall menu in a short window must not close it. */
    if (event?.target instanceof Node && menu.contains(event.target)) return;
    closeMenu();
  };
  const onResize = () => closeMenu();
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('pointerdown', onPointer, true);
  window.addEventListener('resize', onResize);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('blur', onResize);
  menuCleanup = () => {
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('pointerdown', onPointer, true);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('blur', onResize);
  };

  menu.addEventListener('click', (event) => {
    const button = event.target.closest('[data-ctx-action]');
    if (!button) return;
    const action = button.dataset.ctxAction;
    closeMenu();
    runAction(type, action, item).catch((error) => showToast(error?.message || 'That action did not work.'));
  });
}

async function patchItem(item, patch, message) {
  await api(`/api/items/${encodeURIComponent(item.id)}`, { method: 'PATCH', body: patch });
  await refreshAfterWrite();
  if (message) showToast(message);
}

function openMoveModal(item) {
  const options = [
    ['', 'Unsorted'],
    ...state.library.collections.map((collection) => [collection.id, collection.name]),
  ];
  openBaseModal({
    kind: 'move-item',
    trigger: document.activeElement,
    html: `<section class="modal sheet-modal context-action-modal" role="dialog" aria-modal="true" aria-labelledby="move-title">
      <header class="sheet-head"><div><p class="eyebrow">Move item</p><h2 class="sheet-title" id="move-title">Choose a collection</h2></div><button type="button" class="icon-btn" data-close-modal aria-label="Close">${icon('close', 18)}</button></header>
      <form id="move-form"><div class="sheet-body"><label class="field"><span class="field-label">Collection</span><select id="move-collection">${options.map(([value, label]) => `<option value="${esc(value)}"${value === (item.collectionId || '') ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select></label></div>
      <footer class="sheet-foot"><span></span><div class="foot-actions"><button type="button" class="btn btn-outline" data-close-modal>Cancel</button><button type="submit" class="btn btn-accent">Move item</button></div></footer></form>
    </section>`,
    initialFocus: '#move-collection',
    onReady: (layer, signal) => {
      layer.querySelector('#move-form')?.addEventListener(
        'submit',
        async (event) => {
          event.preventDefault();
          const collectionId = layer.querySelector('#move-collection')?.value || null;
          await patchItem(item, { collectionId }, 'Item moved.');
          closeBaseModal({ restoreFocus: false });
        },
        { signal }
      );
    },
  });
}

function openBackgroundModal(item) {
  const presets = normalizeAppSettings(state.library.settings).colorPresets;
  const current = safeColor(item.backgroundColor, '#1c1c1c');
  openBaseModal({
    kind: 'item-background',
    trigger: document.activeElement,
    html: `<section class="modal sheet-modal context-action-modal" role="dialog" aria-modal="true" aria-labelledby="bg-title">
      <header class="sheet-head"><div><p class="eyebrow">Card background</p><h2 class="sheet-title" id="bg-title">Choose a colour</h2></div><button type="button" class="icon-btn" data-close-modal aria-label="Close">${icon('close', 18)}</button></header>
      <form id="bg-form"><div class="sheet-body"><p class="settings-lede">This colour shows only when the item has no photo. Text switches between light and dark for contrast.</p>
      <div class="color-custom"><label class="color-picker" for="item-bg-color"><input id="item-bg-color" type="color" value="${esc(current)}" /><span>Background</span></label><label class="color-hex" for="item-bg-hex"><span class="sr-only">Hex value</span><input id="item-bg-hex" type="text" maxlength="7" value="${esc(item.backgroundColor || '')}" placeholder="Theme default" /></label><button type="button" class="link-btn link-btn--muted" id="item-bg-reset">Use theme default</button></div>
      <div class="color-presets">${presets.map((hex) => `<button type="button" class="color-preset" data-bg-preset="${esc(hex)}" style="--swatch:${esc(hex)}" aria-label="Use ${esc(hex)}"></button>`).join('')}</div></div>
      <footer class="sheet-foot"><span></span><div class="foot-actions"><button type="button" class="btn btn-outline" data-close-modal>Cancel</button><button type="submit" class="btn btn-accent">Save background</button></div></footer></form>
    </section>`,
    initialFocus: '#item-bg-color',
    onReady: (layer, signal) => {
      const picker = layer.querySelector('#item-bg-color');
      const hex = layer.querySelector('#item-bg-hex');
      const sync = (value) => {
        if (picker) picker.value = value || '#1c1c1c';
        if (hex) hex.value = value || '';
      };
      picker?.addEventListener('input', () => sync(picker.value), { signal });
      hex?.addEventListener('input', () => {
        let value = hex.value.trim().toLowerCase();
        if (value && !value.startsWith('#')) value = `#${value}`;
        if (/^#[0-9a-f]{6}$/.test(value)) sync(value);
      });
      layer.querySelector('#item-bg-reset')?.addEventListener('click', () => sync(''), { signal });
      layer.querySelectorAll('[data-bg-preset]').forEach((button) => {
        button.addEventListener('click', () => sync(button.dataset.bgPreset), { signal });
      });
      layer.querySelector('#bg-form')?.addEventListener(
        'submit',
        async (event) => {
          event.preventDefault();
          const value = layer.querySelector('#item-bg-hex')?.value.trim() || '';
          await patchItem(item, { backgroundColor: value || null }, 'Card background saved.');
          closeBaseModal({ restoreFocus: false });
        },
        { signal }
      );
    },
  });
}

function replaceImage(item) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const prepared = await prepareImageFile(file);
      const uploaded = await api('/api/upload', {
        method: 'POST',
        body: prepared,
        headers: { 'Content-Type': prepared.type || 'image/jpeg' },
      });
      if (!uploaded?.image) throw new Error('The image could not be uploaded.');
      await patchItem(item, { image: uploaded.image, imageAlt: item.title || '' }, 'Image replaced.');
    } catch (error) {
      showToast(error?.message || 'That image could not be used.');
    }
  });
  input.click();
}

async function runAction(type, action, item) {
  if (type === 'shelf') {
    const slot = Number(item.slot);
    const { openSettingsModal } = await import('./settings.js');
    if (action === 'open') {
      location.hash = `${state.route === 'library' ? '#/library' : '#/home'}?shelf=${slot}`;
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    } else if (action === 'edit') {
      openSettingsModal(null, { slot });
    } else if (action === 'image') {
      openSettingsModal(null, { slot });
      setTimeout(() => document.querySelector('#settings-shelf-image-choose')?.click(), 120);
    } else if (action === 'text') {
      openSettingsModal(null, { slot });
      setTimeout(() => document.querySelector('#settings-shelf-title')?.focus(), 120);
    } else if (action === 'resize') {
      openSettingsModal(null, { slot });
      setTimeout(() => document.querySelector('#settings-shelf-height-number')?.focus(), 120);
    } else if (action === 'assign') {
      openSettingsModal(null, { slot });
      setTimeout(() => document.querySelector('#settings-shelf-collection')?.focus(), 120);
    }
    return;
  }

  if (action === 'open') return openInspector(item.id);
  if (action === 'pin') return patchItem(item, { pinned: !item.pinned }, item.pinned ? 'Unpinned.' : 'Pinned to top.');
  if (action === 'move') return openMoveModal(item);
  if (action === 'review') return patchItem(item, { reviewStatus: 'reviewed' }, 'Marked reviewed.');
  if (action === 'copy') {
    const value = item.url || item.source || item.title || '';
    if (!value) throw new Error('This item has no link to copy.');
    await navigator.clipboard.writeText(value);
    showToast('Source link copied.');
    return;
  }
  if (action === 'source') {
    if (!item.url) throw new Error('This item has no source link.');
    window.open(item.url, '_blank', 'noopener,noreferrer');
    return;
  }
  if (action === 'replace') return replaceImage(item);
  if (action === 'adjust') {
    const live = state.library.items.find((entry) => entry.id === item.id) || item;
    if (!live?.image) return;
    openCoverAdjuster({
      src: localImageSrc(live.image),
      crop: live.coverCrop || null,
      aspect: 3 / 4.5,
      title: live.title || 'Item',
      destination: 'library cards',
      onSave: async (coverCrop) => {
        await patchItem(live, { coverCrop }, coverCrop ? 'Cover position saved.' : 'Cover position reset.');
      },
    });
    return;
  }
  if (action === 'background') return openBackgroundModal(item);
  if (action === 'delete') {
    openConfirm({
      eyebrow: 'Remove item',
      title: 'Delete this item?',
      bodyHtml: `<p>“${esc(item.title || 'This item')}” will be removed. This cannot be undone.</p>`,
      confirmLabel: 'Delete item',
      danger: true,
      onConfirm: async () => {
        await api(`/api/items/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
        await refreshAfterWrite();
        showToast('Item deleted.');
      },
    });
  }
}

function resolveContextTarget(target) {
  /* Cards inside a collection's shelf stage must keep their item menu. */
  const card = target.closest('[data-item-id]');
  if (card) {
    const item = state.library.items.find((entry) => entry.id === card.dataset.itemId);
    if (!item) return null;
    const type = item.type === 'image' ? 'image' : item.type === 'thought' ? 'thought' : 'card';
    return { type, item };
  }
  const shelf = target.closest('[data-shelf-slot], [data-shelf-stage]');
  if (shelf) {
    const rawSlot = shelf.dataset.shelfSlot ?? shelf.dataset.shelfStage;
    const slot = Number(rawSlot);
    if (Number.isInteger(slot) && slot >= 0 && slot < 5) return { type: 'shelf', item: { slot } };
  }
  return null;
}

export function bindContextMenus() {
  document.addEventListener('contextmenu', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('input, textarea, select, [contenteditable="true"]')) return;
    const resolved = resolveContextTarget(target);
    if (!resolved) return;
    event.preventDefault();
    showMenu(resolved.type, resolved.item, event.clientX, event.clientY);
  });

  /* Keyboard equivalent: Shift+F10 or the Context Menu key opens the menu on the focused card or shelf. */
  document.addEventListener('keydown', (event) => {
    if (!(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) return;
    const target = document.activeElement instanceof Element ? document.activeElement : null;
    if (!target) return;
    if (target.closest('input, textarea, select, [contenteditable="true"]')) return;
    const resolved = resolveContextTarget(target);
    if (!resolved) return;
    event.preventDefault();
    const rect = target.getBoundingClientRect();
    const x = Math.min(window.innerWidth - 12, Math.max(12, rect.left + Math.min(rect.width / 2, 80)));
    const y = Math.min(window.innerHeight - 12, Math.max(12, rect.top + rect.height / 2));
    showMenu(resolved.type, resolved.item, x, y);
  });
}

/* ------------------------------------------------------------------ */
/* Settings editor                                                     */
/* ------------------------------------------------------------------ */

function contextRowsMarkup(type, visible) {
  const all = CONTEXT_ACTIONS[type];
  const ordered = [
    ...visible.filter((id) => all.some(([key]) => key === id)),
    ...all.map(([id]) => id).filter((id) => !visible.includes(id)),
  ];
  return ordered
    .map((id) => {
      const shown = visible.includes(id);
      return `<div class="context-setting-row" data-context-row="${esc(id)}">
        <label class="context-setting-toggle"><input type="checkbox" data-context-toggle="${esc(id)}" ${shown ? 'checked' : ''} /><span>${esc(actionLabel(type, id))}</span></label>
        <span class="context-setting-order"><button type="button" class="icon-btn" data-context-up="${esc(id)}" aria-label="Move ${esc(actionLabel(type, id))} up">↑</button><button type="button" class="icon-btn" data-context-down="${esc(id)}" aria-label="Move ${esc(actionLabel(type, id))} down">↓</button></span>
      </div>`;
    })
    .join('');
}

export function contextMenuSettingsMarkup(settings) {
  const menus = normalizeAppSettings(settings).contextMenus;
  return `<section class="settings-section" id="settings-context-menus" aria-labelledby="settings-context-title">
    <div class="settings-section-head"><div><p class="eyebrow">06 <span class="eyebrow-slash">/</span> Context menus</p><h3 id="settings-context-title">Right-click actions</h3></div><button type="button" class="btn btn-quiet btn-small" id="settings-context-reset">Reset to default menu</button></div>
    <p class="settings-lede">Choose which actions appear, and in what order. Unchecked actions stay hidden. Text fields keep the normal cut, copy, and paste menu.</p>
    <div class="context-settings-grid">
      ${Object.keys(CONTEXT_ACTIONS).map((type) => `<div class="context-settings-group" data-context-group="${type}"><h4>${esc(CONTEXT_LABELS[type])}</h4>${contextRowsMarkup(type, menus[type] || [])}</div>`).join('')}
    </div>
  </section>`;
}

export function bindContextMenuSettings(layer, signal, active) {
  const save = async () => {
    const contextMenus = {};
    layer.querySelectorAll('[data-context-group]').forEach((group) => {
      const type = group.dataset.contextGroup;
      contextMenus[type] = Array.from(group.querySelectorAll('[data-context-row]'))
        .filter((row) => row.querySelector('[data-context-toggle]')?.checked)
        .map((row) => row.dataset.contextRow);
    });
    markSettingsWrite();
    try {
      const data = await api('/api/settings', { method: 'PATCH', body: { contextMenus } });
      state.library.settings = normalizeAppSettings(data.settings);
      markSettingsWrite();
      showToast('Context menu saved.');
    } catch (error) {
      showToast(error?.message || 'Could not save the context menu.');
    }
  };

  layer.querySelector('#settings-context-menus')?.addEventListener(
    'click',
    (event) => {
      const button = event.target.closest('button');
      if (!button) return;
      if (button.id === 'settings-context-reset') {
        const defaults = CONTEXT_MENU_DEFAULTS;
        layer.querySelectorAll('[data-context-group]').forEach((group) => {
          const type = group.dataset.contextGroup;
          group.innerHTML = `<h4>${esc(CONTEXT_LABELS[type])}</h4>${contextRowsMarkup(type, defaults[type] || [])}`;
        });
        save();
        return;
      }
      const row = button.closest('[data-context-row]');
      if (!row) return;
      if (button.dataset.contextUp !== undefined) {
        const previous = row.previousElementSibling;
        if (previous && previous.classList.contains('context-setting-row')) row.parentNode.insertBefore(row, previous);
        save();
      } else if (button.dataset.contextDown !== undefined) {
        const next = row.nextElementSibling;
        if (next && next.classList.contains('context-setting-row')) row.parentNode.insertBefore(next, row);
        save();
      }
    },
    { signal }
  );
  layer.querySelector('#settings-context-menus')?.addEventListener(
    'change',
    (event) => {
      if (event.target.matches('[data-context-toggle]')) save();
    },
    { signal }
  );
}
