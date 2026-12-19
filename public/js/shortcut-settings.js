/* Settings: customizable keyboard shortcuts with conflict checks, shelf bindings, and a reference list. */

import { state, api, showToast, normalizeAppSettings, applyAppPreferences, markSettingsWrite } from './core.js';
import { esc, icon } from './utils.js';
import {
  SHORTCUT_ACTIONS,
  SHELF_SHORTCUT_ACTIONS,
  ALL_SHORTCUT_ACTIONS,
  SHORTCUT_DEFAULTS,
  FIXED_SHORTCUT_REFERENCE,
  normalizeShortcuts,
  normalizeDisabledShortcuts,
  validateShortcutMap,
  validateDisabledShortcuts,
  shortcutConflict,
  inAppGlobalShortcutConflict,
  eventToShortcut,
  formatShortcut,
  shortcutLabel,
} from './shortcuts.js';

function pad2(value) {
  return String(value).padStart(2, '0');
}

function shelfLabels() {
  const labels = {};
  for (const action of SHELF_SHORTCUT_ACTIONS) {
    const slot = action.shelfSlot;
    const entry = state.library?.shelf?.[slot] || {};
    const custom = String(entry.title || '').trim();
    const collection = entry.collectionId
      ? (state.library?.collections || []).find((item) => item.id === entry.collectionId)
      : null;
    const name = custom || collection?.name || 'No collection';
    labels[action.id] = `Shelf ${pad2(slot + 1)} · ${name}`;
  }
  return labels;
}

function shelfHasCollection(action) {
  const slot = action.shelfSlot;
  const entry = state.library?.shelf?.[slot] || {};
  return Boolean(entry.collectionId && (state.library?.collections || []).some((item) => item.id === entry.collectionId));
}

function keyText(id, shortcuts, disabled) {
  if (disabled.has(id)) {
    const saved = formatShortcut(shortcuts[id]);
    return saved === 'Not set' ? 'Disabled' : `Disabled · ${saved}`;
  }
  return formatShortcut(shortcuts[id]);
}

function referenceMarkup(shortcuts, disabled, settings, labels) {
  const globalShortcuts = settings?.globalShortcuts || {};
  const groups = [
    ...FIXED_SHORTCUT_REFERENCE,
    {
      group: 'Inside Beast',
      note: 'These work while Beast has focus. Opening shelf keys are optional and follow each shelf by slot when it is renamed.',
      rows: ALL_SHORTCUT_ACTIONS.map((action) => [keyText(action.id, shortcuts, disabled), shortcutLabel(action, labels)]),
    },
    {
      group: 'Windows global shortcuts (optional)',
      note: 'These work from other apps, even while Beast is hidden in the tray. Change them in the Windows global shortcuts section below.',
      rows: [
        [globalShortcuts.commandPalette || 'Ctrl+Alt+Space', 'Command palette'],
        [globalShortcuts.quickCapture || 'Ctrl+Alt+C', 'Quick capture from clipboard'],
      ],
    },
  ];
  return groups
    .map(
      (group) => `<div class="shortcut-group">
        <h4>${esc(group.group)}</h4>
        ${group.note ? `<p class="shortcut-group-note">${esc(group.note)}</p>` : ''}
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

function rowMarkup(action, shortcuts, disabled, labels) {
  const id = action.id;
  const isDisabled = disabled.has(id);
  const label = shortcutLabel(action, labels);
  const extra = action.shelfSlot !== undefined
    ? (shelfHasCollection(action)
        ? action.description
        : 'No collection is assigned yet. The shortcut still opens this shelf; assign a collection in Opening shelves.')
    : action.description;
  return `<div class="shortcut-edit-row${isDisabled ? ' is-disabled' : ''}" data-shortcut-row="${esc(id)}">
    <div class="shortcut-edit-copy">
      <span class="shortcut-edit-label">${esc(label)}${isDisabled ? ' <span class="shortcut-disabled-tag">Disabled</span>' : ''}</span>
      <span class="shortcut-edit-desc">${esc(extra)}</span>
    </div>
    <div class="shortcut-edit-control">
      <kbd data-shortcut-current="${esc(id)}">${esc(keyText(id, shortcuts, disabled))}</kbd>
      <button type="button" class="btn btn-quiet btn-small" data-shortcut-change="${esc(id)}">Change</button>
      <button type="button" class="btn btn-quiet btn-small" data-shortcut-disable="${esc(id)}" aria-pressed="${isDisabled}">${isDisabled ? 'Enable' : 'Disable'}</button>
      <button type="button" class="btn btn-quiet btn-small" data-shortcut-remove="${esc(id)}" title="Clear this key without disabling the action">Remove</button>
    </div>
    <p class="shortcut-row-error" data-shortcut-row-error="${esc(id)}" role="alert" hidden></p>
  </div>`;
}

export function shortcutSettingsMarkup(settings) {
  const shortcuts = normalizeShortcuts(settings?.shortcuts);
  const disabled = new Set(normalizeDisabledShortcuts(settings?.shortcutsDisabled));
  const labels = shelfLabels();
  return `<section class="settings-section" id="settings-shortcuts" aria-labelledby="settings-shortcuts-title">
    <div class="settings-section-head">
      <div>
        <p class="eyebrow">08 <span class="eyebrow-slash">/</span> Keyboard shortcuts</p>
        <h3 id="settings-shortcuts-title">Choose your keys</h3>
      </div>
      <span class="fine">Saved with this library</span>
    </div>
    <p class="settings-lede">Pick keys for actions inside Beast. Shortcuts are ignored while you type in a field. beast checks for duplicates and for keys used by text editing, Windows, or the browser before it saves. Opening shelf shortcuts are optional and start unset.</p>
    <p class="shortcut-scope-note">${icon('keyboard', 14)} <span><strong>Inside Beast</strong> shortcuts work only while Beast has focus. Optional <strong>Windows global shortcuts</strong> work from other apps and are configured separately below.</span></p>
    <div class="shortcut-manager" id="shortcut-manager">
      <div class="shortcut-group-head">
        <h4>Inside Beast</h4>
        <span>Open pages and run common actions while Beast is focused</span>
      </div>
      ${SHORTCUT_ACTIONS.map((action) => rowMarkup(action, shortcuts, disabled, labels)).join('')}
      <div class="shortcut-group-head">
        <h4>Opening shelves</h4>
        <span>Optional keys for shelves 01–05. Bindings stay with the shelf slot when it is renamed.</span>
      </div>
      ${SHELF_SHORTCUT_ACTIONS.map((action) => rowMarkup(action, shortcuts, disabled, labels)).join('')}
    </div>
    <p class="form-error" id="shortcut-error" role="alert" hidden></p>
    <div class="shortcut-actions">
      <button type="button" class="btn btn-accent btn-small" id="shortcut-save" disabled>${icon('check', 14)} Save shortcuts</button>
      <button type="button" class="btn btn-quiet btn-small" id="shortcut-reset">Reset all to defaults</button>
      <span class="foot-note" id="shortcut-status">Changes apply after you save.</span>
    </div>
    <div class="shortcut-reference" id="shortcut-reference">
      <div class="shortcut-groups">${referenceMarkup(shortcuts, disabled, settings, labels)}</div>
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

  const labels = shelfLabels();
  let drafts = normalizeShortcuts(state.library.settings?.shortcuts);
  let disabled = new Set(normalizeDisabledShortcuts(state.library.settings?.shortcutsDisabled));
  let capturing = null;
  let dirty = false;
  let busy = false;

  const findRow = (id) => Array.from(manager.querySelectorAll('[data-shortcut-row]')).find((row) => row.dataset.shortcutRow === id) || null;
  const findCurrent = (id) => Array.from(manager.querySelectorAll('[data-shortcut-current]')).find((element) => element.dataset.shortcutCurrent === id) || null;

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
      const row = findRow(rowId);
      const inline = row?.querySelector('[data-shortcut-row-error]');
      if (inline) {
        inline.textContent = message;
        inline.hidden = false;
      }
    }
    updateButtons();
  };
  const setStatus = (message) => {
    if (statusElement) statusElement.textContent = message;
  };
  const renderRow = (id) => {
    const row = findRow(id);
    if (!row) return;
    const isDisabled = disabled.has(id);
    row.classList.toggle('is-disabled', isDisabled);
    const label = row.querySelector('.shortcut-edit-label');
    if (label) {
      const action = ALL_SHORTCUT_ACTIONS.find((entry) => entry.id === id);
      label.innerHTML = `${esc(shortcutLabel(action || id, labels))}${isDisabled ? ' <span class="shortcut-disabled-tag">Disabled</span>' : ''}`;
    }
    const current = findCurrent(id);
    if (current) current.textContent = keyText(id, drafts, disabled);
    const disableButton = row.querySelector('[data-shortcut-disable]');
    if (disableButton) {
      disableButton.textContent = isDisabled ? 'Enable' : 'Disable';
      disableButton.setAttribute('aria-pressed', String(isDisabled));
    }
  };
  const renderReference = () => {
    if (!reference) return;
    const settings = normalizeAppSettings(state.library.settings);
    reference.innerHTML = `<div class="shortcut-groups">${referenceMarkup(drafts, disabled, settings, labels)}</div>`;
  };
  const cancelCapture = () => {
    if (!capturing) return;
    capturing = null;
    showError('');
    updateButtons();
    setStatus(dirty ? 'Unsaved changes. Save to apply.' : 'Changes apply after you save.');
  };
  const updateButtons = () => {
    saveButton.disabled = busy || !dirty;
    resetButton.disabled = busy;
    manager.querySelectorAll('[data-shortcut-change]').forEach((button) => {
      const id = button.dataset.shortcutChange;
      const isCapturing = capturing === id;
      button.textContent = isCapturing ? 'Press keys…' : 'Change';
      button.classList.toggle('is-capturing', isCapturing);
      button.disabled = busy;
      const row = button.closest('[data-shortcut-row]');
      row?.classList.toggle('is-capturing', isCapturing);
      const rowError = row?.querySelector('[data-shortcut-row-error]');
      row?.classList.toggle('is-conflict', isCapturing && Boolean(rowError && !rowError.hidden));
    });
    manager.querySelectorAll('[data-shortcut-disable], [data-shortcut-remove]').forEach((button) => {
      button.disabled = busy;
    });
  };

  manager.addEventListener(
    'click',
    (event) => {
      const button = event.target instanceof Element ? event.target.closest('button') : null;
      if (!button || busy) return;
      const changeId = button.dataset.shortcutChange;
      if (changeId) {
        if (capturing === changeId) {
          cancelCapture();
          return;
        }
        capturing = changeId;
        showError('');
        setStatus('Press the new shortcut now. Press Esc to cancel.');
        updateButtons();
        return;
      }
      const disableId = button.dataset.shortcutDisable;
      if (disableId) {
        if (capturing) {
          capturing = null;
          clearInlineErrors();
          errorElement.hidden = true;
        }
        if (disabled.has(disableId)) disabled.delete(disableId);
        else disabled.add(disableId);
        dirty = true;
        renderRow(disableId);
        renderReference();
        updateButtons();
        setStatus(disabled.has(disableId) ? 'Shortcut disabled. Save to apply.' : 'Shortcut enabled. Save to apply.');
        return;
      }
      const removeId = button.dataset.shortcutRemove;
      if (removeId) {
        if (capturing) {
          capturing = null;
          clearInlineErrors();
          errorElement.hidden = true;
        }
        drafts[removeId] = '';
        dirty = true;
        renderRow(removeId);
        renderReference();
        updateButtons();
        setStatus('Shortcut removed. Save to apply.');
      }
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
      const conflict =
        shortcutConflict(combo, capturing, drafts, disabled, labels) ||
        (!disabled.has(capturing)
          ? inAppGlobalShortcutConflict(combo, capturing, state.library.settings?.globalShortcuts || {})
          : null);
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
      renderReference();
      updateButtons();
      setStatus(disabled.has(id) ? 'Unsaved changes. This shortcut is still disabled until you enable it.' : 'Unsaved changes. Save to apply.');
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
      const disabledChecked = validateDisabledShortcuts([...disabled]);
      if (!disabledChecked.ok) {
        showError(disabledChecked.error);
        return;
      }
      const globalConflicts = state.library.settings?.globalShortcuts || {};
      const disabledIds = new Set(disabledChecked.shortcutsDisabled);
      for (const action of ALL_SHORTCUT_ACTIONS) {
        if (disabledIds.has(action.id)) continue;
        const globalConflict = inAppGlobalShortcutConflict(checked.shortcuts[action.id], action.id, globalConflicts);
        if (globalConflict) {
          showError(`${shortcutLabel(action, labels)}: ${globalConflict.message}`, action.id);
          return;
        }
      }
      busy = true;
      active.busy = true;
      updateButtons();
      showError('');
      try {
        const data = await api('/api/settings', {
          method: 'PATCH',
          body: { shortcuts: checked.shortcuts, shortcutsDisabled: disabledChecked.shortcutsDisabled },
        });
        state.library.settings = normalizeAppSettings(data.settings);
        markSettingsWrite();
        applyAppPreferences();
        drafts = normalizeShortcuts(state.library.settings.shortcuts);
        disabled = new Set(normalizeDisabledShortcuts(state.library.settings.shortcutsDisabled));
        dirty = false;
        ALL_SHORTCUT_ACTIONS.forEach((action) => renderRow(action.id));
        renderReference();
        showToast('Keyboard shortcuts saved.');
        setStatus('Saved. Changes apply right away inside Beast.');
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
        const data = await api('/api/settings', {
          method: 'PATCH',
          body: { shortcuts: SHORTCUT_DEFAULTS, shortcutsDisabled: [] },
        });
        state.library.settings = normalizeAppSettings(data.settings);
        markSettingsWrite();
        applyAppPreferences();
        drafts = normalizeShortcuts(state.library.settings.shortcuts);
        disabled = new Set(normalizeDisabledShortcuts(state.library.settings.shortcutsDisabled));
        dirty = false;
        ALL_SHORTCUT_ACTIONS.forEach((action) => renderRow(action.id));
        renderReference();
        showToast('Keyboard shortcuts reset to defaults.');
        setStatus('Reset to defaults. Opening shelf shortcuts are unset.');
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
