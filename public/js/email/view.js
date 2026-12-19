/* Email view render loop. */

import { state } from './state.js';
import { selectedAccount } from './model.js';
import { errorBoxMarkup, spinnerMarkup } from './ui.js';
import { setupGuideMarkup } from './setup-markup.js';
import { workspaceMarkup } from './workspace-markup.js';
import { restoreLoadedImages } from './images.js';

export function sceneCountText() {
  if (state.loading) return 'Loading…';
  if (state.loadingError) return 'Not available';
  if (!state.status || !state.status.accounts.length) return 'Not connected';
  const account = selectedAccount();
  const count = state.status.accounts.length;
  return `${count} account${count === 1 ? '' : 's'}${account?.email ? ` · ${account.email}` : ''}`;
}

export function render() {
  const root = state.root;
  if (!root || !root.isConnected) return;
  const active = document.activeElement;
  const activeId = active && root.contains(active) ? active.id : '';
  const scrollers = {};
  for (const selector of ['.email-sidebar', '.email-message-list', '.email-reading-pane']) {
    const el = root.querySelector(selector);
    if (el) scrollers[selector] = el.scrollTop;
  }
  const count = root.querySelector('#email-scene-count');
  if (count) count.textContent = sceneCountText();
  const body = root.querySelector('#email-body');
  if (!body) return;

  let markup = '';
  if (state.loading && !state.status) {
    markup = `<div class="email-initial-loading">${spinnerMarkup('Loading mail setup…')}</div>`;
  } else if (state.loadingError) {
    markup = `<div class="email-load-error">${errorBoxMarkup(state.loadingError, `<button type="button" class="btn btn-accent btn-small" data-email-action="retry-status">Try again</button>`)}</div>`;
  } else if (!state.status || !state.status.accounts.length) {
    markup = setupGuideMarkup({ allowConnect: true });
  } else {
    markup = workspaceMarkup();
  }
  body.innerHTML = markup;

  for (const [selector, top] of Object.entries(scrollers)) {
    if (selector === '.email-reading-pane' && state.resetReadingScroll) continue;
    const el = body.querySelector(selector);
    if (el) el.scrollTop = top;
  }
  state.resetReadingScroll = false;

  restoreLoadedImages(root);
  if (state.focusReading) {
    state.focusReading = false;
    root.querySelector('#email-reading-title')?.focus({ preventScroll: true });
    const pane = root.querySelector('#email-reading-pane');
    if (pane) pane.scrollTop = 0;
  } else if (activeId) {
    const target = root.querySelector(`#${CSS.escape(activeId)}`);
    if (target && typeof target.focus === 'function') {
      target.focus({ preventScroll: true });
      if (target instanceof HTMLInputElement && typeof target.setSelectionRange === 'function') {
        try {
          target.setSelectionRange(target.value.length, target.value.length);
        } catch {
          /* some input types do not support selection ranges */
        }
      }
    }
  }
}
