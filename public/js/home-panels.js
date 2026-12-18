/* Optional Home panels below the opening shelf: favorites, recent, projects, reminders, games, devices. */

import { state, normalizeAppSettings, isDesktop } from './core.js';
import { esc, icon, typeLabel } from './utils.js';
import { ensureHub, formatRelative } from './hub.js';
import { loadAudioDevices, loadPeripherals, deviceStatusSummary } from './devices.js';
import { refreshReminders } from './reminders.js';
import { staticIconSrc } from './launcher.js';

let loadingPromise = null;

function rerender() {
  window.dispatchEvent(new CustomEvent('beast:re-render'));
}

function panelLabel(id) {
  return {
    favorites: 'Favorites',
    recent: 'Recent items',
    projects: 'Projects',
    reminders: 'Upcoming reminders',
    games: 'Recent games & apps',
    devices: 'Device status',
  }[id] || id;
}

function panelOpenAction(id) {
  if (id === 'favorites' || id === 'games') return '<button type="button" class="link-btn" data-nav="games">Games &amp; Apps</button>';
  if (id === 'recent') return '<button type="button" class="link-btn" data-nav="library">Library</button>';
  if (id === 'projects') return '<button type="button" class="link-btn" data-nav="projects">Projects</button>';
  if (id === 'reminders') return '<button type="button" class="link-btn" data-nav="reminders">Reminders</button>';
  if (id === 'devices') return '<button type="button" class="link-btn" data-nav="devices">Devices</button>';
  return '';
}

function favoritesBody() {
  const favorites = (state.launcher.entries || []).filter((entry) => entry.favorite);
  if (!state.launcher.loaded) return '<p class="field-help">Loading favorites…</p>';
  if (!favorites.length) return '<p class="field-help">Star a game or app in Games &amp; Apps to keep it here.</p>';
  return `<div class="home-chip-grid">${favorites
    .slice(0, 6)
    .map(
      (entry) => `<button type="button" class="home-panel-chip" data-launcher-launch="${esc(entry.id)}" title="Launch ${esc(entry.name)}"><span class="home-chip-icon">${entry.icon ? `<img src="${esc(staticIconSrc(entry.icon))}" alt="" />` : icon('gamepad', 16)}</span><span><strong>${esc(entry.name)}</strong><small>${esc(entry.category || 'App')}</small></span></button>`
    )
    .join('')}</div>`;
}

function recentBody() {
  const items = [...(state.library.items || [])]
    .sort((a, b) => new Date(b.dateSaved) - new Date(a.dateSaved))
    .slice(0, 5);
  if (!items.length) return '<p class="field-help">Saved captures will show up here.</p>';
  return `<div class="home-panel-list">${items
    .map(
      (item) => `<button type="button" class="home-panel-row" data-item-id="${esc(item.id)}"><span class="home-row-icon">${icon(item.type === 'link' ? 'link' : item.type === 'thought' ? 'thought' : 'image', 14)}</span><span class="home-row-copy"><strong>${esc(item.title || item.url || 'Untitled capture')}</strong><small>${esc(typeLabel(item.type))}${item.reviewStatus === 'inbox' ? ' · Inbox' : ''}</small></span></button>`
    )
    .join('')}</div>`;
}

function projectsBody() {
  if (!state.hub.loaded) return '<p class="field-help">Loading projects…</p>';
  const projects = (state.hub.projects || []).slice(0, 5);
  if (!projects.length) return '<p class="field-help">Create a project space to gather captures, apps, files, and next steps. <button type="button" class="link-btn" data-project-new>New project</button></p>';
  return `<div class="home-panel-list">${projects
    .map(
      (project) => `<button type="button" class="home-panel-row" data-project-open="${esc(project.id)}"><span class="home-row-dot" style="--project-color:${esc(project.color || '#7fa392')}"></span><span class="home-row-copy"><strong>${esc(project.name)}</strong><small>${esc(project.kind === 'game' ? 'Game workspace' : 'Project space')} · ${(project.nextSteps || []).filter((step) => !step.done).length} open steps</small></span></button>`
    )
    .join('')}</div>`;
}

function remindersBody() {
  const upcoming = (state.reminders.reminders || [])
    .filter((reminder) => reminder.status === 'upcoming')
    .sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt))
    .slice(0, 4);
  if (!state.reminders.loaded) return '<p class="field-help">Loading reminders…</p>';
  if (!upcoming.length) return '<p class="field-help">Nothing scheduled. Set a reminder or timer in Reminders.</p>';
  return `<div class="home-panel-list">${upcoming
    .map(
      (reminder) => `<button type="button" class="home-panel-row" data-nav="reminders"><span class="home-row-icon">${icon(reminder.kind === 'timer' ? 'timer' : 'bell', 14)}</span><span class="home-row-copy"><strong>${esc(reminder.title)}</strong><small>${esc(new Date(reminder.dueAt).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}</small></span></button>`
    )
    .join('')}</div>`;
}

function gamesBody() {
  if (!state.launcher.loaded) return '<p class="field-help">Loading games &amp; apps…</p>';
  const entries = [...(state.launcher.entries || [])]
    .sort((a, b) => {
      const aTime = a.lastPlayedAt ? new Date(a.lastPlayedAt).getTime() : 0;
      const bTime = b.lastPlayedAt ? new Date(b.lastPlayedAt).getTime() : 0;
      if (bTime !== aTime) return bTime - aTime;
      if (Boolean(a.favorite) !== Boolean(b.favorite)) return a.favorite ? -1 : 1;
      return a.name.localeCompare(b.name);
    })
    .slice(0, 4);
  if (!entries.length) return '<p class="field-help">Add a game or app in Games &amp; Apps to launch it from here.</p>';
  return `<div class="home-panel-list">${entries
    .map(
      (entry) => `<div class="home-panel-row home-panel-row--static"><span class="home-row-icon">${entry.icon ? `<img src="${esc(staticIconSrc(entry.icon))}" alt="" />` : icon('gamepad', 14)}</span><span class="home-row-copy"><strong>${esc(entry.name)}</strong><small>${entry.lastPlayedAt ? `Last played ${esc(formatRelative(entry.lastPlayedAt))}` : 'Not launched through beast yet'}</small></span><button type="button" class="btn btn-outline btn-small" data-launcher-launch="${esc(entry.id)}">${icon('play', 13)} Launch</button></div>`
    )
    .join('')}</div>`;
}

function devicesBody() {
  const summary = deviceStatusSummary();
  if (summary.loading) return '<p class="field-help">Checking audio and connected devices…</p>';
  if ((!state.audio.loaded || !state.peripherals.loaded) && isDesktop()) return '<p class="field-help">Checking audio and connected devices…</p>';
  if (!summary.audioCount && !summary.peripheralCount) {
    return `<p class="field-help">${isDesktop() ? 'Open Devices to scan audio endpoints and connected peripherals.' : 'Open Devices to scan connected peripherals. Audio volume controls work in the desktop app.'}</p>`;
  }
  return `<div class="home-device-summary">
    <div><span class="eyebrow">Audio</span><strong>${summary.defaultPlayback ? esc(summary.defaultPlayback) : `${summary.audioCount} active ${summary.audioCount === 1 ? 'endpoint' : 'endpoints'}`}</strong><small>${summary.audioCount} active Windows ${summary.audioCount === 1 ? 'endpoint' : 'endpoints'}</small></div>
    <div><span class="eyebrow">Peripherals</span><strong>${summary.peripheralCount} connected ${summary.peripheralCount === 1 ? 'device' : 'devices'}</strong><small>${summary.manufacturerCount ? `${summary.manufacturerCount} need manufacturer software` : 'Read-only scan'}</small></div>
    <button type="button" class="btn btn-outline btn-small" data-nav="devices">${icon('devices', 14)} Open Devices</button>
  </div>`;
}

function panelBody(id) {
  if (id === 'favorites') return favoritesBody();
  if (id === 'recent') return recentBody();
  if (id === 'projects') return projectsBody();
  if (id === 'reminders') return remindersBody();
  if (id === 'games') return gamesBody();
  if (id === 'devices') return devicesBody();
  return '';
}

export function homePanelsMarkup() {
  const settings = normalizeAppSettings(state.library.settings);
  const visible = (settings.homePanels || []).filter((panel) => panel.visible !== false);
  if (!visible.length) return '';
  return `<div class="home-panels" id="home-panels">
    ${visible
      .map(
        (panel) => `<section class="home-panel" data-home-panel="${esc(panel.id)}" aria-labelledby="home-panel-${esc(panel.id)}">
          <header class="home-panel-head"><h2 id="home-panel-${esc(panel.id)}">${esc(panelLabel(panel.id))}</h2>${panelOpenAction(panel.id)}</header>
          <div class="home-panel-body">${panelBody(panel.id)}</div>
        </section>`
      )
      .join('')}
  </div>`;
}

export function mountHomePanels() {
  if (state.route !== 'home' || state.shelfSlot !== null) return;
  const settings = normalizeAppSettings(state.library.settings);
  const visible = new Set((settings.homePanels || []).filter((panel) => panel.visible !== false).map((panel) => panel.id));
  if (!visible.size) return;
  const needs = [];
  if ((visible.has('projects') || visible.has('favorites') || visible.has('games')) && !state.hub.loaded && !loadingPromise) {
    needs.push(ensureHub());
  }
  if ((visible.has('favorites') || visible.has('games')) && !state.launcher.loaded && !loadingPromise) {
    needs.push(import('./launcher.js').then((module) => module.loadLauncher()));
  }
  if (visible.has('reminders') && !state.reminders.loaded && !loadingPromise) {
    needs.push(refreshReminders({ silent: true }));
  }
  if (visible.has('devices') && (!state.audio.loaded || !state.peripherals.loaded) && !loadingPromise) {
    needs.push(Promise.all([loadAudioDevices(), loadPeripherals()]));
  }
  if (needs.length && !loadingPromise) {
    loadingPromise = Promise.all(needs)
      .catch(() => {})
      .then(() => {
        loadingPromise = null;
        rerender();
      });
  }
}
