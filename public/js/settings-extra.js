/* Settings extras: modules, Home panels, global shortcuts, and privacy controls. */

import {
  state,
  api,
  showToast,
  normalizeAppSettings,
  normalizeGlobalShortcutValue,
  normalizeHomePanels,
  applyAppPreferences,
  markSettingsWrite,
  closeBaseModal,
  isDesktop,
  invokeTauri,
  MODULE_IDS,
  MODULE_LABELS,
  HOME_PANEL_LABELS,
  GLOBAL_SHORTCUT_DEFAULTS,
  MODULE_ROUTES,
} from './core.js';
import { esc, icon } from './utils.js';
import { renderNavState } from './views.js';
import { globalShortcutConflict, normalizeDisabledShortcuts } from './shortcuts.js';

const MODULE_DESCRIPTIONS = {
  projects: 'Project spaces and game workspaces. Existing captures, apps, and folders stay where they are; hiding this only removes the Projects page and links.',
  workflows: 'Named routines of safe launch actions (apps, folders, links) with a preview before every run.',
  devices: 'Windows audio volume and mute, connected peripheral status, and saved audio profiles.',
  reminders: 'Reminders, countdown timers, and their Windows notifications while beast is running.',
  email: 'Email on Windows desktop. Connect Gmail and Outlook with your own OAuth client IDs, read mail, keep local drafts, and send after review. Setup and provider limits are explained inside Email.',
  games: 'Games & Apps catalog, installed game discovery, launch tracking, and optional Steam stats.',
  spotify: 'Listening with Spotify as provider. Off by default. Spotify in Beast plays inside the desktop app with your own Spotify Developer Client ID and Premium account; demo mode uses synthetic data; Soloist is a separate fallback.',
};

const PANEL_DESCRIPTIONS = {
  favorites: 'Favorite games and apps from Games & Apps.',
  recent: 'The newest saved captures and thoughts.',
  projects: 'Your optional project spaces.',
  reminders: 'Upcoming reminders and timers.',
  games: 'Recently launched games and apps.',
  devices: 'Audio endpoint and connected peripheral summary.',
};

export function modulesSettingsMarkup(settings) {
  const panels = normalizeHomePanels(settings.homePanels);
  return `<section class="settings-section" id="settings-modules" aria-labelledby="settings-modules-title">
    <div class="settings-section-head">
      <div>
        <p class="eyebrow">Hub <span class="eyebrow-slash">/</span> Modules &amp; Home panels</p>
        <h3 id="settings-modules-title">Choose what beast shows</h3>
      </div>
      <span class="fine">Data is kept when hidden</span>
    </div>
    <p class="settings-lede">Hide areas you do not use. Hidden modules keep all saved data and return when you show them again. The opening shelf always stays at the top of Home.</p>
    <div class="settings-subsection">
      <div class="settings-subhead"><h4>Modules</h4><span class="fine">Shown in navigation</span></div>
      <div class="module-toggle-list">
        ${MODULE_IDS.map((id) => {
          const enabled = settings.modules?.[id] !== false;
          return `<label class="switch-row module-switch" for="settings-module-${id}">
            <span class="switch-copy"><span class="switch-title">${esc(MODULE_LABELS[id])}</span><span class="switch-desc">${esc(MODULE_DESCRIPTIONS[id])}</span></span>
            <span class="switch-control"><input id="settings-module-${id}" type="checkbox" role="switch" data-module-toggle="${id}" ${enabled ? 'checked' : ''} /><span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span></span>
          </label>`;
        }).join('')}
      </div>
    </div>
    <p class="field-help">Page layout, order, and visibility are on the <strong>Navigation</strong> settings page. Hidden modules keep their saved data and their place in Navigation.</p>
    <div class="settings-subsection">
      <div class="settings-subhead"><h4>Home panels</h4><span class="fine">Below the opening shelf</span></div>
      <p class="field-help">Show, hide, and reorder the optional panels on Home. The opening shelf stays first and is always easy to reach.</p>
      <ol class="home-panel-settings-list">
        ${panels
          .map(
            (panel, index) => `<li class="home-panel-setting" data-panel-id="${esc(panel.id)}">
              <label class="home-panel-check"><input type="checkbox" data-home-panel-visible="${esc(panel.id)}" ${panel.visible !== false ? 'checked' : ''} /><span><strong>${esc(HOME_PANEL_LABELS[panel.id] || panel.id)}</strong><small>${esc(PANEL_DESCRIPTIONS[panel.id] || '')}</small></span></label>
              <span class="home-panel-order">
                <button type="button" class="icon-btn" data-home-panel-up="${esc(panel.id)}" aria-label="Move ${esc(HOME_PANEL_LABELS[panel.id] || panel.id)} up" ${index === 0 ? 'disabled' : ''}>↑</button>
                <button type="button" class="icon-btn" data-home-panel-down="${esc(panel.id)}" aria-label="Move ${esc(HOME_PANEL_LABELS[panel.id] || panel.id)} down" ${index === panels.length - 1 ? 'disabled' : ''}>↓</button>
              </span>
            </li>`
          )
          .join('')}
      </ol>
    </div>
  </section>`;
}

export function globalShortcutsSettingsMarkup(settings) {
  const shortcuts = settings.globalShortcuts || GLOBAL_SHORTCUT_DEFAULTS;
  return `<section class="settings-section" id="settings-global-shortcuts" aria-labelledby="settings-global-shortcuts-title">
    <div class="settings-section-head">
      <div>
        <p class="eyebrow">Hub <span class="eyebrow-slash">/</span> Windows global shortcuts <span class="opt">Optional</span></p>
        <h3 id="settings-global-shortcuts-title">Open beast from other apps</h3>
      </div>
      <span class="fine">Desktop: works while Beast is hidden</span>
    </div>
    <p class="settings-lede">These are optional Windows-wide shortcuts. They work from any app, even while Beast is hidden in the tray. Use Ctrl, Alt, or Shift plus a key (a letter, number, Space, Tab, arrow key, or function key). They must be different from each other and from active inside-Beast shortcuts. Windows reserves Win-key and system combinations, and may reject a shortcut another program already uses; beast shows that error here. Inside-Beast shortcuts work only while Beast has focus.</p>
    <div class="global-shortcut-grid">
      <label class="field"><span class="field-label">Command palette</span><input id="settings-global-palette" type="text" maxlength="60" value="${esc(shortcuts.commandPalette)}" placeholder="Ctrl+Alt+Space" autocomplete="off" spellcheck="false" /></label>
      <label class="field"><span class="field-label">Quick capture from clipboard</span><input id="settings-global-quick" type="text" maxlength="60" value="${esc(shortcuts.quickCapture)}" placeholder="Ctrl+Alt+C" autocomplete="off" spellcheck="false" /></label>
    </div>
    <div class="global-shortcut-actions">
      <button type="button" class="btn btn-accent btn-small" id="settings-global-save">Save &amp; apply shortcuts</button>
      <button type="button" class="btn btn-quiet btn-small" id="settings-global-reset">Reset to defaults</button>
    </div>
    <p class="form-error" id="settings-global-error" role="alert" hidden></p>
    <p class="field-help" id="settings-global-status" role="status"></p>
  </section>`;
}

export function privacySettingsMarkup(settings) {
  const allowPreviews = settings.privacy?.allowLinkPreviews !== false;
  return `<section class="settings-section" id="settings-privacy" aria-labelledby="settings-privacy-title">
    <div class="settings-section-head">
      <div>
        <p class="eyebrow">Hub <span class="eyebrow-slash">/</span> Privacy &amp; local-first</p>
        <h3 id="settings-privacy-title">What stays on this PC</h3>
      </div>
      <span class="fine">Local by default</span>
    </div>
    <p class="settings-lede">Your captures, images, collections, shelves, Games &amp; Apps catalog, playtime, reminders, projects, workflows, and device profiles live in beast's local data folder on this PC. beast has no account and no cloud sync. Only the optional features below make network requests, and each is under your control.</p>
    <label class="switch-row" for="settings-privacy-previews">
      <span class="switch-copy">
        <span class="switch-title">Allow external link previews</span>
        <span class="switch-desc">When on, beast asks the linked website for a title and preview image while you add a link. Turn this off to stop those requests; links still save with the title and note you type. Nothing is sent for thoughts, images, or local files.</span>
      </span>
      <span class="switch-control"><input id="settings-privacy-previews" type="checkbox" role="switch" ${allowPreviews ? 'checked' : ''} /><span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span></span>
    </label>
    <div class="privacy-notes">
      <h4>Other external requests</h4>
      <ul>
        <li><strong>Pinterest:</strong> only if you connect a Pinterest account in Settings. Requests go to Pinterest; the saved token stays in your local data folder.</li>
        <li><strong>Steam:</strong> only when you press Fetch or Refresh in Integrations. Your own Web API key stays in Windows Credential Manager (desktop) and playtime/friend results stay in memory. See <button type="button" class="link-btn" data-privacy-scroll="settings-integrations">Integrations</button>.</li>
        <li><strong>Listening (Spotify provider):</strong> demo mode uses synthetic data and makes no Spotify requests. In Spotify in Beast mode, only the Rust backend talks to Spotify's accounts and Web API services, and the official Web Playback SDK streams audio inside Beast's WebView; cover art loads through a local proxy restricted to Spotify image hosts. Your Client ID is saved as non-secret configuration; the refresh token stays in Windows Credential Manager and is never put in <code>library.json</code>, backups, or logs. In Soloist fallback mode, only the local Rust backend talks to your explicitly started <code>soloist.exe</code> on loopback, and the separate Soloist key stays in Windows Credential Manager. See <button type="button" class="link-btn" data-privacy-scroll="settings-spotify">Listening setup</button>.</li>
        <li><strong>Updates:</strong> only when you press Check for updates in Settings → Updates. beast reads the configured signed GitHub release feed and installs only signature-verified updates.</li>
        <li><strong>Devices &amp; Peripherals:</strong> scanning runs a local Windows PowerShell helper that only reads device names, connection types, vendor/product IDs, and status. Device info is not uploaded.</li>
      </ul>
      <p class="field-help">Steam, Pinterest, and Spotify credentials are never included in exported backups. Never share screenshots of Settings → Integrations, and keep your backups private.</p>
    </div>
  </section>`;
}

async function patchSettings(patch) {
  markSettingsWrite();
  const data = await api('/api/settings', { method: 'PATCH', body: patch });
  state.library.settings = normalizeAppSettings(data.settings);
  markSettingsWrite();
  applyAppPreferences();
  return state.library.settings;
}

function rerender() {
  window.dispatchEvent(new CustomEvent('beast:re-render'));
}

export function bindModulesSettings(layer, signal, active) {
  const section = layer.querySelector('#settings-modules');
  if (!section) return;
  let busy = false;

  section.querySelectorAll('[data-module-toggle]').forEach((checkbox) => {
    checkbox.addEventListener('change', async () => {
      if (busy) return;
      busy = true;
      const id = checkbox.dataset.moduleToggle;
      const next = checkbox.checked;
      checkbox.disabled = true;
      try {
        const settings = await patchSettings({ modules: { [id]: next } });
        renderNavState();
        window.dispatchEvent(new CustomEvent('beast:nav-settings-changed', { detail: { source: 'module-toggle' } }));
        const route = MODULE_ROUTES[id];
        if (next === false && route && state.route === route) {
          closeSettingsAndGoHome();
        } else if (state.route === 'home') {
          rerender();
        }
        if (state.modal === active) {
          active.busy = false;
          checkbox.disabled = false;
        }
        showToast(next ? `${MODULE_LABELS[id]} shown.` : `${MODULE_LABELS[id]} hidden. Saved data is kept.`);
        if (settings.modules[id] !== next) checkbox.checked = settings.modules[id] !== false;
      } catch (error) {
        checkbox.checked = !next;
        checkbox.disabled = false;
        showToast(error?.message || 'Could not change this module.', { duration: 5500 });
      } finally {
        busy = false;
      }
    }, { signal });
  });

  const reorder = async (id, direction) => {
    if (busy) return;
    busy = true;
    const panels = normalizeHomePanels(state.library.settings.homePanels).map((panel) => ({ ...panel }));
    const index = panels.findIndex((panel) => panel.id === id);
    const other = index + direction;
    if (index < 0 || other < 0 || other >= panels.length) {
      busy = false;
      return;
    }
    [panels[index], panels[other]] = [panels[other], panels[index]];
    try {
      await patchSettings({ homePanels: panels });
      if (state.modal === active) renderHomePanelSettings(layer, signal, active);
      if (state.route === 'home') rerender();
      showToast('Home panel order saved.');
    } catch (error) {
      showToast(error?.message || 'Could not reorder Home panels.', { duration: 5500 });
      if (state.modal === active) renderHomePanelSettings(layer, signal, active);
    } finally {
      busy = false;
    }
  };

  const sectionForPanels = section;
  sectionForPanels.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const up = target.closest('[data-home-panel-up]');
    const down = target.closest('[data-home-panel-down]');
    if (up) reorder(up.dataset.homePanelUp, -1);
    else if (down) reorder(down.dataset.homePanelDown, 1);
  }, { signal });

  const bindPanelVisibility = () => {
    section.querySelectorAll('[data-home-panel-visible]').forEach((checkbox) => {
      if (checkbox.dataset.bound === '1') return;
      checkbox.dataset.bound = '1';
      checkbox.addEventListener('change', async () => {
        if (busy) return;
        busy = true;
        const id = checkbox.dataset.homePanelVisible;
        const next = checkbox.checked;
        const panels = normalizeHomePanels(state.library.settings.homePanels).map((panel) =>
          panel.id === id ? { ...panel, visible: next } : panel
        );
        try {
          await patchSettings({ homePanels: panels });
          if (state.route === 'home') rerender();
          showToast(next ? `${HOME_PANEL_LABELS[id]} panel shown on Home.` : `${HOME_PANEL_LABELS[id]} panel hidden.`);
        } catch (error) {
          checkbox.checked = !next;
          showToast(error?.message || 'Could not change this Home panel.', { duration: 5500 });
        } finally {
          busy = false;
        }
      }, { signal });
    });
  };
  bindPanelVisibility();
  section.addEventListener('beast:panels-rerendered', bindPanelVisibility, { signal });
}

function renderHomePanelSettings(layer, signal, active) {
  const section = layer.querySelector('#settings-modules');
  if (!section) return;
  const panels = normalizeHomePanels(state.library.settings.homePanels);
  const list = section.querySelector('.home-panel-settings-list');
  if (!list) return;
  list.innerHTML = panels
    .map(
      (panel, index) => `<li class="home-panel-setting" data-panel-id="${esc(panel.id)}">
        <label class="home-panel-check"><input type="checkbox" data-home-panel-visible="${esc(panel.id)}" ${panel.visible !== false ? 'checked' : ''} /><span><strong>${esc(HOME_PANEL_LABELS[panel.id] || panel.id)}</strong><small>${esc(PANEL_DESCRIPTIONS[panel.id] || '')}</small></span></label>
        <span class="home-panel-order">
          <button type="button" class="icon-btn" data-home-panel-up="${esc(panel.id)}" aria-label="Move ${esc(HOME_PANEL_LABELS[panel.id] || panel.id)} up" ${index === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" class="icon-btn" data-home-panel-down="${esc(panel.id)}" aria-label="Move ${esc(HOME_PANEL_LABELS[panel.id] || panel.id)} down" ${index === panels.length - 1 ? 'disabled' : ''}>↓</button>
        </span>
      </li>`
    )
    .join('');
  section.dispatchEvent(new CustomEvent('beast:panels-rerendered'));
}

function closeSettingsAndGoHome() {
  closeBaseModal({ restoreFocus: false, force: true });
  if (location.hash === '#/home') window.dispatchEvent(new HashChangeEvent('hashchange'));
  else location.hash = '#/home';
}

export function bindGlobalShortcutSettings(layer, signal, active) {
  const section = layer.querySelector('#settings-global-shortcuts');
  if (!section) return;
  const paletteInput = section.querySelector('#settings-global-palette');
  const quickInput = section.querySelector('#settings-global-quick');
  const saveButton = section.querySelector('#settings-global-save');
  const resetButton = section.querySelector('#settings-global-reset');
  const errorElement = section.querySelector('#settings-global-error');
  const statusElement = section.querySelector('#settings-global-status');
  let busy = false;

  const showError = (message) => {
    errorElement.textContent = message || '';
    errorElement.hidden = !message;
  };
  const activeInAppShortcuts = () => {
    const settings = normalizeAppSettings(state.library.settings);
    const disabled = new Set(normalizeDisabledShortcuts(settings.shortcutsDisabled));
    const map = {};
    for (const [id, combo] of Object.entries(settings.shortcuts || {})) {
      if (combo && !disabled.has(id)) map[id] = combo;
    }
    return map;
  };
  const saveShortcuts = async (rawPalette, rawQuick) => {
    if (busy) return;
    showError('');
    const palette = normalizeGlobalShortcutValue(rawPalette, null);
    const quick = normalizeGlobalShortcutValue(rawQuick, null);
    if (!palette || !quick) {
      showError('Use a shortcut like Ctrl+Alt+Space: Ctrl, Alt, or Shift plus a valid key. Win-key combinations are reserved by Windows.');
      return;
    }
    const inApp = activeInAppShortcuts();
    const otherGlobal = { commandPalette: palette, quickCapture: quick };
    const paletteConflict = globalShortcutConflict(palette, 'commandPalette', otherGlobal, inApp);
    if (paletteConflict) {
      showError(paletteConflict.message);
      return;
    }
    const quickConflict = globalShortcutConflict(quick, 'quickCapture', otherGlobal, inApp);
    if (quickConflict) {
      showError(quickConflict.message);
      return;
    }
    busy = true;
    active.busy = true;
    saveButton.disabled = true;
    resetButton.disabled = true;
    if (paletteInput) paletteInput.value = palette;
    if (quickInput) quickInput.value = quick;
    try {
      await patchSettings({ globalShortcuts: { commandPalette: palette, quickCapture: quick } });
      if (!isDesktop()) {
        statusElement.textContent = `Saved: ${palette} and ${quick}. They work while this beast tab has focus. Global shortcuts outside beast work in the desktop app.`;
        showToast('Global shortcuts saved.');
        return;
      }
      let result;
      try {
        result = await invokeTauri('set_global_shortcuts', { shortcuts: { commandPalette: palette, quickCapture: quick } });
      } catch (error) {
        const message = typeof error === 'string' ? error : error?.message || 'Windows could not register the shortcuts.';
        showError(message);
        statusElement.textContent = 'Settings were saved, but the shortcuts are not active. Choose another key combination.';
        return;
      }
      if (result && result.ok === false) {
        const errors = Array.isArray(result.errors) ? result.errors : [String(result.errors || '')];
        showError(errors.filter(Boolean).join(' '));
        statusElement.textContent = 'Settings were saved, but at least one shortcut could not be registered. Choose another combination.';
        showToast('One or more global shortcuts could not be registered.', { duration: 6500 });
      } else {
        statusElement.textContent = `Active: ${palette} opens the command palette; ${quick} opens quick capture.`;
        showToast('Global shortcuts saved and registered.');
      }
    } catch (error) {
      showError(error?.message || 'Could not save the global shortcuts.');
    } finally {
      busy = false;
      if (state.modal === active) active.busy = false;
      if (saveButton.isConnected) saveButton.disabled = false;
      if (resetButton.isConnected) resetButton.disabled = false;
    }
  };

  saveButton?.addEventListener('click', () => saveShortcuts(paletteInput?.value || '', quickInput?.value || ''), { signal });
  resetButton?.addEventListener('click', () => saveShortcuts(GLOBAL_SHORTCUT_DEFAULTS.commandPalette, GLOBAL_SHORTCUT_DEFAULTS.quickCapture), { signal });
}

export function bindPrivacySettings(layer, signal) {
  const section = layer.querySelector('#settings-privacy');
  if (!section) return;
  const previewToggle = section.querySelector('#settings-privacy-previews');
  let busy = false;
  previewToggle?.addEventListener('change', async () => {
    if (busy) return;
    busy = true;
    const next = previewToggle.checked;
    previewToggle.disabled = true;
    try {
      await patchSettings({ privacy: { allowLinkPreviews: next } });
      showToast(next ? 'External link previews are allowed again.' : 'External link previews are paused. Links still save without fetching a preview.');
      const status = section.querySelector('#settings-privacy-preview-status');
      if (status) status.textContent = next ? 'Allowed' : 'Paused';
    } catch (error) {
      previewToggle.checked = !next;
      showToast(error?.message || 'Could not change the link preview setting.', { duration: 5500 });
    } finally {
      busy = false;
      if (previewToggle.isConnected) previewToggle.disabled = false;
    }
  }, { signal });
  section.querySelector('[data-privacy-scroll]')?.addEventListener('click', (event) => {
    const id = event.currentTarget?.dataset?.privacyScroll;
    const target = id ? layer.querySelector(`#${CSS.escape(id)}`) : null;
    target?.scrollIntoView({ block: 'start' });
  }, { signal });
}
