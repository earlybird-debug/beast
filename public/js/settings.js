/* Settings: opening shelves, panel sizing, motion, label fonts, shortcuts, and the route to Data. */

import {
  state,
  api,
  openBaseModal,
  closeBaseModal,
  collectionById,
  showToast,
  SHELF_DEFAULTS,
  SHELF_LIMITS,
  normalizeAppSettings,
  applyAppPreferences,
  markSettingsWrite,
} from './core.js';
import { esc, icon, pad2, countLabel } from './utils.js';
import { shelfArtMarkup } from './cards.js';
import { hydrateImages } from './covers.js';
import { refreshAfterWrite, selectOptions } from './views.js';
import { prepareImageFile } from './capture-fields.js';
import { openDataModal } from './data.js';
import { LABEL_FONT_GROUPS, labelFontById, normalizeLabelFont } from './fonts.js';
import { appearanceSettingsMarkup, bindAppearanceSettings } from './appearance.js';
import { contextMenuSettingsMarkup, bindContextMenuSettings } from './context-menu.js';
import { appIconSettingsMarkup, bindAppIconSettings } from './app-icon.js';
import { pinterestSettingsMarkup, bindPinterestSettings } from './pinterest.js';
import { shortcutSettingsMarkup, bindShortcutSettings } from './shortcut-settings.js';
import { updaterSettingsMarkup, bindUpdaterSettings } from './updater.js';
import { openOnboarding } from './onboarding.js';

function labelFontMarkup(current) {
  return LABEL_FONT_GROUPS.map(
    (group) => `<div class="font-group">
      <p class="font-group-label">${esc(group.label)}</p>
      <div class="font-options" role="radiogroup" aria-label="${esc(group.label)} label fonts">
        ${group.fonts
          .map((font) => {
            const active = font.id === current;
            return `<label class="font-option${active ? ' is-active' : ''}" style="--font-preview:${esc(font.stack)}">
              <input type="radio" name="settings-label-font" value="${esc(font.id)}" ${active ? 'checked' : ''} />
              <span class="font-option-name">${esc(font.name)}</span>
              <span class="font-option-meta">${esc(font.license)}</span>
            </label>`;
          })
          .join('')}
      </div>
    </div>`
  ).join('');
}

export function openSettingsModal(trigger = null, { slot = null, section = null, discoveryItemId = null } = {}) {
  const settings = normalizeAppSettings(state.library.settings);
  const currentFont = normalizeLabelFont(settings.labelFont);
  const maxShelfHeight = Math.min(
    SHELF_LIMITS.shelfHeight.max,
    Math.max(420, Math.floor((window.innerHeight - 190) / SHELF_LIMITS.shelfHeight.step) * SHELF_LIMITS.shelfHeight.step)
  );
  const collections = state.library.collections;
  const startSlot =
    Number.isInteger(slot) && slot >= 0 && slot < 5 ? slot : Number.isInteger(state.shelfSlot) ? state.shelfSlot : 0;
  const drafts = Array.from({ length: 5 }, (_, index) => {
    const entry = state.library.shelf[index] || {};
    return {
      title: entry.title || '',
      subtitle: entry.subtitle || '',
      collectionId: entry.collectionId || '',
    };
  });
  const collectionOptions = [
    ['', 'Not assigned yet'],
    ...collections.map((collection) => [collection.id, collection.name]),
  ];

  const tabsMarkup = drafts
    .map((draft, index) => {
      const active = index === startSlot;
      const collection = draft.collectionId ? collectionById(draft.collectionId) : null;
      return `<button type="button" class="shelf-settings-tab${active ? ' is-active' : ''}" id="shelf-tab-${index}" role="tab" aria-selected="${active}" aria-controls="shelf-editor-panel" tabindex="${active ? '0' : '-1'}" data-shelf-tab="${index}">
        <span class="shelf-tab-no">${pad2(index + 1)}</span>
        <span class="shelf-tab-name">${esc(collection ? collection.name : 'Not assigned')}</span>
      </button>`;
    })
    .join('');

  const html = `<section class="modal sheet-modal settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title">
    <header class="sheet-head">
      <div>
        <p class="eyebrow">Make it yours</p>
        <h2 class="sheet-title" id="settings-title">Settings</h2>
      </div>
      <button type="button" class="icon-btn" data-close-modal aria-label="Close settings">${icon('close', 18)}</button>
    </header>
    <div class="sheet-body settings-body">
      <div class="settings-search-row"><label class="search-box">${icon('search', 16)}<span class="sr-only">Search settings</span><input id="settings-search" type="search" placeholder="Search settings…" autocomplete="off" spellcheck="false" /></label></div>
      <section class="settings-section" id="settings-shelves" aria-labelledby="settings-shelves-title">
        <div class="settings-section-head">
          <div>
            <p class="eyebrow">01 <span class="eyebrow-slash">/</span> Opening shelves</p>
            <h3 id="settings-shelves-title">Shortcuts to your collections</h3>
          </div>
        </div>
        <p class="settings-lede">Each shelf shows its title over the image and opens the collection you choose. Pick a shelf to edit it.</p>

        <div class="shelf-settings-tabs" role="tablist" aria-label="Choose a shelf to edit">${tabsMarkup}</div>

        <div class="shelf-editor" id="shelf-editor-panel" role="tabpanel" aria-labelledby="shelf-tab-${startSlot}">
          <div class="placeholder-panel shelf-tile shelf-editor-preview" id="settings-shelf-preview" aria-hidden="true"></div>
          <form class="shelf-editor-form" id="settings-shelf-form" novalidate>
            <div class="shelf-editor-grid">
              <label class="field">
                <span class="field-label">Title <span class="opt">Centered on the image</span></span>
                <input id="settings-shelf-title" type="text" maxlength="80" autocomplete="off" placeholder="Shelf ${pad2(startSlot + 1)}" />
              </label>
              <label class="field">
                <span class="field-label">Subtitle <span class="opt">Optional</span></span>
                <input id="settings-shelf-subtitle" type="text" maxlength="140" autocomplete="off" placeholder="A short line under the title" />
              </label>
            </div>
            <label class="field">
              <span class="field-label">Opens collection</span>
              <select id="settings-shelf-collection">${selectOptions(collectionOptions, drafts[startSlot].collectionId)}</select>
              ${
                collections.length
                  ? '<span class="field-help">Leave the title empty to use the collection name.</span>'
                  : '<span class="field-help">No collections yet. Create one in Collections, then assign it here or from the shelf.</span>'
              }
            </label>
            <div class="shelf-image-row">
              <div>
                <span class="field-label">Shelf image</span>
                <p class="field-help" id="settings-shelf-image-status"></p>
              </div>
              <div class="image-actions">
                <button type="button" class="link-btn" id="settings-shelf-image-choose">Add image</button>
                <button type="button" class="link-btn link-btn--muted" id="settings-shelf-image-remove">Remove</button>
              </div>
            </div>
            <p class="form-error" id="settings-shelf-error" role="alert" hidden></p>
            <div class="shelf-editor-actions">
              <span class="foot-note">Title, subtitle, and collection save together.</span>
              <button type="submit" class="btn btn-accent btn-small" id="settings-shelf-save">Save shelf</button>
            </div>
          </form>
        </div>

        <div class="settings-subsection" id="settings-shelf-sizing">
          <div class="settings-subhead">
            <h4>Panel sizing</h4>
            <span class="fine">Saved with this library</span>
          </div>
          <div class="range-grid">
            <label class="range-field" for="settings-shelf-height">
              <span class="range-top"><span class="field-label">Opening shelf panel height</span><output id="settings-height-value" for="settings-shelf-height">${settings.shelfHeight} px</output></span>
              <input id="settings-shelf-height" type="range" min="${SHELF_LIMITS.shelfHeight.min}" max="${maxShelfHeight}" step="${SHELF_LIMITS.shelfHeight.step}" value="${settings.shelfHeight}" />
              <span class="range-ends" aria-hidden="true"><span>${SHELF_LIMITS.shelfHeight.min} px</span><span>${maxShelfHeight} px</span></span>
            </label>
            <label class="field height-number-field" for="settings-shelf-height-number">
              <span class="field-label">Exact height</span>
              <span class="height-number-row"><input id="settings-shelf-height-number" type="number" min="${SHELF_LIMITS.shelfHeight.min}" max="${maxShelfHeight}" step="${SHELF_LIMITS.shelfHeight.step}" value="${settings.shelfHeight}" /> <span class="fine">px</span></span>
            </label>
            <label class="range-field" for="settings-shelf-share">
              <span class="range-top"><span class="field-label">Shelf image width in collection view</span><output id="settings-share-value" for="settings-shelf-share">${settings.shelfShare}%</output></span>
              <input id="settings-shelf-share" type="range" min="${SHELF_LIMITS.shelfShare.min}" max="${SHELF_LIMITS.shelfShare.max}" step="${SHELF_LIMITS.shelfShare.step}" value="${settings.shelfShare}" />
              <span class="range-ends" aria-hidden="true"><span>${SHELF_LIMITS.shelfShare.min}%</span><span>${SHELF_LIMITS.shelfShare.max}%</span></span>
            </label>
          </div>
          <div class="sizing-foot">
            <p class="field-help">The collection contents keep the rest of the width. On narrow screens the same setting changes the shelf image height. Drag a handle on the shelf itself, or focus it and use the arrow keys.</p>
            <button type="button" class="btn btn-quiet btn-small" id="settings-reset-sizing">Reset to default</button>
          </div>
        </div>
      </section>

      ${appearanceSettingsMarkup(settings)}

      <section class="settings-section" id="settings-motion" aria-labelledby="settings-motion-title">
        <div class="settings-section-head">
          <div>
            <p class="eyebrow">03 <span class="eyebrow-slash">/</span> Motion</p>
            <h3 id="settings-motion-title">Calm by default</h3>
          </div>
        </div>
        <label class="switch-row" for="settings-reduce-motion">
          <span class="switch-copy">
            <span class="switch-title">Reduce motion</span>
            <span class="switch-desc">Turn off the shelf expansion and other interface motion. The #000505 canvas and #29335C accent stay the same.</span>
          </span>
          <span class="switch-control">
            <input type="checkbox" id="settings-reduce-motion" role="switch" ${settings.reduceMotion ? 'checked' : ''} />
            <span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span>
          </span>
        </label>
      </section>

      <section class="settings-section" id="settings-tray" aria-labelledby="settings-tray-title">
        <div class="settings-section-head">
          <div>
            <p class="eyebrow">Tray <span class="eyebrow-slash">/</span> Close behavior</p>
            <h3 id="settings-tray-title">When you close the beast window</h3>
          </div>
        </div>
        <label class="switch-row" for="settings-close-to-tray">
          <span class="switch-copy">
            <span class="switch-title">Hide beast in the Windows tray</span>
            <span class="switch-desc">On by default. Closing the window hides beast in the Windows system tray and leaves it running, so reminders and timers stay active. Turn this off to make the close button fully exit beast and stop background work.</span>
          </span>
          <span class="switch-control">
            <input type="checkbox" id="settings-close-to-tray" role="switch" ${settings.closeToTray !== false ? 'checked' : ''} />
            <span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span>
          </span>
        </label>
        <p class="field-help">The tray icon menu has <strong>Open beast</strong>, <strong>Reminders</strong>, and <strong>Quit</strong>. Hidden in the tray still means beast is running. <strong>Quit</strong> fully exits beast and stops its background work, including reminders and timers.</p>
      </section>

      <section class="settings-section" id="settings-fonts" aria-labelledby="settings-fonts-title">
        <div class="settings-section-head">
          <div>
            <p class="eyebrow">04 <span class="eyebrow-slash">/</span> Labels &amp; metadata</p>
            <h3 id="settings-fonts-title">Choose a voice for the small type</h3>
          </div>
          <span class="fine">Current: <b id="settings-font-current">${esc(labelFontById(currentFont).name)}</b></span>
        </div>
        <p class="settings-lede">This font applies to labels, metadata, and small captions only. Display headings, body copy, and action buttons keep their existing type. All fonts are stored on this device.</p>
        <div class="font-preview" aria-label="Live label font preview">
          <p class="font-preview-label">OPTIONAL <span aria-hidden="true">/</span> TITLE <span aria-hidden="true">/</span> LINK <span aria-hidden="true">/</span> SOURCE</p>
          <p class="font-preview-line">Saved on this device · No. 01 / Image · Reviewed · Inbox</p>
        </div>
        <div class="font-picker">${labelFontMarkup(currentFont)}</div>
      </section>

      ${contextMenuSettingsMarkup(settings)}

      ${appIconSettingsMarkup()}

      ${shortcutSettingsMarkup(settings)}

      <section class="settings-section" id="settings-data" aria-labelledby="settings-data-title">
        <div class="settings-section-head">
          <div>
            <p class="eyebrow">09 <span class="eyebrow-slash">/</span> Data &amp; backup</p>
            <h3 id="settings-data-title">Backup, restore, and file locations</h3>
          </div>
        </div>
        <div class="settings-data-row">
          <p class="settings-lede">Export a one-file backup, import an earlier one, or see where your library lives on this device. Backup controls stay in one place.</p>
          <button type="button" class="btn btn-outline" id="settings-open-data">${icon('download', 15)} Open Backup &amp; storage</button>
        </div>
      </section>

      ${pinterestSettingsMarkup()}

      ${updaterSettingsMarkup()}

      <section class="settings-section" id="settings-help" aria-labelledby="settings-help-title">
        <div class="settings-section-head">
          <div>
            <p class="eyebrow">12 <span class="eyebrow-slash">/</span> Help &amp; welcome</p>
            <h3 id="settings-help-title">Show the welcome page again</h3>
          </div>
        </div>
        <div class="settings-data-row">
          <p class="settings-lede">Open the welcome page again for a short note about what beast is and where it is going.</p>
          <button type="button" class="btn btn-outline" id="settings-open-onboarding">${icon('help', 15)} Open welcome page</button>
        </div>
      </section>
    </div>
    <footer class="sheet-foot">
      <p class="foot-note">Settings save to this library on this device.</p>
      <div class="foot-actions">
        <button type="button" class="btn btn-quiet" id="settings-home">${icon('arrowLeft', 15)} Home</button>
        <button type="button" class="btn btn-outline" data-close-modal>Close</button>
      </div>
    </footer>
    <input type="file" class="sr-only" id="settings-shelf-file" accept="image/avif,image/webp,image/png,image/jpeg,image/gif,image/*" tabindex="-1" />
  </section>`;

  openBaseModal({
    kind: 'settings',
    html,
    trigger: trigger || document.querySelector('#main'),
    initialFocus:
      section === 'pinterest'
        ? (layer) => (layer.querySelector('#settings-pinterest-form')?.hidden === false ? layer.querySelector('#settings-pinterest-token') : layer.querySelector('.settings-modal'))
        : '#settings-shelf-title',
    onReady: (layer, signal, active) => {
      let activeSlot = startSlot;
      let busy = false;
      let pendingImageSlot = null;
      let settingsSeq = 0;

      const tabs = Array.from(layer.querySelectorAll('[data-shelf-tab]'));
      const tabsWrap = layer.querySelector('.shelf-settings-tabs');
      const editorPanel = layer.querySelector('#shelf-editor-panel');
      const preview = layer.querySelector('#settings-shelf-preview');
      const form = layer.querySelector('#settings-shelf-form');
      const titleInput = layer.querySelector('#settings-shelf-title');
      const subtitleInput = layer.querySelector('#settings-shelf-subtitle');
      const collectionSelect = layer.querySelector('#settings-shelf-collection');
      const imageStatus = layer.querySelector('#settings-shelf-image-status');
      const chooseButton = layer.querySelector('#settings-shelf-image-choose');
      const removeButton = layer.querySelector('#settings-shelf-image-remove');
      const saveButton = layer.querySelector('#settings-shelf-save');
      const errorElement = layer.querySelector('#settings-shelf-error');
      const fileInput = layer.querySelector('#settings-shelf-file');
      const heightInput = layer.querySelector('#settings-shelf-height');
      const heightNumber = layer.querySelector('#settings-shelf-height-number');
      const shareInput = layer.querySelector('#settings-shelf-share');
      const heightValue = layer.querySelector('#settings-height-value');
      const shareValue = layer.querySelector('#settings-share-value');
      const resetSizing = layer.querySelector('#settings-reset-sizing');
      const motionInput = layer.querySelector('#settings-reduce-motion');
      const trayInput = layer.querySelector('#settings-close-to-tray');
      const fontRadios = Array.from(layer.querySelectorAll('input[name="settings-label-font"]'));
      const fontCurrent = layer.querySelector('#settings-font-current');
      let fontSeq = 0;

      const showShelfError = (message) => {
        errorElement.textContent = message;
        errorElement.hidden = !message;
      };

      const updateTabLabels = () => {
        tabs.forEach((tab, index) => {
          const collection = drafts[index].collectionId ? collectionById(drafts[index].collectionId) : null;
          const label = tab.querySelector('.shelf-tab-name');
          if (label) label.textContent = collection ? collection.name : 'Not assigned';
          tab.classList.toggle('is-unassigned', !collection);
        });
      };

      const renderPreview = () => {
        const draft = drafts[activeSlot];
        const entry = {
          title: draft.title,
          subtitle: draft.subtitle,
          collectionId: draft.collectionId || null,
          image: state.library.shelf[activeSlot]?.image || null,
        };
        const collection = draft.collectionId ? collectionById(draft.collectionId) : null;
        preview.className = `placeholder-panel shelf-tile shelf-editor-preview ${
          entry.image ? 'placeholder-panel--filled' : 'placeholder-panel--slot'
        }${collection ? '' : ' is-unassigned'}`;
        preview.dataset.pattern = String(activeSlot % 4);
        preview.innerHTML = shelfArtMarkup(entry, activeSlot);
        hydrateImages(preview);
      };

      const loadEditor = ({ focus = false } = {}) => {
        const draft = drafts[activeSlot];
        const entry = state.library.shelf[activeSlot] || {};
        tabs.forEach((tab, index) => {
          const active = index === activeSlot;
          tab.classList.toggle('is-active', active);
          tab.setAttribute('aria-selected', String(active));
          tab.tabIndex = active ? 0 : -1;
        });
        editorPanel.setAttribute('aria-labelledby', `shelf-tab-${activeSlot}`);
        titleInput.value = draft.title;
        titleInput.placeholder = collectionById(draft.collectionId)?.name || `Shelf ${pad2(activeSlot + 1)}`;
        subtitleInput.value = draft.subtitle;
        collectionSelect.value = draft.collectionId || '';
        imageStatus.textContent = entry.image
          ? 'Custom image set. It is cropped to fill the shelf.'
          : 'No image yet — the shelf uses a neutral panel.';
        chooseButton.textContent = entry.image ? 'Choose image' : 'Add image';
        removeButton.hidden = !entry.image;
        removeButton.disabled = false;
        showShelfError('');
        updateTabLabels();
        renderPreview();
        if (focus) tabs[activeSlot]?.focus({ preventScroll: true });
      };

      const activateSlot = (index) => {
        if (busy || index === activeSlot || !Number.isInteger(index) || index < 0 || index > 4) return;
        activeSlot = index;
        loadEditor();
      };

      tabsWrap.addEventListener(
        'click',
        (event) => {
          const tab = event.target instanceof Element ? event.target.closest('[data-shelf-tab]') : null;
          if (tab) activateSlot(Number(tab.dataset.shelfTab));
        },
        { signal }
      );
      tabsWrap.addEventListener(
        'keydown',
        (event) => {
          const current = tabs.indexOf(document.activeElement);
          if (current < 0) return;
          let next = current;
          if (event.key === 'ArrowRight') next = (current + 1) % tabs.length;
          else if (event.key === 'ArrowLeft') next = (current - 1 + tabs.length) % tabs.length;
          else if (event.key === 'Home') next = 0;
          else if (event.key === 'End') next = tabs.length - 1;
          else return;
          event.preventDefault();
          if (busy) return;
          activeSlot = next;
          loadEditor({ focus: true });
        },
        { signal }
      );

      titleInput.addEventListener(
        'input',
        () => {
          drafts[activeSlot].title = titleInput.value;
          renderPreview();
        },
        { signal }
      );
      subtitleInput.addEventListener(
        'input',
        () => {
          drafts[activeSlot].subtitle = subtitleInput.value;
          renderPreview();
        },
        { signal }
      );
      collectionSelect.addEventListener(
        'change',
        () => {
          drafts[activeSlot].collectionId = collectionSelect.value;
          titleInput.placeholder = collectionById(collectionSelect.value)?.name || `Shelf ${pad2(activeSlot + 1)}`;
          updateTabLabels();
          renderPreview();
        },
        { signal }
      );

      form.addEventListener(
        'submit',
        async (event) => {
          event.preventDefault();
          if (busy) return;
          const slot = activeSlot;
          const draft = drafts[slot];
          const payload = {
            title: draft.title.trim(),
            subtitle: draft.subtitle.trim(),
            collectionId: draft.collectionId || null,
          };
          busy = true;
          active.busy = true;
          saveButton.disabled = true;
          chooseButton.disabled = true;
          removeButton.disabled = true;
          showShelfError('');
          const originalLabel = saveButton.textContent;
          saveButton.textContent = 'Saving…';
          const open = () => state.modal === active;
          try {
            const data = await api(`/api/shelf/${slot}`, { method: 'PATCH', body: payload });
            if (data?.shelf) state.library.shelf = data.shelf;
            const saved = data?.entry || data?.shelf?.[slot] || payload;
            drafts[slot] = {
              title: saved.title || '',
              subtitle: saved.subtitle || '',
              collectionId: saved.collectionId || '',
            };
            await refreshAfterWrite();
            if (open()) {
              if (activeSlot === slot) loadEditor();
              updateTabLabels();
              showToast(`Shelf ${pad2(slot + 1)} saved.`);
            }
          } catch (error) {
            if (open()) showShelfError(error?.message || 'Could not save this shelf. Try again.');
          } finally {
            busy = false;
            if (open()) {
              active.busy = false;
              saveButton.disabled = false;
              saveButton.textContent = originalLabel;
              chooseButton.disabled = false;
              removeButton.disabled = !(state.library.shelf[activeSlot]?.image);
            }
          }
        },
        { signal }
      );

      chooseButton.addEventListener(
        'click',
        () => {
          if (busy) return;
          pendingImageSlot = activeSlot;
          fileInput.value = '';
          fileInput.click();
        },
        { signal }
      );

      fileInput.addEventListener(
        'change',
        async () => {
          const file = fileInput.files?.[0];
          const slot = pendingImageSlot;
          pendingImageSlot = null;
          fileInput.value = '';
          if (!file || slot === null || busy) return;
          busy = true;
          active.busy = true;
          saveButton.disabled = true;
          chooseButton.disabled = true;
          removeButton.disabled = true;
          showShelfError('');
          imageStatus.textContent = 'Uploading image…';
          const open = () => state.modal === active;
          try {
            const prepared = await prepareImageFile(file);
            const uploaded = await api('/api/upload', {
              method: 'POST',
              body: prepared,
              headers: { 'Content-Type': prepared.type || 'image/jpeg' },
            });
            if (!uploaded?.image) throw new Error('The image could not be uploaded.');
            await api(`/api/shelf/${slot}`, { method: 'PUT', body: { image: uploaded.image } });
            await refreshAfterWrite();
            if (open()) {
              if (activeSlot === slot) loadEditor();
              showToast(`Image set on shelf ${pad2(slot + 1)}.`);
            }
          } catch (error) {
            if (open()) {
              showShelfError(error?.message || 'That image could not be added to the shelf.');
              if (activeSlot === slot) {
                imageStatus.textContent = state.library.shelf[slot]?.image
                  ? 'Custom image set. It is cropped to fill the shelf.'
                  : 'No image yet — the shelf uses a neutral panel.';
              }
            }
          } finally {
            busy = false;
            if (open()) {
              active.busy = false;
              saveButton.disabled = false;
              chooseButton.disabled = false;
              removeButton.disabled = !(state.library.shelf[activeSlot]?.image);
            }
          }
        },
        { signal }
      );

      removeButton.addEventListener(
        'click',
        async () => {
          if (busy) return;
          const slot = activeSlot;
          if (!state.library.shelf[slot]?.image) return;
          busy = true;
          active.busy = true;
          saveButton.disabled = true;
          chooseButton.disabled = true;
          removeButton.disabled = true;
          showShelfError('');
          const open = () => state.modal === active;
          try {
            await api(`/api/shelf/${slot}`, { method: 'DELETE' });
            await refreshAfterWrite();
            if (open()) {
              if (activeSlot === slot) loadEditor();
              showToast(`Image removed from shelf ${pad2(slot + 1)}.`);
            }
          } catch (error) {
            if (open()) showShelfError(error?.message || 'That shelf image could not be removed.');
          } finally {
            busy = false;
            if (open()) {
              active.busy = false;
              saveButton.disabled = false;
              chooseButton.disabled = false;
              removeButton.disabled = !(state.library.shelf[activeSlot]?.image);
            }
          }
        },
        { signal }
      );

      /* Panel sizing */
      const syncSizingUi = () => {
        const current = normalizeAppSettings(state.library.settings);
        heightInput.value = String(current.shelfHeight);
        if (heightNumber) heightNumber.value = String(current.shelfHeight);
        shareInput.value = String(current.shelfShare);
        heightValue.textContent = `${current.shelfHeight} px`;
        shareValue.textContent = `${current.shelfShare}%`;
      };

      const persistSizing = async (patch, successMessage = '') => {
        const sequence = ++settingsSeq;
        markSettingsWrite();
        try {
          const data = await api('/api/settings', { method: 'PATCH', body: patch });
          if (sequence !== settingsSeq) return true;
          state.library.settings = normalizeAppSettings(data.settings);
          markSettingsWrite();
          applyAppPreferences();
          syncSizingUi();
          if (successMessage) showToast(successMessage);
          return true;
        } catch (error) {
          if (sequence !== settingsSeq) return false;
          showToast(error?.message || 'Could not save the panel size.');
          await refreshAfterWrite();
          syncSizingUi();
          return false;
        }
      };

      heightInput.addEventListener(
        'input',
        () => {
          state.library.settings.shelfHeight = Number(heightInput.value);
          applyAppPreferences();
          heightValue.textContent = `${heightInput.value} px`;
          if (heightNumber) heightNumber.value = heightInput.value;
        },
        { signal }
      );
      heightInput.addEventListener(
        'change',
        () => persistSizing({ shelfHeight: Number(heightInput.value) }),
        { signal }
      );
      heightNumber?.addEventListener(
        'input',
        () => {
          const value = Number(heightNumber.value);
          if (!Number.isFinite(value)) return;
          const clamped = Math.round(Math.min(maxShelfHeight, Math.max(SHELF_LIMITS.shelfHeight.min, value)) / SHELF_LIMITS.shelfHeight.step) * SHELF_LIMITS.shelfHeight.step;
          state.library.settings.shelfHeight = clamped;
          applyAppPreferences();
          heightInput.value = String(clamped);
          heightValue.textContent = `${clamped} px`;
        },
        { signal }
      );
      heightNumber?.addEventListener(
        'change',
        () => {
          const raw = Number(heightNumber.value);
          const fallback = normalizeAppSettings(state.library.settings).shelfHeight;
          const value = Math.round(Math.min(maxShelfHeight, Math.max(SHELF_LIMITS.shelfHeight.min, Number.isFinite(raw) ? raw : fallback)) / SHELF_LIMITS.shelfHeight.step) * SHELF_LIMITS.shelfHeight.step;
          heightNumber.value = String(value);
          heightInput.value = String(value);
          heightValue.textContent = `${value} px`;
          state.library.settings.shelfHeight = value;
          applyAppPreferences();
          persistSizing({ shelfHeight: value });
        },
        { signal }
      );
      shareInput.addEventListener(
        'input',
        () => {
          state.library.settings.shelfShare = Number(shareInput.value);
          applyAppPreferences();
          shareValue.textContent = `${shareInput.value}%`;
        },
        { signal }
      );
      shareInput.addEventListener(
        'change',
        () => persistSizing({ shelfShare: Number(shareInput.value) }),
        { signal }
      );
      resetSizing.addEventListener(
        'click',
        async () => {
          resetSizing.disabled = true;
          const ok = await persistSizing(
            { shelfHeight: SHELF_DEFAULTS.shelfHeight, shelfShare: SHELF_DEFAULTS.shelfShare },
            'Panel sizes reset to default.'
          );
          resetSizing.disabled = false;
          if (ok) syncSizingUi();
        },
        { signal }
      );

      /* Label + metadata font */
      fontRadios.forEach((radio) => {
        radio.addEventListener(
          'change',
          async () => {
            if (!radio.checked) return;
            const id = normalizeLabelFont(radio.value);
            const sequence = ++fontSeq;
            state.library.settings = normalizeAppSettings({ ...state.library.settings, labelFont: id });
            applyAppPreferences();
            layer.querySelectorAll('.font-option').forEach((option) => {
              const input = option.querySelector('input');
              option.classList.toggle('is-active', input?.value === id);
            });
            if (fontCurrent) fontCurrent.textContent = labelFontById(id).name;
            fontRadios.forEach((input) => {
              input.disabled = true;
            });
            markSettingsWrite();
            try {
              const data = await api('/api/settings', { method: 'PATCH', body: { labelFont: id } });
              if (sequence !== fontSeq) return;
              state.library.settings = normalizeAppSettings(data.settings);
              markSettingsWrite();
              applyAppPreferences();
              showToast(`Label font set to ${labelFontById(id).name}.`);
            } catch (error) {
              if (sequence !== fontSeq) return;
              showToast(error?.message || 'Could not save the label font.');
              await refreshAfterWrite();
              if (fontCurrent) fontCurrent.textContent = labelFontById(normalizeAppSettings(state.library.settings).labelFont).name;
            } finally {
              if (state.modal === active) {
                fontRadios.forEach((input) => {
                  input.disabled = false;
                });
              }
            }
          },
          { signal }
        );
      });

      layer.querySelector('#settings-home')?.addEventListener(
        'click',
        () => {
          if (busy || active.busy) return;
          closeBaseModal({ restoreFocus: false });
          if (location.hash === '#/home') window.dispatchEvent(new HashChangeEvent('hashchange'));
          else location.hash = '#/home';
        },
        { signal }
      );

      /* Motion */
      motionInput.addEventListener(
        'change',
        async () => {
          const next = motionInput.checked;
          motionInput.disabled = true;
          markSettingsWrite();
          try {
            const data = await api('/api/settings', { method: 'PATCH', body: { reduceMotion: next } });
            state.library.settings = normalizeAppSettings(data.settings);
            markSettingsWrite();
            applyAppPreferences();
            showToast(next ? 'Reduced motion on.' : 'Reduced motion off.');
          } catch (error) {
            motionInput.checked = !next;
            showToast(error?.message || 'Could not change the motion setting.');
          } finally {
            motionInput.disabled = false;
          }
        },
        { signal }
      );

      /* Windows tray close behavior */
      trayInput?.addEventListener(
        'change',
        async () => {
          const next = trayInput.checked;
          trayInput.disabled = true;
          markSettingsWrite();
          try {
            const data = await api('/api/settings', { method: 'PATCH', body: { closeToTray: next } });
            state.library.settings = normalizeAppSettings(data.settings);
            markSettingsWrite();
            applyAppPreferences();
            showToast(
              next
                ? 'Closing the window will hide beast in the Windows tray while reminders stay active.'
                : 'Closing the window will fully exit beast and stop its background work.'
            );
          } catch (error) {
            trayInput.checked = !next;
            showToast(error?.message || 'Could not change the tray setting.');
          } finally {
            trayInput.disabled = false;
          }
        },
        { signal }
      );

      /* Route to the existing Data & backup dialog */
      layer.querySelector('#settings-open-data')?.addEventListener(
        'click',
        () => {
          if (busy || active.busy) return;
          const dataTrigger = document.querySelector('.top-data-btn') || trigger || null;
          closeBaseModal({ restoreFocus: false });
          openDataModal(dataTrigger);
        },
        { signal }
      );

      bindAppearanceSettings(layer, signal, active);
      bindContextMenuSettings(layer, signal, active);
      bindAppIconSettings(layer, signal);
      bindShortcutSettings(layer, signal, active);
      bindPinterestSettings(layer, signal, { focusOnLoad: section === 'pinterest', discoveryItemId, trigger });
      bindUpdaterSettings(layer, signal, active);
      layer.querySelector('#settings-open-onboarding')?.addEventListener(
        'click',
        () => {
          if (busy || active.busy) return;
          closeBaseModal({ restoreFocus: false });
          openOnboarding({ trigger: document.querySelector('.top-help-btn') || trigger || null });
        },
        { signal }
      );

      const search = layer.querySelector('#settings-search');
      search?.addEventListener(
        'input',
        () => {
          const query = search.value.trim().toLowerCase();
          layer.querySelectorAll('.settings-section').forEach((section) => {
            section.hidden = Boolean(query) && !section.textContent.toLowerCase().includes(query);
          });
        },
        { signal }
      );

      loadEditor();
      if (section === 'pinterest') {
        const target = layer.querySelector('#settings-pinterest');
        if (target) {
          requestAnimationFrame(() => {
            target.scrollIntoView({ block: 'start' });
            const tokenField = layer.querySelector('#settings-pinterest-token');
            if (state.modal === active && tokenField && layer.querySelector('#settings-pinterest-form')?.hidden === false) {
              tokenField.focus({ preventScroll: true });
            }
          });
        }
      }
    },
  });
}
