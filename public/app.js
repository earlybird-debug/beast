/* App entry: routing, global actions, shortcuts, and startup. */

import {
  state,
  $,
  api,
  refreshLibrary,
  loadInfo,
  closeBaseModal,
  closeConfirm,
  handleTabKey,
  getTopLayer,
  showToast,
  normalizeGlobalShortcuts,
  moduleEnabled,
  MODULE_ROUTES,
} from './js/core.js';
import { esc, icon } from './js/utils.js';
import {
  renderNavState,
  renderView,
  updateLibraryResults,
  clearLibraryFilters,
  focusInboxCard,
  toggleFocusedInboxSelection,
  markFocusedInboxReviewed,
} from './js/views.js';
import { openCapture, guardUnsavedCapture } from './js/capture.js';
import { openCommandPalette, isPaletteOpen } from './js/palette.js';
import { openQuickCapture } from './js/quick-capture.js';
import { handleProjectsClick, openGameWorkspace } from './js/projects.js';
import { handleWorkflowsClick } from './js/workflows.js';
import { handleDevicesClick } from './js/devices.js';
import { openInspector } from './js/inspector.js';
import { openCollectionModal } from './js/collections.js';
import { openDataModal } from './js/data.js';
import { openSettingsModal } from './js/settings.js';
import { openDiscovery } from './js/discovery.js';
import { bindContextMenus } from './js/context-menu.js';
import { bindCardOrganization } from './js/organize.js';
import { initNavigation } from './js/navigation.js';
import { closeShelfView, isShelfViewOpen, openShelfView } from './js/shelf.js';
import { handleLauncherClick } from './js/launcher.js';
import { handleRemindersClick, initReminders } from './js/reminders.js';
import { maybeShowOnboarding, openOnboarding } from './js/onboarding.js';
import { normalizeShortcuts, normalizeDisabledShortcuts, shortcutMatches } from './js/shortcuts.js';

const ROUTES = ['home', 'library', 'inbox', 'collections', 'games', 'reminders', 'email', 'spotify', 'projects', 'workflows', 'devices'];

function shortcutComboForMatch(combo) {
  return String(combo || '')
    .toLowerCase()
    .split('+')
    .map((part) => (part.trim() === 'win' ? 'meta' : part.trim()))
    .join('+');
}

/* ------------------------------------------------------------------ */
/* Routing                                                             */
/* ------------------------------------------------------------------ */

function navigate(route, { collection = null } = {}) {
  const safeRoute = ROUTES.includes(route) ? route : 'home';
  const target = collection
    ? `#/library?collection=${encodeURIComponent(collection)}`
    : `#/${safeRoute}`;
  if (location.hash === target) applyRouteFromHash();
  else location.hash = target;
}

function openShelfByShortcut(slot) {
  if (!Number.isInteger(slot) || slot < 0 || slot > 4 || state.shelfSlot === slot) return;
  if ((state.route === 'home' || state.route === 'library') && state.shelfSlot === null) {
    openShelfView(slot);
    return;
  }
  const target = `#/home?shelf=${slot}`;
  if (location.hash === target) applyRouteFromHash();
  else location.hash = target;
}

function closePageMenu({ restoreFocus = false } = {}) {
  const menu = $('#page-menu');
  const toggle = $('#page-menu-toggle');
  if (!menu || menu.hidden) return;
  menu.hidden = true;
  menu.classList.remove('is-open');
  toggle?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) toggle?.focus({ preventScroll: true });
}

function openPageMenu() {
  const menu = $('#page-menu');
  const toggle = $('#page-menu-toggle');
  if (!menu || !toggle) return;
  menu.hidden = false;
  menu.classList.add('is-open');
  toggle.setAttribute('aria-expanded', 'true');
  const target = menu.querySelector('.page-menu-item.is-active') || menu.querySelector('.page-menu-item') || menu.querySelector('button');
  requestAnimationFrame(() => target?.focus({ preventScroll: true }));
}

function applyRouteFromHash() {
  closePageMenu();
  if (state.confirm) closeConfirm({ restoreFocus: false });
  if (state.modal) closeBaseModal({ restoreFocus: false });

  const raw = location.hash.replace(/^#\/?/, '');
  const [routePart, query = ''] = raw.split('?');
  const known = ROUTES.includes(routePart);
  let route = known ? routePart : 'home';
  if (route !== 'home' && MODULE_ROUTES[route] && !moduleEnabled(route)) {
    route = 'home';
    history.replaceState(null, '', '#/home');
  }
  const params = new URLSearchParams(query);
  state.route = route;
  const shelfParam = params.get('shelf');
  state.shelfSlot =
    (route === 'library' || route === 'home') && shelfParam !== null && /^[0-4]$/.test(shelfParam)
      ? Number(shelfParam)
      : null;
  state.shelfOrigin = route === 'home' ? 'home' : 'library';
  state.shelfQuery = '';

  if (route === 'library') {
    const colParam = params.get('collection');
    const collection =
      colParam === 'none'
        ? 'none'
        : colParam && state.library.collections.some((entry) => entry.id === colParam)
          ? colParam
          : 'all';
    state.filters = { q: '', type: 'all', status: 'all', collection, sort: 'newest' };
  }

  if (!location.hash || !known) {
    history.replaceState(null, '', '#/home');
  }

  renderNavState();
  renderView();
  window.scrollTo(0, 0);
}

/* ------------------------------------------------------------------ */
/* Click delegation                                                    */
/* ------------------------------------------------------------------ */

function handleDocumentClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;

  // Controls inside an open modal are wired by that modal's own handlers.
  if (target.closest('.modal-layer')) return;

  const pageMenuToggle = target.closest('#page-menu-toggle');
  if (pageMenuToggle) {
    event.preventDefault();
    if ($('#page-menu')?.hidden) openPageMenu();
    else closePageMenu({ restoreFocus: true });
    return;
  }
  const insidePageMenu = Boolean(target.closest('#page-menu'));
  if (insidePageMenu && target.closest('[data-nav], [data-action]')) closePageMenu();
  else if (!target.closest('.brand-menu-wrap')) closePageMenu();

  if (handleLauncherClick(event)) return;
  if (handleRemindersClick(event)) return;
  if (handleProjectsClick(event)) return;
  if (handleWorkflowsClick(event)) return;
  if (handleDevicesClick(event)) return;

  const workspaceButton = target.closest('[data-launcher-workspace]');
  if (workspaceButton) {
    openGameWorkspace(workspaceButton.dataset.launcherWorkspace, workspaceButton);
    return;
  }
  if (target.closest('[data-steam-open]')) {
    openSettingsModal(target.closest('[data-steam-open]'), { section: 'integrations' });
    return;
  }

  const navButton = target.closest('[data-nav]');
  if (navButton) {
    event.preventDefault();
    navigate(navButton.dataset.nav);
    return;
  }

  const actionElement = target.closest('[data-action]');
  if (actionElement) {
    const action = actionElement.dataset.action;
    if (action === 'open-capture') {
      guardUnsavedCapture(() => openCapture('link', actionElement));
      return;
    }
    if (action === 'open-palette') {
      if (isPaletteOpen()) closeBaseModal();
      else openCommandPalette({ trigger: actionElement });
      return;
    }
    if (action === 'quick-capture') {
      if (state.modal?.kind === 'quick-capture') closeBaseModal();
      else openQuickCapture({ trigger: actionElement });
      return;
    }
    if (action === 'new-collection') {
      const shelfStage = actionElement.closest('#shelf-stage');
      const slot = shelfStage ? Number(shelfStage.dataset.shelfStage) : null;
      openCollectionModal(null, actionElement, {
        onCreated:
          slot !== null && Number.isInteger(slot)
            ? async (collection) => {
                if (!collection?.id) return false;
                try {
                  const data = await api(`/api/shelf/${slot}`, {
                    method: 'PATCH',
                    body: { collectionId: collection.id },
                  });
                  if (data?.shelf) state.library.shelf = data.shelf;
                  return true;
                } catch {
                  return false;
                }
              }
            : null,
      });
      return;
    }
    if (action === 'open-data') {
      openDataModal(actionElement);
      return;
    }
    if (action === 'open-settings') {
      const requested = actionElement.dataset.settingsSlot;
      const slot = requested !== undefined ? Number(requested) : state.shelfSlot !== null ? state.shelfSlot : 0;
      openSettingsModal(actionElement, { slot, section: actionElement.dataset.settingsSection || null });
      return;
    }
    if (action === 'open-onboarding') {
      openOnboarding({ trigger: actionElement });
      return;
    }
  }

  if (state.modal || state.confirm) return;

  const shelfBack = target.closest('#view [data-shelf-back]');
  if (shelfBack) {
    closeShelfView();
    return;
  }

  const shelfOpen = target.closest('#view [data-shelf-open]');
  if (shelfOpen) {
    openShelfView(shelfOpen.dataset.shelfOpen);
    return;
  }

  const discoverButton = target.closest('#view [data-discover-id]');
  if (discoverButton) {
    event.preventDefault();
    openDiscovery(discoverButton.dataset.discoverId, discoverButton);
    return;
  }

  const itemButton = target.closest('#view [data-item-id]');
  if (itemButton) {
    openInspector(itemButton.dataset.itemId, itemButton);
    return;
  }

  const browse = target.closest('[data-browse-collection]');
  if (browse) {
    navigate('library', { collection: browse.dataset.browseCollection });
    return;
  }

  const editCollection = target.closest('[data-edit-collection]');
  if (editCollection) {
    openCollectionModal(editCollection.dataset.editCollection, editCollection);
    return;
  }

  const reviewOldest = target.closest('[data-review-oldest]');
  if (reviewOldest) {
    openInspector(reviewOldest.dataset.reviewOldest, reviewOldest);
    return;
  }

  const typeButton = target.closest('#view [data-filter-type]');
  if (typeButton) {
    state.filters.type = typeButton.dataset.filterType;
    updateLibraryResults();
    return;
  }

  const statusButton = target.closest('#view [data-filter-status]');
  if (statusButton) {
    state.filters.status = statusButton.dataset.filterStatus;
    updateLibraryResults();
    return;
  }

  const clearButton = target.closest('[data-clear-filters]');
  if (clearButton) {
    clearLibraryFilters();
  }
}

/* ------------------------------------------------------------------ */
/* Keyboard shortcuts                                                  */
/* ------------------------------------------------------------------ */

function handleKeydown(event) {
  const pageMenu = $('#page-menu');
  if (pageMenu && !pageMenu.hidden) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closePageMenu({ restoreFocus: true });
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      const items = Array.from(pageMenu.querySelectorAll('.page-menu-item, .page-menu-manage'));
      if (items.length) {
        event.preventDefault();
        const currentIndex = items.indexOf(document.activeElement);
        let nextIndex = currentIndex < 0 ? 0 : currentIndex;
        if (event.key === 'ArrowDown') nextIndex = (currentIndex + 1 + items.length) % items.length;
        else if (event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + items.length) % items.length;
        else if (event.key === 'Home') nextIndex = 0;
        else if (event.key === 'End') nextIndex = items.length - 1;
        items[nextIndex]?.focus({ preventScroll: true });
        return;
      }
    }
  }

  if (event.key === 'Escape') {
    if (state.confirm) {
      if (!state.confirm.busy) {
        event.preventDefault();
        closeConfirm();
      }
      return;
    }
    if (state.modal) {
      if (!state.modal.busy) {
        event.preventDefault();
        closeBaseModal();
      }
      return;
    }
    if (isShelfViewOpen()) {
      event.preventDefault();
      closeShelfView();
    }
    return;
  }

  if (event.key === 'Tab') {
    if (getTopLayer()) handleTabKey(event);
    return;
  }

  if (!state.confirm) {
    const globalShortcuts = normalizeGlobalShortcuts(state.library.settings?.globalShortcuts);
    if (shortcutMatches(event, shortcutComboForMatch(globalShortcuts.commandPalette))) {
      event.preventDefault();
      if (isPaletteOpen()) closeBaseModal();
      else openCommandPalette({ trigger: document.activeElement });
      return;
    }
    if (shortcutMatches(event, shortcutComboForMatch(globalShortcuts.quickCapture))) {
      event.preventDefault();
      if (state.modal?.kind === 'quick-capture') closeBaseModal();
      else openQuickCapture({ trigger: document.activeElement });
      return;
    }
  }

  if (state.modal || state.confirm) return;

  const target = event.target;
  const typing =
    target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]');
  const hasModifier = event.ctrlKey || event.metaKey || event.altKey;
  if (typing && !hasModifier) return;

  const shortcuts = normalizeShortcuts(state.library.settings?.shortcuts);
  const disabledShortcuts = new Set(normalizeDisabledShortcuts(state.library.settings?.shortcutsDisabled));
  const activeMatch = (id) => !disabledShortcuts.has(id) && shortcutMatches(event, shortcuts[id]);
  const focusedCard =
    document.activeElement instanceof Element && document.activeElement.closest('#view .inbox-grid .item-card');

  if (activeMatch('capture')) {
    event.preventDefault();
    guardUnsavedCapture(() => openCapture('link', document.activeElement));
  } else if (activeMatch('home')) {
    event.preventDefault();
    navigate('home');
  } else if (activeMatch('search')) {
    event.preventDefault();
    if (state.route !== 'library' || isShelfViewOpen()) {
      navigate('library');
      setTimeout(() => $('#search-input')?.focus(), 60);
    } else {
      $('#search-input')?.focus();
    }
  } else if (activeMatch('games')) {
    event.preventDefault();
    navigate('games');
  } else if (activeMatch('email')) {
    event.preventDefault();
    navigate('email');
  } else if (activeMatch('reminders')) {
    event.preventDefault();
    navigate('reminders');
  } else if (activeMatch('listening')) {
    event.preventDefault();
    navigate('spotify');
  } else {
    let shelfSlot = null;
    for (let slot = 0; slot < 5; slot += 1) {
      if (activeMatch(`shelf:${slot}`)) {
        shelfSlot = slot;
        break;
      }
    }
    if (shelfSlot !== null) {
      event.preventDefault();
      openShelfByShortcut(shelfSlot);
    } else if (state.route === 'inbox') {
      if (activeMatch('inboxNext') || event.key === 'ArrowDown') {
        if (focusInboxCard(1)) event.preventDefault();
      } else if (activeMatch('inboxPrev') || event.key === 'ArrowUp') {
        if (focusInboxCard(-1)) event.preventDefault();
      } else if (activeMatch('inboxReview')) {
        if (focusedCard) {
          event.preventDefault();
          markFocusedInboxReviewed();
        }
      } else if (activeMatch('inboxSelect')) {
        if (focusedCard) {
          event.preventDefault();
          toggleFocusedInboxSelection();
        }
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* Startup                                                             */
/* ------------------------------------------------------------------ */

function bindStaticEvents() {
  window.addEventListener('hashchange', applyRouteFromHash);
  document.addEventListener('click', handleDocumentClick);
  document.addEventListener('keydown', handleKeydown);
  bindContextMenus();
  bindCardOrganization();
  initNavigation();
  window.addEventListener('beast:re-render', () => {
    renderNavState();
    renderView();
  });
  window.addEventListener('beast:steam-changed', () => {
    if (state.route === 'games') renderView();
  });
  window.addEventListener('beast:open-palette', () => openCommandPalette());
  window.addEventListener('beast:quick-capture', () => openQuickCapture());
}

async function init() {
  bindStaticEvents();
  try {
    await refreshLibrary();
    loadInfo().catch(() => {});
  } catch (error) {
    $('#view').innerHTML = `<div class="load-error">
      <p class="eyebrow">Cannot reach the library</p>
      <h1 class="page-title">The shelf is quiet<span class="title-dot">.</span></h1>
      <p class="page-sub">${esc(error?.message || 'The local server did not answer.')}</p>
      <div class="empty-actions"><button type="button" class="btn btn-accent" id="retry-load">${icon('refresh', 16)} Try again</button></div>
    </div>`;
    $('#retry-load')?.addEventListener('click', () => location.reload());
    return;
  }
  initReminders();
  applyRouteFromHash();
  setTimeout(() => maybeShowOnboarding(), 250);
  showUpdateCompletion();
}

async function showUpdateCompletion() {
  const invoke = window.__TAURI_INTERNALS__?.invoke || window.__TAURI__?.core?.invoke;
  if (typeof invoke !== 'function') return;
  try {
    const version = await invoke('updater_take_completion');
    if (version) {
      showToast(`beast updated to version ${version}.`, { duration: 8000 });
    }
  } catch {
    /* Completion confirmation is optional; never block startup. */
  }
}

init();
