/* Small Email UI markup helpers. */

import { esc, icon } from '../utils.js';
import { providerInfo } from './model.js';

export function closeSvgButton() {
  return `<button type="button" class="icon-btn email-modal-close" data-email-close aria-label="Close">${icon('close', 18)}</button>`;
}

export function providerBadge(provider) {
  const info = providerInfo(provider);
  return `<span class="email-provider-badge email-provider-${info.id}" aria-hidden="true">${info.badge}</span>`;
}

export function errorBoxMarkup(message, actions = '') {
  if (!message) return '';
  return `<div class="email-error-box" role="alert">${icon('alert', 16)}<div class="email-error-copy"><p>${esc(message)}</p>${actions ? `<div class="email-error-actions">${actions}</div>` : ''}</div></div>`;
}

export function noticeMarkup(message, tone = '') {
  if (!message) return '';
  return `<div class="email-notice${tone ? ` email-notice--${tone}` : ''}" role="status">${esc(message)}</div>`;
}

export function spinnerMarkup(label) {
  return `<div class="email-loading" role="status"><span class="email-spinner" aria-hidden="true"></span><span>${esc(label)}</span></div>`;
}
