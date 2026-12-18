/* Games & Apps: a local shortcut catalog with cover art, icons, and launch actions. */

import { state, api, openBaseModal, closeBaseModal, openConfirm, showToast, formatPlaytime } from './core.js';
import { esc, icon } from './utils.js';
import { coverCropClass, coverCropStyle } from './covers.js';
import { openCoverAdjuster } from './cover-adjust.js';
import { formatRelative, formatShortDate } from './hub.js';
import { refreshSteamStats } from './steam.js';

const LINK_PRESETS = [
  ['steam://rungameid/', 'Steam game (steam://rungameid/…)'],
  ['com.epicgames.launcher://apps/', 'Epic Games (com.epicgames.launcher://apps/…)'],
  ['goggalaxy://openGameView/', 'GOG Galaxy (goggalaxy://openGameView/…)'],
  ['battlenet://', 'Battle.net (battlenet://…)'],
  ['https://', 'Web link (https://…)'],
];

let loadingPromise = null;
const LAUNCHER_PAGE_SIZE = 60;
let launcherVisibleLimit = LAUNCHER_PAGE_SIZE;
const staticIconCache = new Map();
const staticIconPending = new Map();

function isAnimatedIcon(src) {
  return typeof src === 'string' && /\.gif(?:[?#]|$)/i.test(src);
}

/** Small icon slots show the first frame of a GIF instead of decoding every frame forever. */
export function staticIconSrc(src) {
  return isAnimatedIcon(src) ? staticIconCache.get(src) || src : src;
}

async function prepareStaticIcon(src) {
  if (!isAnimatedIcon(src)) return;
  if (staticIconCache.has(src)) return;
  if (staticIconPending.has(src)) return staticIconPending.get(src);
  const pending = new Promise((resolve) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => {
      try {
        const width = image.naturalWidth || 1;
        const height = image.naturalHeight || 1;
        const scale = Math.min(1, 128 / Math.max(width, height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        const context = canvas.getContext('2d');
        if (!context) {
          resolve();
          return;
        }
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        staticIconCache.set(src, canvas.toDataURL('image/png'));
      } catch {
        // Keep the original icon if the browser cannot freeze it.
      }
      resolve();
    };
    image.onerror = () => resolve();
    image.src = src;
  });
  staticIconPending.set(src, pending);
  try {
    await pending;
  } finally {
    staticIconPending.delete(src);
  }
}

function isDesktop() {
  return typeof (window.__TAURI_INTERNALS__?.invoke || window.__TAURI__?.core?.invoke) === 'function';
}

async function invokeTauri(command, args = {}) {
  const invoke = window.__TAURI_INTERNALS__?.invoke || window.__TAURI__?.core?.invoke;
  if (typeof invoke !== 'function') throw new Error('This action works in the beast desktop app.');
  return invoke(command, args);
}

export async function loadLauncher() {
  if (loadingPromise) return loadingPromise;
  loadingPromise = (async () => {
    try {
      const data = await api('/api/launcher');
      const previous = state.launcher.entries || [];
      const entries = Array.isArray(data.entries) ? data.entries : [];
      await Promise.all(entries.map((entry) => (entry.icon ? prepareStaticIcon(entry.icon) : null)));
      state.launcher = { entries, loaded: true, error: '' };
      for (const entry of state.launcher.entries) {
        const old = previous.find((item) => item.id === entry.id);
        const playtime = document.querySelector(`[data-launcher-playtime="${CSS.escape(entry.id)}"]`);
        if (playtime) {
          playtime.textContent = `Beast time: ${entry.playtimeMs ? formatPlaytime(entry.playtimeMs) : old ? formatPlaytime(old.playtimeMs) : 'Not tracked yet'}`;
        }
        if (entry.lastPlayedAt) {
          let lastPlayed = document.querySelector(`[data-launcher-lastplayed="${CSS.escape(entry.id)}"]`);
          if (!lastPlayed && playtime?.parentElement) {
            lastPlayed = document.createElement('span');
            lastPlayed.dataset.launcherLastplayed = entry.id;
            playtime.insertAdjacentElement('afterend', lastPlayed);
          }
          if (lastPlayed) lastPlayed.textContent = `Last played ${formatRelative(entry.lastPlayedAt)}`;
        }
      }
    } catch (error) {
      state.launcher = { entries: [], loaded: true, error: error?.message || 'Could not load Games & Apps.' };
    }
    return state.launcher.entries;
  })();
  try {
    return await loadingPromise;
  } finally {
    loadingPromise = null;
  }
}

export async function ensureLauncher() {
  if (state.launcher.loaded) return state.launcher.entries;
  try {
    return await loadLauncher();
  } catch {
    return state.launcher.entries || [];
  }
}

function categories() {
  const set = new Set(['Games', 'Apps', 'Tools', 'Other']);
  for (const entry of state.launcher.entries) if (entry.category) set.add(entry.category);
  return [...set].sort((a, b) => a.localeCompare(b));
}

function filteredEntries() {
  const filter = state.launcherFilter || 'all';
  const entries = [...state.launcher.entries];
  const filtered =
    filter === 'all'
      ? entries
      : filter === 'favorites'
        ? entries.filter((entry) => entry.favorite)
        : entries.filter((entry) => entry.category === filter);
  return filtered.sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

function targetLabel(entry) {
  if (entry.kind === 'link') return entry.target;
  const parts = String(entry.target || '').split(/[\\/]/);
  return parts[parts.length - 1] || entry.target;
}

function steamGameFor(entry) {
  if (!entry.steamAppId || !state.steamStats) return null;
  const owned = Array.isArray(state.steamStats.ownedGames) ? state.steamStats.ownedGames : [];
  return owned.find((game) => String(game.appid) === String(entry.steamAppId)) || null;
}

function cardMarkup(entry) {
  const initial = (entry.name || '?').trim().charAt(0).toUpperCase() || '?';
  const steam = steamGameFor(entry);
  const friendsPlaying = steam && state.steamStats?.friends?.available ? Number(state.steamStats.friends.playingByAppId?.[entry.steamAppId]) || 0 : 0;
  const steamLastPlayed = steam?.lastPlayed ? formatShortDate(new Date(steam.lastPlayed * 1000).toISOString()) : '';
  return `<article class="launcher-card${entry.favorite ? ' is-favorite' : ''}${entry.targetMissing ? ' has-warning' : ''}" data-launcher-card="${esc(entry.id)}">
    <div class="launcher-cover${entry.cover ? '' : ' launcher-cover--placeholder'}">
      ${entry.cover ? `<img class="launcher-cover-img${coverCropClass(entry.coverCrop)}" src="${esc(entry.cover)}"${coverCropStyle(entry.coverCrop)} alt="" loading="lazy" decoding="async" />` : `<span class="launcher-cover-initial" aria-hidden="true">${esc(initial)}</span>`}
      <span class="launcher-icon" aria-hidden="true">${entry.icon ? `<img src="${esc(staticIconSrc(entry.icon))}" alt="" loading="lazy" decoding="async" />` : icon('gamepad', 18)}</span>
      <button type="button" class="launcher-fav${entry.favorite ? ' is-active' : ''}" data-launcher-favorite="${esc(entry.id)}" aria-label="${entry.favorite ? 'Remove from favorites' : 'Add to favorites'}" aria-pressed="${entry.favorite ? 'true' : 'false'}">${icon('star', 16)}</button>
      ${entry.targetMissing ? `<span class="launcher-warning">${icon('alert', 13)} Shortcut missing</span>` : ''}
    </div>
    <div class="launcher-card-body">
      <div class="launcher-card-top">
        <h3 class="launcher-name">${esc(entry.name)}</h3>
        <span class="launcher-category">${esc(entry.category)}</span>
      </div>
      <p class="launcher-target" title="${esc(entry.target)}">${esc(targetLabel(entry))}</p>
      <div class="launcher-meta">
        <span data-launcher-playtime="${esc(entry.id)}">Beast time: ${entry.playtimeMs ? formatPlaytime(entry.playtimeMs) : 'Not tracked yet'}</span>
        ${entry.lastPlayedAt ? `<span data-launcher-lastplayed="${esc(entry.id)}">Last played ${esc(formatRelative(entry.lastPlayedAt))}</span>` : ''}
        ${steam ? `<span>Steam: ${esc(formatPlaytime(steam.playtimeForever * 60000))} total${steam.playtimeTwoWeeks ? ` · ${esc(formatPlaytime(steam.playtimeTwoWeeks * 60000))} recent` : ''}${steamLastPlayed ? ` · last ${esc(steamLastPlayed)}` : ''}${friendsPlaying ? ` · ${friendsPlaying} ${friendsPlaying === 1 ? 'friend' : 'friends'} playing` : ''}</span>` : entry.steamAppId && state.steamStats ? '<span>Steam: not in owned games or hidden</span>' : ''}
      </div>
      ${entry.targetMissing ? `<p class="launcher-missing">${esc(entry.targetError || 'This shortcut no longer works.')} <button type="button" class="link-btn" data-launcher-edit="${esc(entry.id)}">Update target</button></p>` : ''}
      <div class="launcher-actions">
        <button type="button" class="btn btn-accent btn-small" data-launcher-launch="${esc(entry.id)}">${icon('play', 14)} Launch</button>
        <button type="button" class="btn btn-quiet btn-small" data-launcher-workspace="${esc(entry.id)}">${icon('folder', 14)} Workspace</button>
        <button type="button" class="btn btn-quiet btn-small" data-launcher-edit="${esc(entry.id)}">${icon('pencil', 14)} Edit</button>
        <button type="button" class="btn btn-quiet btn-small launcher-remove" data-launcher-remove="${esc(entry.id)}" aria-label="Remove ${esc(entry.name)}">${icon('trash', 14)}</button>
      </div>
    </div>
  </article>`;
}

function steamSummaryMarkup() {
  const stats = state.steamStats;
  if (!stats) {
    return `<div class="steam-summary"><span>${icon('gamepad', 14)} Steam stats are optional. Add your own Web API key in Settings to see Steam playtime and friend activity alongside Beast-tracked time.</span><button type="button" class="link-btn" data-steam-open>Set up Steam</button></div>`;
  }
  const friends = stats.friends || {};
  const online = Array.isArray(friends.online) ? friends.online : [];
  const friendsText = friends.available
    ? `${friends.onlineCount || 0} ${friends.onlineCount === 1 ? 'friend' : 'friends'} online`
    : friends.reason || 'Friend activity unavailable.';
  return `<div class="steam-summary"><span>${icon('gamepad', 14)} Steam stats loaded for ${esc(stats.steamId)} · ${esc(friendsText)}</span>
    ${friends.available && online.length ? `<details class="steam-friends"><summary>Show online friends</summary><ul>${online.map((friend) => `<li><span>${esc(friend.name)}</span>${friend.gameName ? `<small>${esc(friend.gameName)}</small>` : '<small>Online</small>'}</li>`).join('')}</ul></details>` : ''}
    <button type="button" class="link-btn" data-steam-refresh>${icon('refresh', 13)} Refresh Steam stats</button><button type="button" class="link-btn" data-steam-open>Steam setup</button></div>`;
}

export function launcherMarkup() {
  if (!state.launcher.loaded) {
    loadLauncher().then(() => renderLauncherView());
    return `<section class="scene launcher-scene">
      <header class="scene-head"><h1 class="scene-label"><span class="scene-word">Games &amp; Apps</span></h1></header>
      <p class="launcher-loading">Loading your catalog…</p>
    </section>`;
  }
  const filter = state.launcherFilter || 'all';
  const cats = categories();
  if (filter !== 'all' && filter !== 'favorites' && !cats.includes(filter)) state.launcherFilter = 'all';
  const entries = filteredEntries();
  const visibleEntries = entries.slice(0, launcherVisibleLimit);
  const remaining = entries.length - visibleEntries.length;
  const moreMarkup = remaining > 0
    ? `<div class="empty-actions library-more" style="justify-content:center;margin-top:18px;gap:12px"><button type="button" class="btn btn-outline btn-small" data-launcher-more>Show ${Math.min(LAUNCHER_PAGE_SIZE, remaining)} more ${remaining === 1 ? 'entry' : 'entries'}</button><span class="fine">Showing ${visibleEntries.length} of ${entries.length}</span></div>`
    : '';
  const total = state.launcher.entries.length;
  const chips = [
    ['all', 'All', total],
    ['favorites', 'Favorites', state.launcher.entries.filter((entry) => entry.favorite).length],
    ...cats.map((cat) => [cat, cat, state.launcher.entries.filter((entry) => entry.category === cat).length]),
  ];
  return `<section class="scene launcher-scene">
    <header class="scene-head">
      <h1 class="scene-label"><span class="scene-word">Games &amp; Apps</span><span class="scene-count">${total ? `${total} ${total === 1 ? 'entry' : 'entries'}` : 'Your launch hub'}</span></h1>
      <span class="scene-rule" aria-hidden="true"></span>
      <div class="launcher-head-actions">
        <button type="button" class="btn btn-outline btn-small" data-launcher-find>${icon('search', 15)} Find installed games</button>
        <button type="button" class="btn btn-accent btn-small" data-launcher-add>${icon('plus', 15)} Add game or app</button>
      </div>
    </header>
    <p class="launcher-lede">A shortcut catalog for games and programs. beast launches them where they are; it does not move, install, or change them. Use <strong>Find installed games</strong> to look in common, limited places on this PC.</p>
    ${steamSummaryMarkup()}
    ${state.launcher.error ? `<p class="form-error" role="alert">${esc(state.launcher.error)} <button type="button" class="link-btn" data-launcher-retry>Try again</button></p>` : ''}
    ${total ? `<div class="launcher-filters" role="group" aria-label="Filter Games & Apps">
      ${chips.map(([value, label, count]) => `<button type="button" class="launcher-filter${filter === value ? ' is-active' : ''}" data-launcher-filter="${esc(value)}" aria-pressed="${filter === value ? 'true' : 'false'}">${esc(label)} <span>${count}</span></button>`).join('')}
    </div>` : ''}
    ${entries.length
      ? `<div class="launcher-grid">${visibleEntries.map(cardMarkup).join('')}</div>${moreMarkup}`
      : `<div class="launcher-empty">
          <span class="launcher-empty-icon" aria-hidden="true">${icon('gamepad', 38)}</span>
          <h2>${total ? 'Nothing matches this filter.' : 'Bring your games and apps together.'}</h2>
          <p>${total ? 'Choose another category or show all entries.' : 'Add a shortcut or executable, give it cover art and an icon, then launch it from here.'}</p>
          ${total ? '<button type="button" class="btn btn-outline btn-small" data-launcher-filter="all">Show all</button>' : `<div class="launcher-empty-actions"><button type="button" class="btn btn-outline" data-launcher-find>${icon('search', 15)} Find installed games</button><button type="button" class="btn btn-accent" data-launcher-add>${icon('plus', 15)} Add your first game or app</button></div>`}
        </div>`}
  </section>`;
}

export function renderLauncherView({ resetPage = false } = {}) {
  if (state.route !== 'games') return;
  if (resetPage) launcherVisibleLimit = LAUNCHER_PAGE_SIZE;
  const view = document.querySelector('#view');
  if (view) view.innerHTML = launcherMarkup();
}

function updateEntry(entry) {
  const index = state.launcher.entries.findIndex((item) => item.id === entry.id);
  if (index >= 0) state.launcher.entries[index] = entry;
  else state.launcher.entries.push(entry);
}

function findEntry(id) {
  return state.launcher.entries.find((entry) => entry.id === id) || null;
}

async function toggleFavorite(id) {
  const entry = findEntry(id);
  if (!entry) return;
  try {
    const data = await api(`/api/launcher/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: { favorite: !entry.favorite },
    });
    if (data?.entry) updateEntry(data.entry);
    renderLauncherView();
  } catch (error) {
    showToast(error?.message || 'Could not update the favorite.', { duration: 6000 });
  }
}

export async function launchEntry(id, trigger) {
  const entry = findEntry(id);
  if (!entry) return;
  if (entry.targetMissing) {
    showToast('That shortcut no longer works. Update its target to launch it again.', { duration: 6500 });
    openLauncherEditor(entry, trigger);
    return;
  }
  if (!isDesktop()) {
    showToast('Launching programs works in the beast desktop app. This browser tab keeps the catalog only.', { duration: 6500 });
    return;
  }
  try {
    await invokeTauri('launch_target', {
      target: entry.target,
      args: entry.args || null,
      workingDir: entry.workingDir || null,
    });
    try {
      const data = await api(`/api/launcher/${encodeURIComponent(id)}/launched`, { method: 'POST' });
      if (data?.entry) updateEntry(data.entry);
    } catch {
      /* The program launched; a failed counter update should not look like a launch failure. */
    }
    renderLauncherView();
    showToast(`Launched ${entry.name}.`);
  } catch (error) {
    const message = typeof error === 'string' ? error : error?.message || 'The program could not be started.';
    showToast(`Could not launch ${entry.name}: ${message}`, { duration: 8000 });
  }
}

function removeEntry(id, trigger) {
  const entry = findEntry(id);
  if (!entry) return;
  openConfirm({
    eyebrow: 'Games & Apps',
    title: `Remove ${entry.name}?`,
    bodyHtml: `<p>This removes the catalog entry and its saved cover and icon copies. The program or shortcut itself is not touched.</p>`,
    confirmLabel: 'Remove entry',
    onConfirm: async () => {
      await api(`/api/launcher/${encodeURIComponent(id)}`, { method: 'DELETE' });
      state.launcher.entries = state.launcher.entries.filter((item) => item.id !== id);
      renderLauncherView();
      showToast(`${entry.name} removed from Games & Apps.`);
    },
  });
  if (trigger) trigger.blur();
}

export function mountLauncherView() {
  if (state.route !== 'games') return;
  if (state.modal || document.visibilityState === 'hidden') return;
  loadLauncher()
    .then(() => {
      if (state.route === 'games' && !state.modal) renderLauncherView({ resetPage: true });
    })
    .catch(() => {});
}

export function handleLauncherClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return false;
  const steamRefresh = target.closest('[data-steam-refresh]');
  if (steamRefresh) {
    steamRefresh.disabled = true;
    refreshSteamStats()
      .then(() => {
        renderLauncherView();
        showToast('Steam stats refreshed.');
      })
      .catch((error) => {
        if (steamRefresh.isConnected) steamRefresh.disabled = false;
        showToast(typeof error === 'string' ? error : error?.message || 'Could not refresh Steam stats.', { duration: 6500 });
      });
    return true;
  }
  if (target.closest('[data-launcher-find]')) {
    openGameScan(target.closest('[data-launcher-find]'));
    return true;
  }
  if (target.closest('[data-launcher-add]')) {
    openLauncherEditor(null, target.closest('[data-launcher-add]'));
    return true;
  }
  if (target.closest('[data-launcher-more]')) {
    launcherVisibleLimit += LAUNCHER_PAGE_SIZE;
    renderLauncherView();
    return true;
  }
  const retry = target.closest('[data-launcher-retry]');
  if (retry) {
    state.launcher.loaded = false;
    loadLauncher().then(() => renderLauncherView());
    return true;
  }
  const filter = target.closest('[data-launcher-filter]');
  if (filter) {
    state.launcherFilter = filter.dataset.launcherFilter || 'all';
    launcherVisibleLimit = LAUNCHER_PAGE_SIZE;
    renderLauncherView();
    return true;
  }
  const fav = target.closest('[data-launcher-favorite]');
  if (fav) {
    toggleFavorite(fav.dataset.launcherFavorite);
    return true;
  }
  const launch = target.closest('[data-launcher-launch]');
  if (launch) {
    launchEntry(launch.dataset.launcherLaunch, launch);
    return true;
  }
  const edit = target.closest('[data-launcher-edit]');
  if (edit) {
    const entry = findEntry(edit.dataset.launcherEdit);
    if (entry) openLauncherEditor(entry, edit);
    return true;
  }
  const remove = target.closest('[data-launcher-remove]');
  if (remove) {
    removeEntry(remove.dataset.launcherRemove, remove);
    return true;
  }
  return false;
}

function normalizeTarget(target) {
  return String(target || '').replace(/\//g, '\\').replace(/\\+/g, '\\').trim().toLowerCase();
}

function dataUrlToBlob(dataUrl) {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(String(dataUrl || ''));
  if (!match) return null;
  const mime = match[1] || 'image/png';
  if (!match[2]) return new Blob([decodeURIComponent(match[3])], { type: mime });
  const binary = atob(match[3]);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mime });
}

function suggestionIconMarkup(suggestion) {
  if (suggestion.icon) return `<img src="${esc(staticIconSrc(suggestion.icon))}" alt="" loading="lazy" decoding="async" />`;
  return icon('gamepad', 18);
}

function suggestionRowMarkup(suggestion, index, existingTargets) {
  const already = existingTargets.has(normalizeTarget(suggestion.target));
  return `<label class="launcher-suggestion${already ? ' is-existing' : ''}" data-suggestion-row data-suggestion-name="${esc((suggestion.name + ' ' + suggestion.source + ' ' + suggestion.target).toLowerCase())}">
    <input type="checkbox" data-suggestion-check value="${index}" ${already ? 'disabled' : ''} />
    <span class="launcher-suggestion-icon" aria-hidden="true">${suggestionIconMarkup(suggestion)}</span>
    <span class="launcher-suggestion-copy">
      <span class="launcher-suggestion-top"><strong>${esc(suggestion.name)}</strong><span class="launcher-suggestion-source">${esc(suggestion.source || 'Local')}</span>${already ? '<span class="launcher-suggestion-existing">Already added</span>' : ''}</span>
      <span class="launcher-suggestion-target" title="${esc(suggestion.target)}">${esc(suggestion.target)}</span>
    </span>
  </label>`;
}

function openGameScan(trigger = null) {
  if (!isDesktop()) {
    showToast('Finding installed games works in the beast desktop app. This browser tab can only add entries manually.', { duration: 6500 });
    return;
  }
  const html = `<section class="modal sheet-modal launcher-scan-modal" role="dialog" aria-modal="true" aria-labelledby="launcher-scan-title">
    <header class="sheet-head">
      <div>
        <p class="eyebrow">Games &amp; Apps <span class="eyebrow-slash">/</span> Local only</p>
        <h2 class="sheet-title" id="launcher-scan-title">Find installed games</h2>
      </div>
      <button type="button" class="icon-btn" data-close-modal aria-label="Close finder">${icon('close', 18)}</button>
    </header>
    <div class="sheet-body launcher-scan-body">
      <div class="launcher-scan-note">
        ${icon('shield', 17)}
        <p>beast checks only <strong>Start Menu shortcuts</strong> and recognized <strong>Steam</strong> and <strong>Epic Games</strong> library records on this PC. It does not scan your whole computer, upload file paths, or change, move, install, or launch anything while scanning. Nothing is added until you tick it and choose <strong>Add selected</strong>.</p>
      </div>
      <div id="launcher-scan-state" class="launcher-scan-state" aria-live="polite"></div>
    </div>
    <footer class="sheet-foot launcher-scan-foot" id="launcher-scan-foot"></footer>
  </section>`;
  let session = null;
  const modal = openBaseModal({
    kind: 'game-scan',
    html,
    trigger: trigger || document.querySelector('#main'),
    initialFocus: '[data-launcher-scan-cancel]',
    onClose: () => {
      if (session?.scanning && !session.finished) {
        session.cancelled = true;
        invokeTauri('cancel_game_scan').catch(() => {});
      }
      if (session) session.closed = true;
    },
    onReady: (layer, signal, active) => {
      const stateElement = layer.querySelector('#launcher-scan-state');
      const footElement = layer.querySelector('#launcher-scan-foot');
      session = { scanning: false, finished: false, cancelled: false, closed: false, active, layer, stateElement, footElement };
      const current = session;

      const renderScanning = () => {
        stateElement.innerHTML = `<div class="launcher-scan-progress"><span class="launcher-scan-spinner" aria-hidden="true"></span><div><h3>Checking common locations…</h3><p>Reading Start Menu shortcuts, Steam library folders, and Epic Games records. This stays on this PC.</p></div></div>`;
        footElement.innerHTML = `<p class="foot-note">You can cancel at any time.</p><button type="button" class="btn btn-outline btn-small" data-launcher-scan-cancel>${icon('close', 14)} Cancel scan</button>`;
        footElement.querySelector('[data-launcher-scan-cancel]')?.focus({ preventScroll: true });
      };

      const cancelScan = () => {
        if (current.finished) {
          closeBaseModal();
          return;
        }
        current.cancelled = true;
        invokeTauri('cancel_game_scan').catch(() => {});
        closeBaseModal();
      };

      const renderError = (message) => {
        stateElement.innerHTML = `<div class="launcher-scan-message"><h3>The scan could not finish.</h3><p>${esc(message || 'Try again, or add a game manually.')}</p></div>`;
        footElement.innerHTML = `<button type="button" class="btn btn-quiet btn-small" data-launcher-scan-close>Close</button><div class="foot-actions"><button type="button" class="btn btn-outline btn-small" data-launcher-scan-cancel>Cancel</button><button type="button" class="btn btn-accent btn-small" data-launcher-scan-retry>Try again</button></div>`;
        footElement.querySelector('[data-launcher-scan-retry]')?.focus({ preventScroll: true });
      };

      const renderResults = (suggestions) => {
        const existingTargets = new Set(state.launcher.entries.map((entry) => normalizeTarget(entry.target)));
        if (!suggestions.length) {
          stateElement.innerHTML = `<div class="launcher-scan-message"><h3>No new games found in those locations.</h3><p>You can still add a game or app manually with a shortcut, executable, or launcher link.</p></div>`;
          footElement.innerHTML = `<button type="button" class="btn btn-quiet btn-small" data-launcher-scan-close>Close</button><div class="foot-actions"><button type="button" class="btn btn-outline btn-small" data-launcher-scan-manual-add>${icon('plus', 14)} Add manually</button></div>`;
          footElement.querySelector('[data-launcher-scan-manual-add]')?.focus({ preventScroll: true });
          return;
        }
        const selectable = suggestions.filter((item) => !existingTargets.has(normalizeTarget(item.target))).length;
        stateElement.innerHTML = `<div class="launcher-scan-toolbar">
            <p><strong>${suggestions.length}</strong> ${suggestions.length === 1 ? 'suggestion' : 'suggestions'} found${selectable !== suggestions.length ? ` · ${suggestions.length - selectable} already added` : ''}.</p>
            <label class="search-box launcher-scan-filter">${icon('search', 14)}<span class="sr-only">Filter suggestions</span><input id="launcher-scan-filter" type="search" placeholder="Filter by name or path…" autocomplete="off" spellcheck="false" /></label>
          </div>
          <div class="launcher-suggestion-list" id="launcher-suggestion-list">${suggestions.map((suggestion, index) => suggestionRowMarkup(suggestion, index, existingTargets)).join('')}</div>
          <p class="launcher-scan-empty-filter" id="launcher-scan-empty-filter" hidden>No suggestions match that filter.</p>`;
        footElement.innerHTML = `<p class="foot-note" id="launcher-scan-count">0 selected</p><div class="foot-actions"><button type="button" class="btn btn-quiet btn-small" data-launcher-scan-toggle-all>Select all</button><button type="button" class="btn btn-outline btn-small" data-launcher-scan-close>Close</button><button type="button" class="btn btn-accent btn-small" data-launcher-scan-add disabled>${icon('plus', 14)} Add selected</button></div>`;

        const checks = () => Array.from(stateElement.querySelectorAll('[data-suggestion-check]'));
        const footerCount = footElement.querySelector('#launcher-scan-count');
        const addButton = footElement.querySelector('[data-launcher-scan-add]');
        const toggleAll = footElement.querySelector('[data-launcher-scan-toggle-all]');
        const filterInput = stateElement.querySelector('#launcher-scan-filter');
        const emptyFilter = stateElement.querySelector('#launcher-scan-empty-filter');
        const syncSelection = () => {
          const enabled = checks().filter((check) => !check.disabled);
          const selected = enabled.filter((check) => check.checked);
          if (footerCount) footerCount.textContent = `${selected.length} selected`;
          if (addButton) addButton.disabled = selected.length === 0 || current.adding;
          if (toggleAll) {
            toggleAll.disabled = enabled.length === 0 || current.adding;
            toggleAll.textContent = enabled.length > 0 && enabled.every((check) => check.checked) ? 'Clear selection' : 'Select all';
          }
        };
        const applyFilter = () => {
          const query = (filterInput?.value || '').trim().toLowerCase();
          let shown = 0;
          for (const row of stateElement.querySelectorAll('[data-suggestion-row]')) {
            const match = !query || row.dataset.suggestionName.includes(query);
            row.hidden = !match;
            if (match) shown += 1;
          }
          if (emptyFilter) emptyFilter.hidden = shown > 0;
        };
        stateElement.addEventListener('change', (event) => {
          if (event.target instanceof Element && event.target.matches('[data-suggestion-check]')) syncSelection();
        }, { signal });
        filterInput?.addEventListener('input', applyFilter, { signal });
        syncSelection();

        const addSelected = async () => {
          if (current.adding) return;
          const selected = checks().filter((check) => check.checked && !check.disabled);
          if (!selected.length) return;
          current.adding = true;
          syncSelection();
          addButton.disabled = true;
          const total = selected.length;
          let addedCount = 0;
          const failures = [];
          let step = 0;
          for (const check of selected) {
            step += 1;
            const suggestion = suggestions[Number(check.value)];
            if (footerCount) footerCount.textContent = `Adding ${step} of ${total}…`;
            check.disabled = true;
            try {
              let iconRef = null;
              if (suggestion.icon) {
                const blob = dataUrlToBlob(suggestion.icon);
                if (blob) {
                  try {
                    const media = await api('/api/launcher/media?kind=icon', {
                      method: 'POST',
                      body: blob,
                      headers: { 'Content-Type': blob.type || 'image/png' },
                    });
                    iconRef = media?.ref || null;
                  } catch {
                    /* The entry can still be added without the extracted icon. */
                  }
                }
              }
              const data = await api('/api/launcher', {
                method: 'POST',
                body: {
                  name: suggestion.name,
                  category: 'Games',
                  target: suggestion.target,
                  args: '',
                  workingDir: '',
                  favorite: false,
                  cover: null,
                  icon: iconRef,
                },
              });
              if (!data?.entry) throw new Error('The entry could not be saved.');
              updateEntry(data.entry);
              addedCount += 1;
              check.closest('[data-suggestion-row]')?.classList.add('is-existing');
            } catch (error) {
              failures.push(`${suggestion.name}: ${error?.message || 'could not be added'}`);
              check.disabled = false;
            }
          }
          current.adding = false;
          if (current.closed) return;
          if (addedCount > 0) {
            renderLauncherView();
            closeBaseModal();
            const suffix = failures.length ? ` ${failures.length} could not be added.` : '';
            showToast(`${addedCount} ${addedCount === 1 ? 'item' : 'items'} added to Games & Apps.${suffix}`, { duration: failures.length ? 7500 : 4500 });
          } else {
            if (addButton) addButton.disabled = checks().filter((check) => check.checked && !check.disabled).length === 0;
            syncSelection();
            showToast(failures[0] || 'Nothing could be added. Try again.', { duration: 7000 });
          }
        };

        footElement.querySelector('[data-launcher-scan-toggle-all]')?.addEventListener('click', () => {
          const enabled = checks().filter((check) => !check.disabled);
          const allChecked = enabled.length > 0 && enabled.every((check) => check.checked);
          enabled.forEach((check) => { check.checked = !allChecked; });
          syncSelection();
        }, { signal });
        addButton?.addEventListener('click', addSelected, { signal });
      };

      const runScan = async () => {
        if (current.scanning) return;
        current.scanning = true;
        current.finished = false;
        current.cancelled = false;
        renderScanning();
        try {
          const result = await invokeTauri('scan_installed_games');
          current.scanning = false;
          current.finished = true;
          if (current.cancelled || current.closed || result?.cancelled) return;
          renderResults(Array.isArray(result?.suggestions) ? result.suggestions : []);
        } catch (error) {
          current.scanning = false;
          current.finished = true;
          if (current.cancelled || current.closed) return;
          const message = typeof error === 'string' ? error : error?.message || 'The scan could not finish.';
          renderError(message);
        }
      };

      footElement.addEventListener('click', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        if (target.closest('[data-launcher-scan-cancel]')) {
          if (current.scanning) cancelScan();
          else {
            current.cancelled = true;
            closeBaseModal();
          }
        } else if (target.closest('[data-launcher-scan-close]')) {
          closeBaseModal();
        } else if (target.closest('[data-launcher-scan-retry]')) {
          runScan();
        } else if (target.closest('[data-launcher-scan-manual-add]')) {
          closeBaseModal({ restoreFocus: false });
          openLauncherEditor(null, trigger);
        }
      }, { signal });

      runScan();
    },
  });
  return modal;
}

export function openLauncherEditor(entry = null, trigger = null) {
  const draft = {
    name: entry?.name || '',
    category: entry?.category || 'Games',
    target: entry?.target || '',
    args: entry?.args || '',
    workingDir: entry?.workingDir || '',
    favorite: Boolean(entry?.favorite),
    cover: entry?.cover || '',
    coverCrop: entry?.coverCrop || null,
    icon: entry?.icon || '',
  };
  const cats = categories();
  const desktop = isDesktop();
  const html = `<section class="modal sheet-modal launcher-editor-modal" role="dialog" aria-modal="true" aria-labelledby="launcher-editor-title">
    <header class="sheet-head">
      <div>
        <p class="eyebrow">Games &amp; Apps <span class="eyebrow-slash">/</span> ${entry ? 'Edit entry' : 'New entry'}</p>
        <h2 class="sheet-title" id="launcher-editor-title">${entry ? `Edit ${esc(entry.name)}` : 'Add a game or app'}</h2>
      </div>
      <button type="button" class="icon-btn" data-close-modal aria-label="Close editor">${icon('close', 18)}</button>
    </header>
    <form class="sheet-body launcher-editor-body" id="launcher-form" novalidate>
      ${entry?.targetMissing ? `<div class="launcher-missing-banner" role="alert">${icon('alert', 16)} <span><strong>This shortcut no longer works.</strong> ${esc(entry.targetError || 'The file is missing at its saved path.')} Choose a new shortcut or executable below, then save.</span></div>` : ''}
      <div class="launcher-editor-grid">
        <label class="field">
          <span class="field-label">Name</span>
          <input id="launcher-name" type="text" maxlength="80" autocomplete="off" placeholder="Game or app name" value="${esc(draft.name)}" />
        </label>
        <label class="field">
          <span class="field-label">Category</span>
          <input id="launcher-category" type="text" maxlength="40" autocomplete="off" list="launcher-category-list" placeholder="Games" value="${esc(draft.category)}" />
          <datalist id="launcher-category-list">${cats.map((cat) => `<option value="${esc(cat)}"></option>`).join('')}</datalist>
        </label>
      </div>
      <div class="field">
        <span class="field-label">Shortcut, executable, or launcher link</span>
        <div class="launcher-target-row">
          <input id="launcher-target" type="text" maxlength="2048" autocomplete="off" spellcheck="false" placeholder="C:\\Games\\Example\\game.exe, a .lnk shortcut, or steam://…" value="${esc(draft.target)}" />
          <button type="button" class="btn btn-outline btn-small" id="launcher-choose-file" ${desktop ? '' : 'disabled title="File picker works in the beast desktop app"'}>${icon('folder', 14)} Choose file…</button>
        </div>
        <span class="field-help">${desktop ? 'Choose a .lnk shortcut or .exe, or paste a path. beast only launches it; it never moves or changes the program.' : 'In the desktop app you can pick a .lnk shortcut or .exe. In this browser tab, paste a path or launcher link.'}</span>
      </div>
      <div class="launcher-link-row">
        <label class="field">
          <span class="field-label">Common launcher link <span class="opt">Optional</span></span>
          <select id="launcher-link-preset">
            <option value="">Choose a launcher link…</option>
            ${LINK_PRESETS.map(([prefix, label]) => `<option value="${esc(prefix)}">${esc(label)}</option>`).join('')}
          </select>
        </label>
        <p class="field-help">Pick a launcher, then add the game ID or address in the target field. Steam, Epic, GOG, Battle.net, and web links are supported.</p>
      </div>
      <div class="launcher-editor-grid">
        <label class="field">
          <span class="field-label">Launch arguments <span class="opt">Optional</span></span>
          <input id="launcher-args" type="text" maxlength="500" autocomplete="off" spellcheck="false" placeholder="--windowed" value="${esc(draft.args)}" />
        </label>
        <label class="field">
          <span class="field-label">Working folder <span class="opt">Optional</span></span>
          <input id="launcher-workdir" type="text" maxlength="1024" autocomplete="off" spellcheck="false" placeholder="Leave empty to use the program folder" value="${esc(draft.workingDir)}" />
        </label>
      </div>
      <div class="launcher-media-grid">
        <div class="launcher-media-field">
          <span class="field-label">Cover art</span>
          <div class="launcher-media-preview launcher-media-preview--cover" id="launcher-cover-preview">
            ${draft.cover ? `<img class="${draft.coverCrop ? 'is-cropped' : ''}" src="${esc(draft.cover)}"${coverCropStyle(draft.coverCrop)} alt="Cover preview" />` : `<span>${icon('image', 26)}<small>No cover yet</small></span>`}
          </div>
          <div class="launcher-media-actions">
            <label class="btn btn-outline btn-small launcher-file-btn">${icon('upload', 14)} <span class="launcher-file-label">${draft.cover ? 'Replace cover' : 'Choose cover'}</span><input id="launcher-cover-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" /></label>
            <button type="button" class="btn btn-outline btn-small" id="launcher-cover-adjust" ${draft.cover ? '' : 'hidden'}>Adjust cover</button>
            <button type="button" class="btn btn-quiet btn-small" id="launcher-cover-remove" ${draft.cover ? '' : 'hidden'}>Remove</button>
          </div>
          <span class="field-help">A copy is saved in beast’s app-data folder. Your original file is not changed.</span>
        </div>
        <div class="launcher-media-field">
          <span class="field-label">Small icon</span>
          <div class="launcher-media-preview launcher-media-preview--icon" id="launcher-icon-preview">
            ${draft.icon ? `<img src="${esc(staticIconSrc(draft.icon))}" alt="Icon preview" />` : `<span>${icon('gamepad', 26)}</span>`}
          </div>
          <div class="launcher-media-actions">
            <label class="btn btn-outline btn-small launcher-file-btn">${icon('upload', 14)} <span class="launcher-file-label">${draft.icon ? 'Replace icon' : 'Choose icon'}</span><input id="launcher-icon-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" /></label>
            <button type="button" class="btn btn-quiet btn-small" id="launcher-icon-remove" ${draft.icon ? '' : 'hidden'}>Remove</button>
          </div>
          <span class="field-help">Shown on the card and beside the name. A square PNG works best.</span>
        </div>
      </div>
      <label class="switch-row launcher-favorite-row" for="launcher-favorite">
        <span class="switch-copy">
          <span class="switch-title">Favorite</span>
          <span class="switch-desc">Keep this entry at the top of the catalog.</span>
        </span>
        <span class="switch-control">
          <input type="checkbox" id="launcher-favorite" role="switch" ${draft.favorite ? 'checked' : ''} />
          <span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span>
        </span>
      </label>
      <p class="form-error" id="launcher-error" role="alert" hidden></p>
      <footer class="launcher-editor-foot">
        ${entry ? `<button type="button" class="btn btn-quiet btn-small launcher-delete-btn" id="launcher-delete">${icon('trash', 14)} Remove entry</button>` : '<span></span>'}
        <div class="foot-actions">
          <button type="button" class="btn btn-outline btn-small" data-close-modal>Cancel</button>
          <button type="submit" class="btn btn-accent btn-small" id="launcher-save">${icon('check', 14)} ${entry ? 'Save changes' : 'Add to Games & Apps'}</button>
        </div>
      </footer>
    </form>
  </section>`;

  openBaseModal({
    kind: 'launcher-editor',
    html,
    trigger: trigger || document.querySelector('#main'),
    initialFocus: '#launcher-name',
    onReady: (layer, signal, active) => {
      const form = layer.querySelector('#launcher-form');
      const nameInput = layer.querySelector('#launcher-name');
      const categoryInput = layer.querySelector('#launcher-category');
      const targetInput = layer.querySelector('#launcher-target');
      const argsInput = layer.querySelector('#launcher-args');
      const workdirInput = layer.querySelector('#launcher-workdir');
      const favoriteInput = layer.querySelector('#launcher-favorite');
      const presetSelect = layer.querySelector('#launcher-link-preset');
      const chooseButton = layer.querySelector('#launcher-choose-file');
      const coverFile = layer.querySelector('#launcher-cover-file');
      const iconFile = layer.querySelector('#launcher-icon-file');
      const coverPreview = layer.querySelector('#launcher-cover-preview');
      const iconPreview = layer.querySelector('#launcher-icon-preview');
      const coverAdjust = layer.querySelector('#launcher-cover-adjust');
      const coverRemove = layer.querySelector('#launcher-cover-remove');
      const iconRemove = layer.querySelector('#launcher-icon-remove');
      const errorElement = layer.querySelector('#launcher-error');
      const saveButton = layer.querySelector('#launcher-save');
      const deleteButton = layer.querySelector('#launcher-delete');
      let busy = false;

      const showError = (message) => {
        errorElement.textContent = message || '';
        errorElement.hidden = !message;
      };
      const renderCover = () => {
        coverPreview.innerHTML = draft.cover
          ? `<img class="${draft.coverCrop ? 'is-cropped' : ''}" src="${esc(draft.cover)}"${coverCropStyle(draft.coverCrop)} alt="Cover preview" />`
          : `<span>${icon('image', 26)}<small>No cover yet</small></span>`;
        if (coverAdjust) coverAdjust.hidden = !draft.cover;
        coverRemove.hidden = !draft.cover;
        const label = coverFile.closest('label')?.querySelector('.launcher-file-label');
        if (label) label.textContent = draft.cover ? 'Replace cover' : 'Choose cover';
      };
      const renderIcon = () => {
        iconPreview.innerHTML = draft.icon
          ? `<img src="${esc(staticIconSrc(draft.icon))}" alt="Icon preview" />`
          : `<span>${icon('gamepad', 26)}</span>`;
        iconRemove.hidden = !draft.icon;
        const label = iconFile.closest('label')?.querySelector('.launcher-file-label');
        if (label) label.textContent = draft.icon ? 'Replace icon' : 'Choose icon';
      };
      const uploadImage = async (file, kind) => {
        if (!file) return;
        if (!/^image\//.test(file.type || '')) {
          showError('Choose an image file (PNG, JPG, WebP, GIF, or AVIF).');
          return;
        }
        if (file.size > 15 * 1024 * 1024) {
          showError('That image is larger than 15 MB. Choose a smaller file.');
          return;
        }
        showError('');
        try {
          const data = await api(`/api/launcher/media?kind=${kind}`, {
            method: 'POST',
            body: file,
            headers: { 'Content-Type': file.type || 'application/octet-stream' },
          });
          if (!data?.ref) throw new Error('The image could not be saved.');
          draft[kind] = data.ref;
          if (kind === 'cover') {
            draft.coverCrop = null;
            renderCover();
          } else {
            await prepareStaticIcon(data.ref);
            renderIcon();
          }
        } catch (error) {
          showError(error?.message || 'The image could not be saved.');
        }
      };

      chooseButton?.addEventListener(
        'click',
        async () => {
          if (busy) return;
          try {
            const picked = await invokeTauri('pick_launcher_target');
            if (typeof picked === 'string' && picked.trim()) {
              targetInput.value = picked;
              showError('');
              targetInput.focus();
            }
          } catch (error) {
            showError(error?.message || 'Could not open the file picker.');
          }
        },
        { signal }
      );

      presetSelect?.addEventListener(
        'change',
        () => {
          const prefix = presetSelect.value;
          if (!prefix) return;
          targetInput.value = prefix;
          targetInput.focus();
          targetInput.setSelectionRange(prefix.length, prefix.length);
          presetSelect.value = '';
          showError('');
        },
        { signal }
      );

      coverFile?.addEventListener('change', () => uploadImage(coverFile.files?.[0], 'cover'), { signal });
      iconFile?.addEventListener('change', () => uploadImage(iconFile.files?.[0], 'icon'), { signal });
      coverAdjust?.addEventListener(
        'click',
        () => {
          if (!draft.cover) return;
          openCoverAdjuster({
            src: draft.cover,
            crop: draft.coverCrop,
            aspect: 16 / 9,
            title: nameInput.value.trim() || 'This entry',
            destination: 'the Games & Apps card',
            onSave: (coverCrop) => {
              draft.coverCrop = coverCrop;
              renderCover();
            },
          });
        },
        { signal }
      );
      coverRemove?.addEventListener(
        'click',
        () => {
          draft.cover = '';
          draft.coverCrop = null;
          coverFile.value = '';
          renderCover();
        },
        { signal }
      );
      iconRemove?.addEventListener(
        'click',
        () => {
          draft.icon = '';
          iconFile.value = '';
          renderIcon();
        },
        { signal }
      );

      form.addEventListener(
        'submit',
        async (event) => {
          event.preventDefault();
          if (busy) return;
          const payload = {
            name: nameInput.value.trim(),
            category: categoryInput.value.trim() || 'Games',
            target: targetInput.value.trim(),
            args: argsInput.value.trim(),
            workingDir: workdirInput.value.trim(),
            favorite: favoriteInput.checked,
            cover: draft.cover || null,
            coverCrop: draft.cover ? draft.coverCrop : null,
            icon: draft.icon || null,
          };
          if (!payload.name) {
            showError('Give this game or app a name.');
            nameInput.focus();
            return;
          }
          if (!payload.target) {
            showError('Choose a shortcut, executable, or launcher link.');
            targetInput.focus();
            return;
          }
          busy = true;
          active.busy = true;
          saveButton.disabled = true;
          showError('');
          try {
            const data = entry
              ? await api(`/api/launcher/${encodeURIComponent(entry.id)}`, { method: 'PATCH', body: payload })
              : await api('/api/launcher', { method: 'POST', body: payload });
            if (!data?.entry) throw new Error('The entry could not be saved.');
            updateEntry(data.entry);
            closeBaseModal();
            renderLauncherView();
            showToast(entry ? `${data.entry.name} updated.` : `${data.entry.name} added to Games & Apps.`);
          } catch (error) {
            showError(error?.message || 'Could not save this entry. Try again.');
          } finally {
            busy = false;
            active.busy = false;
            if (state.modal === active) saveButton.disabled = false;
          }
        },
        { signal }
      );

      deleteButton?.addEventListener(
        'click',
        () => {
          if (busy || !entry) return;
          openConfirm({
            eyebrow: 'Games & Apps',
            title: `Remove ${entry.name}?`,
            bodyHtml: '<p>This removes the catalog entry and its saved cover and icon copies. The program or shortcut itself is not touched.</p>',
            confirmLabel: 'Remove entry',
            onConfirm: async () => {
              await api(`/api/launcher/${encodeURIComponent(entry.id)}`, { method: 'DELETE' });
              state.launcher.entries = state.launcher.entries.filter((item) => item.id !== entry.id);
              closeBaseModal({ restoreFocus: false });
              renderLauncherView();
              showToast(`${entry.name} removed from Games & Apps.`);
            },
          });
        },
        { signal }
      );
    },
  });
}
