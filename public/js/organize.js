/* Capture drag-and-drop reordering, move-to-collection targets, and keyboard move controls. */

import { api, showToast, state } from './core.js';
import { refreshAfterWrite, refreshOrderView } from './views.js';
import { applyVisibleOrder, setStoredScopeOrder } from './order.js';

const MIME = 'application/x-beast-item';
let drag = null;
let activeDrop = null;
let orderSeq = 0;
let orderChain = Promise.resolve();

function scopeFromGrid(grid) {
  if (grid?.dataset.orderScope === 'collection' && grid.dataset.collectionId) {
    return { type: 'collection', collectionId: grid.dataset.collectionId };
  }
  return { type: 'library' };
}

function sameScope(left, right) {
  if (!left || !right || left.type !== right.type) return false;
  return left.type === 'collection' ? left.collectionId === right.collectionId : true;
}

function cardFromTarget(target) {
  if (!(target instanceof Element)) return null;
  const direct = target.closest('.card-item, [data-card-wrap], [data-card-id]');
  if (direct) return direct;
  const cell = target.closest('.shelf-card-cell, .card-cell');
  return cell?.querySelector('.card-item, [data-card-wrap], [data-card-id]') || null;
}

function activateManualSort(grid) {
  if (!grid || grid.dataset.manualOrder === 'true') return;
  const scope = scopeFromGrid(grid);
  grid.dataset.manualOrder = 'true';
  if (scope.type === 'collection') {
    state.shelfSort = 'manual';
    const select = document.querySelector('#shelf-sort');
    if (select) select.value = 'manual';
  } else {
    state.filters.sort = 'manual';
    const select = document.querySelector('#filter-sort');
    if (select) select.value = 'manual';
  }
}

function visibleIdsForGrid(grid) {
  if (!grid) return [];
  return Array.from(grid.querySelectorAll('[data-card-wrap]'))
    .filter((element) => element.closest('[data-order-scope]') === grid && grid.contains(element))
    .map((element) => element.dataset.cardWrap)
    .filter(Boolean);
}

function cardWrapFor(id) {
  const wraps = document.querySelectorAll('[data-card-wrap], [data-card-id]');
  for (const wrap of wraps) {
    if ((wrap.dataset.cardWrap || wrap.dataset.cardId) === id) return wrap;
  }
  return null;
}

function focusMoveHandle(id) {
  requestAnimationFrame(() => {
    const wrap = cardWrapFor(id);
    const target = wrap?.querySelector('.card-drag-handle') || wrap?.querySelector('.item-card');
    try {
      target?.focus({ preventScroll: true });
    } catch {
      /* focus restoration is best-effort */
    }
  });
}

function clearActiveDrop() {
  if (!activeDrop?.element) return;
  activeDrop.element.classList.remove('is-drop-target', 'is-drop-before', 'is-drop-after');
  activeDrop = null;
}

function setDropState(element, { before = null, type } = {}) {
  if (activeDrop?.element === element) {
    if (before !== null && activeDrop.before === before) return;
    if (before === null && activeDrop.before === null && activeDrop.type === type) return;
  }
  clearActiveDrop();
  activeDrop = { element, before, type };
  if (type === 'card') element.classList.add(before ? 'is-drop-before' : 'is-drop-after');
  else element.classList.add('is-drop-target');
}

function endDrag() {
  clearActiveDrop();
  document.body.classList.remove('is-card-dragging');
  document.querySelectorAll('.card-item.is-dragging, .card-cell.is-dragging').forEach((element) => {
    element.classList.remove('is-dragging');
  });
  drag = null;
}

function persistOrder(scope, order) {
  const seq = ++orderSeq;
  const body = { scope: scope.type, order };
  if (scope.type === 'collection') body.collectionId = scope.collectionId;
  orderChain = orderChain.then(async () => {
    try {
      const data = await api('/api/order', { method: 'POST', body });
      if (seq !== orderSeq) return;
      const serverOrder =
        scope.type === 'collection'
          ? data?.order?.collections?.[scope.collectionId]
          : data?.order?.library;
      if (Array.isArray(serverOrder)) setStoredScopeOrder(scope, serverOrder);
    } catch (error) {
      if (seq !== orderSeq) return;
      await refreshAfterWrite();
      showToast(error?.message || 'Could not save the new order.', { duration: 6000 });
    }
  });
  return orderChain;
}

function applyOrder(scope, order, focusId) {
  setStoredScopeOrder(scope, order);
  refreshOrderView(scope);
  if (focusId) focusMoveHandle(focusId);
  persistOrder(scope, order);
}

function reorderByDrop(sourceGrid, draggedId, targetId, before) {
  const scope = scopeFromGrid(sourceGrid);
  const visibleOld = visibleIdsForGrid(sourceGrid);
  if (!visibleOld.includes(draggedId) || !visibleOld.includes(targetId) || draggedId === targetId) return;
  const visibleNew = visibleOld.filter((id) => id !== draggedId);
  const targetIndex = visibleNew.indexOf(targetId);
  if (targetIndex < 0) return;
  visibleNew.splice(before ? targetIndex : targetIndex + 1, 0, draggedId);
  const full = applyVisibleOrder(scope, visibleOld, visibleNew);
  if (!full) {
    showToast('Items changed while sorting. Refresh, then try again.');
    return;
  }
  activateManualSort(sourceGrid);
  applyOrder(scope, full, draggedId);
  const label = before ? 'before' : 'after';
  const target = state.library.items.find((item) => item.id === targetId);
  showToast(`Moved ${target ? `“${target.title || 'item'}”` : 'item'} ${label} in manual order.`);
}

function moveByDirection(id, direction) {
  const wrap = cardWrapFor(id);
  const grid = wrap?.closest('[data-order-scope]');
  if (!grid || grid.dataset.manualOrder !== 'true') return false;
  const visibleOld = visibleIdsForGrid(grid);
  const index = visibleOld.indexOf(id);
  const nextIndex = index + direction;
  if (index < 0 || nextIndex < 0 || nextIndex >= visibleOld.length) return false;
  const visibleNew = [...visibleOld];
  [visibleNew[index], visibleNew[nextIndex]] = [visibleNew[nextIndex], visibleNew[index]];
  const scope = scopeFromGrid(grid);
  const full = applyVisibleOrder(scope, visibleOld, visibleNew);
  if (!full) {
    showToast('Items changed while sorting. Refresh, then try again.');
    return false;
  }
  applyOrder(scope, full, id);
  return true;
}

function collectionNameFor(id) {
  if (!id) return 'Unsorted';
  return state.library.collections.find((collection) => collection.id === id)?.name || 'collection';
}

async function moveItemToCollection(id, targetCollectionId) {
  const item = state.library.items.find((entry) => entry.id === id);
  if (!item) return;
  const nextCollectionId = targetCollectionId === 'none' || !targetCollectionId ? null : targetCollectionId;
  if (nextCollectionId !== null && !state.library.collections.some((collection) => collection.id === nextCollectionId)) {
    showToast('That collection no longer exists.');
    return;
  }
  const previousCollectionId = item.collectionId || null;
  const targetName = collectionNameFor(nextCollectionId);
  if (previousCollectionId === nextCollectionId) {
    showToast(`Already in ${targetName}.`);
    return;
  }
  try {
    await api(`/api/items/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: { collectionId: nextCollectionId },
    });
    const refreshed = await refreshAfterWrite();
    if (!refreshed) return;
    showToast(`Moved to ${targetName}.`, {
      actionLabel: 'Undo',
      duration: 7000,
      onAction: async () => {
        try {
          await api(`/api/items/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: { collectionId: previousCollectionId },
          });
          const restored = await refreshAfterWrite();
          if (restored) showToast('Move undone.');
        } catch (error) {
          showToast(error?.message || 'Could not undo the move.');
          await refreshAfterWrite();
        }
      },
    });
  } catch (error) {
    showToast(error?.message || 'Could not move that capture.');
    await refreshAfterWrite();
  }
}

function onDragStart(event) {
  const target = event.target instanceof Element ? event.target : null;
  const handle = target?.closest('[data-drag-handle]');
  if (!handle) return;
  const id = handle.dataset.dragHandle || '';
  const wrap = handle.closest('[data-card-wrap], [data-card-id]');
  if (!id || !wrap) return;
  const grid = wrap.closest('[data-order-scope]');
  const card = wrap.querySelector('.item-card') || wrap;
  drag = {
    id,
    wrap,
    sourceGrid: grid,
    manual: grid?.dataset.manualOrder === 'true',
    scope: grid ? scopeFromGrid(grid) : null,
    card,
  };
  try {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(MIME, id);
    event.dataTransfer.setData('text/plain', id);
    event.dataTransfer.setDragImage(card, Math.min(48, card.clientWidth / 2), 24);
  } catch {
    /* Older WebViews may not support every dataTransfer helper. */
  }
  setTimeout(() => {
    if (!drag || drag.id !== id) return;
    wrap.classList.add('is-dragging');
    document.body.classList.add('is-card-dragging');
  }, 0);
}

function onDragOver(event) {
  if (!drag) return;
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;

  if (drag.scope) {
    const card = cardFromTarget(target);
    const grid = card?.closest('[data-order-scope]');
    const targetId = card?.dataset.cardWrap || card?.dataset.cardId || '';
    if (card && grid && targetId && targetId !== drag.id && sameScope(scopeFromGrid(grid), drag.scope)) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      const rect = card.getBoundingClientRect();
      const before = event.clientX < rect.left + rect.width / 2;
      setDropState(card, { type: 'card', before });
      return;
    }
  }

  const collectionTarget = target.closest('[data-drop-collection]');
  if (collectionTarget && collectionTarget !== drag.wrap) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setDropState(collectionTarget, { type: 'collection' });
    return;
  }
  clearActiveDrop();
}

function onDrop(event) {
  if (!drag) return;
  const current = drag;
  const target = event.target instanceof Element ? event.target : null;
  if (!target) {
    endDrag();
    return;
  }

  if (current.scope) {
    const card = cardFromTarget(target);
    const grid = card?.closest('[data-order-scope]');
    const targetId = card?.dataset.cardWrap || card?.dataset.cardId || '';
    if (card && grid && targetId && targetId !== current.id && sameScope(scopeFromGrid(grid), current.scope)) {
      event.preventDefault();
      const rect = card.getBoundingClientRect();
      const before = event.clientX < rect.left + rect.width / 2;
      endDrag();
      reorderByDrop(grid, current.id, targetId, before);
      return;
    }
  }

  const collectionTarget = target.closest('[data-drop-collection]');
  if (collectionTarget) {
    event.preventDefault();
    const collectionId = collectionTarget.dataset.dropCollection || 'none';
    const itemId = current.id;
    endDrag();
    moveItemToCollection(itemId, collectionId).catch(() => {});
    return;
  }
  endDrag();
}

function onDragEnd() {
  endDrag();
}

function onClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  const up = target.closest('[data-card-move]');
  if (!up || up.disabled) return;
  const id = up.dataset.moveId || '';
  const direction = up.dataset.cardMove === 'up' ? -1 : 1;
  if (!id) return;
  event.preventDefault();
  event.stopPropagation();
  moveByDirection(id, direction);
}

function onKeyDown(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  if (!(event.key === 'ArrowUp' || event.key === 'ArrowDown')) return;
  const handle = target.closest('[data-drag-handle]');
  if (!handle) return;
  const id = handle.dataset.dragHandle || '';
  if (!id) return;
  const wrap = handle.closest('[data-card-wrap], [data-card-id]');
  const grid = wrap?.closest('[data-order-scope]');
  if (!grid || grid.dataset.manualOrder !== 'true') return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (moveByDirection(id, event.key === 'ArrowUp' ? -1 : 1)) event.preventDefault();
}

export function bindCardOrganization() {
  document.addEventListener('dragstart', onDragStart);
  document.addEventListener('dragover', onDragOver);
  document.addEventListener('drop', onDrop);
  document.addEventListener('dragend', onDragEnd);
  document.addEventListener('click', onClick);
  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('blur', () => {
    if (drag) endDrag();
  });
}
