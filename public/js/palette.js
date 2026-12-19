/* Command palette: fuzzy search over captures, projects, shelves, games, apps, and actions. */

import { state, closeBaseModal, openBaseModal, normalizeAppSettings, showToast } from './core.js';
import { esc, icon } from './utils.js';
import { openInspector } from './inspector.js';
import { openCapture, guardUnsavedCapture } from './capture.js';
import { openQuickCapture } from './quick-capture.js';
import { openSettingsModal } from './settings.js';
import { launchEntry, loadLauncher } from './launcher.js';
import { ensureHub } from './hub.js';
import { refreshReminders } from './reminders.js';
import { runWorkflowPreview } from './workflows.js';

const TYPE_ORDER = ['Action', 'Workflow', 'Project', 'Capture', 'Collection', 'Shelf', 'Game', 'App', 'Reminder'];
let entries = [];
let loading = null;

function addEntry(list, entry) {
  if (!entry?.title || typeof entry.action !== 'function') return;
  list.push({
    ...entry,
    id: entry.id || `${entry.type}:${entry.title}`,
    typeLabel: entry.typeLabel || entry.type,
    haystack: `${entry.title} ${entry.subtitle || ''} ${entry.keywords || ''} ${entry.type}`.toLowerCase(),
    titleLower: String(entry.title).toLowerCase(),
  });
}

function buildEntries() {
  const list = [];
  const settings = normalizeAppSettings(state.library.settings);
  const openSettings = (section) => () => openSettingsModal(null, { section });

  addEntry(list, { type: 'Action', title: 'New capture', subtitle: 'Open the full capture window', keywords: 'add create link thought image file save', icon: 'plus', action: () => openCapture('link', null) });
  addEntry(list, { type: 'Action', title: 'Quick capture from clipboard', subtitle: 'Open the small clipboard capture popover', keywords: 'clipboard paste quick popover text link image', icon: 'inbox', action: () => openQuickCapture() });
  addEntry(list, { type: 'Action', title: 'New thought', subtitle: 'Start a text note capture', keywords: 'capture note idea', icon: 'thought', action: () => openCapture('thought', null) });
  addEntry(list, { type: 'Action', title: 'New image capture', subtitle: 'Add an image capture', keywords: 'upload photo picture', icon: 'image', action: () => openCapture('image', null) });
  addEntry(list, { type: 'Action', title: 'New file capture', subtitle: 'Attach a local file to the library', keywords: 'upload document pdf zip file attachment', icon: 'file', action: () => openCapture('file', null) });
  addEntry(list, {
    type: 'Action',
    title: 'Start a reminder',
    subtitle: 'Open Reminders and focus the reminder form',
    keywords: 'alert schedule due bell',
    icon: 'bell',
    action: () => {
      state.reminders.focusId = null;
      navigateHash('#/reminders', () => {
        document.querySelector('[data-reminder-kind="reminder"]')?.click();
        document.querySelector('#reminder-title')?.focus();
      });
    },
  });
  addEntry(list, {
    type: 'Action',
    title: 'Start a timer',
    subtitle: 'Open Reminders and choose the countdown timer',
    keywords: 'countdown stopwatch countdown',
    icon: 'timer',
    action: () => {
      navigateHash('#/reminders', () => {
        document.querySelector('[data-reminder-kind="timer"]')?.click();
        document.querySelector('#timer-title')?.focus();
      });
    },
  });
  addEntry(list, { type: 'Action', title: 'Open Settings', subtitle: 'All beast settings', keywords: 'preferences options config', icon: 'settings', action: openSettings(null) });
  addEntry(list, { type: 'Action', title: 'Settings: Modules & Home panels', subtitle: 'Hide modules and choose Home panels', keywords: 'home panels modular hide modules', icon: 'grid', action: openSettings('modules') });
  addEntry(list, { type: 'Action', title: 'Settings: Global shortcuts', subtitle: 'Command palette and quick capture shortcuts', keywords: 'shortcut keys hotkey global', icon: 'keyboard', action: openSettings('shortcuts') });
  addEntry(list, { type: 'Action', title: 'Settings: Integrations & Steam', subtitle: 'Steam, Pinterest, and Listening setup', keywords: 'steam api key integrations friends playtime pinterest spotify listening music', icon: 'gamepad', action: openSettings('integrations') });
  addEntry(list, { type: 'Action', title: 'Settings: Listening', subtitle: 'Spotify in Beast Client ID, account connection, Soloist fallback, and mode', keywords: 'spotify listening music client id oauth soloist key device integrations', icon: 'music', action: openSettings('spotify') });
  addEntry(list, { type: 'Action', title: 'Settings: Privacy', subtitle: 'Local-first data and external requests', keywords: 'privacy local data external requests', icon: 'shield', action: openSettings('privacy') });
  addEntry(list, { type: 'Action', title: 'Settings: App icon', subtitle: 'Change the beast icon', keywords: 'icon logo branding crop', icon: 'image', action: openSettings('app-icon') });
  addEntry(list, { type: 'Action', title: 'Settings: Updates', subtitle: 'Check for updates and read update notes', keywords: 'update version release notes changelog', icon: 'download', action: openSettings('updates') });
  addEntry(list, { type: 'Action', title: 'Open Projects', subtitle: 'Project spaces and game workspaces', keywords: 'spaces workspace hub', icon: 'folder', action: () => navigateHash('#/projects') });
  addEntry(list, { type: 'Action', title: 'Open Workflows', subtitle: 'Named routines of safe launch actions', keywords: 'routines workspace launch sequence', icon: 'play', action: () => navigateHash('#/workflows') });
  addEntry(list, { type: 'Action', title: 'Open Devices & Peripherals', subtitle: 'Audio endpoints, connected devices, and profiles', keywords: 'audio volume razer logitech wooting aula hardware', icon: 'devices', action: () => navigateHash('#/devices') });
  addEntry(list, { type: 'Action', title: 'Open Backup & storage', subtitle: 'Export or import a beast backup', keywords: 'data export import backup restore', icon: 'download', action: () => { const trigger = document.querySelector('.top-data-btn'); closeBaseModal({ restoreFocus: false, force: true }); import('./data.js').then((module) => module.openDataModal(trigger)); } });

  const collections = new Map(state.library.collections.map((collection) => [collection.id, collection.name]));
  for (const item of state.library.items || []) {
    const itemType = item.type === 'link' ? 'Link' : item.type === 'thought' ? 'Thought' : item.type === 'file' ? 'File' : 'Image';
    const collection = item.collectionId ? collections.get(item.collectionId) : '';
    addEntry(list, {
      type: 'Capture',
      title: item.title || item.url || item.file?.name || (item.type === 'thought' ? String(item.note || '').slice(0, 60) : 'Untitled capture') || 'Untitled capture',
      subtitle: [itemType, collection || 'Unsorted', (item.tags || []).slice(0, 3).join(', ')].filter(Boolean).join(' · '),
      keywords: `${item.url || ''} ${item.note || ''} ${item.file?.name || ''} ${(item.tags || []).join(' ')}`,
      icon: item.type === 'link' ? 'link' : item.type === 'thought' ? 'thought' : item.type === 'file' ? 'file' : 'image',
      action: () => openInspector(item.id, null),
    });
  }
  for (const collection of state.library.collections || []) {
    const count = (state.library.items || []).filter((item) => item.collectionId === collection.id).length;
    addEntry(list, { type: 'Collection', title: collection.name, subtitle: `${count} ${count === 1 ? 'item' : 'items'}`, keywords: 'collection folder saved', icon: 'collections', action: () => navigateHash(`#/library?collection=${encodeURIComponent(collection.id)}`) });
  }
  (state.library.shelf || []).forEach((entry, index) => {
    if (!entry || (!entry.title && !entry.subtitle && !entry.collectionId && !entry.image)) return;
    const collection = entry.collectionId ? collections.get(entry.collectionId) : '';
    addEntry(list, { type: 'Shelf', title: entry.title || collection || `Shelf ${String(index + 1).padStart(2, '0')}`, subtitle: `Opening shelf ${String(index + 1).padStart(2, '0')}${entry.subtitle ? ` · ${entry.subtitle}` : ''}`, keywords: 'shelf opening home', icon: 'image', action: () => navigateHash(`#/library?shelf=${index}`) });
  });
  for (const entry of state.launcher.entries || []) {
    addEntry(list, {
      type: entry.category === 'Games' ? 'Game' : 'App',
      title: entry.name,
      subtitle: [entry.category, entry.favorite ? 'Favorite' : '', entry.targetMissing ? 'Shortcut missing' : ''].filter(Boolean).join(' · '),
      keywords: `${entry.target || ''} launch play`,
      icon: entry.category === 'Games' ? 'gamepad' : 'play',
      action: () => launchEntry(entry.id, null),
    });
  }
  for (const project of state.hub.projects || []) {
    addEntry(list, {
      type: 'Project',
      title: project.name,
      subtitle: [project.kind === 'game' ? 'Game workspace' : 'Project space', project.description].filter(Boolean).join(' · ').slice(0, 120),
      keywords: 'project workspace space',
      icon: 'folder',
      action: () => {
        state.hubFocusProjectId = project.id;
        navigateHash('#/projects');
      },
    });
  }
  for (const workflow of state.hub.workflows || []) {
    addEntry(list, {
      type: 'Workflow',
      title: workflow.name,
      subtitle: `${workflow.enabled === false ? 'Disabled' : 'Run workflow'} · ${(workflow.actions || []).length} ${(workflow.actions || []).length === 1 ? 'step' : 'steps'}`,
      keywords: `${workflow.description || ''} routine run`,
      icon: 'play',
      action: () => {
        if (workflow.enabled === false) {
          showToast('That workflow is disabled. Enable it in Workflows first.', { duration: 5000 });
          return;
        }
        runWorkflowPreview(workflow);
      },
    });
  }
  for (const reminder of (state.reminders.reminders || []).filter((item) => item.status === 'upcoming')) {
    addEntry(list, {
      type: 'Reminder',
      title: reminder.title,
      subtitle: `${reminder.kind === 'timer' ? 'Timer' : 'Reminder'} · ${new Date(reminder.dueAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`,
      keywords: 'reminder timer due',
      icon: reminder.kind === 'timer' ? 'timer' : 'bell',
      action: () => {
        state.reminders.focusId = reminder.id;
        navigateHash('#/reminders', () => window.dispatchEvent(new CustomEvent('beast:reminder-focus', { detail: reminder.id })));
      },
    });
  }
  if (settings.email !== false) {
    addEntry(list, { type: 'Action', title: 'Open Email', subtitle: 'Read and send mail from connected accounts', keywords: 'mail email inbox', icon: 'mail', action: () => navigateHash('#/email') });
  }
  if (settings.modules?.spotify !== false) {
    addEntry(list, { type: 'Action', title: 'Open Listening', subtitle: 'Spotify in Beast: search, library, and in-app playback', keywords: 'music player spotify soloist playback listening songs albums playlists', icon: 'music', action: () => navigateHash('#/spotify') });
  }
  entries = list;
}

function navigateHash(hash, after = null) {
  if (location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
  else location.hash = hash;
  if (after) setTimeout(after, 120);
}

function fuzzyMatch(needle, haystack) {
  const query = needle.toLowerCase();
  let score = 0;
  let position = 0;
  let previous = -1;
  for (const char of query) {
    const found = haystack.indexOf(char, position);
    if (found === -1) return -1;
    if (found === previous + 1) score += 9;
    else score += 2;
    if (found === 0 || /[\s\-_/:.]/.test(haystack[found - 1])) score += 6;
    previous = found;
    position = found + 1;
  }
  if (haystack.startsWith(query)) score += 30;
  else if (haystack.includes(query)) score += 14;
  return score;
}

function scoreEntry(query, entry) {
  if (!query) return 1;
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  let total = 0;
  for (const token of tokens) {
    const inTitle = fuzzyMatch(token, entry.titleLower);
    if (inTitle >= 0) {
      total += inTitle * 1.5;
      continue;
    }
    const inMeta = fuzzyMatch(token, entry.haystack);
    if (inMeta < 0) return -1;
    total += inMeta * 0.6;
  }
  if (query.length <= 60 && entry.haystack.includes(query.toLowerCase())) total += 8;
  return total;
}

function searchEntries(query) {
  const trimmed = String(query || '').trim();
  const matches = [];
  for (const entry of entries) {
    const score = scoreEntry(trimmed, entry);
    if (score < 0) continue;
    matches.push({ entry, score });
  }
  matches.sort((a, b) => {
    if (!trimmed) {
      const typeDiff = TYPE_ORDER.indexOf(a.entry.type) - TYPE_ORDER.indexOf(b.entry.type);
      if (typeDiff !== 0) return typeDiff;
      return a.entry.title.localeCompare(b.entry.title);
    }
    if (b.score !== a.score) return b.score - a.score;
    const typeDiff = TYPE_ORDER.indexOf(a.entry.type) - TYPE_ORDER.indexOf(b.entry.type);
    if (typeDiff !== 0) return typeDiff;
    return a.entry.title.localeCompare(b.entry.title);
  });
  return matches.slice(0, 60).map((item) => item.entry);
}

export function openCommandPalette({ trigger = null } = {}) {
  guardUnsavedCapture(() => openCommandPaletteNow({ trigger }));
}

function openCommandPaletteNow({ trigger = null } = {}) {
  const shortcut = normalizeAppSettings(state.library.settings).globalShortcuts.commandPalette;
  const html = `<section class="modal palette-modal" role="dialog" aria-modal="true" aria-labelledby="palette-title">
    <h2 class="sr-only" id="palette-title">Command palette</h2>
    <div class="palette-search-row">
      ${icon('search', 18)}
      <input id="palette-input" type="text" placeholder="Search captures, projects, shelves, games, apps, actions…" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="true" aria-controls="palette-results" aria-autocomplete="list" />
      <kbd>${esc(shortcut)}</kbd>
    </div>
    <div id="palette-results" class="palette-results" role="listbox" aria-label="Palette results"></div>
    <footer class="palette-foot">
      <span><kbd>↑</kbd> <kbd>↓</kbd> Move</span>
      <span><kbd>Enter</kbd> Open</span>
      <span><kbd>Esc</kbd> Close</span>
      <span class="palette-count" id="palette-count"></span>
    </footer>
  </section>`;

  openBaseModal({
    kind: 'palette',
    html,
    trigger,
    initialFocus: '#palette-input',
    onReady: (layer, signal, modal) => {
      const input = layer.querySelector('#palette-input');
      const results = layer.querySelector('#palette-results');
      const count = layer.querySelector('#palette-count');
      let current = [];
      let activeIndex = 0;
      let frame = 0;

      const render = () => {
        const query = input.value;
        current = searchEntries(query);
        if (activeIndex >= current.length) activeIndex = Math.max(0, current.length - 1);
        if (!current.length) {
          results.innerHTML = `<div class="palette-empty"><p><strong>Nothing matches “${esc(query.trim())}”.</strong></p><p>Try a shorter word, or search for an action like “settings”, “capture”, or “devices”.</p></div>`;
          count.textContent = '0 results';
          input.removeAttribute('aria-activedescendant');
          return;
        }
        results.innerHTML = current
          .map(
            (entry, index) =>
              `<button type="button" class="palette-result${index === activeIndex ? ' is-active' : ''}" id="palette-option-${index}" role="option" aria-selected="${index === activeIndex ? 'true' : 'false'}" data-palette-index="${index}">
                <span class="palette-result-icon" aria-hidden="true">${icon(entry.icon || 'search', 16)}</span>
                <span class="palette-result-copy"><span class="palette-result-title">${esc(entry.title)}</span><span class="palette-result-sub">${esc(entry.subtitle || '')}</span></span>
                <span class="palette-type">${esc(entry.typeLabel)}</span>
              </button>`
          )
          .join('');
        count.textContent = `${current.length} ${current.length === 1 ? 'result' : 'results'}${query.trim() ? '' : ' · actions first'}`;
        if (current[activeIndex]) input.setAttribute('aria-activedescendant', `palette-option-${activeIndex}`);
      };
      const scheduleRender = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(render);
      };
      const setActive = (nextIndex) => {
        if (!current.length) return;
        activeIndex = (nextIndex + current.length) % current.length;
        results.querySelectorAll('.palette-result').forEach((button, index) => {
          const active = index === activeIndex;
          button.classList.toggle('is-active', active);
          button.setAttribute('aria-selected', active ? 'true' : 'false');
          if (active) {
            button.scrollIntoView({ block: 'nearest' });
            input.setAttribute('aria-activedescendant', button.id);
          }
        });
      };
      const activate = (index) => {
        const entry = current[index];
        if (!entry) return;
        const action = entry.action;
        closeBaseModal({ restoreFocus: false, force: true });
        try {
          action();
        } catch (error) {
          showToast(error?.message || 'That action could not run.', { duration: 6000 });
        }
      };

      input.addEventListener('input', () => {
        activeIndex = 0;
        scheduleRender();
      }, { signal });
      input.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          setActive(activeIndex + 1);
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          setActive(activeIndex - 1);
        } else if (event.key === 'Enter') {
          event.preventDefault();
          activate(activeIndex);
        }
      }, { signal });
      results.addEventListener('click', (event) => {
        const button = event.target instanceof Element ? event.target.closest('[data-palette-index]') : null;
        if (button) activate(Number(button.dataset.paletteIndex));
      }, { signal });
      results.addEventListener('mousemove', (event) => {
        const button = event.target instanceof Element ? event.target.closest('[data-palette-index]') : null;
        if (!button) return;
        const index = Number(button.dataset.paletteIndex);
        if (index !== activeIndex) setActive(index);
      }, { signal });
      signal.addEventListener('abort', () => cancelAnimationFrame(frame));

      buildEntries();
      render();
      loading = Promise.all([
        ensureHub(),
        loadLauncher(),
        refreshReminders({ silent: true }),
      ])
        .catch(() => {})
        .then(() => {
          if (state.modal !== modal) return;
          buildEntries();
          scheduleRender();
        });
    },
  });
}

export function isPaletteOpen() {
  return state.modal?.kind === 'palette';
}
