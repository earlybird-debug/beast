/* Configurable navigation: layout choice, page order, visibility, and nav right-click menu. */

import {
  state,
  api,
  showToast,
  normalizeAppSettings,
  normalizeNavOrder,
  applyAppPreferences,
  markSettingsWrite,
  refreshLibrary,
  NAV_PAGE_LABELS,
  NAV_PAGE_IDS,
  MODULE_ROUTES,
  navPageHidden,
  orderedNavPages,
} from './core.js';
import { esc, icon } from './utils.js';
import { navPageIcon, renderNavState } from './views.js';

const LAYOUTS = [
  {
    id: 'top',
    title: 'Horizontal top bar',
    description: 'Page links run across the top beside the beast logo. Labels collapse to icons when the window gets tight.',
  },
  {
    id: 'side',
    title: 'Vertical side bar',
    description: 'A grouped rail on the left keeps every visible page in reach while the content takes the wider area.',
  },
];

function currentSettings() {
  return normalizeAppSettings(state.library.settings);
}

function applyNavLayoutAttribute(layout) {
  document.documentElement.dataset.navLayout = layout === 'side' ? 'side' : 'top';
}

function navOrderMarkup(settings) {
  const order = normalizeNavOrder(settings.navOrder);
  const modules = settings.modules || {};
  return order
    .map((id, index) => {
      const label = NAV_PAGE_LABELS[id] || id;
      const hidden = navPageHidden(id);
      const moduleOff = Boolean(MODULE_ROUTES[id]) && modules[id] === false;
      const tags = `${hidden ? '<span class="nav-order-tag">Hidden</span>' : ''}${moduleOff ? '<span class="nav-order-tag">Module off</span>' : ''}`;
      return `<li class="nav-order-item${hidden ? ' is-hidden-page' : ''}${moduleOff ? ' is-module-off' : ''}" data-nav-order-id="${esc(id)}" draggable="true" tabindex="-1">
        <span class="nav-order-grip" aria-hidden="true">⋮⋮</span>
        <span class="nav-order-icon" aria-hidden="true">${navPageIcon(id, 15)}</span>
        <span class="nav-order-label"><strong>${esc(label)}</strong>${tags}</span>
        <span class="nav-order-actions">
          <label class="nav-order-visibility" title="${moduleOff ? 'Turn this module on in Modules first' : hidden ? `Show ${esc(label)} in navigation` : `Hide ${esc(label)} from navigation`}">
            <input type="checkbox" data-nav-visible="${esc(id)}" ${hidden ? '' : 'checked'} ${moduleOff ? 'disabled' : ''} aria-label="Show ${esc(label)} in navigation" />
          </label>
          <button type="button" class="icon-btn" data-nav-move-up="${esc(id)}" aria-label="Move ${esc(label)} earlier" ${index === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" class="icon-btn" data-nav-move-down="${esc(id)}" aria-label="Move ${esc(label)} later" ${index === order.length - 1 ? 'disabled' : ''}>↓</button>
        </span>
      </li>`;
    })
    .join('');
}

function layoutPreviewMarkup(kind) {
  if (kind === 'side') {
    return `<span class="nav-layout-preview nav-layout-preview--side" aria-hidden="true">
      <span class="lp-rail"><i></i><i></i><i></i><i></i></span>
      <span class="lp-body"><i></i><i></i></span>
    </span>`;
  }
  return `<span class="nav-layout-preview nav-layout-preview--top" aria-hidden="true">
    <span class="lp-bar"><i></i><i></i><i></i><i></i></span>
    <span class="lp-body"><i></i><i></i></span>
  </span>`;
}

export function navigationSettingsMarkup(settings) {
  const current = normalizeAppSettings(settings);
  const layout = current.navLayout === 'side' ? 'side' : 'top';
  const hiddenCount = NAV_PAGE_IDS.filter((id) => navPageHidden(id)).length;
  return `<section class="settings-section" id="settings-navigation" aria-labelledby="settings-navigation-title">
    <div class="settings-section-head">
      <div>
        <p class="eyebrow">Navigation <span class="eyebrow-slash">/</span> Layout &amp; pages</p>
        <h3 id="settings-navigation-title">Choose what is in reach</h3>
      </div>
      <span class="fine">Saved on this device</span>
    </div>
    <p class="settings-lede">Pick where the main pages live, put them in the order you use, and hide pages you do not need. Hiding a page never deletes its data, and the Pages menu from the beast logo always lists it so nothing gets lost. <strong>Home</strong> and <strong>Capture</strong> stay easy to reach.</p>

    <div class="settings-subsection">
      <div class="settings-subhead"><h4>Page layout</h4><span class="fine">Applies straight away</span></div>
      <fieldset class="nav-layout-options" aria-label="Navigation layout">
        ${LAYOUTS.map((option) => {
          const active = layout === option.id;
          return `<label class="nav-layout-option${active ? ' is-active' : ''}" data-nav-layout-option="${option.id}">
            <input type="radio" name="settings-nav-layout" value="${option.id}" ${active ? 'checked' : ''} />
            ${layoutPreviewMarkup(option.id)}
            <span class="nav-layout-copy"><b>${esc(option.title)}</b><small>${esc(option.description)}</small></span>
          </label>`;
        }).join('')}
      </fieldset>
      <p class="field-help">Right-click any page in the top bar, side bar, or bottom bar to move it earlier or later, or hide it. The same actions are below and always available in the Pages menu.</p>
    </div>

    <div class="settings-subsection" id="settings-navigation-order">
      <div class="settings-subhead"><h4>Pages &amp; visibility</h4><span class="fine">Drag or use the arrow buttons</span></div>
      <ol class="nav-order-list" id="nav-order-list" aria-label="Navigation page order">${navOrderMarkup(current)}</ol>
      <div class="nav-settings-foot">
        <button type="button" class="btn btn-quiet btn-small" id="settings-nav-restore"${hiddenCount ? '' : ' disabled'}>${icon('refresh', 13)}<span>Restore hidden pages${hiddenCount ? ` (${hiddenCount})` : ''}</span></button>
        <p class="field-help nav-order-note" id="nav-order-status" aria-live="polite"></p>
      </div>
    </div>
  </section>`;
}

export function bindNavigationSettings(layer, signal) {
  const section = layer.querySelector('#settings-navigation');
  if (!section) return;
  const navList = section.querySelector('#nav-order-list');
  const statusElement = section.querySelector('#nav-order-status');
  if (!navList) return;

  let dragId = null;
  let dropTarget = null;
  let writeQueue = Promise.resolve();

  const setStatus = (message) => {
    if (statusElement) statusElement.textContent = message;
  };

  const syncLayoutControls = () => {
    const current = currentSettings();
    const layout = current.navLayout === 'side' ? 'side' : 'top';
    section.querySelectorAll('input[name="settings-nav-layout"]').forEach((input) => {
      input.checked = input.value === layout;
    });
    section.querySelectorAll('[data-nav-layout-option]').forEach((label) => {
      label.classList.toggle('is-active', label.dataset.navLayoutOption === layout);
    });
  };

  const focusAfterRender = (focusId, focusSelector) => {
    if (!focusId && !focusSelector) return;
    requestAnimationFrame(() => {
      const preferred = focusSelector ? section.querySelector(focusSelector) : null;
      const row = focusId ? section.querySelector(`.nav-order-item[data-nav-order-id="${CSS.escape(focusId)}"]`) : null;
      const target = preferred && !preferred.disabled ? preferred : row;
      target?.focus({ preventScroll: true });
    });
  };

  const renderList = () => {
    navList.innerHTML = navOrderMarkup(currentSettings());
    const hiddenCount = NAV_PAGE_IDS.filter((id) => navPageHidden(id)).length;
    const restore = section.querySelector('#settings-nav-restore');
    if (restore) {
      restore.disabled = hiddenCount === 0;
      restore.innerHTML = `${icon('refresh', 13)}<span>Restore hidden pages${hiddenCount ? ` (${hiddenCount})` : ''}</span>`;
    }
  };

  const savePatch = (patch, { message = '', focusId = null, focusSelector = '', revertLayout = null } = {}) => {
    const run = async () => {
      markSettingsWrite();
      try {
        const data = await api('/api/settings', { method: 'PATCH', body: patch });
        state.library.settings = normalizeAppSettings(data.settings);
        markSettingsWrite();
        applyAppPreferences();
        applyNavLayoutAttribute(currentSettings().navLayout);
        syncLayoutControls();
        renderList();
        renderNavState();
        setStatus(message);
        focusAfterRender(focusId, focusSelector);
        return true;
      } catch (error) {
        if (revertLayout) {
          await refreshLibrary().catch(() => {});
          applyNavLayoutAttribute(currentSettings().navLayout);
        }
        syncLayoutControls();
        renderList();
        setStatus(error?.message || 'Could not save navigation.');
        showToast(error?.message || 'Could not save navigation.', { duration: 5500 });
        return false;
      }
    };
    writeQueue = writeQueue.then(run, run);
    return writeQueue;
  };

  const clearDropMarkers = () => {
    section.querySelectorAll('.nav-order-item').forEach((item) => item.classList.remove('is-drop-before', 'is-drop-after'));
  };

  section.addEventListener(
    'click',
    (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (target.closest('#settings-nav-restore')) {
        savePatch({ hiddenPages: [] }, {
          message: 'Hidden pages restored.',
          focusSelector: '#settings-nav-restore',
        });
        return;
      }
      const up = target.closest('[data-nav-move-up]');
      const down = target.closest('[data-nav-move-down]');
      if (!up && !down) return;
      const id = up ? up.dataset.navMoveUp : down.dataset.navMoveDown;
      const direction = up ? 'up' : 'down';
      const order = normalizeNavOrder(currentSettings().navOrder);
      const index = order.indexOf(id);
      const other = index + (up ? -1 : 1);
      if (index < 0 || other < 0 || other >= order.length) return;
      [order[index], order[other]] = [order[other], order[index]];
      savePatch({ navOrder: order }, {
        message: `Moved ${NAV_PAGE_LABELS[id] || id} ${direction === 'up' ? 'earlier' : 'later'}.`,
        focusId: id,
        focusSelector: `[data-nav-move-${direction}="${CSS.escape(id)}"]`,
      });
    },
    { signal }
  );

  section.addEventListener(
    'change',
    (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (target.matches('input[name="settings-nav-layout"]')) {
        const layout = target.value === 'side' ? 'side' : 'top';
        const optimistic = currentSettings();
        optimistic.navLayout = layout;
        state.library.settings = optimistic;
        applyAppPreferences();
        applyNavLayoutAttribute(layout);
        syncLayoutControls();
        savePatch({ navLayout: layout }, {
          message: layout === 'side' ? 'Vertical side bar on.' : 'Horizontal top bar on.',
          focusSelector: 'input[name="settings-nav-layout"]:checked',
          revertLayout: layout,
        });
        return;
      }
      if (target.matches('[data-nav-visible]')) {
        const id = target.dataset.navVisible;
        if (!NAV_PAGE_IDS.includes(id)) return;
        const current = currentSettings();
        const hidden = new Set(current.hiddenPages || []);
        const show = target.checked;
        if (show) hidden.delete(id);
        else hidden.add(id);
        savePatch({ hiddenPages: [...hidden] }, {
          message: show
            ? `${NAV_PAGE_LABELS[id] || id} shown in navigation.`
            : `${NAV_PAGE_LABELS[id] || id} hidden from navigation. Saved data is kept.`,
          focusSelector: `[data-nav-visible="${CSS.escape(id)}"]`,
        });
      }
    },
    { signal }
  );

  navList.addEventListener(
    'dragstart',
    (event) => {
      const item = event.target instanceof Element ? event.target.closest('.nav-order-item') : null;
      if (!item) return;
      dragId = item.dataset.navOrderId;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', dragId);
      item.classList.add('is-dragging');
    },
    { signal }
  );

  navList.addEventListener(
    'dragover',
    (event) => {
      if (!dragId) return;
      event.preventDefault();
      const item = event.target instanceof Element ? event.target.closest('.nav-order-item') : null;
      clearDropMarkers();
      if (!item || item.dataset.navOrderId === dragId) {
        dropTarget = null;
        return;
      }
      const rect = item.getBoundingClientRect();
      const after = event.clientY > rect.top + rect.height / 2;
      item.classList.add(after ? 'is-drop-after' : 'is-drop-before');
      dropTarget = { id: item.dataset.navOrderId, after };
    },
    { signal }
  );

  navList.addEventListener('drop', (event) => {
    if (!dragId) return;
    event.preventDefault();
    const moving = dragId;
    dragId = null;
    clearDropMarkers();
    const target = dropTarget;
    dropTarget = null;
    if (!target || target.id === moving) return;
    const order = normalizeNavOrder(currentSettings().navOrder).filter((id) => id !== moving);
    const targetIndex = order.indexOf(target.id);
    if (targetIndex < 0) return;
    order.splice(target.after ? targetIndex + 1 : targetIndex, 0, moving);
    savePatch({ navOrder: order }, {
      message: `Moved ${NAV_PAGE_LABELS[moving] || moving}.`,
      focusId: moving,
    });
  }, { signal });

  navList.addEventListener('dragend', () => {
    dragId = null;
    dropTarget = null;
    clearDropMarkers();
    section.querySelectorAll('.nav-order-item.is-dragging').forEach((item) => item.classList.remove('is-dragging'));
  }, { signal });

  window.addEventListener(
    'beast:nav-settings-changed',
    () => {
      syncLayoutControls();
      renderList();
      setStatus('Navigation updated.');
    },
    { signal }
  );

  syncLayoutControls();
  setStatus('');
}

/* ------------------------------------------------------------------ */
/* Right-click / keyboard menu on navigation items                      */
/* ------------------------------------------------------------------ */

let navMenuElement = null;
let navMenuCleanup = null;
let navInitialized = false;

function closeNavMenu({ restoreFocus = false } = {}) {
  navMenuCleanup?.();
  navMenuCleanup = null;
  const trigger = navMenuElement?.dataset.navMenuTrigger || '';
  navMenuElement?.remove();
  navMenuElement = null;
  if (restoreFocus && trigger) {
    document
      .querySelector(`#top-nav [data-nav="${CSS.escape(trigger)}"], #side-nav [data-nav="${CSS.escape(trigger)}"], .bottom-nav [data-nav="${CSS.escape(trigger)}"]`)
      ?.focus({ preventScroll: true });
  }
}

function positionNavMenu(menu, x, y) {
  const rect = menu.getBoundingClientRect();
  const pad = 8;
  const left = Math.min(Math.max(pad, x), window.innerWidth - rect.width - pad);
  const top = Math.min(Math.max(pad, y), window.innerHeight - rect.height - pad);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

function restoreNavFocus(id) {
  requestAnimationFrame(() => {
    const selector = `[data-nav="${CSS.escape(id)}"]`;
    const candidates = Array.from(
      document.querySelectorAll(`#top-nav ${selector}, #side-nav ${selector}, #bottom-nav ${selector}`)
    );
    const target = candidates.find((element) => element.getClientRects().length > 0) || document.querySelector('#page-menu-toggle');
    target?.focus({ preventScroll: true });
  });
}

async function persistNavPatch(patch, message, focusId = '') {
  markSettingsWrite();
  try {
    const data = await api('/api/settings', { method: 'PATCH', body: patch });
    state.library.settings = normalizeAppSettings(data.settings);
    markSettingsWrite();
    applyAppPreferences();
    applyNavLayoutAttribute(currentSettings().navLayout);
    renderNavState();
    window.dispatchEvent(new CustomEvent('beast:nav-settings-changed', { detail: { source: 'nav-menu' } }));
    if (message) showToast(message);
    if (focusId) restoreNavFocus(focusId);
    return true;
  } catch (error) {
    showToast(error?.message || 'Could not update navigation.', { duration: 5500 });
    if (focusId) restoreNavFocus(focusId);
    return false;
  }
}

async function runNavMenuAction(action, id) {
  const settings = currentSettings();
  const label = NAV_PAGE_LABELS[id] || id;
  if (action === 'earlier' || action === 'later') {
    // Move relative to the pages visible in the bar so hidden/module-off pages never make the action a visible no-op.
    const visible = orderedNavPages();
    const visibleIndex = visible.indexOf(id);
    const neighbor = visible[visibleIndex + (action === 'earlier' ? -1 : 1)];
    const order = normalizeNavOrder(settings.navOrder);
    if (visibleIndex < 0 || !neighbor) return;
    const index = order.indexOf(id);
    const other = order.indexOf(neighbor);
    if (index < 0 || other < 0) return;
    [order[index], order[other]] = [order[other], order[index]];
    await persistNavPatch({ navOrder: order }, `Moved ${label} ${action === 'earlier' ? 'earlier' : 'later'}.`, id);
    return;
  }
  if (action === 'visibility') {
    const hidden = new Set(settings.hiddenPages || []);
    const wasHidden = hidden.has(id);
    if (wasHidden) hidden.delete(id);
    else hidden.add(id);
    await persistNavPatch(
      { hiddenPages: [...hidden] },
      wasHidden ? `${label} shown in navigation.` : `${label} hidden from navigation. Saved data is kept.`,
      id
    );
  }
}

function showNavMenu(id, x, y) {
  closeNavMenu();
  if (!NAV_PAGE_IDS.includes(id)) return;
  const settings = currentSettings();
  const visible = orderedNavPages();
  const visibleIndex = visible.indexOf(id);
  const hidden = navPageHidden(id);
  const label = NAV_PAGE_LABELS[id] || id;
  const actions = [
    { id: 'earlier', label: 'Move earlier', disabled: visibleIndex <= 0 },
    { id: 'later', label: 'Move later', disabled: visibleIndex < 0 || visibleIndex >= visible.length - 1 },
    { id: 'visibility', label: hidden ? 'Show page in navigation' : 'Hide page', disabled: false },
  ];

  const menu = document.createElement('div');
  menu.className = 'context-menu nav-context-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', `${label} navigation actions`);
  menu.dataset.navMenuTrigger = id;
  menu.innerHTML = `<div class="nav-context-head">${navPageIcon(id, 14)}<span>${esc(label)}</span></div>${actions
    .map(
      (action) =>
        `<button type="button" class="context-menu-item" role="menuitem" data-nav-ctx-action="${esc(action.id)}"${action.disabled ? ' disabled aria-disabled="true"' : ''}>${esc(action.label)}</button>`
    )
    .join('')}`;
  document.body.appendChild(menu);
  navMenuElement = menu;
  positionNavMenu(menu, x, y);

  const buttons = Array.from(menu.querySelectorAll('[data-nav-ctx-action]'));
  const enabledButtons = () => buttons.filter((button) => !button.disabled);
  const focusAt = (list, start) => {
    if (!list.length) return;
    const button = list[(start + list.length) % list.length];
    try {
      button.focus({ preventScroll: true });
    } catch {
      button.focus();
    }
  };
  focusAt(enabledButtons(), 0);

  const onKey = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      closeNavMenu({ restoreFocus: true });
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const list = enabledButtons();
    if (!list.length) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    const currentIndex = list.indexOf(document.activeElement);
    let nextIndex = currentIndex < 0 ? 0 : currentIndex;
    if (event.key === 'ArrowDown') nextIndex = (currentIndex + 1 + list.length) % list.length;
    else if (event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + list.length) % list.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = list.length - 1;
    focusAt(list, nextIndex);
  };
  const onPointer = (event) => {
    if (!menu.contains(event.target)) closeNavMenu();
  };
  const onScroll = (event) => {
    if (event?.target instanceof Node && menu.contains(event.target)) return;
    closeNavMenu();
  };
  const onDismiss = () => closeNavMenu();
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('pointerdown', onPointer, true);
  window.addEventListener('resize', onDismiss);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('blur', onDismiss);
  navMenuCleanup = () => {
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('pointerdown', onPointer, true);
    window.removeEventListener('resize', onDismiss);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('blur', onDismiss);
  };

  menu.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-nav-ctx-action]') : null;
    if (!button || button.disabled) return;
    const action = button.dataset.navCtxAction;
    closeNavMenu();
    runNavMenuAction(action, id)
      .catch((error) => showToast(error?.message || 'Could not update navigation.'))
      .finally(() => {
        if (!document.activeElement || document.activeElement === document.body) restoreNavFocus(id);
      });
  });
}

function navItemFromTarget(target) {
  if (!(target instanceof Element)) return null;
  if (target.closest('input, textarea, select, [contenteditable="true"]')) return null;
  const item = target.closest('#top-nav [data-nav], #side-nav [data-nav], .bottom-nav [data-nav]');
  if (!item || !NAV_PAGE_IDS.includes(item.dataset.nav)) return null;
  return item;
}

/** Bind navigation-wide behavior once at startup. */
export function initNavigation() {
  applyNavLayoutAttribute(currentSettings().navLayout);
  if (navInitialized) return;
  navInitialized = true;

  document.addEventListener('contextmenu', (event) => {
    const item = navItemFromTarget(event.target);
    if (!item) return;
    event.preventDefault();
    showNavMenu(item.dataset.nav, event.clientX, event.clientY);
  });

  document.addEventListener(
    'keydown',
    (event) => {
      if (!(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) return;
      const item = navItemFromTarget(document.activeElement);
      if (!item) return;
      event.preventDefault();
      const rect = item.getBoundingClientRect();
      const x = Math.min(window.innerWidth - 12, Math.max(12, rect.left + Math.min(rect.width / 2, 80)));
      const y = Math.min(window.innerHeight - 12, Math.max(12, rect.bottom + 4));
      showNavMenu(item.dataset.nav, x, y);
    },
    true
  );
}
