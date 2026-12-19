/* Markup + small helpers for the Capture modal. Behavior lives in capture.js. */

import { esc, icon, fileKindLabel, formatFileSize } from './utils.js';
import { state } from './core.js';

export const CAPTURE_TABS = [
  { type: 'link', label: 'Link', desc: 'Webpage or pin', icon: 'link' },
  { type: 'thought', label: 'Thought', desc: 'A passing idea', icon: 'thought' },
  { type: 'image', label: 'Image', desc: 'Upload a photo', icon: 'image' },
  { type: 'file', label: 'File', desc: 'Any document', icon: 'file' },
];

export function captureTabsMarkup(activeType) {
  return CAPTURE_TABS.map((tab) => {
    const active = tab.type === activeType;
    return `<button type="button" class="capture-tab${active ? ' is-active' : ''}" id="cap-tab-${tab.type}" data-capture-type="${tab.type}" aria-pressed="${active}">
      <span class="capture-tab-icon">${icon(tab.icon, 17)}</span>
      <span class="capture-tab-text"><span class="capture-tab-label">${tab.label}</span><span class="capture-tab-desc">${tab.desc}</span></span>
    </button>`;
  }).join('');
}

export function captureImageActionsMarkup(draft) {
  const hasImage = Boolean(draft.pendingImageUrl || draft.image);
  return `<button type="button" class="link-btn" data-cap-image-choose>${hasImage ? 'Replace image' : 'Choose image'}</button>${
    hasImage ? '<button type="button" class="link-btn link-btn--muted" data-cap-image-remove>Remove</button>' : ''
  }`;
}

function collectionOptions(current, collections) {
  const valid = collections.some((collection) => collection.id === current) ? current : '';
  const options = [['', 'Unsorted — decide later'], ...collections.map((collection) => [collection.id, collection.name])];
  return options
    .map(
      ([value, label]) =>
        `<option value="${esc(value)}"${value === valid ? ' selected' : ''}>${esc(label)}</option>`
    )
    .join('');
}

function captureBackgroundMarkup(draft) {
  const current = String(draft.backgroundColor || '').toLowerCase();
  const presets = state.library.settings?.colorPresets || [];
  return `<div class="field" data-cap-bg-field>
    <div class="label-row">
      <span class="field-label">Card background <span class="opt">Optional</span></span>
      <span class="field-hint">Used only when there is no photo</span>
    </div>
    <div class="color-custom">
      <label class="color-picker" for="cap-bg-color">
        <input id="cap-bg-color" type="color" value="${esc(current || '#1c1c1c')}" aria-label="Choose card background colour" />
        <span>Background</span>
      </label>
      <label class="color-hex" for="cap-bg-hex">
        <span class="sr-only">Background hex value</span>
        <input id="cap-bg-hex" type="text" value="${esc(current)}" maxlength="7" autocomplete="off" spellcheck="false" placeholder="Theme default" />
      </label>
      <button type="button" class="link-btn link-btn--muted" data-cap-bg-reset>Use theme default</button>
    </div>
    ${presets.length ? `<div class="color-presets" aria-label="Saved colour presets">${presets.map((hex) => `<button type="button" class="color-preset" data-cap-bg-preset="${esc(hex)}" style="--swatch:${esc(hex)}" aria-label="Use ${esc(hex)}"></button>`).join('')}</div>` : ''}
  </div>`;
}

function tagsFieldMarkup() {
  return `<div class="field">
    <div class="label-row">
      <span class="field-label">Tags <span class="opt">Optional</span></span>
      <span class="field-hint">Enter or comma to add</span>
    </div>
    <div id="cap-tags"></div>
  </div>`;
}

function collectionFieldMarkup(draft, collections) {
  return `<label class="field">
    <span class="field-label">Collection <span class="opt">Optional</span></span>
    <select id="cap-collection">${collectionOptions(draft.collectionId, collections)}</select>
  </label>`;
}

function linkFieldsMarkup(draft, collections) {
  const hasImage = Boolean(draft.pendingImageUrl || draft.image);
  const statusClass =
    draft.fetchState === 'success'
      ? ' is-ok'
      : draft.fetchState === 'error'
        ? ' is-warn'
        : draft.fetchState === 'loading'
          ? ' is-loading'
          : '';
  return `<div class="field">
      <label class="field-label" for="cap-url">Link URL <span class="req">Required</span></label>
      <div class="url-input-row">
        <input id="cap-url" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://www.pinterest.com/pin/…" value="${esc(draft.url)}" aria-describedby="cap-url-status" />
        <button type="button" class="btn btn-outline btn-small" data-cap-fetch ${draft.fetchState === 'loading' ? 'disabled' : ''}>${draft.fetchState === 'loading' ? 'Looking…' : 'Fetch preview'}</button>
      </div>
      <p class="field-status${statusClass}" id="cap-url-status" aria-live="polite">${esc(draft.fetchMessage || 'Paste a link. We’ll try to find a title and preview, but the URL is always kept.')}</p>
    </div>
    <label class="field">
      <span class="field-label">Title <span class="opt">Optional</span></span>
      <input id="cap-title" type="text" maxlength="180" autocomplete="off" placeholder="Leave empty to use the page title or site name" value="${esc(draft.title)}" />
    </label>
    <label class="field">
      <span class="field-label">Source <span class="opt">Optional</span></span>
      <input id="cap-source" type="text" maxlength="120" autocomplete="off" placeholder="e.g. Pinterest, a friend, a magazine" value="${esc(draft.source)}" />
    </label>
    <label class="field">
      <span class="field-label">Note <span class="opt">Optional</span></span>
      <textarea id="cap-note" rows="3" placeholder="Why does it matter? A line for your future self.">${esc(draft.note)}</textarea>
    </label>
    <div class="field">
      <div class="label-row">
        <span class="field-label">Preview image <span class="opt">Optional</span></span>
        <span class="image-actions" data-cap-image-actions>${captureImageActionsMarkup(draft)}</span>
      </div>
      <input type="file" id="cap-image-file" class="sr-only" accept="image/*" tabindex="-1" />
      <p class="field-help" data-cap-image-help>${hasImage ? (draft.pendingImage ? 'Your chosen image will be used on the card.' : 'Fetched from the page. You can replace it.') : 'Fetched from the page when available, or choose your own.'}</p>
    </div>
    ${hasImage ? '' : captureBackgroundMarkup(draft)}
    ${tagsFieldMarkup()}
    ${collectionFieldMarkup(draft, collections)}`;
}

function thoughtFieldsMarkup(draft, collections) {
  return `<div class="field">
      <label class="field-label" for="cap-note">The thought <span class="req">Required</span></label>
      <textarea id="cap-note" class="thought-input" rows="6" placeholder="What’s on your mind? A sentence is enough.">${esc(draft.note)}</textarea>
    </div>
    <label class="field">
      <span class="field-label">Title <span class="opt">Optional</span></span>
      <input id="cap-title" type="text" maxlength="180" autocomplete="off" placeholder="Leave empty and we’ll use the first few words" value="${esc(draft.title)}" />
    </label>
    ${captureBackgroundMarkup(draft)}
    ${tagsFieldMarkup()}
    ${collectionFieldMarkup(draft, collections)}`;
}

function imageFieldsMarkup(draft, collections) {
  const hasImage = Boolean(draft.pendingImageUrl);
  const dropzone = hasImage
    ? `<div class="dropzone has-image" data-cap-dropzone role="button" tabindex="0" aria-label="Change selected image">
        <img src="${esc(draft.pendingImageUrl)}" alt="Selected image preview" />
        <span class="dropzone-overlay"><span class="dropzone-change">${icon('refresh', 15)} Choose a different image</span></span>
      </div>`
    : `<div class="dropzone" data-cap-dropzone role="button" tabindex="0" aria-label="Choose an image file">
        <span class="dropzone-icon">${icon('image', 28)}</span>
        <span class="dropzone-title">Drop an image here, paste with Ctrl+V, or click to choose</span>
        <span class="dropzone-hint">JPG, PNG, WebP, GIF, or AVIF · up to 15 MB</span>
      </div>`;
  return `<div class="field">
      <span class="field-label">Image file <span class="req">Required</span></span>
      ${dropzone}
      <input type="file" id="cap-image-file" class="sr-only" accept="image/*" tabindex="-1" />
    </div>
    <label class="field">
      <span class="field-label">Title <span class="opt">Optional</span></span>
      <input id="cap-title" type="text" maxlength="180" autocomplete="off" placeholder="Name this image" value="${esc(draft.title)}" />
    </label>
    <label class="field">
      <span class="field-label">Source <span class="opt">Optional</span></span>
      <input id="cap-source" type="text" maxlength="120" autocomplete="off" placeholder="e.g. Your camera, a studio, a friend" value="${esc(draft.source)}" />
    </label>
    <label class="field">
      <span class="field-label">Note <span class="opt">Optional</span></span>
      <textarea id="cap-note" rows="3" placeholder="What caught your eye?">${esc(draft.note)}</textarea>
    </label>
    <label class="field">
      <span class="field-label">Source URL <span class="opt">Optional</span></span>
      <input id="cap-image-url" type="text" inputmode="url" maxlength="2048" autocomplete="off" placeholder="https://…" value="${esc(draft.url)}" />
    </label>
    ${tagsFieldMarkup()}
    ${collectionFieldMarkup(draft, collections)}`;
}

function fileDropzoneMarkup(draft) {
  const file = draft.pendingFile;
  if (!file) {
    return `<div class="dropzone dropzone--file" data-cap-dropzone data-cap-file-dropzone role="button" tabindex="0" aria-label="Choose a file">
        <span class="dropzone-icon">${icon('upload', 26)}</span>
        <span class="dropzone-title">Drop a file here or click to choose</span>
        <span class="dropzone-hint">Any file up to 50 MB · documents, archives, audio, images, and more</span>
      </div>`;
  }
  const name = String(file.name || 'Selected file');
  const meta = [formatFileSize(file.size), file.type || 'Unknown type'].filter(Boolean).join(' · ');
  return `<div class="dropzone dropzone--file has-file" data-cap-dropzone data-cap-file-dropzone role="button" tabindex="0" aria-label="Replace selected file ${esc(name)}">
      <span class="file-drop-icon">${icon('file', 30)}</span>
      <span class="file-drop-body">
        <span class="file-drop-name">${esc(name)}</span>
        <span class="file-drop-meta">${esc(meta)}</span>
      </span>
      <span class="file-drop-badge">${esc(fileKindLabel({ name, mimeType: file.type }))}</span>
    </div>`;
}

function fileFieldsMarkup(draft, collections) {
  const hasFile = Boolean(draft.pendingFile);
  return `<div class="field">
      <div class="label-row">
        <span class="field-label">File <span class="req">Required</span></span>
        <span class="field-hint">Stored on this device</span>
      </div>
      ${fileDropzoneMarkup(draft)}
      <div class="file-pick-actions">
        <button type="button" class="btn btn-outline btn-small" data-cap-file-choose>${hasFile ? 'Replace file' : 'Choose file'}</button>
        ${hasFile ? '<button type="button" class="link-btn link-btn--muted" data-cap-file-remove>Remove</button>' : ''}
        <span class="file-pick-limit">Up to 50 MB</span>
      </div>
      <input type="file" id="cap-file-input" class="sr-only" tabindex="-1" />
      <p class="field-help">Saved as a download. beast never opens, previews, or runs the file.</p>
    </div>
    <label class="field">
      <span class="field-label">Title <span class="opt">Optional</span></span>
      <input id="cap-title" type="text" maxlength="180" autocomplete="off" placeholder="Leave empty to use the file name" value="${esc(draft.title)}" />
    </label>
    <label class="field">
      <span class="field-label">Note <span class="opt">Optional</span></span>
      <textarea id="cap-note" rows="3" placeholder="Why are you keeping this file? A line for your future self.">${esc(draft.note)}</textarea>
    </label>
    ${tagsFieldMarkup()}
    ${collectionFieldMarkup(draft, collections)}`;
}

export function captureFieldsMarkup(draft, collections) {
  if (draft.type === 'thought') return thoughtFieldsMarkup(draft, collections);
  if (draft.type === 'image') return imageFieldsMarkup(draft, collections);
  if (draft.type === 'file') return fileFieldsMarkup(draft, collections);
  return linkFieldsMarkup(draft, collections);
}

export function captureShellMarkup(activeType = 'link') {
  return `<section class="modal capture-modal" role="dialog" aria-modal="true" aria-labelledby="capture-title">
    <div class="capture-preview">
      <div class="preview-top">
        <span class="eyebrow">Live preview</span>
        <span class="preview-badge">Inbox</span>
      </div>
      <div class="preview-stage" id="capture-preview-card"></div>
      <p class="preview-caption">This is how the card will sit in your library. You can change everything later.</p>
    </div>
    <div class="capture-form-wrap">
      <header class="capture-head">
        <div>
          <p class="eyebrow">New capture</p>
          <h2 class="sheet-title" id="capture-title">What did you find?</h2>
        </div>
        <button type="button" class="icon-btn" data-close-modal aria-label="Close capture">${icon('close', 18)}</button>
      </header>
      <div class="capture-tabs" role="group" aria-label="Capture type">
        ${captureTabsMarkup(activeType)}
      </div>
      <form id="capture-form" class="capture-form" novalidate>
        <div id="capture-fields" class="capture-fields"></div>
        <div id="capture-suggestions" class="capture-suggestions"></div>
        <p class="form-error" id="capture-error" role="alert" hidden></p>
        <footer class="capture-foot">
          <p class="foot-note">${icon('inbox', 15)} New captures go to the Inbox for a quick look.</p>
          <div class="foot-actions">
            <button type="button" class="btn btn-outline" data-close-modal>Cancel</button>
            <button type="submit" class="btn btn-accent" id="capture-save">Save to Inbox</button>
          </div>
        </footer>
      </form>
    </div>
  </section>`;
}

const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'];

/** Validate, cap size, and gently shrink very large photos in the browser before upload. */
export async function prepareImageFile(file) {
  if (!file) throw new Error('Choose an image first.');
  let type = String(file.type || '').toLowerCase();
  if (type === 'image/jpg') type = 'image/jpeg';
  if (!ALLOWED_IMAGE_TYPES.includes(type)) {
    throw new Error('Use a JPG, PNG, WebP, GIF, or AVIF image.');
  }
  if (file.size > 15 * 1024 * 1024) {
    throw new Error('That image is larger than 15 MB. Choose a smaller file.');
  }
  if (type === 'image/gif' || file.size < 1.5 * 1024 * 1024) return file;

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error('decode'));
      element.src = objectUrl;
    });
    const maxSide = 2000;
    const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
    if (!Number.isFinite(scale) || scale >= 1) return file;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) return file;
    context.fillStyle = '#000505';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
    if (blob && blob.size < file.size) {
      const baseName = (file.name || 'image').replace(/\.[^.]+$/, '');
      return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' });
    }
    return file;
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
