/* Library, Inbox, and Collections views, navigation state, and post-write refresh. */

import {
  state,
  $,
  $$,
  refreshLibrary,
  showToast,
  api,
  collectionName,
  collectionById,
  applyAppPreferences,
  updateShortcutHints,
  normalizeAppSettings,
  SHELF_DEFAULTS,
  SHELF_LIMITS,
  orderedNavPages,
  menuNavPages,
  navPageHidden,
  NAV_PAGE_LABELS,
} from './core.js';
import { esc, icon, countLabel, safeColor, typeLabel, pad2, localImageSrc } from './utils.js';
import { coverMarkup, coverTone, hydrateImages, coverCropClass, coverCropStyle } from './covers.js';
import {
  cardInnerMarkup,
  cardDragToolsMarkup,
  cardMarkup,
  emptyStateMarkup,
  placeholderShelfMarkup,
  shelfDisplayTitle,
} from './cards.js';
import { sortByManualOrder } from './order.js';
import { launcherMarkup, mountLauncherView } from './launcher.js';
import { remindersMarkup, mountRemindersView } from './reminders.js';
import { emailMarkup, mountEmailView } from './email.js';
import { projectsMarkup, mountProjectsView } from './projects.js';
import { workflowsMarkup } from './workflows.js';
import { devicesMarkup, mountDevicesView } from './devices.js';
import { homePanelsMarkup, mountHomePanels } from './home-panels.js';
import { spotifyMarkup, mountSpotifyView } from './spotify.js';

const FILTER_TYPES = [
  ['all', 'All'],
  ['link', 'Links'],
  ['thought', 'Thoughts'],
  ['image', 'Images'],
  ['file', 'Files'],
];

const FILTER_STATUSES = [
  ['all', 'All'],
  ['inbox', 'Inbox'],
  ['reviewed', 'Reviewed'],
];

const SORT_OPTIONS = [
  ['newest', 'Newest first'],
  ['oldest', 'Oldest first'],
  ['title', 'Title A–Z'],
  ['manual', 'Manual order'],
];

const LIBRARY_PAGE_SIZE = 60;
const INBOX_PAGE_SIZE = 60;
const SHELF_PAGE_SIZE = 60;
let libraryVisibleLimit = LIBRARY_PAGE_SIZE;
let inboxVisibleLimit = INBOX_PAGE_SIZE;
let shelfVisibleLimit = SHELF_PAGE_SIZE;

function pagingMoreMarkup({ remaining, pageSize, count, visible, attribute, noun }) {
  if (remaining <= 0) return '';
  const next = Math.min(pageSize, remaining);
  return `<div class="empty-actions library-more" style="justify-content:center;margin-top:18px;gap:12px"><button type="button" class="btn btn-outline btn-small" ${attribute}>Show ${next} more ${next === 1 ? noun : `${noun}s`}</button><span class="fine">Showing ${visible} of ${count}</span></div>`;
}

export function byDateDesc(a, b) {
  return new Date(b.dateSaved) - new Date(a.dateSaved);
}

export function byDateAsc(a, b) {
  return new Date(a.dateSaved) - new Date(b.dateSaved);
}

export function inboxItems() {
  return state.library.items.filter((item) => item.reviewStatus === 'inbox').sort(byDateDesc);
}

export function hasActiveFilters() {
  const f = state.filters;
  return Boolean(f.q.trim() || f.type !== 'all' || f.status !== 'all' || f.collection !== 'all');
}

export function filteredLibraryItems() {
  const { items, collections } = state.library;
  const f = state.filters;
  const terms = String(f.q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const list = items.filter((item) => {
    if (f.type !== 'all' && item.type !== f.type) return false;
    if (f.status !== 'all' && item.reviewStatus !== f.status) return false;
    if (f.collection === 'none' && item.collectionId) return false;
    if (f.collection !== 'all' && f.collection !== 'none' && item.collectionId !== f.collection) return false;
    if (!terms.length) return true;
    const collection = collections.find((entry) => entry.id === item.collectionId);
    const haystack = [
      item.title,
      item.note,
      item.source,
      item.url,
      item.file?.name || '',
      (item.tags || []).join(' '),
      collection?.name || '',
      typeLabel(item.type),
    ]
      .join(' ')
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });

  if (f.sort === 'manual') return sortByManualOrder(list, { type: 'library' });
  let compare;
  if (f.sort === 'oldest') compare = byDateAsc;
  else if (f.sort === 'title') {
    compare = (a, b) => String(a.title).localeCompare(String(b.title), undefined, { sensitivity: 'base' });
  } else compare = byDateDesc;
  list.sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true) || compare(a, b));
  return list;
}

export function selectOptions(options, current) {
  return options
    .map(
      ([value, label]) =>
        `<option value="${esc(value)}"${String(value) === String(current) ? ' selected' : ''}>${esc(label)}</option>`
    )
    .join('');
}

function resultSummary(count, shown = count) {
  const total = state.library.items.length;
  if (!total) return 'No items yet';
  let text =
    shown < count
      ? `Showing ${shown} of ${countLabel(count, 'item')}`
      : count === total
        ? `Showing all ${countLabel(total, 'item')}`
        : `Showing ${count} of ${countLabel(total, 'item')}`;
  const f = state.filters;
  if (f.collection === 'none') text += ' · Unsorted';
  else if (f.collection !== 'all') {
    const collection = state.library.collections.find((entry) => entry.id === f.collection);
    if (collection) text += ` · ${collection.name}`;
  }
  if (f.type !== 'all') text += ` · ${typeLabel(f.type)}s`;
  if (f.status !== 'all') text += ` · ${f.status === 'inbox' ? 'Inbox' : 'Reviewed'}`;
  return text;
}

/* ------------------------------------------------------------------ */
/* Navigation + post-write refresh                                     */
/* ------------------------------------------------------------------ */

function navPageCounts() {
  const { items, collections } = state.library;
  const upcomingReminders = (state.reminders?.reminders || []).filter((reminder) => reminder.status === 'upcoming').length;
  return {
    home: 0,
    library: items.length,
    inbox: items.filter((item) => item.reviewStatus === 'inbox').length,
    collections: collections.length,
    projects: (state.hub?.projects || []).length,
    workflows: (state.hub?.workflows || []).length,
    devices: 0,
    games: (state.launcher?.entries || []).length,
    reminders: upcomingReminders,
    email: 0,
    spotify: 0,
  };
}

const NAV_ICON_PATHS = {
  home: '<path d="M4 11.5 12 4l8 7.5"/><path d="M6 10v10h12V10"/><path d="M10 20v-5h4v5"/>',
  library: '<path d="M4 4h6v16H4zM14 4h6v10h-6zM14 18h6"/>',
  inbox: '<path d="M4 5h16v14H4z"/><path d="M4 13h4l2 3h4l2-3h4"/>',
  collections: '<path d="M4 7h6l2 2h8v10H4z"/>',
  projects: '<path d="m12 4 8 4-8 4-8-4 8-4zM4 12l8 4 8-4M4 16l8 4 8-4"/>',
  workflows: '<path d="M5 6h6a3 3 0 0 1 3 3v6a3 3 0 0 0 3 3h2"/><circle cx="5" cy="6" r="1.6"/><circle cx="19" cy="18" r="1.6"/><path d="m15 12 4 3"/>',
  devices: '<rect x="3.5" y="5" width="8" height="7" rx="1"/><path d="M5.5 15h4M7.5 12v3"/><rect x="14" y="8" width="6.5" height="11" rx="1.5"/><path d="M17.2 16.5h.01"/>',
  games: '<path d="M7 8h10a4 4 0 0 1 3.8 5.2l-1 3.2a2.2 2.2 0 0 1-3.7 1L14.5 16h-5l-1.6 1.4a2.2 2.2 0 0 1-3.7-1l-1-3.2A4 4 0 0 1 7 8z"/><path d="M8 11v3M6.5 12.5h3M15.5 11.5h.01M17.5 13.5h.01"/>',
  reminders: '<path d="M6 9a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6z"/><path d="M10 19a2 2 0 0 0 4 0"/>',
  email: '<rect x="3.5" y="5" width="17" height="14" rx="1.5"/><path d="m4.5 7 7.5 6 7.5-6"/>',
  spotify: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  capture: '<path d="M12 5v14M5 12h14"/>',
};

export function navPageIcon(id, size = 15) {
  return `<svg class="nav-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${NAV_ICON_PATHS[id] || NAV_ICON_PATHS.home}</svg>`;
}

function navCountMarkup(id, counts, menu = false) {
  const count = counts[id] || 0;
  const always = ['library', 'inbox', 'collections'].includes(id);
  if (id === 'reminders') {
    return `<span class="${menu ? 'page-menu-count' : 'nav-count'}" data-reminder-badge ${count ? '' : 'hidden'}>${count}</span>`;
  }
  if (!always && (!menu || count <= 0)) return '';
  return `<span class="${menu ? 'page-menu-count' : 'nav-count'}">${count}</span>`;
}

function renderTopNav(counts) {
  const nav = $('#top-nav');
  if (!nav) return;
  const pages = orderedNavPages();
  const signature = JSON.stringify([pages, pages.map((id) => counts[id] || 0)]);
  if (nav.dataset.sig !== signature) {
    nav.dataset.sig = signature;
    nav.innerHTML = pages
      .map((id) => {
        const label = NAV_PAGE_LABELS[id] || id;
        return `<button type="button" class="nav-link" data-nav="${esc(id)}" aria-label="${esc(label)}" title="${esc(label)}">
          ${navPageIcon(id, 14)}
          <span class="nav-label">${esc(label)}</span>
          ${navCountMarkup(id, counts)}
        </button>`;
      })
      .join('');
  }
}

function renderSidebarNav(counts) {
  const nav = $('#side-nav');
  if (!nav) return;
  const pages = orderedNavPages();
  const primary = pages.filter((id) => ['home', 'library', 'inbox', 'collections'].includes(id));
  const secondary = pages.filter((id) => !primary.includes(id));
  const signature = JSON.stringify([pages, pages.map((id) => counts[id] || 0)]);
  if (nav.dataset.sig === signature) return;
  nav.dataset.sig = signature;
  const group = (title, ids) => {
    if (!ids.length) return '';
    return `<div class="side-nav-group">
      <p class="side-nav-group-label">${esc(title)}</p>
      <div class="side-nav-links">
        ${ids
          .map((id) => {
            const label = NAV_PAGE_LABELS[id] || id;
            return `<button type="button" class="side-nav-link" data-nav="${esc(id)}" title="${esc(label)}">
              ${navPageIcon(id, 16)}
              <span class="side-nav-label">${esc(label)}</span>
              ${navCountMarkup(id, counts)}
            </button>`;
          })
          .join('')}
      </div>
    </div>`;
  };
  const body = pages.length
    ? `${group('Pages', primary)}${group('Workspace', secondary)}`
    : '<p class="side-nav-empty">All pages are hidden. Restore them in Navigation settings.</p>';
  nav.innerHTML = `<div class="side-nav-panel">
    <div class="side-nav-head">
      <span class="side-nav-title">Navigation</span>
      <button type="button" class="side-nav-manage" data-action="open-settings" data-settings-section="navigation" aria-label="Open Navigation settings" title="Navigation settings">${icon('settings', 14)}</button>
    </div>
    ${body}
    <div class="side-nav-foot">
      <button type="button" class="side-nav-capture" data-action="open-capture" title="Capture something">${navPageIcon('capture', 15)}<span>Capture</span><kbd data-shortcut-hint="capture">C</kbd></button>
    </div>
  </div>`;
}

function renderPageMenu(counts) {
  const menu = $('#page-menu');
  if (!menu) return;
  const pages = menuNavPages();
  const hiddenCount = pages.filter((id) => navPageHidden(id)).length;
  const signature = JSON.stringify([pages, state.route, pages.map((id) => counts[id] || 0), pages.map((id) => navPageHidden(id))]);
  if (menu.dataset.sig === signature) return;
  menu.dataset.sig = signature;
  menu.innerHTML = `
    <div class="page-menu-head"><span>All pages</span><span class="page-menu-total">${pages.length} available${hiddenCount ? ` · ${hiddenCount} hidden` : ''}</span></div>
    <div class="page-menu-grid">
      ${pages
        .map((id) => {
          const active = id === state.route;
          const hidden = navPageHidden(id);
          const label = NAV_PAGE_LABELS[id] || id;
          return `<button type="button" role="menuitem" class="page-menu-item${active ? ' is-active' : ''}${hidden ? ' is-hidden-page' : ''}" data-nav="${esc(id)}"${active ? ' aria-current="page"' : ''} aria-label="${esc(label)}${hidden ? ' (hidden from navigation bar)' : ''}">
            <span class="page-menu-item-main">${navPageIcon(id, 14)}<span class="page-menu-item-label">${esc(label)}</span></span>
            <span class="page-menu-item-meta">${hidden ? '<span class="page-menu-hidden">Hidden</span>' : ''}${navCountMarkup(id, counts, true)}${active ? '<span class="page-menu-now">Current</span>' : ''}</span>
          </button>`;
        })
        .join('')}
    </div>
    <div class="page-menu-foot">
      <button type="button" class="page-menu-manage" data-action="open-settings" data-settings-section="navigation">${icon('settings', 13)}<span>Reorder or hide pages</span></button>
    </div>`;
}

function renderBottomNav(counts) {
  const nav = $('#bottom-nav');
  if (!nav) return;
  const visible = orderedNavPages().filter((id) => id !== 'home');
  const pages = ['home', ...visible.slice(0, 2)];
  const signature = JSON.stringify(pages);
  if (nav.dataset.sig === signature) return;
  nav.dataset.sig = signature;
  const link = (id) => {
    const label = NAV_PAGE_LABELS[id] || id;
    return `<button type="button" class="bottom-link" data-nav="${esc(id)}" aria-label="${esc(label)}" title="${esc(label)}">
      ${navPageIcon(id, 20)}
      <span>${esc(label)}</span>
    </button>`;
  };
  nav.style.gridTemplateColumns = `repeat(${pages.length + 1}, minmax(0, 1fr))`;
  nav.innerHTML = `${pages.map(link).join('')}
    <button type="button" class="bottom-link bottom-link--capture" data-action="open-capture" aria-label="Capture" title="Capture">
      <span class="bottom-capture-mark" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
      </span>
      <span>Capture</span>
    </button>`;
}

export function renderNavState() {
  const counts = navPageCounts();
  renderTopNav(counts);
  renderSidebarNav(counts);
  renderBottomNav(counts);
  renderPageMenu(counts);
  document.documentElement.dataset.navLayout = normalizeAppSettings(state.library.settings).navLayout === 'side' ? 'side' : 'top';
  $$('.nav-link, .side-nav-link, .bottom-link, .page-menu-item').forEach((button) => {
    const active = button.dataset.nav === state.route;
    button.classList.toggle('is-active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
}

/** Reload library state and repaint. A failed refresh must never make a completed save look failed. */
export async function refreshAfterWrite() {
  try {
    await refreshLibrary();
    renderNavState();
    renderView();
    return true;
  } catch {
    showToast('Saved, but the view could not refresh. Reload the page to see the latest changes.', {
      duration: 7000,
    });
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Empty states                                                        */
/* ------------------------------------------------------------------ */

function libraryEmptyMarkup() {
  const shelf = state.library.shelf || [];
  const shelfHasAnything = shelf.some(
    (entry) => entry?.image || entry?.title || entry?.subtitle || entry?.collectionId
  );
  return `<div class="empty-shelf">
    ${emptyStateMarkup({
      eyebrow: shelfHasAnything ? 'Your opening shelf' : 'An empty shelf',
      title: 'Keep the first thing<br><em>that catches you.</em>',
      text: 'Make a shelf your own in Settings: give it an image, a title, and the collection it opens. Then capture a link, thought, image, or file — captures wait in your Inbox until you decide where they belong.',
      actions: `<button type="button" class="btn btn-accent" data-action="open-capture">${icon('plus', 16)} Capture something</button>`,
    })}
  </div>`;
}

function emptyFilterMarkup() {
  return emptyStateMarkup({
    eyebrow: 'No matches',
    title: 'Nothing here <em>just yet.</em>',
    text: 'Try a different word, loosen a filter, or clear them all to see everything again.',
    actions: `<button type="button" class="btn btn-quiet" data-clear-filters>${icon('refresh', 16)} Clear filters</button>`,
  });
}

function inboxEmptyMarkup() {
  return `<div class="empty-shelf empty-shelf--quiet">
    ${placeholderShelfMarkup()}
    ${emptyStateMarkup({
      eyebrow: 'All clear',
      title: 'Inbox zero.<br><em>Nothing is waiting.</em>',
      text: 'New captures land here so you can look at them later. Save something now and sort it when you’re ready.',
      actions: `<button type="button" class="btn btn-accent" data-action="open-capture">${icon('plus', 16)} Capture something</button>`,
    })}
  </div>`;
}

/* ------------------------------------------------------------------ */
/* Library                                                             */
/* ------------------------------------------------------------------ */

function dragMoveBarMarkup() {
  const collections = state.library.collections || [];
  if (!collections.length) return '';
  return `<div class="drag-move-bar" aria-label="Move capture to collection">
    <span class="drag-move-label">${icon('grip', 13)} Drop to move</span>
    ${collections
      .map(
        (collection) =>
          `<span class="drag-target-chip" data-drop-collection="${esc(collection.id)}" style="--collection-color:${safeColor(collection.color)}"><i aria-hidden="true"></i>${esc(collection.name)}</span>`
      )
      .join('')}
    <span class="drag-target-chip drag-target-chip--unsorted" data-drop-collection="none">${icon('inbox', 12)}Unsorted</span>
  </div>`;
}

function libraryResultsMarkup() {
  if (!state.library.items.length) return libraryEmptyMarkup();
  const list = filteredLibraryItems();
  if (!list.length) return emptyFilterMarkup();
  const visible = list.slice(0, libraryVisibleLimit);
  const manual = state.filters.sort === 'manual';
  const more = pagingMoreMarkup({
    remaining: list.length - visible.length,
    pageSize: LIBRARY_PAGE_SIZE,
    count: list.length,
    visible: visible.length,
    attribute: 'data-library-more',
    noun: 'item',
  });
  return `<div class="card-grid" data-order-scope="library" data-manual-order="${manual}">${visible
    .map((item, index) =>
      cardMarkup(item, index, {
        manualOrder: manual,
        isFirst: index === 0,
        isLast: index === visible.length - 1,
      })
    )
    .join('')}</div>${more}`;
}

function libraryToolbarMarkup() {
  const filters = state.filters;
  const collectionOptions = [
    ['all', 'All collections'],
    ['none', 'Unsorted'],
    ...state.library.collections.map((collection) => [collection.id, collection.name]),
  ];
  const typeButtons = FILTER_TYPES.map(([value, label]) => {
    const active = filters.type === value;
    return `<button type="button" class="seg-btn${active ? ' is-active' : ''}" data-filter-type="${value}" aria-pressed="${active}">${label}</button>`;
  }).join('');
  const statusButtons = FILTER_STATUSES.map(([value, label]) => {
    const active = filters.status === value;
    return `<button type="button" class="seg-btn${active ? ' is-active' : ''}" data-filter-status="${value}" aria-pressed="${active}">${label}</button>`;
  }).join('');
  const count = filteredLibraryItems().length;

  return `
    <section class="toolbar" aria-label="Search and filter your library">
      <div class="toolbar-main">
        <label class="search-box">
          ${icon('search', 17)}
          <span class="sr-only">Search saved items</span>
          <input id="search-input" type="search" placeholder="Search titles, notes, tags…" value="${esc(filters.q)}" autocomplete="off" spellcheck="false" />
          <kbd>/</kbd>
        </label>
        <label class="filter-select">
          <span class="filter-caption">Collection</span>
          <select id="filter-collection">${selectOptions(collectionOptions, filters.collection)}</select>
        </label>
        <label class="filter-select">
          <span class="filter-caption">Sort</span>
          <select id="filter-sort">${selectOptions(SORT_OPTIONS, filters.sort)}</select>
        </label>
      </div>
      <div class="toolbar-chips">
        <div class="filter-group"><span class="seg-label">Type</span><div class="segmented" role="group" aria-label="Filter by type">${typeButtons}</div></div>
        <div class="filter-group"><span class="seg-label">Status</span><div class="segmented" role="group" aria-label="Filter by review status">${statusButtons}</div></div>
        <button type="button" class="clear-filters" id="clear-filters" data-clear-filters ${hasActiveFilters() ? '' : 'hidden'}>Clear filters</button>
      </div>
    </section>
    <div class="result-bar">
      <p id="result-count" aria-live="polite">${esc(resultSummary(count, Math.min(libraryVisibleLimit, count)))}</p>
      <p class="result-hint">Hover for notes · Click to open</p>
    </div>`;
}

/* ------------------------------------------------------------------ */
/* Opening shelf row + shelf collection view                           */
/* ------------------------------------------------------------------ */

function shelfSceneMarkup() {
  const settings = normalizeAppSettings(state.library.settings);
  return `<div class="shelf-scene">
    ${placeholderShelfMarkup(state.library.shelf || [], { interactive: true })}
    <div class="shelf-height-handle" id="shelf-height-handle" role="slider" tabindex="0" aria-label="Opening shelf panel height" aria-orientation="vertical" aria-valuemin="${SHELF_LIMITS.shelfHeight.min}" aria-valuemax="${SHELF_LIMITS.shelfHeight.max}" aria-valuenow="${settings.shelfHeight}" aria-valuetext="${settings.shelfHeight} pixels" title="Drag to resize shelf panels. Arrow keys resize, Home and End jump to minimum and maximum, double-click resets.">
      <svg class="shelf-height-chevron" viewBox="0 0 22 12" width="22" height="12" aria-hidden="true" focusable="false"><path d="M2 2.5 11 9.5 20 2.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
    </div>
  </div>`;
}

function shelfSearchHaystack(item) {
  const collection = item.collectionId ? collectionById(item.collectionId) : null;
  return [
    item.title,
    item.note,
    item.source,
    item.url,
    item.file?.name || '',
    (item.tags || []).join(' '),
    collection?.name || '',
    typeLabel(item.type),
  ]
    .join(' ')
    .toLowerCase();
}

function shelfCollectionItems(collectionId, query = '') {
  const terms = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const list = state.library.items.filter((item) => {
    if (item.collectionId !== collectionId) return false;
    if (!terms.length) return true;
    const haystack = shelfSearchHaystack(item);
    return terms.every((term) => haystack.includes(term));
  });
  if (state.shelfSort === 'manual') return sortByManualOrder(list, { type: 'collection', collectionId });
  let compare = byDateDesc;
  if (state.shelfSort === 'oldest') compare = byDateAsc;
  else if (state.shelfSort === 'title') {
    compare = (a, b) => String(a.title).localeCompare(String(b.title), undefined, { sensitivity: 'base' });
  }
  list.sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true) || compare(a, b));
  return list;
}

function shelfItemsMarkup(collection) {
  const total = state.library.items.filter((item) => item.collectionId === collection.id).length;
  const items = shelfCollectionItems(collection.id, state.shelfQuery);
  if (items.length) {
    const visible = items.slice(0, shelfVisibleLimit);
    const manual = state.shelfSort === 'manual';
    const more = pagingMoreMarkup({
      remaining: items.length - visible.length,
      pageSize: SHELF_PAGE_SIZE,
      count: items.length,
      visible: visible.length,
      attribute: 'data-shelf-more',
      noun: 'item',
    });
    return `<div class="card-grid shelf-card-grid" data-order-scope="collection" data-collection-id="${esc(collection.id)}" data-manual-order="${manual}">${visible
      .map(
        (item, index) =>
          `<div class="shelf-card-cell">${cardMarkup(item, index, {
            manualOrder: manual,
            isFirst: index === 0,
            isLast: index === visible.length - 1,
          })}<button type="button" class="card-discover-btn" data-discover-id="${esc(item.id)}" aria-label="Discover ideas related to ${esc(item.title || 'this item')}">${icon('sparkle', 12)} Discover</button></div>`
      )
      .join('')}</div>${more}`;
  }
  if (state.shelfQuery.trim()) {
    return `<div class="shelf-empty">
      <p class="eyebrow">No matches on this shelf</p>
      <h3 class="shelf-empty-title">Nothing matches “${esc(state.shelfQuery.trim())}”.</h3>
      <p class="shelf-empty-text">Try another word, or clear the search to see ${total === 1 ? 'the one item' : `all ${countLabel(total, 'item')}`} in ${esc(collection.name)}.</p>
      <div class="empty-actions"><button type="button" class="btn btn-quiet btn-small" data-clear-shelf-query>${icon('refresh', 14)} Clear search</button></div>
    </div>`;
  }
  return `<div class="shelf-empty">
    <p class="eyebrow">Empty for now</p>
    <h3 class="shelf-empty-title">Nothing in ${esc(collection.name)} yet.</h3>
    <p class="shelf-empty-text">Capture something new, then move it into this collection. It will show up on this shelf.</p>
    <div class="empty-actions">
      <button type="button" class="btn btn-accent btn-small" data-action="open-capture">${icon('plus', 14)} Capture something</button>
      <button type="button" class="btn btn-quiet btn-small" data-browse-collection="${esc(collection.id)}">Open in Library</button>
    </div>
  </div>`;
}

function shelfAssignMarkup(slot) {
  const collections = state.library.collections;
  const counts = new Map();
  for (const item of state.library.items) {
    if (item.collectionId) counts.set(item.collectionId, (counts.get(item.collectionId) || 0) + 1);
  }
  const options = collections.map((collection) => [
    collection.id,
    `${collection.name} (${countLabel(counts.get(collection.id) || 0, 'item')})`,
  ]);
  return `<div class="shelf-assign">
    <p class="eyebrow">Shelf ${pad2(slot + 1)} <span class="eyebrow-slash">/</span> Not assigned yet</p>
    <h2 class="shelf-panel-title" tabindex="-1">This shelf needs a collection.</h2>
    <p class="shelf-panel-desc">Choose which collection this shelf opens. Its saved items will appear here, under the shelf title.</p>
    <form id="shelf-assign-form" class="shelf-assign-form" novalidate>
      <label class="field">
        <span class="field-label">Collection</span>
        <select id="shelf-assign-collection" ${collections.length ? '' : 'disabled'}>${selectOptions(
          [['', collections.length ? 'Choose a collection…' : 'No collections yet'], ...options],
          ''
        )}</select>
      </label>
      <div class="shelf-assign-actions">
        ${collections.length ? '<button type="submit" class="btn btn-accent" id="shelf-assign-save">Assign &amp; open</button>' : ''}
        <button type="button" class="btn ${collections.length ? 'btn-outline' : 'btn-accent'}" data-action="new-collection">${icon('plus', 14)} New collection</button>
      </div>
      <p class="form-error" id="shelf-assign-error" role="alert" hidden></p>
    </form>
    <p class="shelf-assign-note">You can change the title, subtitle, image, and assignment later in Settings.</p>
  </div>`;
}

function shelfCollectionMarkup() {
  const slot = Number.isInteger(state.shelfSlot) && state.shelfSlot >= 0 && state.shelfSlot < 5 ? state.shelfSlot : 0;
  const entry = state.library.shelf[slot] || {};
  const collection = entry.collectionId ? collectionById(entry.collectionId) : null;
  const title = shelfDisplayTitle(entry, slot);
  const subtitle = String(entry.subtitle || '').trim();
  const image = localImageSrc(entry.image);
  const settings = normalizeAppSettings(state.library.settings);
  const total = collection
    ? state.library.items.filter((item) => item.collectionId === collection.id).length
    : 0;
  const shown = collection ? shelfCollectionItems(collection.id, state.shelfQuery).length : 0;
  const countText = state.shelfQuery.trim()
    ? `Showing ${shown} of ${countLabel(total, 'item')}`
    : countLabel(total, 'item');

  return `<section class="shelf-stage${collection ? '' : ' is-unassigned'}" id="shelf-stage" data-shelf-stage="${slot}" aria-label="Shelf ${pad2(slot + 1)}: ${esc(title)}">
    <aside class="shelf-stage-visual${image ? '' : ' is-neutral'}" data-pattern="${slot % 4}">
      ${image ? `<img class="shelf-img shelf-stage-img${coverCropClass(entry.coverCrop)}" src="${esc(image)}"${coverCropStyle(entry.coverCrop)} alt="" decoding="async">` : ''}
      <span class="shelf-stage-shade" aria-hidden="true"></span>
      <button type="button" class="shelf-back-btn" data-shelf-back="${slot}" aria-label="Back to opening shelves">${icon('arrowLeft', 14)}<span>Back</span></button>
      <div class="shelf-stage-face">
        <span class="shelf-stage-no">Shelf ${pad2(slot + 1)}</span>
        <h1 class="shelf-stage-title">${esc(title)}</h1>
        ${subtitle ? `<p class="shelf-stage-subtitle">${esc(subtitle)}</p>` : ''}
      </div>
      <span class="shelf-stage-kind">${
        collection
          ? `<i style="background:${esc(safeColor(collection.color))}"></i>${esc(collection.name)}`
          : '<i class="is-empty"></i>Not assigned yet'
      }</span>
    </aside>
    <div class="shelf-splitter" role="separator" tabindex="0" aria-orientation="vertical" aria-label="Shelf image panel width" aria-valuemin="${SHELF_LIMITS.shelfShare.min}" aria-valuemax="${SHELF_LIMITS.shelfShare.max}" aria-valuenow="${settings.shelfShare}" aria-valuetext="${settings.shelfShare}% of the view" title="Drag to resize the shelf image. Arrow keys resize, Shift + arrows step by 5%, Home and End jump to minimum and maximum, double-click resets.">
      <span class="splitter-grip" aria-hidden="true"><i></i><i></i><i></i></span>
      <span class="splitter-value" aria-hidden="true">${settings.shelfShare}%</span>
    </div>
    <section class="shelf-stage-panel" aria-label="Collection contents" style="--collection-color:${esc(collection ? safeColor(collection.color, '#8a9998') : 'transparent')}">
      ${
        collection
          ? `<header class="shelf-panel-head">
        <div class="shelf-panel-copy">
          <p class="eyebrow">Shelf ${pad2(slot + 1)} <span class="eyebrow-slash">/</span> ${esc(countLabel(total, 'item'))}</p>
          <kbd class="shelf-shortcut-hint shelf-shortcut-hint--stage" data-shelf-shortcut="${slot}" aria-hidden="true" hidden></kbd>
          <h2 class="shelf-panel-title" tabindex="-1">${esc(collection.name)}</h2>
          <p class="shelf-panel-desc">${esc(collection.description || 'Everything filed in this collection, pinned items first.')}</p>
        </div>
        <div class="shelf-panel-actions">
          <button type="button" class="btn btn-quiet btn-small" data-nav="home">${icon('arrowLeft', 13)} Home</button>
          <button type="button" class="btn btn-quiet btn-small" data-action="open-settings" data-settings-slot="${slot}">${icon('pencil', 13)} Edit shelf</button>
          <button type="button" class="btn btn-outline btn-small" data-browse-collection="${esc(collection.id)}">Open in Library ${icon('arrowRight', 13)}</button>
        </div>
      </header>
      ${dragMoveBarMarkup()}
      <div class="shelf-panel-tools">
        <label class="search-box shelf-search">
          ${icon('search', 15)}
          <span class="sr-only">Search this shelf</span>
          <input id="shelf-search" type="search" placeholder="Search this shelf…" value="${esc(state.shelfQuery)}" autocomplete="off" spellcheck="false" />
        </label>
        <label class="filter-select shelf-sort">
          <span class="filter-caption">Sort</span>
          <select id="shelf-sort" aria-label="Sort shelf items">${selectOptions(SORT_OPTIONS, state.shelfSort)}</select>
        </label>
        <p class="shelf-items-count" id="shelf-items-count" aria-live="polite">${esc(countText)}</p>
      </div>
      <div class="shelf-items" id="shelf-items">${shelfItemsMarkup(collection)}</div>`
          : shelfAssignMarkup(slot)
      }
    </section>
  </section>`;
}

function homeMarkup() {
  const shelf = state.library.shelf || [];
  const shelfCount = shelf.filter((entry) => entry?.image).length;
  return `
    <section class="scene home-scene">
      <header class="scene-head">
        <h1 class="scene-label"><span class="scene-word">Home</span><span class="scene-count">Opening shelf${shelfCount ? ` · ${shelfCount} set` : ''}</span></h1>
        <span class="scene-rule" aria-hidden="true"></span>
        <button type="button" class="scene-shelf-btn" data-action="open-settings" aria-label="Edit opening shelves">${icon('image', 12)}<span class="scene-shelf-label">Edit shelves</span></button>
      </header>
      ${shelfSceneMarkup()}
      <div class="home-foot">
        <p class="field-help">Your opening shelf is home. Pick a shelf to open its collection, or go to <button type="button" class="link-btn" data-nav="library">Library</button> for everything you have saved.</p>
        <div class="home-foot-actions">
          <button type="button" class="btn btn-quiet btn-small" data-nav="inbox">${icon('inbox', 14)} Inbox</button>
          <button type="button" class="btn btn-quiet btn-small" data-action="quick-capture">${icon('paste', 14)} Quick capture</button>
          <button type="button" class="btn btn-accent btn-small" data-action="open-capture">${icon('plus', 14)} Capture something</button>
        </div>
      </div>
      ${homePanelsMarkup()}
    </section>`;
}

function libraryMarkup() {
  if (state.shelfSlot !== null) return shelfCollectionMarkup();
  const total = state.library.items.length;
  const shelf = state.library.shelf || [];
  const shelfCount = shelf.filter((entry) => entry?.image).length;
  const showShelfRow = total === 0 || shelf.some((entry) => entry?.image || entry?.title || entry?.subtitle || entry?.collectionId);
  return `
    <section class="scene">
      <header class="scene-head">
        <h1 class="scene-label"><span class="scene-word">Library</span><span class="scene-count">${esc(countLabel(total, 'saved thing'))}</span></h1>
        <span class="scene-rule" aria-hidden="true"></span>
        <button type="button" class="scene-shelf-btn" data-action="open-settings" aria-label="Edit opening shelves">${icon('image', 12)}<span class="scene-shelf-label">Edit shelves</span>${shelfCount ? `<span class="scene-shelf-count">${shelfCount}</span>` : ''}</button>
      </header>
      ${showShelfRow ? shelfSceneMarkup() : ''}
      ${dragMoveBarMarkup()}
      ${total ? libraryToolbarMarkup() : ''}
      <div id="grid-region" class="library-region">${libraryResultsMarkup()}</div>
    </section>`;
}

function syncLibraryHash() {
  if (state.route !== 'library') return;
  const target =
    state.filters.collection && state.filters.collection !== 'all'
      ? `#/library?collection=${encodeURIComponent(state.filters.collection)}`
      : '#/library';
  if (location.hash !== target) history.replaceState(null, '', target);
}

export function updateLibraryResults({ resetPage = true } = {}) {
  const grid = $('#grid-region');
  if (!grid) return;
  if (resetPage) libraryVisibleLimit = LIBRARY_PAGE_SIZE;
  const list = filteredLibraryItems();
  grid.innerHTML = libraryResultsMarkup();
  hydrateImages(grid);
  const countEl = $('#result-count');
  if (countEl) countEl.textContent = resultSummary(list.length, Math.min(libraryVisibleLimit, list.length));
  const clear = $('#clear-filters');
  if (clear) clear.hidden = !hasActiveFilters();
  $$('.seg-btn', $('#view')).forEach((button) => {
    if (button.dataset.filterType !== undefined) {
      const active = state.filters.type === button.dataset.filterType;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    } else if (button.dataset.filterStatus !== undefined) {
      const active = state.filters.status === button.dataset.filterStatus;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    }
  });
  syncLibraryHash();
  renderNavState();
}

export function clearLibraryFilters() {
  state.filters = { q: '', type: 'all', status: 'all', collection: 'all', sort: state.filters.sort };
  syncLibraryHash();
  renderView();
  $('#search-input')?.focus();
}

function applyShelfHeight(handle, height) {
  const bounds = SHELF_LIMITS.shelfHeight;
  const rounded =
    Math.round(Math.min(bounds.max, Math.max(bounds.min, Number(height) || SHELF_DEFAULTS.shelfHeight)) / bounds.step) *
    bounds.step;
  state.library.settings.shelfHeight = rounded;
  applyAppPreferences();
  handle.setAttribute('aria-valuenow', String(rounded));
  handle.setAttribute('aria-valuetext', `${rounded} pixels`);
  return rounded;
}

function mountShelfHeightHandle() {
  const handle = $('#shelf-height-handle');
  if (!handle) return;
  const bounds = SHELF_LIMITS.shelfHeight;
  let drag = null;

  const persist = async (previous) => {
    const height = state.library.settings.shelfHeight;
    if (height === previous) return;
    try {
      const data = await api('/api/settings', { method: 'PATCH', body: { shelfHeight: height } });
      const saved = normalizeAppSettings(data.settings);
      if (state.library.settings.shelfHeight === height) state.library.settings = saved;
      applyAppPreferences();
    } catch (error) {
      showToast(error?.message || 'Could not save the shelf panel height.');
      applyShelfHeight(handle, previous);
    }
  };

  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(event.pointerId);
    drag = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight: normalizeAppSettings(state.library.settings).shelfHeight,
      original: normalizeAppSettings(state.library.settings).shelfHeight,
    };
    handle.classList.add('is-dragging');
  });

  handle.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    applyShelfHeight(handle, drag.startHeight + (event.clientY - drag.startY));
  });

  const endDrag = (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const previous = drag.original;
    drag = null;
    handle.classList.remove('is-dragging');
    try {
      handle.releasePointerCapture(event.pointerId);
    } catch {
      // Pointer capture can already be gone on cancel.
    }
    persist(previous);
  };
  handle.addEventListener('pointerup', endDrag);
  handle.addEventListener('pointercancel', endDrag);

  handle.addEventListener('keydown', (event) => {
    const current = normalizeAppSettings(state.library.settings).shelfHeight;
    let next = null;
    if (event.key === 'ArrowUp' || event.key === 'ArrowRight') next = current + bounds.step;
    else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') next = current - bounds.step;
    else if (event.key === 'Home') next = bounds.min;
    else if (event.key === 'End') next = bounds.max;
    if (next === null) return;
    event.preventDefault();
    applyShelfHeight(handle, next);
    persist(current);
  });

  handle.addEventListener('dblclick', () => {
    const previous = normalizeAppSettings(state.library.settings).shelfHeight;
    applyShelfHeight(handle, SHELF_DEFAULTS.shelfHeight);
    persist(previous);
  });
}

export function updateShelfItems() {
  const stage = $('#shelf-stage');
  const holder = $('#shelf-items');
  if (!stage || !holder) return;
  const slot = Number(stage.dataset.shelfStage);
  const entry = state.library.shelf[slot] || {};
  const collection = entry.collectionId ? collectionById(entry.collectionId) : null;
  if (!collection) return;
  holder.innerHTML = shelfItemsMarkup(collection);
  hydrateImages(holder);
  const countEl = $('#shelf-items-count');
  if (countEl) {
    const total = state.library.items.filter((item) => item.collectionId === collection.id).length;
    const shown = shelfCollectionItems(collection.id, state.shelfQuery).length;
    countEl.textContent = state.shelfQuery.trim()
      ? `Showing ${shown} of ${countLabel(total, 'item')}`
      : countLabel(total, 'item');
  }
}

function bindShelfSplitter(stage) {
  const splitter = stage.querySelector('.shelf-splitter');
  if (!splitter) return;
  const valueElement = splitter.querySelector('.splitter-value');
  const bounds = SHELF_LIMITS.shelfShare;
  const stackedQuery = window.matchMedia('(max-width: 900px)');
  const isStacked = () => stackedQuery.matches;
  let drag = null;

  const applyShare = (value) => {
    const share = Math.round(Math.min(bounds.max, Math.max(bounds.min, Number(value) || SHELF_DEFAULTS.shelfShare)));
    state.library.settings.shelfShare = share;
    applyAppPreferences();
    splitter.setAttribute('aria-valuenow', String(share));
    splitter.setAttribute('aria-valuetext', `${share}% of the view`);
    if (valueElement) valueElement.textContent = `${share}%`;
    return share;
  };

  const syncOrientation = () => {
    if (!stage.isConnected) {
      stackedQuery.removeEventListener('change', syncOrientation);
      return;
    }
    const stacked = isStacked();
    splitter.setAttribute('aria-orientation', stacked ? 'horizontal' : 'vertical');
    splitter.setAttribute('aria-label', stacked ? 'Shelf image panel height' : 'Shelf image panel width');
  };
  syncOrientation();
  stackedQuery.addEventListener('change', syncOrientation);

  const persist = async (previous) => {
    const share = state.library.settings.shelfShare;
    if (share === previous) return;
    try {
      const data = await api('/api/settings', { method: 'PATCH', body: { shelfShare: share } });
      const saved = normalizeAppSettings(data.settings);
      if (state.library.settings.shelfShare === share) state.library.settings = saved;
      applyAppPreferences();
    } catch (error) {
      showToast(error?.message || 'Could not save the shelf image width.');
      applyShare(previous);
    }
  };

  splitter.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    splitter.focus({ preventScroll: true });
    splitter.setPointerCapture(event.pointerId);
    const current = normalizeAppSettings(state.library.settings).shelfShare;
    const stacked = isStacked();
    drag = {
      pointerId: event.pointerId,
      stacked,
      startX: event.clientX,
      startY: event.clientY,
      startShare: current,
      original: current,
      width: stage.getBoundingClientRect().width,
    };
    stage.classList.add('is-resizing');
  });

  splitter.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const delta = drag.stacked
      ? (event.clientY - drag.startY) / 4
      : ((event.clientX - drag.startX) / Math.max(1, drag.width)) * 100;
    applyShare(drag.startShare + delta);
  });

  const endDrag = (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const previous = drag.original;
    drag = null;
    stage.classList.remove('is-resizing');
    try {
      splitter.releasePointerCapture(event.pointerId);
    } catch {
      // Pointer capture can already be gone on cancel.
    }
    persist(previous);
  };
  splitter.addEventListener('pointerup', endDrag);
  splitter.addEventListener('pointercancel', endDrag);

  splitter.addEventListener('keydown', (event) => {
    const current = normalizeAppSettings(state.library.settings).shelfShare;
    const step = event.shiftKey ? 5 : 2;
    const stacked = isStacked();
    let next = null;
    if (stacked) {
      if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = current - step;
      else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = current + step;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next = current - step;
    else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next = current + step;
    if (next === null) {
      if (event.key === 'Home') next = bounds.min;
      else if (event.key === 'End') next = bounds.max;
      else return;
    }
    event.preventDefault();
    applyShare(next);
    persist(current);
  });

  splitter.addEventListener('dblclick', () => {
    const previous = normalizeAppSettings(state.library.settings).shelfShare;
    applyShare(SHELF_DEFAULTS.shelfShare);
    persist(previous);
  });
}

function mountShelfCollectionControls() {
  const stage = $('#shelf-stage');
  if (!stage) return;
  bindShelfSplitter(stage);

  const search = stage.querySelector('#shelf-search');
  search?.addEventListener('input', () => {
    state.shelfQuery = search.value;
    shelfVisibleLimit = SHELF_PAGE_SIZE;
    updateShelfItems();
  });

  const sortSelect = stage.querySelector('#shelf-sort');
  sortSelect?.addEventListener('change', () => {
    state.shelfSort = sortSelect.value;
    shelfVisibleLimit = SHELF_PAGE_SIZE;
    updateShelfItems();
  });

  stage.querySelector('.shelf-stage-panel')?.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('[data-shelf-more]')) {
      shelfVisibleLimit += SHELF_PAGE_SIZE;
      updateShelfItems();
      return;
    }
    if (!target.closest('[data-clear-shelf-query]')) return;
    state.shelfQuery = '';
    shelfVisibleLimit = SHELF_PAGE_SIZE;
    if (search) {
      search.value = '';
      search.focus();
    }
    updateShelfItems();
  });

  const assignForm = stage.querySelector('#shelf-assign-form');
  assignForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const select = assignForm.querySelector('#shelf-assign-collection');
    const errorElement = assignForm.querySelector('#shelf-assign-error');
    const saveButton = assignForm.querySelector('#shelf-assign-save');
    const collectionId = select?.value || '';
    if (!collectionId) {
      if (errorElement) {
        errorElement.textContent = 'Choose a collection first.';
        errorElement.hidden = false;
      }
      select?.focus();
      return;
    }
    const slot = Number(stage.dataset.shelfStage);
    if (saveButton) saveButton.disabled = true;
    if (errorElement) errorElement.hidden = true;
    try {
      const data = await api(`/api/shelf/${slot}`, { method: 'PATCH', body: { collectionId } });
      if (data?.shelf) state.library.shelf = data.shelf;
      const name = collectionName(collectionId);
      const refreshed = await refreshAfterWrite();
      if (refreshed) {
        showToast(`Shelf assigned to ${name}.`);
        document.querySelector('#shelf-stage .shelf-panel-title')?.focus({ preventScroll: true });
      }
    } catch (error) {
      if (errorElement) {
        errorElement.textContent = error?.message || 'Could not assign this shelf. Try again.';
        errorElement.hidden = false;
      }
      if (saveButton) saveButton.disabled = false;
    }
  });
}

function mountViewControls() {
  const gridRegion = $('#grid-region');
  gridRegion?.addEventListener('click', (event) => {
    if (!(event.target instanceof Element) || !event.target.closest('[data-library-more]')) return;
    libraryVisibleLimit += LIBRARY_PAGE_SIZE;
    updateLibraryResults({ resetPage: false });
  });
  const search = $('#search-input');
  if (search) {
    search.addEventListener('input', () => {
      state.filters.q = search.value;
      updateLibraryResults();
    });
  }
  const collectionSelect = $('#filter-collection');
  if (collectionSelect) {
    collectionSelect.addEventListener('change', () => {
      state.filters.collection = collectionSelect.value;
      updateLibraryResults();
    });
  }
  const sortSelect = $('#filter-sort');
  if (sortSelect) {
    sortSelect.addEventListener('change', () => {
      state.filters.sort = sortSelect.value;
      updateLibraryResults();
    });
  }
  if ($('#shelf-height-handle')) mountShelfHeightHandle();
  if (state.shelfSlot !== null) mountShelfCollectionControls();
}

function updateInboxSelectionUi(view = $('#view')) {
  if (!view) return;
  const selected = state.selected instanceof Set ? state.selected : new Set();
  const bar = view.querySelector('#batch-bar');
  if (bar) {
    bar.hidden = selected.size === 0;
    const countEl = bar.querySelector('#batch-count');
    if (countEl) countEl.textContent = `${countLabel(selected.size, 'item')} selected`;
    const selectAll = bar.querySelector('[data-batch-select-all]');
    const items = inboxItems();
    if (selectAll) {
      selectAll.textContent = items.length > 0 && items.every((item) => selected.has(item.id)) ? 'Clear selection' : 'Select all';
    }
  }
  $$('.card-cell', view).forEach((cell) => {
    const chosen = selected.has(cell.dataset.cardId);
    cell.classList.toggle('is-selected', chosen);
    const box = cell.querySelector('[data-select-item]');
    if (box) box.checked = chosen;
  });
}

function mountInboxControls() {
  const view = $('#view');
  if (!view) return;
  if (!(state.selected instanceof Set)) state.selected = new Set();
  if (view.dataset.inboxMoreBound !== 'true') {
    view.dataset.inboxMoreBound = 'true';
    view.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target.closest('[data-inbox-more]') : null;
      if (!target) return;
      inboxVisibleLimit += INBOX_PAGE_SIZE;
      const scroll = window.scrollY;
      view.innerHTML = inboxMarkup();
      hydrateImages(view);
      mountInboxControls();
      window.scrollTo(0, scroll);
    });
  }
  updateInboxSelectionUi(view);
  $$('[data-select-item]', view).forEach((checkbox) => {
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) state.selected.add(checkbox.dataset.selectItem);
      else state.selected.delete(checkbox.dataset.selectItem);
      updateInboxSelectionUi(view);
    });
  });
  const bar = view.querySelector('#batch-bar');
  if (!bar) return;
  bar.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('[data-batch-clear]')) {
      state.selected.clear();
      updateInboxSelectionUi(view);
      return;
    }
    if (target.closest('[data-batch-select-all]')) {
      const items = inboxItems();
      const all = items.length > 0 && items.every((item) => state.selected.has(item.id));
      state.selected.clear();
      if (!all) items.forEach((item) => state.selected.add(item.id));
      updateInboxSelectionUi(view);
      return;
    }
    if (target.closest('#batch-review')) batchReviewSelected();
    else if (target.closest('#batch-move')) batchMoveSelected();
  });
}

function patchItems(ids, body) {
  return Promise.all(ids.map((id) => api(`/api/items/${encodeURIComponent(id)}`, { method: 'PATCH', body })));
}

async function undoReview(ids) {
  try {
    await patchItems(ids, { reviewStatus: 'inbox' });
    const refreshed = await refreshAfterWrite();
    if (refreshed) showToast('Moved back to the Inbox.');
  } catch (error) {
    showToast(error?.message || 'Could not move those items back.');
  }
}

async function markItemsReviewed(ids, { focusIndex = null, single = false } = {}) {
  const view = $('#view');
  if (!view || !ids.length || view.dataset.batchBusy === 'true') return false;
  view.dataset.batchBusy = 'true';
  try {
    await patchItems(ids, { reviewStatus: 'reviewed' });
    ids.forEach((id) => state.selected?.delete(id));
    const refreshed = await refreshAfterWrite();
    if (!refreshed) return false;
    if (focusIndex !== null) {
      const nextCards = $$('#view .inbox-grid .item-card');
      nextCards[Math.min(focusIndex, nextCards.length - 1)]?.focus({ preventScroll: true });
    }
    const message = single ? 'Marked as reviewed.' : `${countLabel(ids.length, 'item')} marked as reviewed.`;
    showToast(message, { actionLabel: 'Undo', onAction: () => undoReview(ids) });
    return true;
  } catch (error) {
    showToast(error?.message || 'Could not mark those items as reviewed.');
    await refreshAfterWrite();
    return false;
  } finally {
    view.dataset.batchBusy = '';
  }
}

async function batchReviewSelected() {
  const ids = Array.from(state.selected || []).filter((id) =>
    state.library.items.some((item) => item.id === id && item.reviewStatus === 'inbox')
  );
  await markItemsReviewed(ids);
}

async function batchMoveSelected() {
  const view = $('#view');
  const ids = Array.from(state.selected || []);
  if (!view || !ids.length || view.dataset.batchBusy === 'true') return;
  const collectionId = view.querySelector('#batch-collection')?.value || null;
  const targetName = collectionId ? collectionName(collectionId) : 'Unsorted';
  view.dataset.batchBusy = 'true';
  try {
    await patchItems(ids, { collectionId });
    state.selected.clear();
    const refreshed = await refreshAfterWrite();
    if (refreshed) showToast(`${countLabel(ids.length, 'item')} moved to ${targetName}.`);
  } catch (error) {
    showToast(error?.message || 'Could not move those items.');
    await refreshAfterWrite();
  } finally {
    view.dataset.batchBusy = '';
  }
}

function focusedInboxCard() {
  return document.activeElement instanceof Element ? document.activeElement.closest('#view .inbox-grid .item-card') : null;
}

export function focusInboxCard(step) {
  const cards = $$('#view .inbox-grid .item-card');
  if (!cards.length) return false;
  const activeCard = document.activeElement instanceof Element ? document.activeElement.closest('.item-card') : null;
  const current = activeCard ? cards.indexOf(activeCard) : -1;
  const index = current < 0 ? (step > 0 ? 0 : cards.length - 1) : Math.min(cards.length - 1, Math.max(0, current + step));
  const card = cards[index];
  card.focus({ preventScroll: true });
  card.scrollIntoView({ block: 'nearest' });
  return true;
}

export function toggleFocusedInboxSelection() {
  const card = focusedInboxCard();
  if (!card) return false;
  if (!(state.selected instanceof Set)) state.selected = new Set();
  const id = card.dataset.itemId;
  if (state.selected.has(id)) state.selected.delete(id);
  else state.selected.add(id);
  updateInboxSelectionUi($('#view'));
  return true;
}

export async function markFocusedInboxReviewed() {
  const activeCard = focusedInboxCard();
  if (!activeCard) return false;
  const item = state.library.items.find((entry) => entry.id === activeCard.dataset.itemId);
  if (!item || item.reviewStatus !== 'inbox') return false;
  const index = $$('#view .inbox-grid .item-card').indexOf(activeCard);
  return markItemsReviewed([item.id], { focusIndex: index, single: true });
}

/* ------------------------------------------------------------------ */
/* Inbox                                                               */
/* ------------------------------------------------------------------ */

function inboxCardMarkup(item, index) {
  const selected = state.selected instanceof Set && state.selected.has(item.id);
  return `<div class="card-cell${selected ? ' is-selected' : ''}" data-card-id="${esc(item.id)}">
    <button class="item-card" type="button" data-item-id="${esc(item.id)}" data-tone="${coverTone(item)}" data-type="${esc(item.type)}" style="--i:${index % 24}">${cardInnerMarkup(item, { indexLabel: pad2(index + 1) })}</button>
    ${cardDragToolsMarkup(item)}
    <label class="card-check" title="Select for batch actions">
      <input type="checkbox" data-select-item="${esc(item.id)}"${selected ? ' checked' : ''} />
      <span class="card-check-box" aria-hidden="true">${icon('check', 12)}</span>
      <span class="sr-only">Select ${esc(item.title || 'item')}</span>
    </label>
  </div>`;
}

function batchBarMarkup() {
  const options = [['', 'Unsorted'], ...state.library.collections.map((collection) => [collection.id, collection.name])];
  return `<section class="batch-bar" id="batch-bar" aria-label="Batch actions" hidden>
    <p class="batch-count" id="batch-count" aria-live="polite">0 items selected</p>
    <button type="button" class="batch-link" data-batch-select-all>Select all</button>
    <div class="batch-actions">
      <label class="filter-select batch-move">
        <span class="filter-caption">Move to</span>
        <select id="batch-collection" aria-label="Move selected items to collection">${selectOptions(options, '')}</select>
      </label>
      <button type="button" class="btn btn-outline btn-small" id="batch-move">Move</button>
      <button type="button" class="btn btn-accent btn-small" id="batch-review">Mark reviewed</button>
      <button type="button" class="link-btn link-btn--muted" data-batch-clear>Clear</button>
    </div>
  </section>`;
}

function inboxMarkup() {
  const items = inboxItems();
  const itemIds = new Set(items.map((item) => item.id));
  if (!(state.selected instanceof Set)) state.selected = new Set();
  for (const id of Array.from(state.selected)) {
    if (!itemIds.has(id)) state.selected.delete(id);
  }
  const oldest = [...items].sort(byDateAsc)[0];
  const head = `
    <section class="view-head">
      <div class="view-head-copy">
        <p class="eyebrow">Needs a look <span class="eyebrow-slash">/</span> ${items.length ? `${esc(countLabel(items.length, 'item'))} waiting` : 'all clear'}</p>
        <h1 class="page-title">Inbox<span class="title-dot">.</span></h1>
        <p class="page-sub">New captures wait here until you’ve had a look.</p>
      </div>
      <button type="button" class="btn btn-accent view-capture" data-action="open-capture">${icon('plus', 16)} Capture</button>
    </section>`;
  if (!items.length) return `${head}${inboxEmptyMarkup()}`;

  return `${head}
    <section class="ritual" aria-label="How the Inbox works">
      <div class="ritual-copy">
        <span class="ritual-no" aria-hidden="true">01</span>
        <div>
          <h2 class="ritual-title">Look, adjust, then mark it reviewed.</h2>
          <p class="ritual-text">Open a card to check its title, tags, and collection. Nothing leaves the Inbox until you say so.</p>
          <p class="key-hint"><span class="key-hint-item"><kbd>J</kbd><kbd>K</kbd> move</span><span class="key-hint-item"><kbd>X</kbd> select</span><span class="key-hint-item"><kbd>R</kbd> reviewed</span><span class="key-hint-item"><kbd>C</kbd> capture</span></p>
        </div>
      </div>
      <button type="button" class="btn btn-accent" data-review-oldest="${esc(oldest.id)}">Review oldest ${icon('arrowRight', 16)}</button>
    </section>
    ${batchBarMarkup()}
    ${dragMoveBarMarkup()}
    <div class="result-bar">
      <p>${esc(countLabel(items.length, 'item'))} waiting · newest first</p>
      <p class="result-hint">Hover for notes · Click to open</p>
    </div>
    <div class="card-grid inbox-grid">${items.slice(0, inboxVisibleLimit).map((item, index) => inboxCardMarkup(item, index)).join('')}</div>
    ${pagingMoreMarkup({
      remaining: items.length - Math.min(items.length, inboxVisibleLimit),
      pageSize: INBOX_PAGE_SIZE,
      count: items.length,
      visible: Math.min(items.length, inboxVisibleLimit),
      attribute: 'data-inbox-more',
      noun: 'item',
    })}`;
}

/* ------------------------------------------------------------------ */
/* Collections                                                         */
/* ------------------------------------------------------------------ */

function collectionCardMarkup(collection, index, items = []) {
  const thumbs = items
    .slice(0, 3)
    .map((item) => `<span class="collection-thumb">${coverMarkup(item)}</span>`)
    .join('');
  const description = collection.description || 'No description yet.';
  const coverSrc = localImageSrc(collection.cover);

  return `<article class="collection-card" data-drop-collection="${esc(collection.id)}" style="--collection-color:${safeColor(collection.color)}">
    <span class="collection-bar" aria-hidden="true"></span>
    <button type="button" class="collection-open" data-browse-collection="${esc(collection.id)}">
      <span class="collection-top">
        <span class="collection-no">${String(index + 1).padStart(2, '0')}</span>
        <span class="collection-count">${esc(countLabel(items.length, 'item'))}</span>
      </span>
      ${coverSrc
        ? `<span class="collection-thumbs collection-cover"><img class="collection-cover-img${coverCropClass(collection.coverCrop)}" src="${esc(coverSrc)}"${coverCropStyle(collection.coverCrop)} alt="" loading="lazy" decoding="async"></span>`
        : `<span class="collection-thumbs${items.length ? '' : ' is-empty'}">${items.length ? thumbs : '<span class="thumbs-empty">Empty for now</span>'}</span>`}
      <span class="collection-info">
        <span class="collection-name">${esc(collection.name)}</span>
        <span class="collection-desc">${esc(description)}</span>
      </span>
      <span class="collection-foot"><span>Browse collection</span>${icon('arrowRight', 15)}</span>
    </button>
    <button type="button" class="icon-btn collection-edit" data-edit-collection="${esc(collection.id)}" aria-label="Edit ${esc(collection.name)}">${icon('pencil', 15)}</button>
  </article>`;
}

function collectionsMarkup() {
  const { collections, items } = state.library;
  const unsorted = items.filter((item) => !item.collectionId);
  const itemsByCollection = new Map();
  for (const item of items) {
    if (!item.collectionId) continue;
    const list = itemsByCollection.get(item.collectionId);
    if (list) list.push(item);
    else itemsByCollection.set(item.collectionId, [item]);
  }
  for (const list of itemsByCollection.values()) list.sort(byDateDesc);
  const head = `
    <section class="view-head">
      <div class="view-head-copy">
        <p class="eyebrow">Shelves within the shelf <span class="eyebrow-slash">/</span> ${esc(countLabel(collections.length, 'collection'))}</p>
        <h1 class="page-title">Collections<span class="title-dot">.</span></h1>
        <p class="page-sub">Groups you can rename, reshape, or retire at any time.</p>
      </div>
      <button type="button" class="btn btn-accent view-capture" data-action="new-collection">${icon('plus', 16)} New collection</button>
    </section>`;

  const grid = collections.length
    ? `<div class="collection-grid">${collections.map((collection, index) => collectionCardMarkup(collection, index, itemsByCollection.get(collection.id) || [])).join('')}</div>`
    : emptyStateMarkup({
        eyebrow: 'No collections yet',
        title: 'Groups can wait<br><em>until you need them.</em>',
        text: 'Collections are shelves you name yourself. Create one when a few things start to belong together.',
      });

  const unsortedStrip = unsorted.length
    ? `<section class="unsorted-strip">
        <div>
          <p class="eyebrow">No collection yet</p>
          <h2 class="unsorted-title">${esc(countLabel(unsorted.length, 'unsorted item'))}</h2>
          <p class="unsorted-text">Some things can wait without a label. Find them here whenever you want.</p>
        </div>
        <button type="button" class="btn btn-quiet" data-browse-collection="none">Browse unsorted ${icon('arrowRight', 16)}</button>
      </section>`
    : '';

  return `${head}${grid}${unsortedStrip}`;
}

/* ------------------------------------------------------------------ */
/* Entry points                                                        */
/* ------------------------------------------------------------------ */

export function refreshOrderView(scope) {
  if (scope?.type === 'collection') {
    if ($('#shelf-items')) updateShelfItems();
    return;
  }
  if ($('#grid-region')) updateLibraryResults({ resetPage: false });
}

export function renderView() {
  // Background refreshes (such as async Home panels) must not replace the
  // view while a capture card is being dragged, or the dragged grid detaches.
  if (document.body?.classList.contains('is-card-dragging')) return;
  const view = $('#view');
  if (!view) return;
  libraryVisibleLimit = LIBRARY_PAGE_SIZE;
  inboxVisibleLimit = INBOX_PAGE_SIZE;
  shelfVisibleLimit = SHELF_PAGE_SIZE;
  if (state.route === 'home') view.innerHTML = state.shelfSlot !== null ? shelfCollectionMarkup() : homeMarkup();
  else if (state.route === 'inbox') view.innerHTML = inboxMarkup();
  else if (state.route === 'collections') view.innerHTML = collectionsMarkup();
  else if (state.route === 'games') view.innerHTML = launcherMarkup();
  else if (state.route === 'projects') view.innerHTML = projectsMarkup();
  else if (state.route === 'workflows') view.innerHTML = workflowsMarkup();
  else if (state.route === 'devices') view.innerHTML = devicesMarkup();
  else if (state.route === 'reminders') view.innerHTML = remindersMarkup();
  else if (state.route === 'email') view.innerHTML = emailMarkup();
  else if (state.route === 'spotify') view.innerHTML = spotifyMarkup();
  else view.innerHTML = libraryMarkup();
  hydrateImages(view);
  mountViewControls();
  if (state.route === 'inbox') mountInboxControls();
  if (state.route === 'reminders') mountRemindersView();
  if (state.route === 'projects') mountProjectsView();
  if (state.route === 'devices') mountDevicesView();
  if (state.route === 'games') mountLauncherView();
  if (state.route === 'spotify') mountSpotifyView();
  if (state.route === 'email') mountEmailView();
  if (state.route === 'home') mountHomePanels();
  updateShortcutHints(normalizeAppSettings(state.library.settings));
}
