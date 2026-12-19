/* Remote image loading and attachment/rendering state helpers. */

import { invokeTauri } from '../core.js';
import { isRemoteImageUrl, isSafeImageDataUrl } from '../email-sanitize.js';
import { state, alive } from './state.js';
import { friendlyError } from './model.js';
import { MAX_IMAGES_PER_CLICK } from './constants.js';

export function updateImageBar(wrapper) {
  const bar = wrapper.querySelector('[data-email-image-bar]');
  if (!bar) return;
  const messageId = wrapper.dataset.messageBlock || '';
  const remaining = wrapper.querySelectorAll('img[data-email-blocked-src]').length;
  const loadedCount = state.loadedImages.get(messageId)?.size || 0;
  const summary = bar.querySelector('[data-email-image-summary]');
  const button = bar.querySelector('[data-email-load-images]');
  const inlineCount = state.sanitized.get(messageId)?.inline || 0;
  if (remaining === 0) {
    const inlineText = inlineCount ? `${inlineCount} inline image${inlineCount === 1 ? '' : 's'} not loaded` : '';
    if (summary) summary.textContent = [loadedCount ? 'Remote images loaded.' : '', inlineText].filter(Boolean).join(' · ');
    if (button) button.hidden = true;
    if (loadedCount && !inlineCount) bar.hidden = true;
    return;
  }
  bar.hidden = false;
  if (summary) summary.textContent = [`${remaining} remote image${remaining === 1 ? '' : 's'} blocked`, inlineCount ? `${inlineCount} inline image${inlineCount === 1 ? '' : 's'} not loaded` : ''].filter(Boolean).join(' · ');
  if (button) {
    button.hidden = false;
    button.disabled = false;
    button.textContent = `Load ${Math.min(remaining, MAX_IMAGES_PER_CLICK)} image${Math.min(remaining, MAX_IMAGES_PER_CLICK) === 1 ? '' : 's'}`;
  }
}

export function applyLoadedImage(img, url, dataUrl) {
  img.setAttribute('src', dataUrl);
  img.removeAttribute('data-email-blocked-src');
  img.setAttribute('data-email-loaded-src', url);
  img.classList.remove('email-img-blocked');
  img.classList.add('email-img-loaded');
}

export function restoreLoadedImages(root) {
  if (!root || !state.loadedImages.size) {
    if (root) root.querySelectorAll('[data-message-block]').forEach(updateImageBar);
    return;
  }
  root.querySelectorAll('[data-message-block]').forEach((wrapper) => {
    const messageId = wrapper.dataset.messageBlock || '';
    const loaded = state.loadedImages.get(messageId);
    if (loaded?.size) {
      wrapper.querySelectorAll('img[data-email-blocked-src]').forEach((img) => {
        const url = img.getAttribute('data-email-blocked-src') || '';
        const dataUrl = loaded.get(url);
        if (dataUrl && isSafeImageDataUrl(dataUrl)) applyLoadedImage(img, url, dataUrl);
      });
    }
    updateImageBar(wrapper);
  });
}

export async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) break;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

export async function loadImages(button, messageId) {
  if (!state.root) return;
  const wrapper = button.closest('[data-message-block]') || state.root.querySelector(`[data-message-block="${CSS.escape(messageId)}"]`);
  if (!wrapper) return;
  const images = Array.from(wrapper.querySelectorAll('img[data-email-blocked-src]'));
  const targets = [];
  const seen = new Set();
  for (const img of images) {
    const url = img.getAttribute('data-email-blocked-src') || '';
    if (!url || seen.has(url) || !isRemoteImageUrl(url)) continue;
    seen.add(url);
    targets.push(url);
    if (targets.length >= MAX_IMAGES_PER_CLICK) break;
  }
  if (!targets.length) return;
  button.disabled = true;
  button.textContent = 'Loading…';
  const results = await mapLimit(targets, 4, async (url) => {
    try {
      const raw = await invokeTauri('email_fetch_image', { url });
      const dataUrl = String(raw?.dataUrl || '');
      const contentType = String(raw?.contentType || '');
      if (raw?.ok === false || !contentType.toLowerCase().startsWith('image/') || !isSafeImageDataUrl(dataUrl)) {
        throw { code: 'image_failed', message: 'That image could not be loaded.' };
      }
      return { url, dataUrl };
    } catch (error) {
      return { url, error: friendlyError(error, 'That image could not be loaded.').message };
    }
  });
  if (!alive() || !wrapper.isConnected) return;
  const loaded = state.loadedImages.get(messageId) || new Map();
  let failed = 0;
  for (const result of results) {
    if (!result.dataUrl) {
      failed += 1;
      continue;
    }
    loaded.set(result.url, result.dataUrl);
    wrapper.querySelectorAll('img[data-email-blocked-src]').forEach((img) => {
      if (img.getAttribute('data-email-blocked-src') === result.url) applyLoadedImage(img, result.url, result.dataUrl);
    });
  }
  state.loadedImages.set(messageId, loaded);
  updateImageBar(wrapper);
  if (failed) {
    const summary = wrapper.querySelector('[data-email-image-summary]');
    const remaining = wrapper.querySelectorAll('img[data-email-blocked-src]').length;
    if (summary) summary.textContent = `${remaining} remote image${remaining === 1 ? '' : 's'} still blocked · ${failed} could not be loaded`;
  }
}
