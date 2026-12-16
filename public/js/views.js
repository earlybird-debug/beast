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
  normalizeAppSettings,
  SHELF_DEFAULTS,
  SHELF_LIMITS,
} from './core.js';
import { esc, icon, countLabel, safeColor, typeLabel, pad2, localImageSrc } from './utils.js';
import { coverMarkup, coverTone, hydrateImages } from './covers.js';
import {
  cardInnerMarkup,
  cardMarkup,
  emptyStateMarkup,
  placeholderShelfMarkup,
  shelfDisplayTitle,
} from './cards.js';
import { launcherMarkup } from './launcher.js';
import { remindersMarkup, mountRemindersView } from './reminders.js';
import { emailMarkup } from './email.js';

const FILTER_TYPES = [
  ['all', 'All'],
  ['link', 'Links'],
  ['thought', 'Thoughts'],
  ['image', 'Images'],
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
];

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
      (item.tags || []).join(' '),
      collection?.name || '',
      typeLabel(item.type),
    ]
      .join(' ')
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });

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

function resultSummary(count) {
  const total = state.library.items.length;
  if (!total) return 'No items yet';
  let text =
    count === total ? `Showing all ${countLabel(total, 'item')}` : `Showing ${count} of ${countLabel(total, 'item')}`;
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

export function renderNavState() {
  const { items, collections } = state.library;
  const inboxCount = items.filter((item) => item.reviewStatus === 'inbox').length;
  const elInbox = $('#nav-count-inbox');
  const elLibrary = $('#nav-count-library');
  const elCollections = $('#nav-count-collections');
  if (elInbox) elInbox.textContent = String(inboxCount);
  if (elLibrary) elLibrary.textContent = String(items.length);
  if (elCollections) elCollections.textContent = String(collections.length);

  $$('.nav-link, .bottom-link').forEach((button) => {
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
      text: 'Make a shelf your own in Settings: give it an image, a title, and the collection it opens. Then capture a link, thought, or image — captures wait in your Inbox until you decide where they belong.',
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

function libraryResultsMarkup() {
  if (!state.library.items.length) return libraryEmptyMarkup();
  const list = filteredLibraryItems();
  if (!list.length) return emptyFilterMarkup();
  return `<div class="card-grid">${list.map((item, index) => cardMarkup(item, index)).join('')}</div>`;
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
      <p id="result-count" aria-live="polite">${esc(resultSummary(count))}</p>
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
  list.sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true) || byDateDesc(a, b));
  return list;
}

function shelfItemsMarkup(collection) {
  const total = state.library.items.filter((item) => item.collectionId === collection.id).length;
  const items = shelfCollectionItems(collection.id, state.shelfQuery);
  if (items.length) {
    return `<div class="card-grid shelf-card-grid">${items
      .map(
        (item, index) =>
          `<div class="shelf-card-cell">${cardMarkup(item, index)}<button type="button" class="card-discover-btn" data-discover-id="${esc(item.id)}" aria-label="Discover ideas related to ${esc(item.title || 'this item')}">${icon('sparkle', 12)} Discover</button></div>`
      )
      .join('')}</div>`;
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
      ${image ? `<img class="shelf-img shelf-stage-img" src="${esc(image)}" alt="" decoding="async">` : ''}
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
          <h2 class="shelf-panel-title" tabindex="-1">${esc(collection.name)}</h2>
          <p class="shelf-panel-desc">${esc(collection.description || 'Everything filed in this collection, pinned items first.')}</p>
        </div>
        <div class="shelf-panel-actions">
          <button type="button" class="btn btn-quiet btn-small" data-nav="home">${icon('arrowLeft', 13)} Home</button>
          <button type="button" class="btn btn-quiet btn-small" data-action="open-settings" data-settings-slot="${slot}">${icon('pencil', 13)} Edit shelf</button>
          <button type="button" class="btn btn-outline btn-small" data-browse-collection="${esc(collection.id)}">Open in Library ${icon('arrowRight', 13)}</button>
        </div>
      </header>
      <div class="shelf-panel-tools">
        <label class="search-box shelf-search">
          ${icon('search', 15)}
          <span class="sr-only">Search this shelf</span>
          <input id="shelf-search" type="search" placeholder="Search this shelf…" value="${esc(state.shelfQuery)}" autocomplete="off" spellcheck="false" />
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
          <button type="button" class="btn btn-accent btn-small" data-action="open-capture">${icon('plus', 14)} Capture something</button>
        </div>
      </div>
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

export function updateLibraryResults() {
  const grid = $('#grid-region');
  if (!grid) return;
  const list = filteredLibraryItems();
  grid.innerHTML = libraryResultsMarkup();
  hydrateImages(grid);
  const countEl = $('#result-count');
  if (countEl) countEl.textContent = resultSummary(list.length);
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

function updateShelfItems() {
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
    updateShelfItems();
  });

  stage.querySelector('.shelf-stage-panel')?.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target?.closest('[data-clear-shelf-query]')) return;
    state.shelfQuery = '';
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
    <button class="item-card" type="button" data-item-id="${esc(item.id)}" data-tone="${coverTone(item)}" data-type="${esc(item.type)}" style="--i:${index}">${cardInnerMarkup(item, { indexLabel: pad2(index + 1) })}</button>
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
    <div class="result-bar">
      <p>${esc(countLabel(items.length, 'item'))} waiting · newest first</p>
      <p class="result-hint">Hover for notes · Click to open</p>
    </div>
    <div class="card-grid inbox-grid">${items.map((item, index) => inboxCardMarkup(item, index)).join('')}</div>`;
}

/* ------------------------------------------------------------------ */
/* Collections                                                         */
/* ------------------------------------------------------------------ */

function collectionCardMarkup(collection, index) {
  const items = state.library.items
    .filter((item) => item.collectionId === collection.id)
    .sort(byDateDesc);
  const thumbs = items
    .slice(0, 3)
    .map((item) => `<span class="collection-thumb">${coverMarkup(item)}</span>`)
    .join('');
  const description = collection.description || 'No description yet.';

  return `<article class="collection-card" style="--collection-color:${safeColor(collection.color)}">
    <span class="collection-bar" aria-hidden="true"></span>
    <button type="button" class="collection-open" data-browse-collection="${esc(collection.id)}">
      <span class="collection-top">
        <span class="collection-no">${String(index + 1).padStart(2, '0')}</span>
        <span class="collection-count">${esc(countLabel(items.length, 'item'))}</span>
      </span>
      <span class="collection-thumbs${items.length ? '' : ' is-empty'}">${items.length ? thumbs : '<span class="thumbs-empty">Empty for now</span>'}</span>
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
    ? `<div class="collection-grid">${collections.map((collection, index) => collectionCardMarkup(collection, index)).join('')}</div>`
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

export function renderView() {
  const view = $('#view');
  if (!view) return;
  if (state.route === 'home') view.innerHTML = state.shelfSlot !== null ? shelfCollectionMarkup() : homeMarkup();
  else if (state.route === 'inbox') view.innerHTML = inboxMarkup();
  else if (state.route === 'collections') view.innerHTML = collectionsMarkup();
  else if (state.route === 'games') view.innerHTML = launcherMarkup();
  else if (state.route === 'reminders') view.innerHTML = remindersMarkup();
  else if (state.route === 'email') view.innerHTML = emailMarkup();
  else view.innerHTML = libraryMarkup();
  hydrateImages(view);
  mountViewControls();
  if (state.route === 'inbox') mountInboxControls();
  if (state.route === 'reminders') mountRemindersView();
}
