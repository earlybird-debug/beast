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

function formatSnapshotBytes(value) {
  const bytes = Number(value) || 0;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatSnapshotTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Unknown time';
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function snapshotCountsLine(counts = {}) {
  const parts = [
    countLabel(counts.items || 0, 'item'),
    countLabel(counts.collections || 0, 'collection'),
    countLabel(counts.launcherEntries || 0, 'game/app'),
  ];
  if (counts.projects) parts.push(countLabel(counts.projects, 'project'));
  if (counts.reminders) parts.push(countLabel(counts.reminders, 'reminder'));
  if (counts.images) parts.push(`${counts.images} ${counts.images === 1 ? 'image' : 'images'}`);
  return parts.join(' · ');
}

function previewChangeParts(change = {}) {
  const parts = [];
  if (change.added) parts.push(`${change.added} added`);
  if (change.removed) parts.push(`${change.removed} removed`);
  if (change.changed) parts.push(`${change.changed} changed`);
  return parts;
}

function snapshotPreviewHtml(preview) {
  const snapshot = preview.snapshot || {};
  const changes = preview.changes || {};
  const lines = [];
  const categories = [
    ['items', 'Items'],
    ['collections', 'Collections'],
    ['projects', 'Projects'],
    ['workflows', 'Workflows'],
    ['deviceProfiles', 'Audio profiles'],
    ['launcherEntries', 'Games & apps'],
    ['reminders', 'Reminders'],
  ];
  for (const [key, label] of categories) {
    const parts = previewChangeParts(changes[key]);
    if (!parts.length) continue;
    const examples = [
      ...(changes[key]?.examples?.added || []).map((name) => `add “${name}”`),
      ...(changes[key]?.examples?.removed || []).map((name) => `remove “${name}”`),
      ...(changes[key]?.examples?.changed || []).map((name) => `change “${name}”`),
    ].slice(0, 3);
    lines.push(`<li><strong>${esc(label)}:</strong> ${esc(parts.join(', '))}${examples.length ? ` <span class="fine">(${esc(examples.join('; '))})</span>` : ''}</li>`);
  }
  if (changes.shelves?.changed) {
    lines.push(`<li><strong>Opening shelves:</strong> ${esc(changes.shelves.changed)} ${changes.shelves.changed === 1 ? 'slot differs' : 'slots differ'}</li>`);
  }
  if (changes.settings?.changed) {
    lines.push('<li><strong>Settings:</strong> saved preferences differ</li>');
  }
  if (changes.images?.added || changes.images?.removed) {
    const parts = [];
    if (changes.images.added) parts.push(`${changes.images.added} image${changes.images.added === 1 ? '' : 's'} added from the snapshot`);
    if (changes.images.removed) parts.push(`${changes.images.removed} current image${changes.images.removed === 1 ? '' : 's'} not in the snapshot`);
    lines.push(`<li><strong>Images:</strong> ${esc(parts.join(', '))}</li>`);
  }
  if (changes.launcherMedia?.added || changes.launcherMedia?.removed) {
    const parts = [];
    if (changes.launcherMedia.added) parts.push(`${changes.launcherMedia.added} added from the snapshot`);
    if (changes.launcherMedia.removed) parts.push(`${changes.launcherMedia.removed} not in the snapshot`);
    lines.push(`<li><strong>Game/app images:</strong> ${esc(parts.join(', '))}</li>`);
  }
  const counts = snapshot.counts || preview.next?.counts || {};
  const countLine = `Snapshot from ${formatSnapshotTime(snapshot.createdAt)}: ${snapshotCountsLine(counts)}.`;
  return `<p>${esc(countLine)}</p>
    <p>Restoring replaces your current data with this snapshot. A safety copy of your current data is saved in <code>data/backups/</code> first.</p>
    ${lines.length ? `<p><strong>What will change</strong></p><ul>${lines.join('')}</ul>` : '<p>No differences found between your current data and this snapshot.</p>'}`;
}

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
            <h3>Automatic snapshots</h3>
            <p>beast saves one complete snapshot at startup each day and keeps the last 7, plus up to 5 manual snapshots. Snapshots include items, images, shelves, projects, workflows, games/apps, reminders, and settings. They stay separate from import safety copies.</p>
          </div>
          <button type="button" class="btn btn-outline" id="snapshot-create-btn">Backup now</button>
        </div>
        <div class="snapshot-block">
          <p class="fine" id="snapshot-summary">Loading snapshots…</p>
          <ul class="device-profile-list snapshot-list" id="snapshot-list" aria-live="polite"></ul>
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

      const snapshotList = layer.querySelector('#snapshot-list');
      const snapshotSummary = layer.querySelector('#snapshot-summary');
      const snapshotCreate = layer.querySelector('#snapshot-create-btn');
      const renderSnapshots = (snapshots) => {
        if (!snapshotList || !snapshotSummary) return;
        snapshotSummary.textContent = snapshots.length
          ? `${snapshots.length} saved ${snapshots.length === 1 ? 'snapshot' : 'snapshots'} in data/backups/snapshots/.`
          : 'No saved snapshots yet. Use Backup now, or wait for the daily startup snapshot.';
        snapshotList.innerHTML = snapshots
          .map(
            (snapshot) => `<li class="device-profile-row" data-snapshot-id="${esc(snapshot.id)}"><div><strong>${esc(formatSnapshotTime(snapshot.createdAt))}</strong><small>${esc(snapshotCountsLine(snapshot.counts))} · ${esc(formatSnapshotBytes(snapshot.sizeBytes))}</small></div><div class="device-profile-actions"><button type="button" class="btn btn-outline btn-small" data-snapshot-preview="${esc(snapshot.id)}">Preview &amp; restore</button></div></li>`
          )
          .join('');
      };
      const loadSnapshots = async () => {
        try {
          const data = await api('/api/snapshots');
          renderSnapshots(Array.isArray(data.snapshots) ? data.snapshots : []);
        } catch (error) {
          if (snapshotSummary) snapshotSummary.textContent = 'Snapshots could not be loaded.';
          showError(error?.message || 'Snapshots could not be loaded.');
        }
      };
      snapshotCreate?.addEventListener(
        'click',
        async () => {
          clearError();
          snapshotCreate.disabled = true;
          try {
            await api('/api/snapshots', { method: 'POST' });
            await loadSnapshots();
            showToast('Snapshot saved.');
          } catch (error) {
            showError(error?.message || 'The snapshot could not be saved.');
          } finally {
            snapshotCreate.disabled = false;
          }
        },
        { signal }
      );
      snapshotList?.addEventListener(
        'click',
        async (event) => {
          const button = event.target instanceof Element ? event.target.closest('[data-snapshot-preview]') : null;
          if (!button) return;
          const id = button.dataset.snapshotPreview;
          if (!id) return;
          clearError();
          button.disabled = true;
          try {
            const preview = await api(`/api/snapshots/${encodeURIComponent(id)}/preview`);
            const snapshot = preview.snapshot || {};
            openConfirm({
              eyebrow: 'Automatic snapshot',
              title: `Restore snapshot from ${formatSnapshotTime(snapshot.createdAt)}?`,
              bodyHtml: snapshotPreviewHtml(preview),
              confirmLabel: 'Restore snapshot',
              danger: true,
              onConfirm: async () => {
                const result = await api(`/api/snapshots/${encodeURIComponent(snapshot.id || id)}/restore`, { method: 'POST' });
                closeBaseModal({ restoreFocus: false });
                const refreshed = await refreshAfterWrite();
                if (refreshed) showToast(`Snapshot restored: ${countLabel(result.items, 'item')} restored.`);
              },
            });
          } catch (error) {
            showError(error?.message || 'That snapshot could not be read.');
          } finally {
            button.disabled = false;
          }
        },
        { signal }
      );
      loadSnapshots();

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
