/* Settings: customizable keyboard shortcuts with conflict checks and a reference list. */

import { state, api, showToast, normalizeAppSettings, applyAppPreferences, markSettingsWrite } from './core.js';
import { esc, icon } from './utils.js';
import {
  SHORTCUT_ACTIONS,
  SHORTCUT_DEFAULTS,
  FIXED_SHORTCUT_REFERENCE,
  normalizeShortcuts,
  validateShortcutMap,
  shortcutConflict,
  eventToShortcut,
  formatShortcut,
} from './shortcuts.js';

function referenceMarkup(shortcuts) {
  const groups = [
    ...FIXED_SHORTCUT_REFERENCE,
    {
      group: 'Your actions',
      rows: SHORTCUT_ACTIONS.map((action) => [formatShortcut(shortcuts[action.id]), action.label]),
    },
  ];
  return groups
    .map(
      (group) => `<div class="shortcut-group">
        <h4>${esc(group.group)}</h4>
        <dl class="shortcut-list">
          ${group.rows
            .map(
              ([keys, label]) => `<div class="shortcut-row"><dt>${keys
                .split(' / ')
                .map((key) => `<kbd>${esc(key)}</kbd>`)
                .join('')}</dt><dd>${esc(label)}</dd></div>`
            )
            .join('')}
        </dl>
      </div>`
    )
    .join('');
}

export function shortcutSettingsMarkup(settings) {
  const shortcuts = normalizeShortcuts(settings?.shortcuts);
  return `<section class="settings-section" id="settings-shortcuts" aria-labelledby="settings-shortcuts-title">
    <div class="settings-section-head">
      <div>
        <p class="eyebrow">08 <span class="eyebrow-slash">/</span> Keyboard shortcuts</p>
        <h3 id="settings-shortcuts-title">Choose your keys</h3>
      </div>
      <span class="fine">Saved with this library</span>
    </div>
    <p class="settings-lede">Pick the keys for common actions. Shortcuts are ignored while you type in a field. beast checks for duplicates and for keys used by text editing, Windows, or the browser before it saves.</p>
    <div class="shortcut-manager" id="shortcut-manager">
      ${SHORTCUT_ACTIONS.map(
        (action) => `<div class="shortcut-edit-row" data-shortcut-row="${esc(action.id)}">
          <div class="shortcut-edit-copy">
            <span class="shortcut-edit-label">${esc(action.label)}</span>
            <span class="shortcut-edit-desc">${esc(action.description)}</span>
          </div>
          <div class="shortcut-edit-control">
            <kbd data-shortcut-current="${esc(action.id)}">${esc(formatShortcut(shortcuts[action.id]))}</kbd>
            <button type="button" class="btn btn-quiet btn-small" data-shortcut-change="${esc(action.id)}">Change</button>
          </div>
          <p class="shortcut-row-error" data-shortcut-row-error="${esc(action.id)}" role="alert" hidden></p>
        </div>`
      ).join('')}
    </div>
    <p class="form-error" id="shortcut-error" role="alert" hidden></p>
    <div class="shortcut-actions">
      <button type="button" class="btn btn-accent btn-small" id="shortcut-save" disabled>${icon('check', 14)} Save shortcuts</button>
      <button type="button" class="btn btn-quiet btn-small" id="shortcut-reset">Reset to default</button>
      <span class="foot-note" id="shortcut-status">Changes apply after you save.</span>
    </div>
    <div class="shortcut-reference" id="shortcut-reference">
      <div class="shortcut-groups">${referenceMarkup(shortcuts)}</div>
    </div>
  </section>`;
}

export function bindShortcutSettings(layer, signal, active) {
  const manager = layer.querySelector('#shortcut-manager');
  const errorElement = layer.querySelector('#shortcut-error');
  const saveButton = layer.querySelector('#shortcut-save');
  const resetButton = layer.querySelector('#shortcut-reset');
  const statusElement = layer.querySelector('#shortcut-status');
  const reference = layer.querySelector('#shortcut-reference');
  if (!manager || !errorElement || !saveButton || !resetButton) return;

  let drafts = normalizeShortcuts(state.library.settings?.shortcuts);
  let capturing = null;
  let dirty = false;
  let busy = false;

  const clearInlineErrors = () => {
    manager.querySelectorAll('[data-shortcut-row-error]').forEach((el) => {
      el.textContent = '';
      el.hidden = true;
    });
  };
  const showError = (message, rowId = null) => {
    errorElement.textContent = message || '';
    errorElement.hidden = !message;
    clearInlineErrors();
    if (message && rowId) {
      const inline = manager.querySelector(`[data-shortcut-row-error="${rowId}"]`);
      if (inline) {
        inline.textContent = message;
        inline.hidden = false;
      }
    }
  };
  const setStatus = (message) => {
    if (statusElement) statusElement.textContent = message;
  };
  const updateButtons = () => {
    saveButton.disabled = busy || !dirty;
    resetButton.disabled = busy;
    manager.querySelectorAll('[data-shortcut-change]').forEach((button) => {
      const id = button.dataset.shortcutChange;
      const isCapturing = capturing === id;
      button.textContent = isCapturing ? 'Press keys…' : 'Change';
      button.classList.toggle('is-capturing', isCapturing);
      const row = button.closest('[data-shortcut-row]');
      row?.classList.toggle('is-capturing', isCapturing);
      row?.classList.toggle('is-conflict', isCapturing && !errorElement.hidden);
    });
  };
  const renderRow = (id) => {
    const current = manager.querySelector(`[data-shortcut-current="${id}"]`);
    if (current) current.textContent = formatShortcut(drafts[id]);
  };
  const renderReference = () => {
    if (reference) reference.innerHTML = `<div class="shortcut-groups">${referenceMarkup(drafts)}</div>`;
  };
  const cancelCapture = () => {
    if (!capturing) return;
    capturing = null;
    showError('');
    updateButtons();
    setStatus(dirty ? 'Unsaved changes.' : 'Changes apply after you save.');
  };

  manager.addEventListener(
    'click',
    (event) => {
      const button = event.target instanceof Element ? event.target.closest('[data-shortcut-change]') : null;
      if (!button || busy) return;
      const id = button.dataset.shortcutChange;
      if (capturing === id) {
        cancelCapture();
        return;
      }
      capturing = id;
      showError('');
      setStatus('Press the new shortcut now. Press Esc to cancel.');
      updateButtons();
    },
    { signal }
  );

  layer.addEventListener(
    'keydown',
    (event) => {
      if (!capturing) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') {
        cancelCapture();
        return;
      }
      const combo = eventToShortcut(event);
      if (!combo) return;
      const conflict = shortcutConflict(combo, capturing, drafts);
      if (conflict) {
        showError(`${conflict.message} Press another key, or Esc to cancel.`, capturing);
        updateButtons();
        return;
      }
      const id = capturing;
      drafts[id] = combo;
      capturing = null;
      dirty = true;
      showError('');
      renderRow(id);
      updateButtons();
      setStatus('Unsaved changes. Save to apply.');
    },
    { signal, capture: true }
  );

  saveButton.addEventListener(
    'click',
    async () => {
      if (busy || !dirty) return;
      const checked = validateShortcutMap(drafts);
      if (!checked.ok) {
        showError(checked.error);
        return;
      }
      busy = true;
      active.busy = true;
      updateButtons();
      showError('');
      try {
        const data = await api('/api/settings', { method: 'PATCH', body: { shortcuts: checked.shortcuts } });
        state.library.settings = normalizeAppSettings(data.settings);
        markSettingsWrite();
        applyAppPreferences();
        drafts = normalizeShortcuts(state.library.settings.shortcuts);
        dirty = false;
        SHORTCUT_ACTIONS.forEach((action) => renderRow(action.id));
        renderReference();
        showToast('Keyboard shortcuts saved.');
        setStatus('Saved. Changes apply right away.');
      } catch (error) {
        showError(error?.message || 'Could not save the shortcuts. Try again.');
      } finally {
        busy = false;
        active.busy = false;
        updateButtons();
      }
    },
    { signal }
  );

  resetButton.addEventListener(
    'click',
    async () => {
      if (busy) return;
      busy = true;
      active.busy = true;
      capturing = null;
      updateButtons();
      showError('');
      try {
        const data = await api('/api/settings', { method: 'PATCH', body: { shortcuts: SHORTCUT_DEFAULTS } });
        state.library.settings = normalizeAppSettings(data.settings);
        markSettingsWrite();
        applyAppPreferences();
        drafts = normalizeShortcuts(state.library.settings.shortcuts);
        dirty = false;
        SHORTCUT_ACTIONS.forEach((action) => renderRow(action.id));
        renderReference();
        showToast('Keyboard shortcuts reset to default.');
        setStatus('Reset to default.');
      } catch (error) {
        showError(error?.message || 'Could not reset the shortcuts. Try again.');
      } finally {
        busy = false;
        active.busy = false;
        updateButtons();
      }
    },
    { signal }
  );

  updateButtons();
}
