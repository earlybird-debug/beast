/* Manual capture order helpers. Order is stored per library/collection scope. */

import { state } from './core.js';

function dateDesc(a, b) {
  return (
    new Date(b?.dateSaved || b?.createdAt || 0) - new Date(a?.dateSaved || a?.createdAt || 0) ||
    String(a?.id || '').localeCompare(String(b?.id || ''))
  );
}

export function normalizeScope(scope) {
  if (scope?.type === 'collection' && typeof scope.collectionId === 'string' && scope.collectionId) {
    return { type: 'collection', collectionId: scope.collectionId };
  }
  return { type: 'library' };
}

export function scopeItems(scope) {
  const normalized = normalizeScope(scope);
  const items = Array.isArray(state.library.items) ? state.library.items : [];
  if (normalized.type === 'collection') {
    return items.filter((item) => item.collectionId === normalized.collectionId);
  }
  return items;
}

export function storedScopeOrder(scope) {
  const normalized = normalizeScope(scope);
  const order = state.library.order || {};
  if (normalized.type === 'collection') {
    return Array.isArray(order.collections?.[normalized.collectionId])
      ? order.collections[normalized.collectionId]
      : [];
  }
  return Array.isArray(order.library) ? order.library : [];
}

/** Complete manual order for a scope: saved ids first, then any unseen items newest first. */
export function normalizedScopeOrder(scope) {
  const items = scopeItems(scope);
  const allowed = new Set(items.map((item) => item.id));
  const result = [];
  const seen = new Set();
  for (const id of storedScopeOrder(scope)) {
    if (typeof id !== 'string' || !allowed.has(id) || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  const missing = items.filter((item) => !seen.has(item.id)).sort(dateDesc);
  for (const item of missing) result.push(item.id);
  return result;
}

export function sortByManualOrder(items, scope) {
  const rank = new Map(normalizedScopeOrder(scope).map((id, index) => [id, index]));
  return [...items].sort((a, b) => {
    const aRank = rank.get(a.id);
    const bRank = rank.get(b.id);
    if (aRank !== undefined && bRank !== undefined) return aRank - bRank;
    if (aRank !== undefined) return -1;
    if (bRank !== undefined) return 1;
    return dateDesc(a, b);
  });
}

/**
 * Reorder visible items while leaving hidden/filtered items at their existing
 * positions in the full scope order. Returns a new complete id list, or null
 * when the input no longer matches the current scope.
 */
export function applyVisibleOrder(scope, visibleOld, visibleNew) {
  if (!Array.isArray(visibleOld) || !Array.isArray(visibleNew)) return null;
  if (visibleOld.length !== visibleNew.length) return null;
  const full = normalizedScopeOrder(scope);
  const oldSet = new Set(visibleOld);
  if (oldSet.size !== visibleOld.length) return null;
  if (visibleNew.length !== oldSet.size || visibleNew.some((id) => !oldSet.has(id))) return null;
  const newSet = new Set(visibleNew);
  if (newSet.size !== visibleNew.length) return null;
  const positions = [];
  full.forEach((id, index) => {
    if (oldSet.has(id)) positions.push(index);
  });
  if (positions.length !== visibleNew.length) return null;
  const next = [...full];
  positions.forEach((position, index) => {
    next[position] = visibleNew[index];
  });
  return next;
}

export function setStoredScopeOrder(scope, order) {
  const normalized = normalizeScope(scope);
  if (!state.library.order || typeof state.library.order !== 'object') {
    state.library.order = { library: [], collections: {} };
  }
  if (!state.library.order.collections || typeof state.library.order.collections !== 'object') {
    state.library.order.collections = {};
  }
  if (normalized.type === 'collection') {
    state.library.order.collections[normalized.collectionId] = [...order];
  } else {
    state.library.order.library = [...order];
  }
}
