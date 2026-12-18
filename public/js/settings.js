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
import { esc, icon, pad2, countLabel, localImageSrc } from './utils.js';
import { shelfArtMarkup, shelfDisplayTitle } from './cards.js';
import { openCoverAdjuster } from './cover-adjust.js';
import { hydrateImages } from './covers.js';
import { refreshAfterWrite, selectOptions } from './views.js';
import { prepareImageFile } from './capture-fields.js';
import { openDataModal } from './data.js';
import { LABEL_FONT_GROUPS, labelFontById, normalizeLabelFont } from './fonts.js';
import { appearanceSettingsMarkup, bindAppearanceSettings } from './appearance.js';
import { navigationSettingsMarkup, bindNavigationSettings } from './navigation.js';
import { contextMenuSettingsMarkup, bindContextMenuSettings } from './context-menu.js';
import { appIconSettingsMarkup, bindAppIconSettings } from './app-icon.js';
import { pinterestSettingsMarkup, bindPinterestSettings } from './pinterest.js';
import { shortcutSettingsMarkup, bindShortcutSettings } from './shortcut-settings.js';
import { updaterSettingsMarkup, bindUpdaterSettings } from './updater.js';
import { steamSettingsMarkup, bindSteamSettings } from './steam.js';
import { spotifySettingsMarkup, bindSpotifySettings } from './spotify.js';
import {
  modulesSettingsMarkup,
  globalShortcutsSettingsMarkup,
  privacySettingsMarkup,
  bindModulesSettings,
  bindGlobalShortcutSettings,
  bindPrivacySettings,
} from './settings-extra.js';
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

const SETTINGS_PAGES = [
  {
    id: 'shelves',
    label: 'Opening shelves',
    hint: 'Images & tiles',
    icon: 'collections',
    sections: ['settings-shelves'],
  },
  {
    id: 'appearance',
    label: 'Appearance',
    hint: 'Colors, motion & fonts',
    icon: 'sparkle',
    sections: ['settings-appearance', 'settings-layout', 'settings-motion', 'settings-fonts', 'settings-app-icon'],
  },
  {
    id: 'navigation',
    label: 'Navigation',
    hint: 'Bars & page order',
    icon: 'layers',
    sections: ['settings-navigation'],
  },
  {
    id: 'modules',
    label: 'Modules & Home',
    hint: 'What beast shows',
    icon: 'grid',
    sections: ['settings-modules'],
  },
  {
    id: 'shortcuts',
    label: 'Shortcuts & menus',
    hint: 'Keys, clicks & right-click',
    icon: 'keyboard',
    sections: ['settings-shortcuts', 'settings-global-shortcuts', 'settings-context-menus'],
  },
  {
    id: 'integrations',
    label: 'Integrations',
    hint: 'Steam, Pinterest & Listening',
    icon: 'link',
    sections: ['settings-integrations', 'settings-spotify', 'settings-pinterest'],
  },
  {
    id: 'data',
    label: 'Data & privacy',
    hint: 'Backups, safety & tray',
    icon: 'shield',
    sections: ['settings-data', 'settings-privacy', 'settings-tray'],
  },
  {
    id: 'updates',
    label: 'Updates & help',
    hint: 'Build & Help pages',
    icon: 'help',
    sections: ['settings-updates', 'settings-help'],
  },
];

const SETTINGS_SECTION_PAGE = Object.fromEntries(
  SETTINGS_PAGES.flatMap((page) => page.sections.map((sectionId) => [sectionId, page.id]))
);

const SETTINGS_SECTION_ALIASES = {
  suites: 'settings-shelves',
  shelves: 'settings-shelves',
  appearance: 'settings-appearance',
  layout: 'settings-layout',
  navigation: 'settings-navigation',
  nav: 'settings-navigation',
  motion: 'settings-motion',
  tray: 'settings-tray',
  fonts: 'settings-fonts',
  appIcon: 'settings-app-icon',
  'app-icon': 'settings-app-icon',
  shortcuts: 'settings-global-shortcuts',
  modules: 'settings-modules',
  integrations: 'settings-integrations',
  steam: 'settings-integrations',
  spotify: 'settings-spotify',
  privacy: 'settings-privacy',
  data: 'settings-data',
  pinterest: 'settings-pinterest',
  updates: 'settings-updates',
  help: 'settings-help',
};

function resolveSettingsSectionId(section) {
  if (!section) return '';
  if (SETTINGS_SECTION_PAGE[section]) return section;
  return SETTINGS_SECTION_ALIASES[section] || `settings-${section}`;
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
  const initialSectionId = section ? resolveSettingsSectionId(section) : '';
  const initialPage = (initialSectionId && SETTINGS_SECTION_PAGE[initialSectionId]) || 'shelves';
  const pagesMarkup = SETTINGS_PAGES.map((page) => {
    const active = page.id === initialPage;
    return `<button type="button" class="settings-page-tab${active ? ' is-active' : ''}" id="settings-page-tab-${page.id}" role="tab" aria-selected="${active}" aria-controls="settings-page-${page.id}" tabindex="${active ? '0' : '-1'}" data-settings-page-tab="${page.id}">
      <span class="settings-page-icon">${icon(page.icon, 16)}</span>
      <span class="settings-page-copy"><span class="settings-page-name">${esc(page.label)}</span><span class="settings-page-hint">${esc(page.hint)}</span></span>
      <span class="settings-page-match" data-page-match="${page.id}" hidden></span>
    </button>`;
  }).join('');
  const pagesContentMarkup = SETTINGS_PAGES.map((page) => {
    const active = page.id === initialPage;
    return `<div class="settings-page" id="settings-page-${page.id}" data-settings-page="${page.id}" role="tabpanel" aria-labelledby="settings-page-tab-${page.id}"${active ? '' : ' hidden'}>
      <p class="settings-search-page-label" hidden></p>
    </div>`;
  }).join('');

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
      <div class="settings-shell" data-settings-shell data-settings-page="${initialPage}">
        <nav class="settings-pages" role="tablist" aria-label="Settings pages" aria-orientation="vertical">${pagesMarkup}</nav>
        <div class="settings-pages-content">
          <div class="settings-search-row">
            <label class="search-box">${icon('search', 16)}<span class="sr-only">Search settings</span><input id="settings-search" type="search" placeholder="Search settings…" autocomplete="off" spellcheck="false" /></label>
            <button type="button" class="settings-search-clear" id="settings-search-clear" hidden>Clear</button>
          </div>
          <p class="settings-search-note" id="settings-search-note" role="status" hidden></p>
          ${pagesContentMarkup}
        </div>
      </div>
      <div id="settings-section-pool" hidden>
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
                <button type="button" class="link-btn" id="settings-shelf-image-adjust" hidden>Adjust cover</button>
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

      ${navigationSettingsMarkup(settings)}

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
        <p class="field-help">Closing the window with <strong>X</strong> hides Beast in the tray, so it keeps running. Choosing <strong>Quit</strong> in the tray menu fully exits Beast and stops its background work, including reminders and timers. Opening Beast again from the tray (<strong>Open Beast</strong>), Start Menu, or Windows Search brings the existing window back.</p>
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

      ${modulesSettingsMarkup(settings)}

      ${globalShortcutsSettingsMarkup(settings)}

      ${steamSettingsMarkup()}

      ${spotifySettingsMarkup()}

      ${privacySettingsMarkup(settings)}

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
            <h3 id="settings-help-title">Open the Help pages again</h3>
          </div>
        </div>
        <div class="settings-data-row">
          <p class="settings-lede">Reopen the welcome note and the short tour of Capture, shelves, Inbox &amp; Library, Games &amp; Apps, and settings. Six pages in all.</p>
          <button type="button" class="btn btn-outline" id="settings-open-onboarding">${icon('help', 15)} Open Help pages</button>
        </div>
      </section>
      </div>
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
        : initialPage !== 'shelves'
          ? (layer) => layer.querySelector(`#settings-page-tab-${initialPage}`) || layer.querySelector('.settings-modal')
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
      const adjustButton = layer.querySelector('#settings-shelf-image-adjust');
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

      /* Settings pages: move every existing section into its page, then wire the rail and search. */
      const pagesContent = layer.querySelector('.settings-pages-content');
      const sectionPool = layer.querySelector('#settings-section-pool');
      const pageTabs = Array.from(layer.querySelectorAll('[data-settings-page-tab]'));
      const pages = Array.from(layer.querySelectorAll('.settings-page'));
      const searchInput = layer.querySelector('#settings-search');
      const searchClear = layer.querySelector('#settings-search-clear');
      const searchNote = layer.querySelector('#settings-search-note');
      let activePage = initialPage;
      const pageById = (pageId) => pages.find((page) => page.dataset.settingsPage === pageId) || null;
      const pageInfoById = (pageId) => SETTINGS_PAGES.find((page) => page.id === pageId) || null;

      if (sectionPool) {
        for (const page of SETTINGS_PAGES) {
          const pageElement = pageById(page.id);
          if (!pageElement) continue;
          for (const sectionId of page.sections) {
            const sectionElement = sectionPool.querySelector(`#${CSS.escape(sectionId)}`);
            if (sectionElement) pageElement.appendChild(sectionElement);
          }
        }
        sectionPool.remove();
      }

      const resetSearchMarks = () => {
        pages.forEach((page) => {
          const label = page.querySelector('.settings-search-page-label');
          if (label) {
            label.hidden = true;
            label.textContent = '';
          }
          page.querySelectorAll('.settings-section').forEach((section) => {
            section.hidden = false;
          });
        });
        layer.querySelectorAll('[data-page-match]').forEach((badge) => {
          badge.hidden = true;
          badge.textContent = '';
        });
        pageTabs.forEach((tab) => tab.classList.remove('has-matches'));
      };

      const showPage = (pageId, { focusTab = false, scroll = true } = {}) => {
        const nextPage = pageById(pageId) ? pageId : 'shelves';
        activePage = nextPage;
        pagesContent.classList.remove('is-searching');
        if (searchNote) searchNote.hidden = true;
        resetSearchMarks();
        pageTabs.forEach((tab) => {
          const on = tab.dataset.settingsPageTab === nextPage;
          tab.classList.toggle('is-active', on);
          tab.setAttribute('aria-selected', String(on));
          tab.tabIndex = on ? 0 : -1;
        });
        pages.forEach((page) => {
          page.hidden = page.dataset.settingsPage !== nextPage;
        });
        layer.querySelector('.settings-shell')?.setAttribute('data-settings-page', nextPage);
        layer.querySelector('.settings-modal')?.setAttribute('data-settings-page', nextPage);
        pagesContent.scrollTop = 0;
        if (focusTab) pageTabs.find((tab) => tab.dataset.settingsPageTab === nextPage)?.focus({ preventScroll: true });
        if (scroll) {
          const pageElement = pageById(nextPage);
          if (pageElement) pageElement.scrollTop = 0;
        }
      };

      const runSearch = () => {
        const raw = searchInput?.value.trim() || '';
        const query = raw.toLowerCase();
        if (searchClear) searchClear.hidden = !raw;
        if (!query) {
          showPage(activePage, { scroll: false });
          return;
        }
        pagesContent.classList.add('is-searching');
        if (searchNote) searchNote.hidden = false;
        pageTabs.forEach((tab) => {
          const on = tab.dataset.settingsPageTab === activePage;
          tab.classList.remove('is-active', 'has-matches');
          tab.setAttribute('aria-selected', 'false');
          tab.tabIndex = on ? 0 : -1;
        });
        let total = 0;
        let matchedPageCount = 0;
        pages.forEach((page) => {
          let matches = 0;
          page.querySelectorAll('.settings-section').forEach((section) => {
            const match = section.textContent.toLowerCase().includes(query);
            section.hidden = !match;
            if (match) matches += 1;
          });
          const pageInfo = pageInfoById(page.dataset.settingsPage);
          const label = page.querySelector('.settings-search-page-label');
          if (label) {
            label.hidden = matches === 0;
            label.textContent = matches
              ? `${pageInfo?.label || 'Settings'} · ${matches} ${matches === 1 ? 'match' : 'matches'}`
              : '';
          }
          const badge = layer.querySelector(`[data-page-match="${page.dataset.settingsPage}"]`);
          if (badge) {
            badge.hidden = matches === 0;
            badge.textContent = String(matches);
          }
          if (matches > 0) {
            pageTabs.find((tab) => tab.dataset.settingsPageTab === page.dataset.settingsPage)?.classList.add('has-matches');
          }
          page.hidden = matches === 0;
          if (matches > 0) {
            total += matches;
            matchedPageCount += 1;
          }
        });
        if (searchNote) {
          searchNote.textContent = total
            ? `${total} ${total === 1 ? 'setting' : 'settings'} on ${matchedPageCount} ${matchedPageCount === 1 ? 'page' : 'pages'} match “${raw}”.`
            : `No settings match “${raw}”.`;
        }
        pagesContent.scrollTop = 0;
      };

      pageTabs.forEach((tab, index) => {
        tab.addEventListener(
          'click',
          () => {
            if (searchInput?.value) {
              searchInput.value = '';
              if (searchClear) searchClear.hidden = true;
            }
            showPage(tab.dataset.settingsPageTab);
          },
          { signal }
        );
        tab.addEventListener(
          'keydown',
          (event) => {
            if (!['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            let nextIndex = index;
            if (event.key === 'Home') nextIndex = 0;
            else if (event.key === 'End') nextIndex = pageTabs.length - 1;
            else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') nextIndex = (index + 1) % pageTabs.length;
            else nextIndex = (index - 1 + pageTabs.length) % pageTabs.length;
            const nextTab = pageTabs[nextIndex];
            if (searchInput?.value) {
              searchInput.value = '';
              if (searchClear) searchClear.hidden = true;
            }
            showPage(nextTab.dataset.settingsPageTab, { focusTab: true });
          },
          { signal }
        );
      });

      searchInput?.addEventListener('input', runSearch, { signal });
      searchInput?.addEventListener(
        'keydown',
        (event) => {
          if (event.key === 'Escape' && searchInput.value) {
            event.preventDefault();
            event.stopPropagation();
            searchInput.value = '';
            if (searchClear) searchClear.hidden = true;
            showPage(activePage, { scroll: false });
            searchInput.focus();
          }
        },
        { signal }
      );
      searchClear?.addEventListener(
        'click',
        () => {
          if (!searchInput) return;
          searchInput.value = '';
          searchClear.hidden = true;
          showPage(activePage, { scroll: false });
          searchInput.focus();
        },
        { signal }
      );

      showPage(initialPage, { scroll: false });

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
          coverCrop: state.library.shelf[activeSlot]?.coverCrop || null,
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
          ? 'Custom image set. The original image is kept; adjust its cover position any time.'
          : 'No image yet — the shelf uses a neutral panel.';
        chooseButton.textContent = entry.image ? 'Choose image' : 'Add image';
        adjustButton.hidden = !entry.image;
        adjustButton.disabled = !entry.image;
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
          adjustButton.disabled = true;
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
              adjustButton.disabled = !(state.library.shelf[activeSlot]?.image);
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

      adjustButton.addEventListener(
        'click',
        () => {
          if (busy) return;
          const slot = activeSlot;
          const entry = state.library.shelf[slot];
          if (!entry?.image) return;
          openCoverAdjuster({
            src: localImageSrc(entry.image),
            crop: entry.coverCrop || null,
            aspect: 3 / 4.05,
            title: shelfDisplayTitle(entry, slot),
            destination: 'opening shelf tiles',
            onSave: async (coverCrop) => {
              await api(`/api/shelf/${slot}`, { method: 'PATCH', body: { coverCrop } });
              await refreshAfterWrite();
              // The adjuster is the top modal while this runs; update the still-mounted Settings layer beneath it.
              if (active.layer.isConnected) {
                if (activeSlot === slot) loadEditor();
              }
              showToast(coverCrop ? `Shelf ${pad2(slot + 1)} cover position saved.` : `Shelf ${pad2(slot + 1)} cover position reset.`);
            },
          });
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
          adjustButton.disabled = true;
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
                  ? 'Custom image set. The original image is kept; adjust its cover position any time.'
                  : 'No image yet — the shelf uses a neutral panel.';
              }
            }
          } finally {
            busy = false;
            if (open()) {
              active.busy = false;
              saveButton.disabled = false;
              chooseButton.disabled = false;
              adjustButton.disabled = !(state.library.shelf[activeSlot]?.image);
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
          adjustButton.disabled = true;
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
              adjustButton.disabled = !(state.library.shelf[activeSlot]?.image);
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
      bindNavigationSettings(layer, signal);
      bindContextMenuSettings(layer, signal, active);
      bindAppIconSettings(layer, signal);
      bindShortcutSettings(layer, signal, active);
      bindModulesSettings(layer, signal, active);
      bindGlobalShortcutSettings(layer, signal, active);
      bindSteamSettings(layer, signal, active, {
        onChanged: () => window.dispatchEvent(new CustomEvent('beast:steam-changed')),
      });
      bindSpotifySettings(layer, signal, active);
      bindPrivacySettings(layer, signal);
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

      loadEditor();
      const targetId = initialSectionId;
      const target = targetId ? layer.querySelector(`#${CSS.escape(targetId)}`) : null;
      if (target) {
        const targetPage = SETTINGS_SECTION_PAGE[targetId] || initialPage;
        showPage(targetPage, { scroll: false });
        requestAnimationFrame(() => {
          target.scrollIntoView({ block: 'start' });
          if (section === 'pinterest') {
            const tokenField = layer.querySelector('#settings-pinterest-token');
            if (state.modal === active && tokenField && layer.querySelector('#settings-pinterest-form')?.hidden === false) {
              tokenField.focus({ preventScroll: true });
            }
          } else if (section === 'integrations') {
            layer.querySelector('#settings-steam-id')?.focus({ preventScroll: true });
          }
        });
      }
    },
  });
}
