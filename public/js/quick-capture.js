/* Quick capture popover: reads clipboard text, links, or images and saves to Inbox. */

import { state } from './core.js';
import {
  openBaseModal,
  closeBaseModal,
  openConfirm,
  normalizeAppSettings,
  isDesktop,
  invokeTauri,
  showToast,
} from './core.js';
import { esc, icon, hostOf, normalizeUserUrl } from './utils.js';
import { refreshAfterWrite } from './views.js';
import { openInspector } from './inspector.js';
import { openCapture, saveQuickCapture, guardUnsavedCapture, captureIsDirty } from './capture.js';

function hasClipboardText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

async function readClipboardPayload() {
  if (isDesktop()) {
    try {
      const payload = await invokeTauri('clipboard_read');
      if (!payload || payload.kind === 'empty') return { kind: 'empty' };
      if (payload.kind === 'image' && payload.imageBase64) {
        const binary = atob(payload.imageBase64);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
        const blob = new Blob([bytes], { type: payload.mime || 'image/png' });
        return { kind: 'image', blob };
      }
      if (payload.kind === 'text') return { kind: 'text', text: payload.text || '' };
      return { kind: 'empty' };
    } catch (error) {
      const message = typeof error === 'string' ? error : error?.message || 'Could not read the clipboard.';
      return { kind: 'error', message };
    }
  }
  try {
    const text = await navigator.clipboard.readText();
    if (hasClipboardText(text)) return { kind: 'text', text };
    return { kind: 'empty' };
  } catch {
    return {
      kind: 'error',
      message: 'This browser has not allowed clipboard access. Use the desktop app for clipboard capture, or paste into the full capture window.',
    };
  }
}

function quickDraftFromClipboard(payload) {
  if (!payload || payload.kind !== 'text') return null;
  const raw = String(payload.text || '');
  const trimmed = raw.trim();
  const singleLine = !trimmed.includes('\n') && trimmed.length <= 2048;
  const looksLikeLink = /^https?:\/\/\S+$/i.test(trimmed) || (/^[^\s]+\.[a-z]{2,}(?:[/?#]\S*)?$/i.test(trimmed) && !/\s/.test(trimmed));
  if (singleLine && looksLikeLink) {
    const normalized = normalizeUserUrl(trimmed);
    if (normalized) {
      return { type: 'link', url: normalized, title: '', note: '', label: hostOf(normalized) || 'Web link' };
    }
  }
  return { type: 'thought', url: '', note: raw.trimEnd(), title: '', label: 'Text note' };
}

function collectionsOptions(selected = '') {
  const collections = state.library.collections || [];
  const valid = collections.some((collection) => collection.id === selected) ? selected : '';
  return [
    ['', 'Inbox (Unsorted) — decide later'],
    ...collections.map((collection) => [collection.id, `Inbox → ${collection.name}`]),
  ]
    .map(([value, label]) => `<option value="${esc(value)}"${value === valid ? ' selected' : ''}>${esc(label)}</option>`)
    .join('');
}

export function openQuickCapture({ trigger = null, readClipboard = true } = {}) {
  guardUnsavedCapture(() => openQuickCaptureNow({ trigger, readClipboard }));
}

function openQuickCaptureNow({ trigger = null, readClipboard = true } = {}) {
  const html = `<section class="modal quick-capture-modal" role="dialog" aria-modal="true" aria-labelledby="quick-capture-title">
    <header class="quick-capture-head">
      <div>
        <p class="eyebrow">Quick capture <span class="eyebrow-slash">/</span> Clipboard</p>
        <h2 class="sheet-title" id="quick-capture-title">Save it before it slips away</h2>
      </div>
      <button type="button" class="icon-btn" data-close-modal aria-label="Close quick capture">${icon('close', 18)}</button>
    </header>
    <div class="quick-capture-body" id="quick-capture-body">
      <p class="quick-capture-loading">Reading the clipboard…</p>
    </div>
    <footer class="quick-capture-foot">
      <p class="foot-note">${icon('inbox', 14)} Saves to Inbox. Collection is optional.</p>
      <div class="foot-actions">
        <button type="button" class="btn btn-quiet btn-small" id="quick-capture-full">Open full capture</button>
        <button type="button" class="btn btn-accent btn-small" id="quick-capture-save" disabled>Save to Inbox</button>
      </div>
    </footer>
  </section>`;

  openBaseModal({
    kind: 'quick-capture',
    html,
    trigger,
    initialFocus: '#quick-capture-body',
    beforeClose: () => {
      const modal = state.modal;
      if (!modal || modal.kind !== 'quick-capture' || !captureIsDirty(modal)) return true;
      openConfirm({
        eyebrow: 'Unsaved quick capture',
        title: 'Discard this capture?',
        bodyHtml: '<p>This clipboard capture has not been saved yet. Closing now will discard it.</p>',
        confirmLabel: 'Discard capture',
        cancelLabel: 'Keep editing',
        danger: true,
        onConfirm: async () => {
          closeBaseModal({ restoreFocus: false, force: true });
        },
      });
      return false;
    },
    onReady: (layer, signal, modal) => {
      modal.quick = { payload: null, draft: null, dirty: false, previewUrl: '', saving: false, source: 'clipboard' };
      const body = layer.querySelector('#quick-capture-body');
      const saveButton = layer.querySelector('#quick-capture-save');
      const fullButton = layer.querySelector('#quick-capture-full');

      const revokePreview = () => {
        if (modal.quick?.previewUrl) {
          URL.revokeObjectURL(modal.quick.previewUrl);
          modal.quick.previewUrl = '';
        }
      };
      const markDirty = () => {
        modal.quick.dirty = true;
        saveButton.disabled = !modal.quick.draft || modal.quick.saving;
      };
      const readBody = () => {
        const draft = modal.quick.draft;
        if (!draft) return null;
        const title = layer.querySelector('#quick-title')?.value ?? '';
        const note = layer.querySelector('#quick-note')?.value ?? '';
        const collectionId = layer.querySelector('#quick-collection')?.value || '';
        return { ...draft, title, note, collectionId };
      };
      const updatePreview = () => {
        const draft = modal.quick.draft;
        const target = layer.querySelector('#quick-capture-preview');
        if (!target || !draft) return;
        const title = layer.querySelector('#quick-title')?.value.trim();
        const note = layer.querySelector('#quick-note')?.value ?? '';
        const collectionId = layer.querySelector('#quick-collection')?.value || '';
        const collection = state.library.collections.find((item) => item.id === collectionId);
        if (draft.type === 'image') {
          target.innerHTML = `<img src="${esc(modal.quick.previewUrl)}" alt="Clipboard image preview" /><div><p class="eyebrow">Image</p><strong>${esc(title || 'Clipboard image')}</strong><span>${esc(collection ? `Inbox → ${collection.name}` : 'Inbox')}</span></div>`;
        } else if (draft.type === 'link') {
          target.innerHTML = `<span class="quick-capture-kind">${icon('link', 16)} Link</span><div><strong>${esc(title || draft.label || 'Web link')}</strong><span class="quick-capture-url" title="${esc(draft.url)}">${esc(draft.url)}</span><span>${esc(collection ? `Inbox → ${collection.name}` : 'Inbox')}</span></div>`;
        } else {
          const preview = note.trim().replace(/\s+/g, ' ').slice(0, 180);
          target.innerHTML = `<span class="quick-capture-kind">${icon('thought', 16)} Thought</span><div><strong>${esc(title || 'Text note')}</strong><span class="quick-capture-snippet">${esc(preview || 'Empty note')}</span><span>${esc(collection ? `Inbox → ${collection.name}` : 'Inbox')}</span></div>`;
        }
      };
      const setDraftFromPayload = (payload) => {
        revokePreview();
        modal.quick.payload = payload;
        if (payload.kind === 'text') {
          const draft = quickDraftFromClipboard(payload);
          modal.quick.draft = { ...draft, collectionId: '' };
          modal.quick.previewUrl = '';
        } else if (payload.kind === 'image') {
          modal.quick.previewUrl = URL.createObjectURL(payload.blob);
          modal.quick.draft = { type: 'image', url: '', note: '', title: '', label: 'Clipboard image', collectionId: '' };
        } else {
          modal.quick.draft = null;
        }
        modal.quick.dirty = false;
      };
      const renderBody = () => {
        const payload = modal.quick.payload;
        const draft = modal.quick.draft;
        saveButton.disabled = !draft || modal.quick.saving;
        if (!payload || payload.kind === 'empty') {
          body.innerHTML = `<div class="quick-capture-empty"><p><strong>The clipboard is empty.</strong></p><p>Copy text, a link, or an image in another app, then read the clipboard again.</p><button type="button" class="btn btn-outline btn-small" id="quick-read-again">${icon('refresh', 14)} Read clipboard again</button></div>`;
          layer.querySelector('#quick-read-again')?.addEventListener('click', () => loadClipboard(), { signal });
          return;
        }
        if (payload.kind === 'error') {
          body.innerHTML = `<div class="quick-capture-empty"><p><strong>Clipboard not available.</strong></p><p>${esc(payload.message)}</p><button type="button" class="btn btn-outline btn-small" id="quick-read-again">${icon('refresh', 14)} Try again</button></div>`;
          layer.querySelector('#quick-read-again')?.addEventListener('click', () => loadClipboard(), { signal });
          return;
        }
        if (draft.type === 'link') {
          body.innerHTML = `<div class="quick-capture-preview" id="quick-capture-preview"></div>
            <label class="field"><span class="field-label">Link</span><input id="quick-url" type="url" maxlength="2048" value="${esc(draft.url)}" autocomplete="off" spellcheck="false" /></label>
            <label class="field"><span class="field-label">Title <span class="opt">Optional</span></span><input id="quick-title" type="text" maxlength="180" value="${esc(draft.title)}" placeholder="Name this link" autocomplete="off" /></label>
            <label class="field"><span class="field-label">Note <span class="opt">Optional</span></span><textarea id="quick-note" rows="2" maxlength="2000" placeholder="Why is this useful?">${esc(draft.note)}</textarea></label>
            <label class="field"><span class="field-label">Destination</span><select id="quick-collection">${collectionsOptions('')}</select></label>`;
        } else if (draft.type === 'image') {
          body.innerHTML = `<div class="quick-capture-preview" id="quick-capture-preview"></div>
            <label class="field"><span class="field-label">Title <span class="opt">Optional</span></span><input id="quick-title" type="text" maxlength="180" value="${esc(draft.title)}" placeholder="Name this image" autocomplete="off" /></label>
            <label class="field"><span class="field-label">Note <span class="opt">Optional</span></span><textarea id="quick-note" rows="2" maxlength="2000" placeholder="What is in this image?">${esc(draft.note)}</textarea></label>
            <label class="field"><span class="field-label">Destination</span><select id="quick-collection">${collectionsOptions('')}</select></label>`;
        } else {
          body.innerHTML = `<div class="quick-capture-preview" id="quick-capture-preview"></div>
            <label class="field"><span class="field-label">Thought</span><textarea id="quick-note" rows="5" maxlength="2000">${esc(draft.note)}</textarea></label>
            <label class="field"><span class="field-label">Title <span class="opt">Optional</span></span><input id="quick-title" type="text" maxlength="180" value="${esc(draft.title)}" placeholder="Name this note" autocomplete="off" /></label>
            <label class="field"><span class="field-label">Destination</span><select id="quick-collection">${collectionsOptions('')}</select></label>`;
        }
        body.querySelectorAll('input, textarea, select').forEach((field) => {
          field.addEventListener('input', () => {
            markDirty();
            updatePreview();
          }, { signal });
          field.addEventListener('change', () => {
            markDirty();
            updatePreview();
          }, { signal });
        });
        updatePreview();
        setTimeout(() => {
          if (state.modal !== modal) return;
          const focusTarget = body.querySelector('#quick-note, #quick-title, #quick-url');
          focusTarget?.focus({ preventScroll: true });
          if (focusTarget instanceof HTMLTextAreaElement && focusTarget.id === 'quick-note') {
            focusTarget.setSelectionRange(focusTarget.value.length, focusTarget.value.length);
          }
        }, 20);
      };
      const loadClipboard = async () => {
        const payload = await readClipboardPayload();
        if (state.modal !== modal) return;
        setDraftFromPayload(payload);
        renderBody();
      };

      modal.quick.load = loadClipboard;
      if (readClipboard) loadClipboard();
      else renderBody();

      saveButton.addEventListener('click', async () => {
        if (modal.quick.saving || !modal.quick.draft) return;
        const draft = readBody();
        const currentType = draft.type;
        const url = layer.querySelector('#quick-url')?.value || draft.url || '';
        const checkUrl = currentType === 'link' ? normalizeUserUrl(url) : '';
        if (currentType === 'link' && !checkUrl) {
          showToast('Add a valid web address first.', { duration: 5000 });
          return;
        }
        modal.quick.saving = true;
        saveButton.disabled = true;
        saveButton.textContent = 'Saving…';
        try {
          const item = await saveQuickCapture({
            type: currentType,
            url: checkUrl,
            title: draft.title,
            note: draft.note,
            imageBlob: currentType === 'image' ? modal.quick.payload?.blob : null,
            collectionId: draft.collectionId,
          });
          revokePreview();
          modal.quick.dirty = false;
          modal.quick.saving = false;
          closeBaseModal({ restoreFocus: false, force: true });
          const refreshed = await refreshAfterWrite();
          if (refreshed) {
            showToast('Saved to Inbox.', {
              actionLabel: 'Open',
              onAction: () => openInspector(item.id, null),
            });
          }
        } catch (error) {
          modal.quick.saving = false;
          saveButton.disabled = false;
          saveButton.textContent = 'Save to Inbox';
          showToast(error?.message || 'Could not save this capture.', { duration: 6500 });
        }
      }, { signal });

      fullButton.addEventListener('click', () => {
        if (modal.quick.saving) return;
        const draft = readBody();
        const payload = modal.quick.payload;
        const prefill = draft
          ? {
              type: draft.type,
              url: layer.querySelector('#quick-url')?.value || draft.url || '',
              title: draft.title,
              note: draft.note,
              collectionId: draft.collectionId,
              imageBlob: draft.type === 'image' ? payload?.blob : null,
            }
          : null;
        modal.quick.dirty = false;
        closeBaseModal({ restoreFocus: false, force: true });
        openCapture(prefill?.type || 'link', trigger, { prefill });
      }, { signal });

      signal.addEventListener('abort', revokePreview, { once: true });
    },
  });
}
