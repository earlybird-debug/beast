/* Data & backup: shows where data lives, exports one-file backups, restores, and removes legacy starters. */

import {
  state,
  api,
  loadInfo,
  openBaseModal,
  closeBaseModal,
  openConfirm,
  imageCount,
  showToast,
} from './core.js';
import { esc, icon, countLabel } from './utils.js';
import { refreshAfterWrite } from './views.js';

const BACKUP_APPS = new Set(['beast', 'commonplace']);

export async function openDataModal(trigger = null) {
  if (!state.info) {
    try {
      await loadInfo();
    } catch {
      // The modal still works with the relative paths shown below.
    }
  }

  const { items, collections } = state.library;
  const starterCount = items.filter((item) => item.starter === true).length;
  const shelfCount = (state.library.shelf || []).filter((entry) => entry?.image).length;
  const info = state.info;
  const libraryPath = info?.libraryFile || 'data/library.json';

  const html = `<section class="modal sheet-modal sheet-modal--wide data-modal" role="dialog" aria-modal="true" aria-labelledby="data-title">
    <header class="sheet-head">
      <div>
        <p class="eyebrow">Your data</p>
        <h2 class="sheet-title" id="data-title">Backup &amp; storage</h2>
      </div>
      <button type="button" class="icon-btn" data-close-modal aria-label="Close">${icon('close', 18)}</button>
    </header>
    <div class="sheet-body data-body">
      <p class="modal-lede">Everything stays on this device. Export a backup whenever you like.</p>

      <div class="data-stats">
        <div><strong>${items.length}</strong><span>items</span></div>
        <div><strong>${collections.length}</strong><span>collections</span></div>
        <div><strong>${imageCount()}</strong><span>images</span></div>
      </div>

      <section class="data-block">
        <h3>Where your library lives</h3>
        <p>Items, collections, and opening shelf slots live in <code>data/library.json</code>. Images live in <code>data/uploads/</code>.</p>
        <p class="data-path" title="${esc(libraryPath)}">${esc(libraryPath)}</p>
        <p class="fine">Copy the whole <code>data</code> folder to back up everything, or use Export for a single file.</p>
      </section>

      <section class="data-actions">
        <div class="data-action-row">
          <div>
            <h3>Export a backup</h3>
            <p>One JSON file with all items, collections, opening shelf slots, and images. Keep it anywhere safe.</p>
          </div>
          <a class="btn btn-accent" id="export-backup" href="/api/export" download>${icon('download', 16)} Export backup</a>
        </div>
        <div class="data-action-row">
          <div>
            <h3>Opening shelves</h3>
            <p>${
              shelfCount
                ? `${esc(countLabel(shelfCount, 'shelf'))} ${shelfCount === 1 ? 'has an image' : 'have images'}. Titles, collection links, and panel sizes live in Settings and stay in backups.`
                : 'Five optional shelf shortcuts. Edit their titles, images, and collections in Settings.'
            }</p>
          </div>
          <button type="button" class="btn btn-outline" id="manage-shelf-btn">Edit in Settings</button>
        </div>
        <div class="data-action-row">
          <div>
            <h3>Import a backup</h3>
            <p>Restore from an earlier export. You will see a summary before anything changes.</p>
          </div>
          <button type="button" class="btn btn-outline" id="import-backup-btn">Import backup…</button>
          <input type="file" id="import-file" class="sr-only" accept=".json,application/json" tabindex="-1" />
        </div>
        ${
          starterCount
            ? `<div class="data-action-row">
                <div>
                  <h3>Starter items</h3>
                  <p>${esc(countLabel(starterCount, 'starter item'))} remain from an older import. Remove them when you no longer need examples. Items you have edited are kept.</p>
                </div>
                <button type="button" class="btn btn-outline" id="remove-starters-btn">Remove starters</button>
              </div>`
            : ''
        }
      </section>

      <p class="form-error" id="data-error" role="alert" hidden></p>
      <p class="fine data-footnote">Importing saves a safety copy of your current library in <code>data/backups/</code> first. Backups are plain JSON and stay readable in any text editor.</p>
    </div>
  </section>`;

  openBaseModal({
    kind: 'data',
    html,
    trigger,
    onReady: (layer, signal) => {
      const errorElement = layer.querySelector('#data-error');
      const fileInput = layer.querySelector('#import-file');
      const showError = (message) => {
        errorElement.textContent = message;
        errorElement.hidden = false;
      };
      const clearError = () => {
        errorElement.hidden = true;
        errorElement.textContent = '';
      };

      layer.querySelector('#manage-shelf-btn')?.addEventListener(
        'click',
        async () => {
          const shelfTrigger = document.querySelector('#view .scene-shelf-btn');
          const { openSettingsModal } = await import('./settings.js');
          openSettingsModal(shelfTrigger || trigger || null, { slot: state.shelfSlot ?? 0 });
        },
        { signal }
      );

      layer.querySelector('#export-backup')?.addEventListener(
        'click',
        () => {
          clearError();
          setTimeout(() => showToast('Backup download started. Check your Downloads folder.'), 150);
        },
        { signal }
      );

      layer.querySelector('#import-backup-btn')?.addEventListener(
        'click',
        () => {
          clearError();
          fileInput?.click();
        },
        { signal }
      );

      fileInput?.addEventListener(
        'change',
        async () => {
          const file = fileInput.files?.[0];
          fileInput.value = '';
          if (!file) return;
          clearError();

          let text = '';
          try {
            text = await file.text();
          } catch {
            showError('That file could not be read. Try exporting a fresh backup.');
            return;
          }

          let backup = null;
          try {
            backup = JSON.parse(text);
          } catch {
            showError('That file is not valid JSON, so it is not a beast backup.');
            return;
          }

          if (
            !backup ||
            !BACKUP_APPS.has(backup.app) ||
            backup.version !== 1 ||
            !backup.library ||
            !Array.isArray(backup.library.items) ||
            !Array.isArray(backup.library.collections)
          ) {
            showError('That file is not a beast backup.');
            return;
          }

          const backupItems = backup.library.items.length;
          const backupCollections = backup.library.collections.length;
          const backupImages =
            backup.images && typeof backup.images === 'object' ? Object.keys(backup.images).length : 0;
          const currentItems = state.library.items.length;
          const currentCollections = state.library.collections.length;

          openConfirm({
            eyebrow: 'Import backup',
            title: 'Replace this library?',
            bodyHtml: `<p>The backup holds <strong>${esc(countLabel(backupItems, 'item'))}</strong>, <strong>${esc(countLabel(backupCollections, 'collection'))}</strong>, and ${backupImages} ${backupImages === 1 ? 'image' : 'images'}.</p>
              <p>Importing replaces your current library (${esc(countLabel(currentItems, 'item'))}, ${esc(countLabel(currentCollections, 'collection'))}). A safety copy of your current library is saved in <code>data/backups/</code> first.</p>`,
            confirmLabel: 'Replace library',
            danger: true,
            onConfirm: async () => {
              const result = await api('/api/import', {
                method: 'POST',
                body: text,
                headers: { 'Content-Type': 'application/json' },
              });
              closeBaseModal({ restoreFocus: false });
              const refreshed = await refreshAfterWrite();
              if (refreshed) showToast(`Backup imported: ${countLabel(result.items, 'item')} restored.`);
            },
          });
        },
        { signal }
      );

      layer.querySelector('#remove-starters-btn')?.addEventListener(
        'click',
        () => {
          const count = state.library.items.filter((item) => item.starter === true).length;
          openConfirm({
            eyebrow: 'Starter items',
            title: 'Remove starter items?',
            bodyHtml: `<p>This removes <strong>${esc(countLabel(count, 'starter item'))}</strong> that you have not edited. Items you changed or added are kept.</p>
              <p>This cannot be undone.</p>`,
            confirmLabel: 'Remove starters',
            danger: true,
            onConfirm: async () => {
              const result = await api('/api/starter-items', { method: 'DELETE' });
              closeBaseModal({ restoreFocus: false });
              const refreshed = await refreshAfterWrite();
              if (refreshed) showToast(`${countLabel(result.removed, 'starter item')} removed.`);
            },
          });
        },
        { signal }
      );
    },
  });
}
