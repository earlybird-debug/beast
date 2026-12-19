/* Item details: split visual + dark editor panel. Edits stay local until "Save changes". */

import {
  state,
  api,
  openBaseModal,
  closeBaseModal,
  openConfirm,
  collectionById,
  collectionName,
  showToast,
} from './core.js';
import {
  esc,
  icon,
  normalizeUserUrl,
  safeUrl,
  prettyUrl,
  typeLabel,
  statusLabel,
  pad2,
  formatDate,
  dateTimeLocalValue,
  isoFromLocal,
  debounce,
  readableInk,
  localImageSrc,
  fileKindLabel,
  formatFileSize,
} from './utils.js';
import { inspectorVisualMarkup, coverCropClass, coverCropStyle } from './covers.js';
import { openCoverAdjuster } from './cover-adjust.js';
import { suggestFor, hasSuggestions } from './suggest.js';
import { openDiscovery } from './discovery.js';
import { createTagEditor } from './tageditor.js';
import {
  refreshAfterWrite,
  selectOptions,
  inboxItems,
  filteredLibraryItems,
  byDateDesc,
} from './views.js';

const TYPE_OPTIONS = [
  ['link', 'Link'],
  ['thought', 'Thought'],
  ['image', 'Image'],
];
const FILE_TYPE_OPTION = ['file', 'File'];

/* Only existing file items can keep the File type; other types have no stored file to attach. */
function typeOptionsFor(itemType) {
  return itemType === 'file' ? [...TYPE_OPTIONS, FILE_TYPE_OPTION] : TYPE_OPTIONS;
}

function isStoredFileRef(value) {
  return typeof value === 'string' && /^[a-f0-9]{32}\.[a-z0-9]{1,10}$/.test(value);
}

function fileDetailMarkup(item) {
  const file = item.file && typeof item.file === 'object' ? item.file : {};
  const name = String(file.name || item.title || 'File');
  const kind = fileKindLabel(file);
  const size = formatFileSize(file.size) || 'Unknown size';
  const mime = file.mimeType || 'application/octet-stream';
  const downloadable = isStoredFileRef(file.stored);
  const href = downloadable ? `/api/files/${encodeURIComponent(file.stored)}` : '';
  return `<div class="detail-section file-detail" id="file-detail-section">
    <div class="label-row">
      <span class="field-label">Attached file</span>
      <span class="field-hint">Stored on this device</span>
    </div>
    <div class="file-detail-card">
      <span class="file-detail-icon">${icon('file', 22)}</span>
      <div class="file-detail-text">
        <p class="file-detail-name" id="file-detail-name">${esc(name)}</p>
        <p class="file-detail-meta"><span>${esc(kind)}</span><span aria-hidden="true">·</span><span>${esc(size)}</span></p>
        <p class="file-detail-mime">${esc(mime)}</p>
      </div>
      ${
        downloadable
          ? `<a class="btn btn-outline btn-small file-detail-download" id="detail-file-download" href="${esc(href)}" download="${esc(name)}">${icon('download', 14)}<span>Download</span></a>`
          : '<span class="file-detail-missing">File unavailable</span>'
      }
    </div>
    <p class="field-help">Downloads as an attachment. beast never opens, previews, or runs stored files.</p>
    <p class="file-remove-hint" id="file-remove-hint" hidden>Changing the type and saving removes this stored file from this device.</p>
  </div>`;
}

function fileVisualMarkup(item) {
  const file = item.file && typeof item.file === 'object' ? item.file : {};
  const name = String(file.name || item.title || 'File');
  const kind = fileKindLabel(file);
  const size = formatFileSize(file.size);
  return `<div class="file-visual" aria-hidden="true">
    <span class="file-visual-ring"></span>
    <span class="file-visual-sheet">
      <span class="file-visual-fold"></span>
      <span class="file-visual-icon">${icon('file', 46)}</span>
      <span class="file-visual-kind">${esc(kind)}</span>
      <span class="file-visual-lines"><i></i><i></i><i></i></span>
    </span>
    <span class="file-visual-caption">${esc(name)}${size ? `<span class="file-visual-sep">·</span>${esc(size)}` : ''}</span>
  </div>`;
}

const STATUS_OPTIONS = [
  ['inbox', 'Inbox — needs a look'],
  ['reviewed', 'Reviewed'],
];

function collectionOptions(current) {
  return selectOptions(
    [['', 'Unsorted'], ...state.library.collections.map((collection) => [collection.id, collection.name])],
    current
  );
}

function statusPillInner(status) {
  return `${status === 'inbox' ? '<i aria-hidden="true"></i>' : icon('check', 12)}<span>${statusLabel(status)}</span>`;
}

function detailIndexFor(item) {
  let list = [...state.library.items].sort(byDateDesc);
  if (state.route === 'inbox') list = inboxItems();
  else if (state.route === 'library') list = filteredLibraryItems();
  let index = list.findIndex((entry) => entry.id === item.id);
  if (index < 0) index = [...state.library.items].sort(byDateDesc).findIndex((entry) => entry.id === item.id);
  return index >= 0 ? index + 1 : 1;
}

function autosizeTitle(element) {
  if (!element) return;
  element.style.height = 'auto';
  element.style.height = `${Math.min(element.scrollHeight, 230)}px`;
}

/* ------------------------------------------------------------------ */
/* Draft + live updates                                                */
/* ------------------------------------------------------------------ */

function readDetailDraft(modal) {
  const layer = modal.layer;
  const draft = modal.detail.draft;
  const read = (selector) => {
    const element = layer.querySelector(selector);
    return element ? element.value : null;
  };
  let value;
  if ((value = read('#detail-title')) !== null) draft.title = value;
  if ((value = read('#detail-note')) !== null) draft.note = value;
  if ((value = read('#detail-source')) !== null) draft.source = value;
  if ((value = read('#detail-url')) !== null) draft.url = value;
  if ((value = read('#detail-type')) !== null) draft.type = value;
  if ((value = read('#detail-status')) !== null) draft.reviewStatus = value;
  if ((value = read('#detail-collection')) !== null) draft.collectionId = value;
  if ((value = read('#detail-date')) !== null) draft.dateLocal = value;
  if ((value = read('#detail-bg-color')) !== null) draft.backgroundColor = value;
}

function updateDetailChrome(modal) {
  readDetailDraft(modal);
  const layer = modal.layer;
  const draft = modal.detail.draft;

  autosizeTitle(layer.querySelector('#detail-title'));

  const title = draft.title.trim() || 'Untitled';
  const visualTitle = layer.querySelector('#visual-title');
  if (visualTitle) visualTitle.textContent = title;
  const visualType = layer.querySelector('#visual-type-label');
  if (visualType) visualType.textContent = typeLabel(draft.type);

  const url = safeUrl(draft.url);
  const link = layer.querySelector('#detail-url-link');
  if (link) {
    if (url) {
      link.href = url;
      link.textContent = prettyUrl(url);
      link.hidden = false;
    } else {
      link.hidden = true;
      link.removeAttribute('href');
      link.textContent = '';
    }
  }
  const separator = layer.querySelector('.meta-sep');
  if (separator) separator.hidden = !url;
  const visualLink = layer.querySelector('#visual-open-link');
  if (visualLink) {
    if (url) {
      visualLink.href = url;
      visualLink.hidden = false;
    } else {
      visualLink.hidden = true;
      visualLink.removeAttribute('href');
    }
  }

  const dateLabel = layer.querySelector('#detail-date-label');
  if (dateLabel) {
    const iso = isoFromLocal(draft.dateLocal);
    dateLabel.textContent = iso ? formatDate(iso) : 'Unknown date';
  }

  const pill = layer.querySelector('#visual-status');
  if (pill) {
    pill.className = `status-pill status-${draft.reviewStatus}`;
    pill.innerHTML = statusPillInner(draft.reviewStatus);
  }

  const typeEl = layer.querySelector('#inspector-type-label');
  if (typeEl) typeEl.textContent = typeLabel(draft.type);
  const collectionEl = layer.querySelector('#inspector-collection-label');
  if (collectionEl) collectionEl.textContent = collectionName(draft.collectionId);
  const fileRemoveHint = layer.querySelector('#file-remove-hint');
  if (fileRemoveHint) fileRemoveHint.hidden = draft.type === 'file';
  const fileDetailSection = layer.querySelector('#file-detail-section');
  if (fileDetailSection) fileDetailSection.classList.toggle('is-dropping', draft.type !== 'file');

  /* Keep the thought note preview and the inline editor in sync with the right-hand field. */
  const notePreview = layer.querySelector('#thought-note-preview');
  if (notePreview) {
    const hasNote = Boolean(String(draft.note || '').trim());
    notePreview.textContent = hasNote ? draft.note : 'Add a note…';
    notePreview.classList.toggle('is-empty', !hasNote);
  }
  const noteInput = layer.querySelector('#thought-note-input');
  if (noteInput && modal.detail?.noteEditing && noteInput.value !== draft.note) {
    const focused = document.activeElement === noteInput;
    noteInput.value = draft.note;
    if (focused) {
      try {
        noteInput.setSelectionRange(noteInput.value.length, noteInput.value.length);
      } catch {
        // Selection APIs can throw if the field is not visible yet.
      }
    }
  }
}

function refreshDetailSuggestions(modal) {
  if (state.modal !== modal) return;
  readDetailDraft(modal);
  const draft = modal.detail.draft;
  const box = modal.layer.querySelector('#detail-suggestions');
  if (!box) return;
  if (draft.hideSuggestions) {
    box.innerHTML = '';
    return;
  }

  const result = suggestFor(
    { type: draft.type, title: draft.title, note: draft.note, source: draft.source, url: draft.url },
    {
      collections: state.library.collections,
      excludeTags: draft.tags,
      currentCollectionId: draft.collectionId || null,
    }
  );
  if (!hasSuggestions(result)) {
    box.innerHTML = '';
    return;
  }

  const collection = result.collectionId ? collectionById(result.collectionId) : null;
  box.innerHTML = `<div class="suggest-box">
    <div class="suggest-head">
      <span class="suggest-title">${icon('sparkle', 14)} Suggested — review before adding</span>
      <button type="button" class="suggest-dismiss" data-suggest-dismiss>Not now</button>
    </div>
    <div class="suggest-chips">
      ${collection ? `<button type="button" class="suggest-chip suggest-chip--collection" data-suggest-collection="${esc(collection.id)}">${icon('collections', 13)} ${esc(collection.name)}</button>` : ''}
      ${result.tags.map((tag) => `<button type="button" class="suggest-chip" data-suggest-tag="${esc(tag)}">+ ${esc(tag)}</button>`).join('')}
      <button type="button" class="suggest-all" data-suggest-all>Add all</button>
    </div>
  </div>`;
}

function showDetailError(modal, message, focusSelector = '') {
  const errorElement = modal.layer.querySelector('#detail-error');
  if (!errorElement) return;
  if (!message) {
    errorElement.hidden = true;
    errorElement.textContent = '';
    return;
  }
  errorElement.textContent = message;
  errorElement.hidden = false;
  if (focusSelector) modal.layer.querySelector(focusSelector)?.focus();
}

/* ------------------------------------------------------------------ */
/* Save + delete                                                       */
/* ------------------------------------------------------------------ */

async function saveDetails(modal) {
  if (modal.busy) return;
  const layer = modal.layer;
  readDetailDraft(modal);
  const draft = modal.detail.draft;
  showDetailError(modal, '');

  const rawUrl = String(draft.url || '').trim();
  const url = rawUrl ? normalizeUserUrl(rawUrl) : '';
  if (rawUrl && !url) {
    showDetailError(modal, 'That URL does not look right. Use http:// or https://.', '#detail-url');
    return;
  }
  if (draft.type === 'link' && !url) {
    showDetailError(modal, 'A link needs a URL. Add one or change the type.', '#detail-url');
    return;
  }
  if (draft.type === 'thought' && !draft.note.trim() && !draft.title.trim()) {
    showDetailError(modal, 'Add some text or a title to save this thought.', '#detail-note');
    return;
  }

  let dateSaved = modal.detail.item.dateSaved;
  if (draft.dateLocal) {
    const iso = isoFromLocal(draft.dateLocal);
    if (!iso) {
      showDetailError(modal, 'That date does not look right.', '#detail-date');
      return;
    }
    dateSaved = iso;
  }

  modal.busy = true;
  const saveButton = layer.querySelector('#detail-save');
  const originalLabel = saveButton.textContent;
  saveButton.disabled = true;
  saveButton.textContent = 'Saving…';

  try {
    const payload = {
      title: draft.title,
      note: draft.note,
      url,
      source: draft.source,
      type: draft.type,
      reviewStatus: draft.reviewStatus,
      collectionId: draft.collectionId || null,
      tags: draft.tags,
      dateSaved,
      pinned: Boolean(draft.pinned),
      hideSuggestions: Boolean(draft.hideSuggestions),
      backgroundColor: draft.backgroundColor || null,
    };
    await api(`/api/items/${encodeURIComponent(draft.id)}`, { method: 'PATCH', body: payload });

    const wasInbox = modal.detail.item.reviewStatus === 'inbox';
    const nowReviewed = draft.reviewStatus === 'reviewed';
    closeBaseModal({ restoreFocus: false });
    const refreshed = await refreshAfterWrite();
    if (!refreshed) return;

    if (wasInbox && nowReviewed && state.route === 'inbox') {
      const next = inboxItems()[0];
      if (next) {
        showToast('Marked as reviewed. Next one is waiting.', {
          actionLabel: 'Open next',
          onAction: () => openInspector(next.id, null),
        });
      } else {
        showToast('Marked as reviewed. Inbox zero.');
      }
    } else {
      showToast('Changes saved.');
    }
  } catch (error) {
    modal.busy = false;
    saveButton.disabled = false;
    saveButton.textContent = originalLabel;
    showDetailError(modal, error?.message || 'Could not save changes. Try again.');
  }
}

/* ------------------------------------------------------------------ */
/* Open inspector                                                      */
/* ------------------------------------------------------------------ */

export function openInspector(itemId, trigger = null) {
  const item = state.library.items.find((entry) => entry.id === itemId);
  if (!item) {
    showToast('That item is no longer here.');
    return;
  }

  const index = detailIndexFor(item);
  const draft = {
    id: item.id,
    title: item.title || '',
    note: item.note || '',
    url: item.url || '',
    source: item.source || '',
    type: item.type || 'link',
    reviewStatus: item.reviewStatus === 'reviewed' ? 'reviewed' : 'inbox',
    collectionId: item.collectionId && collectionById(item.collectionId) ? item.collectionId : '',
    dateLocal: dateTimeLocalValue(item.dateSaved),
    tags: Array.isArray(item.tags) ? [...item.tags] : [],
    pinned: item.pinned === true,
    hideSuggestions: Boolean(item.hideSuggestions),
    backgroundColor: item.backgroundColor || '',
    file: item.type === 'file' && item.file && typeof item.file === 'object' ? { ...item.file } : null,
  };
  const url = safeUrl(item.url);
  const isThought = item.type === 'thought';
  const isFile = item.type === 'file';
  const fileSectionMarkup = isFile ? fileDetailMarkup(item) : '';
  const headlineMarkup = `<div class="visual-headline${isThought ? ' thought-headline' : ''}">
        <p class="visual-kicker">No. ${pad2(index)} <span aria-hidden="true">/</span> <span id="visual-type-label">${esc(typeLabel(draft.type))}</span></p>
        <p class="visual-title" id="visual-title">${esc(draft.title.trim() || 'Untitled')}</p>
        ${isThought ? '<p class="thought-edit-hint" id="thought-edit-hint" aria-live="polite">Click the note to edit</p>' : ''}
      </div>`;

  const html = `<section class="modal inspector" role="dialog" aria-modal="true" aria-labelledby="detail-title">
    <button type="button" class="icon-btn inspector-close" data-close-modal aria-label="Close item details">${icon('close', 18)}</button>
    <div class="inspector-visual${isThought ? ' inspector-visual--thought' : ''}${isFile ? ' inspector-visual--file' : ''}" data-tone="${isThought ? 'light' : 'dark'}">
      ${isFile ? `${fileVisualMarkup(item)}${headlineMarkup}` : isThought ? inspectorVisualMarkup(item, { background: draft.backgroundColor, headline: headlineMarkup }) : `${inspectorVisualMarkup(item, { background: draft.backgroundColor })}${headlineMarkup}`}
      <div class="visual-bar">
        <span class="status-pill status-${draft.reviewStatus}" id="visual-status">${statusPillInner(draft.reviewStatus)}</span>
        <div class="visual-bar-actions">
          ${item.image ? `<button type="button" class="visual-adjust-btn" id="detail-adjust-cover">${icon('image', 13)}<span>Adjust cover</span></button>` : ''}
          <a class="visual-link" id="visual-open-link" ${url ? `href="${esc(url)}" target="_blank" rel="noopener noreferrer"` : 'hidden'}>Open original ${icon('arrowUpRight', 14)}</a>
        </div>
      </div>
    </div>

    <div class="inspector-panel">
      <header class="inspector-head">
        <p class="eyebrow"><span id="inspector-type-label">${esc(typeLabel(draft.type))}</span> <span class="eyebrow-slash">/</span> <span id="inspector-collection-label">${esc(collectionName(draft.collectionId))}</span></p>
        <span class="save-state">${item.starter ? 'Starter item · editable' : 'Saved on this device'}</span>
      </header>

      <form id="detail-form" novalidate>
        <div class="title-field">
          <label class="sr-only" for="detail-title">Title</label>
          <textarea id="detail-title" rows="1" maxlength="180" placeholder="Untitled">${esc(draft.title)}</textarea>
        </div>

        <div class="inspector-link-row">
          <span class="meta-date">Saved <span id="detail-date-label">${esc(formatDate(item.dateSaved))}</span></span>
          <span class="meta-sep" aria-hidden="true" ${url ? '' : 'hidden'}>·</span>
          <a class="text-link" id="detail-url-link" ${url ? `href="${esc(url)}" target="_blank" rel="noopener noreferrer"` : 'hidden'}>${esc(url ? prettyUrl(url) : '')}</a>
        </div>

        ${fileSectionMarkup}

        <div class="detail-section">
          <label class="field-label" for="detail-note">Note</label>
          <textarea id="detail-note" class="detail-note" rows="4" placeholder="Add a thought, quote, or reason you saved this.">${esc(draft.note)}</textarea>
        </div>

        <div class="detail-grid">
          <label class="field">
            <span class="field-label">Type</span>
            <select id="detail-type">${selectOptions(typeOptionsFor(item.type), draft.type)}</select>
          </label>
          <label class="field">
            <span class="field-label">Review status</span>
            <select id="detail-status">${selectOptions(STATUS_OPTIONS, draft.reviewStatus)}</select>
          </label>
          <label class="field">
            <span class="field-label">Collection</span>
            <select id="detail-collection">${collectionOptions(draft.collectionId)}</select>
          </label>
          <label class="field">
            <span class="field-label">Date saved</span>
            <input id="detail-date" type="datetime-local" value="${esc(draft.dateLocal)}" />
          </label>
          <label class="field">
            <span class="field-label">Source</span>
            <input id="detail-source" type="text" maxlength="120" placeholder="Where it came from" value="${esc(draft.source)}" />
          </label>
          <label class="field">
            <span class="field-label">Source URL</span>
            <input id="detail-url" type="text" inputmode="url" maxlength="2048" placeholder="https://…" value="${esc(draft.url)}" />
          </label>
        </div>

        <div class="detail-section" id="detail-bg-section">
          <div class="label-row">
            <span class="field-label">Card background</span>
            <span class="field-hint">Used only when the item has no photo</span>
          </div>
          <div class="color-custom">
            <label class="color-picker" for="detail-bg-color">
              <input id="detail-bg-color" type="color" value="${esc(draft.backgroundColor || '#1c1c1c')}" aria-label="Choose card background colour" />
              <span>Background</span>
            </label>
            <label class="color-hex" for="detail-bg-hex">
              <span class="sr-only">Background hex value</span>
              <input id="detail-bg-hex" type="text" value="${esc(draft.backgroundColor || '')}" maxlength="7" autocomplete="off" spellcheck="false" placeholder="Theme default" />
            </label>
            <button type="button" class="link-btn link-btn--muted" id="detail-bg-reset">Use theme default</button>
          </div>
        </div>

        <div class="detail-section">
          <div class="label-row">
            <span class="field-label">Tags</span>
            <span class="field-hint">Enter or comma to add</span>
          </div>
          <div id="detail-tags"></div>
        </div>

        <div id="detail-suggestions" class="detail-suggestions"></div>
        <p class="form-error" id="detail-error" role="alert" hidden></p>

        <footer class="inspector-foot" aria-label="Item actions">
          <div class="foot-left">
            <button type="button" class="btn-text-danger" id="detail-delete">Delete item</button>
            <button type="button" class="btn btn-quiet btn-small detail-pin${draft.pinned ? ' is-pinned' : ''}" id="detail-pin" aria-pressed="${draft.pinned}">${icon('pin', 14)}<span>${draft.pinned ? 'Pinned' : 'Pin to top'}</span></button>
            <button type="button" class="btn btn-quiet btn-small detail-discover" id="detail-discover">${icon('sparkle', 14)} Discover related</button>
          </div>
          <div class="foot-actions">
            <button type="button" class="btn btn-quiet btn-small" id="detail-home">${icon('arrowLeft', 14)} Home</button>
            <button type="button" class="btn btn-outline" data-close-modal>Close</button>
            <button type="submit" class="btn btn-accent" id="detail-save">Save changes</button>
          </div>
        </footer>
      </form>
    </div>
  </section>`;

  openBaseModal({
    kind: 'item',
    html,
    trigger,
    onReady: (layer, signal, active) => {
      const detail = {
        item,
        draft,
        originalStatus: item.reviewStatus,
        tagEditor: null,
        refreshSoon: null,
      };
      active.detail = detail;
      detail.refreshSoon = debounce(() => {
        if (state.modal === active) refreshDetailSuggestions(active);
      }, 170);

      autosizeTitle(layer.querySelector('#detail-title'));

      /* Inline note editing inside the coloured thought panel, synced with #detail-note. */
      if (isThought) {
        const notePreview = layer.querySelector('#thought-note-preview');
        const noteArea = layer.querySelector('#thought-note-area');
        const detailNote = layer.querySelector('#detail-note');
        const editHint = layer.querySelector('#thought-edit-hint');
        const thoughtSurface = layer.querySelector('.visual-thought');
        detail.noteEditing = false;

        const setEditHint = (editing) => {
          if (editHint) {
            editHint.textContent = editing
              ? 'Editing note — Save changes to keep · Esc to finish'
              : 'Click the note to edit';
          }
        };
        const ensureNoteInput = () => {
          let input = layer.querySelector('#thought-note-input');
          if (input) return input;
          input = document.createElement('textarea');
          input.id = 'thought-note-input';
          input.className = 'visual-thought-input';
          input.setAttribute('aria-label', 'Note');
          input.placeholder = 'Add a note…';
          input.spellcheck = true;
          input.rows = 3;
          noteArea?.appendChild(input);
          return input;
        };
        const exitNoteEdit = ({ focusPreview = false } = {}) => {
          if (!detail.noteEditing) return;
          detail.noteEditing = false;
          const input = layer.querySelector('#thought-note-input');
          if (input) {
            draft.note = input.value;
            if (detailNote) detailNote.value = input.value;
            input.remove();
          }
          noteArea?.classList.remove('is-editing');
          thoughtSurface?.classList.remove('is-note-editing');
          if (notePreview) {
            notePreview.hidden = false;
            notePreview.setAttribute('aria-expanded', 'false');
          }
          setEditHint(false);
          updateDetailChrome(active);
          detail.refreshSoon();
          if (focusPreview && notePreview) notePreview.focus({ preventScroll: true });
        };
        const enterNoteEdit = () => {
          if (detail.noteEditing) return;
          readDetailDraft(active);
          detail.noteEditing = true;
          const input = ensureNoteInput();
          input.value = draft.note;
          input.hidden = false;
          if (notePreview) {
            notePreview.hidden = true;
            notePreview.setAttribute('aria-expanded', 'true');
          }
          noteArea?.classList.add('is-editing');
          thoughtSurface?.classList.add('is-note-editing');
          setEditHint(true);
          input.focus({ preventScroll: true });
          const end = input.value.length;
          try {
            input.setSelectionRange(end, end);
          } catch {
            // Selection APIs can throw if the field is not visible yet.
          }
        };

        notePreview?.setAttribute('aria-expanded', 'false');
        notePreview?.addEventListener(
          'click',
          (event) => {
            event.preventDefault();
            event.stopPropagation();
            enterNoteEdit();
          },
          { signal }
        );
        notePreview?.addEventListener(
          'keydown',
          (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            event.stopPropagation();
            enterNoteEdit();
          },
          { signal }
        );
        noteArea?.addEventListener(
          'input',
          (event) => {
            const input =
              event.target instanceof HTMLTextAreaElement && event.target.id === 'thought-note-input' ? event.target : null;
            if (!input || !detail.noteEditing) return;
            draft.note = input.value;
            if (detailNote) detailNote.value = input.value;
            updateDetailChrome(active);
            detail.refreshSoon();
          },
          { signal }
        );
        noteArea?.addEventListener(
          'keydown',
          (event) => {
            const input =
              event.target instanceof HTMLTextAreaElement && event.target.id === 'thought-note-input' ? event.target : null;
            if (!input || !detail.noteEditing) return;
            if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
              event.preventDefault();
              event.stopPropagation();
              exitNoteEdit({ focusPreview: true });
            }
          },
          { signal }
        );
        noteArea?.addEventListener(
          'focusout',
          (event) => {
            const input =
              event.target instanceof HTMLTextAreaElement && event.target.id === 'thought-note-input' ? event.target : null;
            if (!input || !detail.noteEditing) return;
            // Keep the inline editor mounted while the pointer moves to the action bar.
            // Closing it on mousedown shifts the footer before mouseup, which can make
            // Save changes miss the click. The click handler below closes it after the click.
            if (event.relatedTarget instanceof Element && event.relatedTarget.closest('.inspector-foot')) return;
            exitNoteEdit();
          },
          { signal }
        );
        layer.addEventListener(
          'focusin',
          (event) => {
            if (!detail.noteEditing) return;
            const target = event.target;
            if (target instanceof Element && (target.id === 'thought-note-input' || target.closest('.inspector-foot'))) return;
            exitNoteEdit();
          },
          { signal }
        );
        layer.addEventListener(
          'click',
          (event) => {
            if (!detail.noteEditing) return;
            if (!(event.target instanceof Element) || !event.target.closest('.inspector-foot')) return;
            window.setTimeout(() => {
              if (detail.noteEditing && state.modal === active) exitNoteEdit();
            }, 0);
          },
          { signal }
        );
        noteArea?.addEventListener('click', (event) => event.stopPropagation(), { signal });
      }

      const tagsMount = layer.querySelector('#detail-tags');
      detail.tagEditor = createTagEditor({
        tags: draft.tags,
        inputId: 'detail-tag-input',
        placeholder: 'Add a tag…',
        onChange: (tags) => {
          draft.tags = tags;
          refreshDetailSuggestions(active);
        },
      });
      tagsMount?.appendChild(detail.tagEditor.element);

      const onFieldInput = () => {
        updateDetailChrome(active);
        detail.refreshSoon();
      };
      ['#detail-title', '#detail-note', '#detail-source', '#detail-url', '#detail-date'].forEach((selector) => {
        layer.querySelector(selector)?.addEventListener('input', onFieldInput, { signal });
      });
      ['#detail-type', '#detail-status', '#detail-collection'].forEach((selector) => {
        layer.querySelector(selector)?.addEventListener('change', onFieldInput, { signal });
      });

      const bgColor = layer.querySelector('#detail-bg-color');
      const bgHex = layer.querySelector('#detail-bg-hex');
      const applyBackground = (value) => {
        draft.backgroundColor = value;
        if (bgColor) bgColor.value = value || '#1c1c1c';
        if (bgHex) bgHex.value = value || '';
        const visual = layer.querySelector('.inspector-visual .cover, .inspector-visual .visual-thought');
        if (visual) {
          visual.classList.toggle('has-custom-bg', Boolean(value));
          if (value) {
            visual.style.setProperty('--cover-bg', value);
            visual.style.setProperty('--cover-ink', readableInk(value));
          } else {
            visual.style.removeProperty('--cover-bg');
            visual.style.removeProperty('--cover-ink');
          }
        }
      };
      bgColor?.addEventListener('input', () => applyBackground(bgColor.value), { signal });
      bgHex?.addEventListener('input', () => {
        let value = bgHex.value.trim().toLowerCase();
        if (value && !value.startsWith('#')) value = `#${value}`;
        if (/^#[0-9a-f]{6}$/.test(value)) applyBackground(value);
      });
      layer.querySelector('#detail-bg-reset')?.addEventListener('click', () => applyBackground(''), { signal });

      layer.querySelector('#detail-suggestions')?.addEventListener(
        'click',
        (event) => {
          const button = event.target.closest('button');
          if (!button) return;
          readDetailDraft(active);
          const current = active.detail.draft;
          if (button.hasAttribute('data-suggest-dismiss')) {
            current.hideSuggestions = true;
            refreshDetailSuggestions(active);
            return;
          }

          const addTag = (tag) => {
            if (!tag || current.tags.includes(tag) || current.tags.length >= 20) return;
            current.tags.push(tag);
          };
          const options = {
            collections: state.library.collections,
            excludeTags: current.tags,
            currentCollectionId: current.collectionId || null,
          };
          const result = suggestFor(
            { type: current.type, title: current.title, note: current.note, source: current.source, url: current.url },
            options
          );

          if (button.hasAttribute('data-suggest-all')) {
            (result.tags || []).forEach(addTag);
            if (result.collectionId && !current.collectionId) {
              current.collectionId = result.collectionId;
              const select = active.layer.querySelector('#detail-collection');
              if (select) select.value = current.collectionId;
            }
          } else if (button.dataset.suggestTag) {
            addTag(button.dataset.suggestTag);
          } else if (button.dataset.suggestCollection) {
            current.collectionId = button.dataset.suggestCollection;
            const select = active.layer.querySelector('#detail-collection');
            if (select) select.value = current.collectionId;
          }

          active.detail.tagEditor?.setTags(current.tags);
          updateDetailChrome(active);
          refreshDetailSuggestions(active);
        },
        { signal }
      );

      layer.querySelector('#detail-pin')?.addEventListener(
        'click',
        () => {
          draft.pinned = !draft.pinned;
          const pinButton = layer.querySelector('#detail-pin');
          pinButton.classList.toggle('is-pinned', draft.pinned);
          pinButton.setAttribute('aria-pressed', String(draft.pinned));
          const label = pinButton.querySelector('span');
          if (label) label.textContent = draft.pinned ? 'Pinned' : 'Pin to top';
        },
        { signal }
      );

      layer.querySelector('#detail-discover')?.addEventListener(
        'click',
        () => {
          openDiscovery(item.id, layer.querySelector('#detail-discover'));
        },
        { signal }
      );

      layer.querySelector('#detail-adjust-cover')?.addEventListener(
        'click',
        () => {
          const live = state.library.items.find((entry) => entry.id === item.id);
          if (!live?.image) return;
          openCoverAdjuster({
            src: localImageSrc(live.image),
            crop: live.coverCrop || null,
            aspect: 3 / 4.5,
            title: draft.title.trim() || live.title || 'Item',
            destination: 'library cards',
            onSave: async (coverCrop) => {
              const data = await api(`/api/items/${encodeURIComponent(live.id)}`, {
                method: 'PATCH',
                body: { coverCrop },
              });
              const saved = data.item || { ...live, coverCrop };
              live.coverCrop = saved.coverCrop || null;
              const img = layer.querySelector('.inspector-visual .visual-img');
              if (img) {
                img.classList.toggle('is-cropped', Boolean(saved.coverCrop));
                img.removeAttribute('style');
                if (saved.coverCrop) {
                  const attr = coverCropStyle(saved.coverCrop).match(/style="([^"]+)"/);
                  if (attr) img.setAttribute('style', attr[1]);
                }
              }
              await refreshAfterWrite();
              showToast(saved.coverCrop ? 'Cover position saved.' : 'Cover position reset.');
            },
          });
        },
        { signal }
      );

      layer.querySelector('#detail-home')?.addEventListener(
        'click',
        () => {
          closeBaseModal({ restoreFocus: false });
          if (location.hash === '#/home') window.dispatchEvent(new HashChangeEvent('hashchange'));
          else location.hash = '#/home';
        },
        { signal }
      );

      layer.querySelector('#detail-delete')?.addEventListener(
        'click',
        () => {
          readDetailDraft(active);
          const title = active.detail.draft.title.trim() || active.detail.item.title || 'This item';
          openConfirm({
            eyebrow: 'Remove item',
            title: 'Delete this item?',
            bodyHtml: `<p>“${esc(title)}” will be removed from your library. This cannot be undone.</p>`,
            confirmLabel: 'Delete item',
            danger: true,
            onConfirm: async () => {
              await api(`/api/items/${encodeURIComponent(active.detail.item.id)}`, { method: 'DELETE' });
              closeBaseModal({ restoreFocus: false });
              const refreshed = await refreshAfterWrite();
              if (refreshed) showToast('Item deleted.');
            },
          });
        },
        { signal }
      );

      layer.querySelector('#detail-form')?.addEventListener(
        'submit',
        (event) => {
          event.preventDefault();
          saveDetails(active);
        },
        { signal }
      );

      refreshDetailSuggestions(active);
    },
  });
}
