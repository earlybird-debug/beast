/* Email root event delegation for clicks, search submit, and input changes. */

import { showToast } from '../core.js';
import { buildMessageDraft } from '../email-sanitize.js';
import { state, alive } from './state.js';
import { friendlyError, selectedAccount } from './model.js';
import { render } from './view.js';
import {
  clearSearch, loadFolders, loadInitial, loadMessages, openMessage, refreshMail, selectAccount, selectFolder, submitSearch,
} from './data.js';
import { cancelConnect, clearGoogleSecret, saveConfigFromForm, startMainConnect } from './connection.js';
import { openAccountModal, openAddAccountModal, openSetupModal } from './modals.js';
import { openComposer } from './composer.js';
import { openExternalUrl, saveAttachment } from './message-actions.js';
import { loadImages } from './images.js';

export const rootHandlers = {
  async click(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const link = target.closest('a[data-email-link], a[data-email-external], [data-email-external]');
    if (link) {
      event.preventDefault();
      const url = link.dataset.url || link.getAttribute('href') || '';
      if (url) await openExternalUrl(url);
      return;
    }

    const actionEl = target.closest('[data-email-action]');
    if (!actionEl || actionEl.disabled) return;
    const action = actionEl.dataset.emailAction;

    if (action === 'retry-status') {
      await loadInitial();
      return;
    }
    if (action === 'retry-folders') {
      await loadFolders();
      return;
    }
    if (action === 'retry-messages') {
      await loadMessages({ append: false });
      return;
    }
    if (action === 'retry-message') {
      if (state.selectedMessageId) await openMessage(state.selectedMessageId);
      return;
    }
    if (action === 'refresh-mail') {
      await refreshMail();
      return;
    }
    if (action === 'select-account') {
      await selectAccount(actionEl.dataset.accountId || '');
      return;
    }
    if (action === 'account-settings') {
      const accountId = actionEl.dataset.accountId || state.selectedAccountId;
      if (accountId) openAccountModal(accountId, { trigger: actionEl });
      return;
    }
    if (action === 'reconnect') {
      const accountId = actionEl.dataset.accountId || state.selectedAccountId;
      if (accountId) openAccountModal(accountId, { startReconnect: true, trigger: actionEl });
      return;
    }
    if (action === 'select-folder') {
      await selectFolder(actionEl.dataset.folderId || '');
      return;
    }
    if (action === 'search-clear') {
      await clearSearch();
      return;
    }
    if (action === 'open-message') {
      await openMessage(actionEl.dataset.messageId || '');
      return;
    }
    if (action === 'load-more') {
      await loadMessages({ append: true });
      return;
    }
    if (action === 'message-action') {
      if (!state.message) return;
      const kind = actionEl.dataset.messageAction || 'reply';
      const account = selectedAccount();
      if (!account) {
        showToast('Connect the account again to reply.');
        return;
      }
      const draft = buildMessageDraft(kind, state.message, account.email);
      openComposer({ ...draft, accountId: account.id }, { trigger: actionEl });
      return;
    }
    if (action === 'save-attachment') {
      await saveAttachment(actionEl);
      return;
    }
    if (action === 'load-images') {
      await loadImages(actionEl, actionEl.dataset.messageId || '');
      return;
    }
    if (action === 'compose') {
      if (!selectedAccount()) {
        showToast('Connect an account before composing mail.');
        return;
      }
      openComposer(
        {
          accountId: selectedAccount().id,
          kind: 'new',
          to: '',
          cc: '',
          bcc: '',
          subject: '',
          body: '',
          inReplyTo: '',
          references: '',
          threadId: '',
          sourceMessageId: '',
        },
        { trigger: actionEl }
      );
      return;
    }
    if (action === 'open-draft') {
      const draft = state.drafts.find((entry) => entry.id === actionEl.dataset.draftId);
      if (!draft) return;
      openComposer({ ...draft, dirty: false }, { trigger: actionEl });
      return;
    }
    if (action === 'add-account') {
      openAddAccountModal(actionEl);
      return;
    }
    if (action === 'open-setup') {
      openSetupModal(actionEl);
      return;
    }
    if (action === 'connect-main') {
      const provider = actionEl.dataset.provider || 'google';
      const remember = Boolean(state.root?.querySelector('#email-setup-remember')?.checked);
      await startMainConnect(provider, remember);
      return;
    }
    if (action === 'clear-google-secret') {
      await clearGoogleSecret(actionEl);
      return;
    }
    if (action === 'cancel-connect-main') {
      if (!state.connectBusy || state.connectBusy.cancelling) return;
      await cancelConnect((value) => {
        if (state.connectBusy) state.connectBusy.cancelling = value;
      });
      if (alive()) render();
      return;
    }
  },
  async submit(event) {
    const form = event.target instanceof Element ? event.target.closest('form') : null;
    if (!form) return;
    if (form.id === 'email-search-form') {
      event.preventDefault();
      const input = form.querySelector('#email-search');
      if (input instanceof HTMLInputElement) state.query = input.value;
      await submitSearch();
      return;
    }
    if (form.matches('.email-setup-form')) {
      event.preventDefault();
      await saveConfigFromForm(form);
    }
  },
  input(event) {
    const target = event.target;
    if (!(target instanceof Element) || target.id !== 'email-search') return;
    if (target instanceof HTMLInputElement) {
      state.query = target.value;
      const clear = target.closest('form')?.querySelector('.email-search-clear');
      if (clear) clear.hidden = !target.value;
    }
  },
};
