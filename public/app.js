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
import { openCapture } from './js/capture.js';
import { openInspector } from './js/inspector.js';
import { openCollectionModal } from './js/collections.js';
import { openDataModal } from './js/data.js';
import { openSettingsModal } from './js/settings.js';
import { openDiscovery } from './js/discovery.js';
import { bindContextMenus } from './js/context-menu.js';
import { closeShelfView, isShelfViewOpen, openShelfView } from './js/shelf.js';
import { handleLauncherClick } from './js/launcher.js';
import { handleRemindersClick, initReminders } from './js/reminders.js';
import { maybeShowOnboarding, openOnboarding } from './js/onboarding.js';
import { normalizeShortcuts, shortcutMatches } from './js/shortcuts.js';

const ROUTES = ['home', 'library', 'inbox', 'collections', 'games', 'reminders', 'email'];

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

function applyRouteFromHash() {
  if (state.confirm) closeConfirm({ restoreFocus: false });
  if (state.modal) closeBaseModal({ restoreFocus: false });

  const raw = location.hash.replace(/^#\/?/, '');
  const [routePart, query = ''] = raw.split('?');
  const known = ROUTES.includes(routePart);
  const route = known ? routePart : 'home';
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

  if (handleLauncherClick(event)) return;
  if (handleRemindersClick(event)) return;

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
      openCapture('link', actionElement);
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
      openSettingsModal(actionElement, { slot });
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

  if (state.modal || state.confirm) return;

  const target = event.target;
  const typing =
    target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]');
  const hasModifier = event.ctrlKey || event.metaKey || event.altKey;
  if (typing && !hasModifier) return;

  const shortcuts = normalizeShortcuts(state.library.settings?.shortcuts);
  const focusedCard =
    document.activeElement instanceof Element && document.activeElement.closest('#view .inbox-grid .item-card');

  if (shortcutMatches(event, shortcuts.capture)) {
    event.preventDefault();
    openCapture('link', document.activeElement);
  } else if (shortcutMatches(event, shortcuts.home)) {
    event.preventDefault();
    navigate('home');
  } else if (shortcutMatches(event, shortcuts.search)) {
    event.preventDefault();
    if (state.route !== 'library' || isShelfViewOpen()) {
      navigate('library');
      setTimeout(() => $('#search-input')?.focus(), 60);
    } else {
      $('#search-input')?.focus();
    }
  } else if (shortcutMatches(event, shortcuts.games)) {
    event.preventDefault();
    navigate('games');
  } else if (state.route === 'inbox') {
    if (shortcutMatches(event, shortcuts.inboxNext) || event.key === 'ArrowDown') {
      if (focusInboxCard(1)) event.preventDefault();
    } else if (shortcutMatches(event, shortcuts.inboxPrev) || event.key === 'ArrowUp') {
      if (focusInboxCard(-1)) event.preventDefault();
    } else if (shortcutMatches(event, shortcuts.inboxReview)) {
      if (focusedCard) {
        event.preventDefault();
        markFocusedInboxReviewed();
      }
    } else if (shortcutMatches(event, shortcuts.inboxSelect)) {
      if (focusedCard) {
        event.preventDefault();
        toggleFocusedInboxSelection();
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
