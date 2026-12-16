/* Add, rename, recolour, and remove collections. Removing a collection never deletes its items. */

import {
  state,
  api,
  openBaseModal,
  closeBaseModal,
  openConfirm,
  collectionById,
  showToast,
} from './core.js';
import { esc, icon, safeColor, countLabel } from './utils.js';
import { refreshAfterWrite } from './views.js';

/* Keep this list in the same order as COLLECTION_COLORS in server.js. */
const COLLECTION_SWATCHES = [
  { name: 'Clay', hex: '#c98f6f' },
  { name: 'Sage', hex: '#7fa392' },
  { name: 'Ochre', hex: '#c9ab6e' },
  { name: 'Mist', hex: '#86a4b8' },
  { name: 'Mauve', hex: '#b08fa8' },
  { name: 'Storm', hex: '#6f96a3' },
  { name: 'Sand', hex: '#b59d7f' },
  { name: 'Ember', hex: '#b66f55' },
];

export function openCollectionModal(collectionId = null, trigger = null, { onCreated = null } = {}) {
  const existing = collectionId ? collectionById(collectionId) : null;
  if (collectionId && !existing) {
    showToast('That collection no longer exists.');
    return;
  }

  const fallback = COLLECTION_SWATCHES[state.library.collections.length % COLLECTION_SWATCHES.length].hex;
  const selectedColor = existing ? safeColor(existing.color, fallback).toLowerCase() : fallback;
  const swatchMarkup = COLLECTION_SWATCHES
    .map(
      (swatch) => `<label class="swatch" title="${esc(swatch.name)}">
        <input type="radio" name="collection-color" value="${esc(swatch.hex)}"${swatch.hex === selectedColor ? ' checked' : ''} />
        <span class="swatch-dot" style="background:${esc(swatch.hex)}"></span>
        <span class="sr-only">${esc(swatch.name)}</span>
      </label>`
    )
    .join('');

  const html = `<section class="modal sheet-modal collection-modal" role="dialog" aria-modal="true" aria-labelledby="collection-modal-title">
    <header class="sheet-head">
      <div>
        <p class="eyebrow">${existing ? 'Edit collection' : 'Organize'}</p>
        <h2 class="sheet-title" id="collection-modal-title">${existing ? 'Edit collection' : 'New collection'}</h2>
      </div>
      <button type="button" class="icon-btn" data-close-modal aria-label="Close">${icon('close', 18)}</button>
    </header>
    <form id="collection-form" novalidate>
      <div class="sheet-body">
        <label class="field">
          <span class="field-label">Name <span class="req">Required</span></span>
          <input id="collection-name" type="text" maxlength="60" autocomplete="off" placeholder="e.g. Weekend projects" value="${esc(existing?.name || '')}" />
        </label>
        <label class="field">
          <span class="field-label">Description <span class="opt">Optional</span></span>
          <textarea id="collection-desc" rows="3" maxlength="320" placeholder="What belongs here?">${esc(existing?.description || '')}</textarea>
        </label>
        <fieldset class="swatch-field">
          <legend class="field-label">Colour</legend>
          <div class="swatches" role="group" aria-label="Colour presets">${swatchMarkup}</div>
          <div class="color-custom">
            <label class="color-picker" for="collection-color-picker">
              <input id="collection-color-picker" type="color" value="${esc(selectedColor)}" aria-label="Choose any colour" />
              <span>Any colour</span>
            </label>
            <label class="color-hex" for="collection-color-hex">
              <span class="sr-only">Colour hex value</span>
              <input id="collection-color-hex" type="text" value="${esc(selectedColor)}" maxlength="7" autocomplete="off" spellcheck="false" placeholder="#29335c" />
            </label>
            <button type="button" class="link-btn link-btn--muted" id="collection-color-reset">Reset to default</button>
          </div>
        </fieldset>
        <p class="form-error" id="collection-error" role="alert" hidden></p>
      </div>
      <footer class="sheet-foot">
        ${existing ? '<button type="button" class="btn-text-danger" id="collection-delete">Delete collection</button>' : '<span></span>'}
        <div class="foot-actions">
          <button type="button" class="btn btn-outline" data-close-modal>Cancel</button>
          <button type="submit" class="btn btn-accent" id="collection-save">${existing ? 'Save changes' : 'Create collection'}</button>
        </div>
      </footer>
    </form>
  </section>`;

  openBaseModal({
    kind: 'collection',
    html,
    trigger,
    initialFocus: (layer) => {
      const input = layer.querySelector('#collection-name');
      input?.focus();
      input?.select?.();
      return input;
    },
    onReady: (layer, signal, active) => {
      const form = layer.querySelector('#collection-form');
      const nameInput = layer.querySelector('#collection-name');
      const descInput = layer.querySelector('#collection-desc');
      const errorElement = layer.querySelector('#collection-error');
      const saveButton = layer.querySelector('#collection-save');
      const colorPicker = layer.querySelector('#collection-color-picker');
      const colorHex = layer.querySelector('#collection-color-hex');
      const colorRadios = Array.from(form.querySelectorAll('input[name="collection-color"]'));

      const showError = (message, focusElement) => {
        errorElement.textContent = message;
        errorElement.hidden = false;
        focusElement?.focus();
      };

      const normalizeHex = (value) => {
        let hex = String(value || '').trim().toLowerCase();
        if (hex && !hex.startsWith('#')) hex = `#${hex}`;
        return /^#[0-9a-f]{6}$/.test(hex) ? hex : '';
      };
      const syncColor = (hex, { picker = true, hexField = true, radios = true } = {}) => {
        if (!hex) return;
        if (picker) colorPicker.value = hex;
        if (hexField) colorHex.value = hex;
        if (radios) colorRadios.forEach((radio) => { radio.checked = radio.value === hex; });
      };
      colorRadios.forEach((radio) => {
        radio.addEventListener('change', () => { if (radio.checked) syncColor(radio.value, { radios: false }); }, { signal });
      });
      colorPicker.addEventListener('input', () => syncColor(colorPicker.value, { picker: false }));
      colorHex.addEventListener('input', () => {
        const hex = normalizeHex(colorHex.value);
        if (hex) syncColor(hex, { hexField: false });
      });
      colorHex.addEventListener('blur', () => {
        const hex = normalizeHex(colorHex.value);
        if (hex) colorHex.value = hex;
      });
      layer.querySelector('#collection-color-reset')?.addEventListener(
        'click',
        () => syncColor(COLLECTION_SWATCHES[0].hex),
        { signal }
      );

      form.addEventListener(
        'submit',
        async (event) => {
          event.preventDefault();
          if (active.busy) return;
          errorElement.hidden = true;
          const name = nameInput.value.trim();
          if (!name) {
            showError('Give the collection a name.', nameInput);
            return;
          }
          const color = normalizeHex(colorHex.value);
          if (!color) {
            showError('Choose a colour as a 6-digit hex code, like #29335c.', colorHex);
            return;
          }
          const payload = { name, description: descInput.value.trim(), color };
          active.busy = true;
          saveButton.disabled = true;
          const originalLabel = saveButton.textContent;
          saveButton.textContent = 'Saving…';
          let createdCollection = null;
          try {
            if (existing) {
              await api(`/api/collections/${encodeURIComponent(existing.id)}`, { method: 'PATCH', body: payload });
            } else {
              const result = await api('/api/collections', { method: 'POST', body: payload });
              createdCollection = result?.collection || null;
            }
          } catch (error) {
            active.busy = false;
            saveButton.disabled = false;
            saveButton.textContent = originalLabel;
            showError(error?.message || 'Could not save this collection. Try again.');
            return;
          }
          closeBaseModal({ restoreFocus: false });
          let createdAssigned = false;
          if (createdCollection && typeof onCreated === 'function') {
            try {
              createdAssigned = (await onCreated(createdCollection)) === true;
            } catch {
              createdAssigned = false;
            }
          }
          const refreshed = await refreshAfterWrite();
          if (refreshed) {
            showToast(
              existing
                ? 'Collection updated.'
                : createdAssigned
                  ? 'Collection created and assigned to this shelf.'
                  : 'Collection created.'
            );
            if (createdAssigned) {
              document.querySelector('#shelf-stage .shelf-panel-title')?.focus({ preventScroll: true });
            }
          }
        },
        { signal }
      );

      layer.querySelector('#collection-delete')?.addEventListener(
        'click',
        () => {
          if (!existing) return;
          const count = state.library.items.filter((item) => item.collectionId === existing.id).length;
          const name = nameInput.value.trim() || existing.name;
          const bodyHtml = count
            ? `<p>“${esc(name)}” will be removed. ${esc(countLabel(count, 'item'))} will move to <strong>Unsorted</strong>. The items themselves will not be deleted.</p>`
            : `<p>“${esc(name)}” will be removed. It is empty, so no items will change.</p>`;
          openConfirm({
            eyebrow: 'Remove collection',
            title: 'Delete this collection?',
            bodyHtml,
            confirmLabel: 'Delete collection',
            danger: true,
            onConfirm: async () => {
              const result = await api(`/api/collections/${encodeURIComponent(existing.id)}`, {
                method: 'DELETE',
              });
              closeBaseModal({ restoreFocus: false });
              const refreshed = await refreshAfterWrite();
              if (refreshed) {
                showToast(
                  result.moved
                    ? `Collection deleted. ${countLabel(result.moved, 'item')} moved to Unsorted.`
                    : 'Collection deleted.'
                );
              }
            },
          });
        },
        { signal }
      );
    },
  });
}
