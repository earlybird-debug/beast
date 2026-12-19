/* Email: local-first Gmail and Outlook client UI.
   The Windows desktop Rust layer owns OAuth, tokens, provider calls, cache, and drafts.
   This module never receives or stores access/refresh tokens. */

import { isDesktop, showToast } from './core.js';
import { state, alive } from './email/state.js';
import { friendlyError } from './email/model.js';
import { spinnerMarkup } from './email/ui.js';
import { browserNoticeMarkup } from './email/setup-markup.js';
import { loadInitial } from './email/data.js';
import { rootHandlers } from './email/root-handlers.js';
import { render } from './email/view.js';

export function emailMarkup() {
  return `<section class="scene email-scene email-app" id="email-app" data-email-view aria-label="Email">
    <header class="scene-head">
      <h1 class="scene-label"><span class="scene-word">Email</span><span class="scene-count" id="email-scene-count">Loading…</span></h1>
      <span class="scene-rule" aria-hidden="true"></span>
    </header>
    <div id="email-body" class="email-body">
      <div class="email-initial-loading">${spinnerMarkup('Loading mail setup…')}</div>
    </div>
  </section>`;
}

export function mountEmailView() {
  if (state.signal) {
    try {
      state.signal.abort();
    } catch {
      /* ignore */
    }
  }
  const controller = new AbortController();
  const signal = controller.signal;
  const root = document.querySelector('#email-app');
  state.root = root;
  state.signal = signal;
  state.loading = true;
  state.loadingError = '';
  state.status = null;
  state.selectedAccountId = '';
  state.folders = [];
  state.foldersError = '';
  state.foldersAccountId = '';
  state.selectedFolderId = '';
  state.messages = [];
  state.messagesError = '';
  state.messagesErrorCode = '';
  state.messagesLoading = false;
  state.messagesLoadingMore = false;
  state.selectedMessageId = '';
  state.message = null;
  state.thread = [];
  state.sanitized = new Map();
  state.loadedImages = new Map();
  state.drafts = [];
  state.draftsError = '';
  state.connectBusy = null;
  state.setupError = '';
  state.setupNotice = '';
  state.notice = '';
  state.query = '';
  state.submittedQuery = '';
  state.listSeq += 1;
  state.folderSeq += 1;
  state.messageSeq += 1;
  if (!root) {
    controller.abort();
    return;
  }
  if (!isDesktop()) {
    state.loading = false;
    const count = root.querySelector('#email-scene-count');
    if (count) count.textContent = 'Desktop app only';
    const body = root.querySelector('#email-body');
    if (body) body.innerHTML = browserNoticeMarkup();
    state.root = null;
    return;
  }
  root.addEventListener('click', (event) => { rootHandlers.click(event).catch((error) => { const info = friendlyError(error); showToast(info.message, { duration: 6000 }); }); }, { signal });
  root.addEventListener('submit', (event) => { rootHandlers.submit(event).catch((error) => { const info = friendlyError(error); showToast(info.message, { duration: 6000 }); }); }, { signal });
  root.addEventListener('input', (event) => rootHandlers.input(event), { signal });
  loadInitial().catch((error) => {
    if (!alive()) return;
    state.loading = false;
    state.loadingError = friendlyError(error).message;
    render();
  });
}
