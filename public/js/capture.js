/* Capture flow: Link, Thought, Image, or File. New captures always go to the Inbox. */

import {
  state,
  api,
  openBaseModal,
  closeBaseModal,
  openConfirm,
  collectionById,
  showToast,
  normalizeAppSettings,
} from './core.js';
import { esc, icon, normalizeUserUrl, hostOf, debounce } from './utils.js';
import { suggestFor, hasSuggestions } from './suggest.js';
import { hydrateImages } from './covers.js';
import { previewCardMarkup } from './cards.js';
import { createTagEditor } from './tageditor.js';
import { refreshAfterWrite } from './views.js';
import { openInspector } from './inspector.js';
import {
  captureShellMarkup,
  captureFieldsMarkup,
  captureImageActionsMarkup,
  prepareImageFile,
} from './capture-fields.js';

const CAPTURE_TYPES = ['link', 'thought', 'image', 'file'];
const MAX_FILE_BYTES = 50 * 1024 * 1024;

function titleFromFilename(name) {
  const clean = String(name || '').trim();
  const stripped = clean.replace(/\.[^.]+$/, '');
  return stripped || clean || 'Untitled file';
}

function newCaptureDraft(type = 'link') {
  return {
    type,
    url: '',
    title: '',
    note: '',
    source: '',
    tags: [],
    collectionId: '',
    image: null,
    imageAlt: '',
    backgroundColor: '',
    pendingImage: null,
    pendingImageUrl: '',
    pendingFile: null,
    uploadedFile: null,
    imageTouched: false,
    titleTouched: false,
    sourceTouched: false,
    noteTouched: false,
    fetchState: 'idle',
    fetchMessage: '',
    fetchedFor: '',
    fetchedTitle: '',
    fetchedSource: '',
    fetchedDescription: '',
    fetchedImage: null,
    fetchedImageAlt: '',
  };
}

/* ------------------------------------------------------------------ */
/* Field syncing                                                       */
/* ------------------------------------------------------------------ */

function syncCaptureFields(modal) {
  const layer = modal.layer;
  const draft = modal.capture.draft;
  const read = (selector) => {
    const element = layer.querySelector(selector);
    return element ? element.value : null;
  };
  let value;
  if ((value = read('#cap-title')) !== null) draft.title = value;
  if ((value = read('#cap-note')) !== null) draft.note = value;
  if ((value = read('#cap-source')) !== null) draft.source = value;
  if ((value = read('#cap-url')) !== null) draft.url = value;
  else if ((value = read('#cap-image-url')) !== null) draft.url = value;
  if ((value = read('#cap-collection')) !== null) draft.collectionId = value;
  if ((value = read('#cap-bg-color')) !== null) draft.backgroundColor = value;
}

function setCaptureError(modal, message) {
  const element = modal.layer.querySelector('#capture-error');
  if (!element) return;
  if (!message) {
    element.hidden = true;
    element.textContent = '';
    return;
  }
  element.textContent = message;
  element.hidden = false;
}

function updateCaptureFetchStatus(modal) {
  const draft = modal.capture.draft;
  const layer = modal.layer;
  const status = layer.querySelector('#cap-url-status');
  const button = layer.querySelector('[data-cap-fetch]');
  if (status) {
    const fallback = 'Paste a link. We’ll try to find a title and preview, but the URL is always kept.';
    status.textContent = draft.fetchMessage || fallback;
    const stateClass =
      draft.fetchState === 'success'
        ? ' is-ok'
        : draft.fetchState === 'error'
          ? ' is-warn'
          : draft.fetchState === 'loading'
            ? ' is-loading'
            : '';
    status.className = `field-status${stateClass}`;
  }
  if (button) {
    button.disabled = draft.fetchState === 'loading';
    button.textContent = draft.fetchState === 'loading' ? 'Looking…' : 'Fetch preview';
  }
}

function updateCapturePreview(modal) {
  const stage = modal.layer.querySelector('#capture-preview-card');
  if (!stage) return;
  const draft = modal.capture.draft;
  const title =
    draft.title.trim() ||
    (draft.type === 'thought'
      ? 'A passing thought'
      : draft.type === 'image'
        ? 'Untitled image'
        : draft.type === 'file'
          ? titleFromFilename(draft.pendingFile?.name)
          : hostOf(draft.url) || 'A new link');
  const visualType = draft.type === 'link' || draft.type === 'image';
  const previewItem = {
    id: 'preview',
    type: draft.type,
    title,
    note: draft.note.trim(),
    url: visualType ? draft.url : '',
    source: draft.type === 'file' ? '' : draft.source.trim(),
    image: visualType ? draft.pendingImageUrl || draft.image || null : null,
    imageAlt: visualType ? draft.imageAlt || '' : '',
    backgroundColor: draft.type === 'file' ? '' : draft.backgroundColor || '',
    ...(draft.type === 'file' && draft.pendingFile
      ? {
          file: {
            name: draft.pendingFile.name || 'file',
            size: draft.pendingFile.size,
            mimeType: draft.pendingFile.type || 'application/octet-stream',
          },
        }
      : {}),
    tags: draft.tags,
    reviewStatus: 'inbox',
    collectionId: draft.collectionId || null,
    dateSaved: new Date().toISOString(),
  };
  stage.innerHTML = previewCardMarkup(previewItem);
  hydrateImages(stage);
}

function refreshCaptureSuggestions(modal) {
  const box = modal.layer.querySelector('#capture-suggestions');
  if (!box) return;
  const draft = modal.capture.draft;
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
      <span class="suggest-title">${icon('sparkle', 14)} Suggested — add only what fits</span>
    </div>
    <div class="suggest-chips">
      ${collection ? `<button type="button" class="suggest-chip suggest-chip--collection" data-cap-suggest-collection="${esc(collection.id)}">${icon('collections', 13)} ${esc(collection.name)}</button>` : ''}
      ${result.tags.map((tag) => `<button type="button" class="suggest-chip" data-cap-suggest-tag="${esc(tag)}">+ ${esc(tag)}</button>`).join('')}
    </div>
  </div>`;
}

function acceptCaptureTag(modal, tag) {
  const draft = modal.capture.draft;
  if (!tag || draft.tags.includes(tag) || draft.tags.length >= 20) return;
  draft.tags = [...draft.tags, tag];
  modal.capture.tagEditor?.setTags(draft.tags);
  updateCapturePreview(modal);
  refreshCaptureSuggestions(modal);
}

function acceptCaptureCollection(modal, collectionId) {
  if (!collectionById(collectionId)) return;
  const draft = modal.capture.draft;
  draft.collectionId = collectionId;
  const select = modal.layer.querySelector('#cap-collection');
  if (select) select.value = collectionId;
  updateCapturePreview(modal);
  refreshCaptureSuggestions(modal);
}

function refreshCaptureImageActions(modal) {
  const draft = modal.capture.draft;
  const layer = modal.layer;
  const actions = layer.querySelector('[data-cap-image-actions]');
  if (actions) actions.innerHTML = captureImageActionsMarkup(draft);
  const help = layer.querySelector('[data-cap-image-help]');
  if (help) {
    const hasImage = Boolean(draft.pendingImageUrl || draft.image);
    help.textContent = hasImage
      ? draft.pendingImage
        ? 'Your chosen image will be used on the card.'
        : 'Fetched from the page. You can replace it.'
      : 'Fetched from the page when available, or choose your own.';
  }
}

/* ------------------------------------------------------------------ */
/* Link preview + local image handling                                 */
/* ------------------------------------------------------------------ */

function resetFetchedMeta(modal) {
  const draft = modal.capture.draft;
  const layer = modal.layer;
  if (!draft.titleTouched && draft.title && draft.title === draft.fetchedTitle) {
    draft.title = '';
    const element = layer.querySelector('#cap-title');
    if (element) element.value = '';
  }
  if (!draft.sourceTouched && draft.source && draft.source === draft.fetchedSource) {
    draft.source = '';
    const element = layer.querySelector('#cap-source');
    if (element) element.value = '';
  }
  if (!draft.imageTouched && draft.image && draft.image === draft.fetchedImage) {
    draft.image = null;
    draft.imageAlt = '';
    refreshCaptureImageActions(modal);
  }
  draft.fetchedFor = '';
  draft.fetchedTitle = '';
  draft.fetchedSource = '';
  draft.fetchedDescription = '';
  draft.fetchedImage = null;
  draft.fetchedImageAlt = '';
}

function onCaptureUrlInput(modal, value) {
  const cap = modal.capture;
  const draft = cap.draft;
  draft.url = value;
  const normalized = normalizeUserUrl(value);

  if (draft.fetchState === 'loading' && normalized !== cap.fetchingFor) {
    cap.fetchSeq += 1;
    cap.fetchingFor = '';
    draft.fetchState = 'idle';
    draft.fetchMessage = '';
  }
  if (draft.fetchedFor && normalized !== draft.fetchedFor) {
    resetFetchedMeta(modal);
  }
  if (draft.fetchState !== 'loading') {
    draft.fetchState = 'idle';
    draft.fetchMessage = '';
  }

  cap.fetchDebounce?.cancel?.();
  if (normalized && normalized !== draft.fetchedFor) cap.fetchDebounce?.();

  updateCaptureFetchStatus(modal);
  updateCapturePreview(modal);
  refreshCaptureSuggestions(modal);
}

async function loadPreview(modal, force = false) {
  const cap = modal.capture;
  const draft = cap.draft;
  const layer = modal.layer;
  if (!draft || draft.type !== 'link') return;

  syncCaptureFields(modal);
  if (normalizeAppSettings(state.library.settings).privacy.allowLinkPreviews === false) {
    draft.fetchState = 'error';
    draft.fetchMessage = 'External link previews are paused in Settings → Privacy.';
    updateCaptureFetchStatus(modal);
    return;
  }
  const normalized = normalizeUserUrl(draft.url);
  if (!normalized) {
    draft.fetchState = 'error';
    draft.fetchMessage = 'Add a link first — for example https://www.pinterest.com/pin/…';
    updateCaptureFetchStatus(modal);
    return;
  }
  if (!force && (draft.fetchState === 'loading' || draft.fetchedFor === normalized)) return;
  if (draft.fetchedFor && draft.fetchedFor !== normalized) resetFetchedMeta(modal);

  cap.fetchDebounce?.cancel?.();
  draft.fetchState = 'loading';
  draft.fetchMessage = 'Looking for a title and preview…';
  cap.fetchingFor = normalized;
  updateCaptureFetchStatus(modal);
  const sequence = ++cap.fetchSeq;

  let data = null;
  try {
    data = await api(`/api/preview?url=${encodeURIComponent(normalized)}`, { acceptFail: true });
  } catch {
    if (sequence !== cap.fetchSeq || state.modal !== modal) return;
    cap.fetchingFor = '';
    draft.fetchState = 'error';
    draft.fetchMessage = 'Couldn’t read that page. You can still save the link — the URL will be kept.';
    updateCaptureFetchStatus(modal);
    return;
  }
  if (sequence !== cap.fetchSeq || state.modal !== modal || draft.type !== 'link') return;

  if (!data || data.ok !== true) {
    cap.fetchingFor = '';
    draft.fetchState = 'error';
    draft.fetchMessage = 'No preview found. You can still save the link — the URL will be kept.';
    updateCaptureFetchStatus(modal);
    return;
  }

  cap.fetchingFor = '';
  draft.fetchState = 'success';
  draft.fetchedFor = normalized;
  draft.fetchedTitle = data.title || '';
  draft.fetchedSource = data.sourceName || '';
  draft.fetchedDescription = data.description || '';
  draft.fetchedImage = data.image || null;
  draft.fetchedImageAlt = data.imageAlt || '';
  draft.fetchMessage = `Preview found${data.sourceName ? ` from ${data.sourceName}` : ''}. Check the details before saving.`;

  if (!draft.titleTouched && data.title) {
    draft.title = data.title;
    const titleInput = layer.querySelector('#cap-title');
    if (titleInput) titleInput.value = draft.title;
  }
  if (!draft.sourceTouched && data.sourceName) {
    draft.source = data.sourceName;
    const sourceInput = layer.querySelector('#cap-source');
    if (sourceInput) sourceInput.value = draft.source;
  }
  if (!draft.imageTouched) {
    if (data.image) {
      draft.image = data.image;
      draft.imageAlt = data.imageAlt || draft.title || '';
    } else if (!draft.pendingImage) {
      draft.image = null;
      draft.imageAlt = '';
    }
  }

  refreshCaptureImageActions(modal);
  updateCaptureFetchStatus(modal);
  updateCapturePreview(modal);
  refreshCaptureSuggestions(modal);
}

async function handleCaptureFile(modal, file) {
  const draft = modal.capture.draft;
  const typeAtStart = draft.type;
  try {
    const prepared = await prepareImageFile(file);
    if (state.modal !== modal || modal.capture.draft !== draft || draft.type !== typeAtStart) return;
    syncCaptureFields(modal);
    if (draft.pendingImageUrl) URL.revokeObjectURL(draft.pendingImageUrl);
    draft.pendingImage = prepared;
    draft.pendingImageUrl = URL.createObjectURL(prepared);
    draft.image = null;
    draft.imageTouched = true;
    mountCaptureFields(modal);
    setCaptureError(modal, '');
  } catch (error) {
    setCaptureError(modal, error?.message || 'That image could not be used.');
  }
}

function removeCaptureImage(modal) {
  const draft = modal.capture.draft;
  syncCaptureFields(modal);
  if (draft.pendingImageUrl) URL.revokeObjectURL(draft.pendingImageUrl);
  draft.pendingImage = null;
  draft.pendingImageUrl = '';
  draft.image = null;
  draft.imageAlt = '';
  draft.imageTouched = true;
  mountCaptureFields(modal);
}

function handleDocumentFile(modal, file) {
  const cap = modal.capture;
  if (!file || cap.submitting) return;
  const draft = cap.draft;
  if (draft.type !== 'file') return;
  if (typeof file.size === 'number' && file.size <= 0) {
    setCaptureError(modal, 'That file is empty. Choose a non-empty file.');
    return;
  }
  if (typeof file.size === 'number' && file.size > MAX_FILE_BYTES) {
    setCaptureError(modal, 'That file is larger than 50 MB. Choose a smaller file.');
    return;
  }
  syncCaptureFields(modal);
  draft.pendingFile = file;
  draft.uploadedFile = null;
  setCaptureError(modal, '');
  mountCaptureFields(modal);
}

function removeDocumentFile(modal) {
  const cap = modal.capture;
  if (cap.submitting) return;
  syncCaptureFields(modal);
  cap.draft.pendingFile = null;
  cap.draft.uploadedFile = null;
  setCaptureError(modal, '');
  mountCaptureFields(modal);
  modal.layer.querySelector('[data-cap-dropzone]')?.focus();
}

/* ------------------------------------------------------------------ */
/* Mounting fields + switching type                                    */
/* ------------------------------------------------------------------ */

function bindCaptureFieldInputs(modal) {
  const layer = modal.layer;
  const cap = modal.capture;
  const draft = cap.draft;
  const on = (selector, eventName, handler) => {
    const element = layer.querySelector(selector);
    if (element) element.addEventListener(eventName, handler, { signal: modal.controller.signal });
  };

  on('#cap-title', 'input', (event) => {
    draft.title = event.target.value;
    draft.titleTouched = true;
    cap.previewSoon?.();
  });
  on('#cap-note', 'input', (event) => {
    draft.note = event.target.value;
    draft.noteTouched = true;
    cap.previewSoon?.();
  });
  on('#cap-source', 'input', (event) => {
    draft.source = event.target.value;
    draft.sourceTouched = true;
    cap.previewSoon?.();
  });
  on('#cap-image-url', 'input', (event) => {
    draft.url = event.target.value;
    cap.previewSoon?.();
    updateCapturePreview(modal);
  });
  on('#cap-collection', 'change', (event) => {
    draft.collectionId = event.target.value;
    refreshCaptureSuggestions(modal);
    updateCapturePreview(modal);
  });
  on('#cap-bg-color', 'input', (event) => {
    draft.backgroundColor = event.target.value;
    const hex = layer.querySelector('#cap-bg-hex');
    if (hex) hex.value = draft.backgroundColor;
    updateCapturePreview(modal);
  });
  on('#cap-bg-hex', 'input', (event) => {
    let value = event.target.value.trim().toLowerCase();
    if (value && !value.startsWith('#')) value = `#${value}`;
    if (/^#[0-9a-f]{6}$/.test(value)) {
      draft.backgroundColor = value;
      const picker = layer.querySelector('#cap-bg-color');
      if (picker) picker.value = value;
      updateCapturePreview(modal);
    }
  });
  layer.querySelectorAll('[data-cap-bg-preset]').forEach((button) => {
    button.addEventListener(
      'click',
      () => {
        draft.backgroundColor = button.dataset.capBgPreset;
        const picker = layer.querySelector('#cap-bg-color');
        const hex = layer.querySelector('#cap-bg-hex');
        if (picker) picker.value = draft.backgroundColor;
        if (hex) hex.value = draft.backgroundColor;
        updateCapturePreview(modal);
      },
      { signal: modal.controller.signal }
    );
  });
  layer.querySelector('[data-cap-bg-reset]')?.addEventListener(
    'click',
    () => {
      draft.backgroundColor = '';
      const picker = layer.querySelector('#cap-bg-color');
      const hex = layer.querySelector('#cap-bg-hex');
      if (picker) picker.value = '#1c1c1c';
      if (hex) hex.value = '';
      updateCapturePreview(modal);
    },
    { signal: modal.controller.signal }
  );
  on('#cap-url', 'input', (event) => {
    onCaptureUrlInput(modal, event.target.value);
  });
}

function mountCaptureFields(modal) {
  const layer = modal.layer;
  const cap = modal.capture;
  const draft = cap.draft;
  const fields = layer.querySelector('#capture-fields');
  if (!fields) return;
  const scroller = layer.querySelector('.capture-form-wrap');
  const scrollTop = scroller?.scrollTop || 0;

  fields.innerHTML = captureFieldsMarkup(draft, state.library.collections);
  if (scroller) scroller.scrollTop = scrollTop;

  layer.querySelectorAll('[data-capture-type]').forEach((button) => {
    const active = button.dataset.captureType === draft.type;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });

  const tagsMount = fields.querySelector('#cap-tags');
  cap.tagEditor = createTagEditor({
    tags: draft.tags,
    inputId: 'cap-tag-input',
    placeholder: 'Add a tag…',
    onChange: (tags) => {
      draft.tags = tags;
      updateCapturePreview(modal);
      refreshCaptureSuggestions(modal);
    },
  });
  tagsMount?.appendChild(cap.tagEditor.element);

  bindCaptureFieldInputs(modal);
  updateCaptureFetchStatus(modal);
  updateCapturePreview(modal);
  refreshCaptureSuggestions(modal);
}

function performSwitchCaptureType(modal, newType) {
  const cap = modal.capture;
  const draft = cap.draft;
  syncCaptureFields(modal);
  cap.fetchSeq += 1;
  cap.fetchingFor = '';
  cap.fetchDebounce?.cancel?.();
  if (draft.pendingImageUrl) URL.revokeObjectURL(draft.pendingImageUrl);
  if (!draft.titleTouched && draft.title && draft.title === draft.fetchedTitle) {
    draft.title = '';
  }

  draft.type = newType;
  draft.url = '';
  draft.source = '';
  draft.sourceTouched = false;
  draft.image = null;
  draft.imageAlt = '';
  draft.pendingImage = null;
  draft.pendingImageUrl = '';
  draft.pendingFile = null;
  draft.uploadedFile = null;
  draft.imageTouched = false;
  draft.fetchedFor = '';
  draft.fetchedTitle = '';
  draft.fetchedSource = '';
  draft.fetchedDescription = '';
  draft.fetchedImage = null;
  draft.fetchedImageAlt = '';
  draft.fetchState = 'idle';
  draft.fetchMessage = '';
  setCaptureError(modal, '');
  mountCaptureFields(modal);
  modal.layer.querySelector('#cap-url, #cap-note, [data-cap-dropzone]')?.focus();
}

function focusCaptureTypeField(modal, newType) {
  if (state.modal !== modal) return;
  const selector = newType === 'file' || newType === 'image' ? '[data-cap-dropzone]' : newType === 'thought' ? '#cap-note' : '#cap-url';
  modal.layer.querySelector(selector)?.focus();
}

function switchCaptureType(modal, newType) {
  const cap = modal.capture;
  const draft = cap.draft;
  if (!CAPTURE_TYPES.includes(newType) || draft.type === newType || cap.submitting) return;

  /* Only confirm when switching would actually clear tab-specific content. */
  let prompt = null;
  if (draft.type === 'file' && draft.pendingFile) {
    prompt = {
      title: 'Discard this selected file?',
      bodyHtml: `<p>“${esc(draft.pendingFile.name || 'Selected file')}” has not been saved yet. Switching tabs will clear it. Your title, note, tags, and collection stay.</p>`,
    };
  } else if (draft.type === 'image' && draft.pendingImage) {
    prompt = {
      title: 'Discard this selected image?',
      bodyHtml: '<p>The chosen image has not been saved yet. Switching tabs will clear it. Your title, note, tags, and collection stay.</p>',
    };
  } else if (draft.type === 'link' && (draft.url.trim() || draft.image)) {
    prompt = {
      title: 'Switch capture type?',
      bodyHtml: '<p>The link and its preview image will be cleared. Your title, note, tags, and collection stay.</p>',
    };
  }
  if (!prompt) {
    performSwitchCaptureType(modal, newType);
    return;
  }
  openConfirm({
    eyebrow: 'Unsaved capture',
    title: prompt.title,
    bodyHtml: prompt.bodyHtml,
    confirmLabel: 'Switch tab',
    cancelLabel: 'Keep editing',
    danger: true,
    onConfirm: async () => {
      if (state.modal !== modal || modal.capture !== cap) return;
      performSwitchCaptureType(modal, newType);
      window.setTimeout(() => focusCaptureTypeField(modal, newType), 0);
    },
  });
}

/* ------------------------------------------------------------------ */
/* Saving                                                              */
/* ------------------------------------------------------------------ */

async function uploadImageBlob(blob) {
  const data = await api('/api/upload', {
    method: 'POST',
    body: blob,
    headers: { 'Content-Type': blob.type || 'image/jpeg' },
  });
  if (!data?.image) throw new Error('The image could not be uploaded.');
  return data.image;
}

async function uploadDocumentFile(file) {
  const data = await api('/api/upload-file', {
    method: 'POST',
    body: file,
    headers: {
      'Content-Type': file.type || 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name || 'file'),
    },
  });
  const uploaded = data?.file;
  if (!uploaded || !uploaded.stored) throw new Error('The file could not be uploaded. Try again.');
  return { name: uploaded.name, stored: uploaded.stored, size: uploaded.size, mimeType: uploaded.mimeType };
}

/** Save a compact clipboard capture using the same upload and item endpoints as full capture. */
export async function saveQuickCapture({ type, url = '', title = '', note = '', imageBlob = null, collectionId = '' }) {
  const payload = {
    type,
    title: String(title || '').trim(),
    note: String(note || '').trim(),
    tags: [],
    collectionId: collectionId || null,
    backgroundColor: null,
  };
  if (type === 'link') {
    const normalized = normalizeUserUrl(url);
    if (!normalized) throw new Error('That clipboard text is not a valid web address.');
    payload.url = normalized;
    payload.source = '';
    payload.image = null;
    payload.imageAlt = payload.title || hostOf(normalized) || '';
  } else if (type === 'thought') {
    if (!payload.note) throw new Error('Write a thought first.');
  } else if (type === 'image') {
    if (!imageBlob) throw new Error('There is no clipboard image to save.');
    const file = imageBlob instanceof File ? imageBlob : new File([imageBlob], 'clipboard.png', { type: imageBlob.type || 'image/png' });
    const prepared = await prepareImageFile(file);
    payload.image = await uploadImageBlob(prepared);
    payload.imageAlt = payload.title || 'Clipboard image';
    payload.url = '';
    payload.source = '';
  } else {
    throw new Error('Choose a capture type.');
  }
  const response = await api('/api/items', { method: 'POST', body: payload });
  return response.item;
}

/** True when a capture popover or quick capture has content that is not saved yet. */
export function captureIsDirty(modal) {
  if (!modal) return false;
  if (modal.kind === 'quick-capture') return Boolean(modal.quick?.dirty);
  if (modal.kind !== 'capture') return false;
  const draft = modal.capture?.draft;
  if (!draft) return false;
  return Boolean(
    String(draft.url || '').trim() ||
      String(draft.title || '').trim() ||
      String(draft.note || '').trim() ||
      String(draft.source || '').trim() ||
      draft.pendingImage ||
      draft.pendingImageUrl ||
      draft.pendingFile ||
      draft.uploadedFile ||
      draft.image ||
      (Array.isArray(draft.tags) && draft.tags.length) ||
      draft.collectionId
  );
}

/** Ask before replacing or discarding an unsaved capture; otherwise run the action. */
export function guardUnsavedCapture(proceed) {
  const modal = state.modal;
  if (!modal || !['capture', 'quick-capture'].includes(modal.kind) || !captureIsDirty(modal)) {
    proceed();
    return;
  }
  openConfirm({
    eyebrow: 'Unsaved capture',
    title: 'Replace this capture?',
    bodyHtml: '<p>You have an unsaved capture open. Continuing will discard it. Save it first if you want to keep it.</p>',
    confirmLabel: 'Discard and continue',
    cancelLabel: 'Keep editing',
    danger: true,
    onConfirm: async () => {
      closeBaseModal({ restoreFocus: false, force: true });
      proceed();
    },
  });
}

async function submitCapture(modal) {
  const cap = modal.capture;
  const draft = cap.draft;
  const layer = modal.layer;
  if (cap.submitting) return;

  syncCaptureFields(modal);
  setCaptureError(modal, '');
  let error = '';
  let focusSelector = '';

  if (draft.type === 'link') {
    const normalized = normalizeUserUrl(draft.url);
    if (!normalized) {
      error = 'Add a link first — the URL is always kept.';
      focusSelector = '#cap-url';
    } else {
      draft.url = normalized;
    }
  } else if (draft.type === 'thought') {
    if (!draft.note.trim()) {
      error = 'Write a thought first.';
      focusSelector = '#cap-note';
    }
  } else if (draft.type === 'image') {
    if (!draft.pendingImage) {
      error = 'Choose an image first.';
      focusSelector = '[data-cap-dropzone]';
    }
  } else if (draft.type === 'file') {
    if (!draft.pendingFile) {
      error = 'Choose a file first.';
      focusSelector = '[data-cap-dropzone]';
    } else if (draft.pendingFile.size > MAX_FILE_BYTES) {
      error = 'That file is larger than 50 MB. Choose a smaller file.';
      focusSelector = '[data-cap-dropzone]';
    }
  }
  if (error) {
    setCaptureError(modal, error);
    layer.querySelector(focusSelector)?.focus();
    return;
  }

  cap.submitting = true;
  modal.busy = true;
  const saveButton = layer.querySelector('#capture-save');
  const originalLabel = saveButton.textContent;
  saveButton.disabled = true;
  saveButton.textContent = 'Saving…';

  try {
    let image = null;
    let fileMeta = null;
    if ((draft.type === 'image' || draft.type === 'link') && draft.pendingImage) {
      image = await uploadImageBlob(draft.pendingImage);
    } else if (draft.type === 'link' || draft.type === 'image') {
      image = draft.image || null;
    } else if (draft.type === 'file') {
      const original = draft.pendingFile;
      if (!original) throw new Error('Choose a file first.');
      if (draft.uploadedFile && draft.uploadedFile.original === original) {
        fileMeta = draft.uploadedFile.meta;
      } else {
        fileMeta = await uploadDocumentFile(original);
        draft.uploadedFile = { original, meta: fileMeta };
      }
    }

    const payload = {
      type: draft.type,
      title: draft.title.trim(),
      note: draft.note.trim(),
      tags: draft.tags,
      collectionId: draft.collectionId || null,
      backgroundColor: draft.type === 'file' ? null : draft.backgroundColor || null,
    };
    if (draft.type === 'link') {
      payload.url = draft.url;
      payload.source = draft.source.trim();
      payload.image = image;
      payload.imageAlt = draft.imageAlt || draft.title.trim() || draft.source.trim() || '';
    } else if (draft.type === 'image') {
      if (!image) throw new Error('The image could not be uploaded.');
      payload.url = normalizeUserUrl(draft.url);
      payload.source = draft.source.trim();
      payload.image = image;
      payload.imageAlt = draft.imageAlt || draft.title.trim() || '';
    } else if (draft.type === 'file') {
      payload.url = '';
      payload.source = '';
      payload.file = fileMeta;
    }

    const response = await api('/api/items', { method: 'POST', body: payload });
    const item = response.item;
    if (draft.pendingImageUrl) {
      URL.revokeObjectURL(draft.pendingImageUrl);
      draft.pendingImageUrl = '';
    }
    draft.pendingImage = null;
    draft.pendingFile = null;
    draft.uploadedFile = null;
    closeBaseModal({ restoreFocus: false, force: true });
    const refreshed = await refreshAfterWrite();
    if (refreshed) {
      showToast('Saved to Inbox.', {
        actionLabel: 'Open',
        onAction: () => openInspector(item.id, null),
      });
    }
  } catch (caught) {
    cap.submitting = false;
    modal.busy = false;
    saveButton.disabled = false;
    saveButton.textContent = originalLabel;
    setCaptureError(modal, caught?.message || 'Could not save this capture. Try again.');
  }
}

/* ------------------------------------------------------------------ */
/* Open capture                                                        */
/* ------------------------------------------------------------------ */

export function openCapture(preferredType = 'link', trigger = null, options = {}) {
  const prefill = options?.prefill && typeof options.prefill === 'object' ? options.prefill : null;
  const type = prefill && CAPTURE_TYPES.includes(prefill.type)
    ? prefill.type
    : CAPTURE_TYPES.includes(preferredType)
      ? preferredType
      : 'link';
  const draft = newCaptureDraft(type);
  if (prefill) {
    if (typeof prefill.url === 'string') draft.url = prefill.url;
    if (typeof prefill.note === 'string') draft.note = prefill.note;
    if (typeof prefill.title === 'string') {
      draft.title = prefill.title;
      if (prefill.title) draft.titleTouched = true;
    }
    if (typeof prefill.source === 'string') draft.source = prefill.source;
    if (prefill.collectionId && collectionById(prefill.collectionId)) draft.collectionId = prefill.collectionId;
    if (prefill.imageBlob instanceof Blob) {
      draft.type = 'image';
      draft.pendingImage = new File([prefill.imageBlob], 'clipboard.png', { type: prefill.imageBlob.type || 'image/png' });
      draft.pendingImageUrl = URL.createObjectURL(draft.pendingImage);
    }
  }

  openBaseModal({
    kind: 'capture',
    html: captureShellMarkup(draft.type),
    trigger,
    beforeClose: () => {
      const modal = state.modal;
      if (!modal || modal.kind !== 'capture' || !captureIsDirty(modal)) return true;
      openConfirm({
        eyebrow: 'Unsaved capture',
        title: 'Discard this capture?',
        bodyHtml: '<p>This capture has not been saved. Closing now will discard what you typed or pasted.</p>',
        confirmLabel: 'Discard capture',
        cancelLabel: 'Keep editing',
        danger: true,
        onConfirm: async () => {
          closeBaseModal({ restoreFocus: false, force: true });
        },
      });
      return false;
    },
    initialFocus: (layer) =>
      layer.querySelector('#cap-url, #cap-note, [data-cap-dropzone]') || layer.querySelector('#cap-title'),
    onReady: (layer, signal, modal) => {
      modal.capture = {
        draft,
        tagEditor: null,
        submitting: false,
        fetchSeq: 0,
        fetchingFor: '',
        fetchDebounce: debounce(() => {
          if (state.modal === modal) loadPreview(modal, false);
        }, 850),
        previewSoon: debounce(() => {
          if (state.modal !== modal) return;
          updateCapturePreview(modal);
          refreshCaptureSuggestions(modal);
        }, 160),
      };

      signal.addEventListener(
        'abort',
        () => {
          modal.capture?.fetchDebounce?.cancel?.();
          modal.capture?.previewSoon?.cancel?.();
          if (draft.pendingImageUrl) {
            URL.revokeObjectURL(draft.pendingImageUrl);
            draft.pendingImageUrl = '';
          }
          draft.pendingFile = null;
          draft.uploadedFile = null;
        },
        { once: true }
      );

      layer.querySelector('.capture-tabs')?.addEventListener(
        'click',
        (event) => {
          const tab = event.target.closest('[data-capture-type]');
          if (tab) switchCaptureType(modal, tab.dataset.captureType);
        },
        { signal }
      );

      layer.querySelector('#capture-form')?.addEventListener(
        'submit',
        (event) => {
          event.preventDefault();
          submitCapture(modal);
        },
        { signal }
      );

      const fields = layer.querySelector('#capture-fields');
      fields?.addEventListener(
        'click',
        (event) => {
          const target = event.target instanceof Element ? event.target : null;
          if (!target) return;
          if (target.closest('[data-cap-fetch]')) {
            loadPreview(modal, true);
            return;
          }
          if (target.closest('[data-cap-image-choose]')) {
            layer.querySelector('#cap-image-file')?.click();
            return;
          }
          if (target.closest('[data-cap-image-remove]')) {
            removeCaptureImage(modal);
            return;
          }
          if (target.closest('[data-cap-file-choose]')) {
            if (!modal.capture.submitting) layer.querySelector('#cap-file-input')?.click();
            return;
          }
          if (target.closest('[data-cap-file-remove]')) {
            removeDocumentFile(modal);
            return;
          }
          const zone = target.closest('[data-cap-dropzone]');
          if (zone) {
            if (draft.type === 'file') layer.querySelector('#cap-file-input')?.click();
            else if (draft.type === 'image') layer.querySelector('#cap-image-file')?.click();
          }
        },
        { signal }
      );

      fields?.addEventListener(
        'keydown',
        (event) => {
          const target = event.target instanceof Element ? event.target : null;
          if (!target) return;
          if (event.key === 'Enter' && target.id === 'cap-url') {
            event.preventDefault();
            loadPreview(modal, true);
            return;
          }
          if (target.closest('[data-cap-dropzone]') && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault();
            if (draft.type === 'file') layer.querySelector('#cap-file-input')?.click();
            else if (draft.type === 'image') layer.querySelector('#cap-image-file')?.click();
          }
        },
        { signal }
      );

      fields?.addEventListener(
        'change',
        (event) => {
          if (event.target?.id === 'cap-image-file') {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) handleCaptureFile(modal, file);
            return;
          }
          if (event.target?.id === 'cap-file-input') {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) handleDocumentFile(modal, file);
          }
        },
        { signal }
      );

      const clearDropHighlight = () => {
        layer.querySelectorAll('.dropzone.is-dragging').forEach((zone) => zone.classList.remove('is-dragging'));
      };
      fields?.addEventListener(
        'dragover',
        (event) => {
          const zone = event.target.closest?.('[data-cap-dropzone]');
          const fallback = draft.type === 'file' ? fields.querySelector('.dropzone--file') : null;
          if (!zone && !fallback) return;
          event.preventDefault();
          if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
          (zone || fallback).classList.add('is-dragging');
        },
        { signal }
      );
      fields?.addEventListener(
        'dragleave',
        (event) => {
          if (event.relatedTarget instanceof Node && fields.contains(event.relatedTarget)) return;
          clearDropHighlight();
        },
        { signal }
      );
      fields?.addEventListener(
        'drop',
        (event) => {
          let zone = event.target.closest?.('[data-cap-dropzone]');
          if (!zone && draft.type === 'file') zone = fields.querySelector('.dropzone--file');
          if (!zone) return;
          event.preventDefault();
          clearDropHighlight();
          const file = event.dataTransfer?.files?.[0];
          if (!file) {
            setCaptureError(modal, 'No file was found in that drop. Try choosing the file instead.');
            return;
          }
          if (draft.type === 'file') handleDocumentFile(modal, file);
          else if (draft.type === 'image') handleCaptureFile(modal, file);
        },
        { signal }
      );

      /* In file mode, dropping anywhere on the capture sheet accepts the file. */
      layer.addEventListener(
        'dragover',
        (event) => {
          if (draft.type !== 'file') return;
          const types = Array.from(event.dataTransfer?.types || []);
          if (types.length && !types.includes('Files')) return;
          event.preventDefault();
          if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
          fields?.querySelector('.dropzone--file')?.classList.add('is-dragging');
        },
        { signal }
      );
      layer.addEventListener(
        'drop',
        (event) => {
          if (draft.type !== 'file') return;
          if (event.target instanceof Element && event.target.closest('#capture-fields')) return;
          const files = event.dataTransfer?.files;
          if (!files?.length) return;
          event.preventDefault();
          clearDropHighlight();
          handleDocumentFile(modal, files[0]);
        },
        { signal }
      );

      layer.addEventListener(
        'paste',
        (event) => {
          if (draft.type !== 'image') return;
          const target = event.target instanceof Element ? event.target : null;
          if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
          const items = Array.from(event.clipboardData?.items || []);
          const imageItem = items.find((item) => item.kind === 'file' && String(item.type || '').startsWith('image/'));
          if (!imageItem) {
            const target = event.target instanceof Element ? event.target : null;
            const editable = target?.closest('input, textarea, [contenteditable="true"]');
            if (editable) return;
            event.preventDefault();
            const hasText = items.some((item) => item.kind === 'string' && item.type === 'text/plain');
            setCaptureError(
              modal,
              hasText
                ? 'The clipboard has text, not an image. Copy a screenshot or image, then press Ctrl+V.'
                : 'The clipboard does not contain an image. Copy a screenshot or image, then press Ctrl+V.'
            );
            return;
          }
          event.preventDefault();
          const file = imageItem.getAsFile();
          if (!file) {
            setCaptureError(modal, 'The clipboard image could not be read. Try copying it again.');
            return;
          }
          handleCaptureFile(modal, file);
        },
        { signal }
      );

      layer.addEventListener(
        'click',
        (event) => {
          const target = event.target instanceof Element ? event.target : null;
          if (!target) return;
          const tagButton = target.closest('[data-cap-suggest-tag]');
          if (tagButton) {
            acceptCaptureTag(modal, tagButton.dataset.capSuggestTag);
            return;
          }
          const collectionButton = target.closest('[data-cap-suggest-collection]');
          if (collectionButton) acceptCaptureCollection(modal, collectionButton.dataset.capSuggestCollection);
        },
        { signal }
      );

      mountCaptureFields(modal);
    },
  });
}
