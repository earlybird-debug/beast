/* Email local draft composer, review, send, and draft deletion flows. */

import { closeBaseModal, invokeTauri, openBaseModal, openConfirm, showToast } from '../core.js';
import { esc, icon } from '../utils.js';
import { formatAddressList, invalidAddressParts, parseAddressList } from '../email-sanitize.js';
import { state, alive } from './state.js';
import {
  accountById, accountDisplayName, draftKindLabel, friendlyError, isReconnectCode, markAccountNeedsReconnect, normalizeDraft,
  providerInfo,
} from './model.js';
import { closeSvgButton, providerBadge } from './ui.js';
import { render } from './view.js';
import { fetchStatusOnly, loadFolders, refreshDrafts } from './data.js';
import { openAccountModal } from './modals.js';
import { DRAFT_KINDS } from './constants.js';

export function composerHasContent(composer) {
  const draft = composer && typeof composer === 'object' ? composer : {};
  return [draft.to, draft.cc, draft.bcc, draft.subject, draft.body].some((value) => String(value || '').trim());
}

export function composerSync(composer, root) {
  if (!root) return;
  const read = (name) => {
    const el = root.querySelector(`[data-composer-field="${name}"]`);
    return el && 'value' in el ? el.value : null;
  };
  for (const name of ['to', 'cc', 'bcc', 'subject', 'body']) {
    const value = read(name);
    if (value !== null) composer[name] = value;
  }
}

export function composeEditMarkup(composer, account) {
  const info = account ? providerInfo(account.provider) : null;
  const disabled = composer.saving || composer.sending;
  const sendBlockedReason = !account
    ? 'The account for this draft is not connected. Sign in again to send.'
    : account.needsReconnect
      ? 'Reconnect this account before sending.'
      : !account.send
        ? 'Sending permission is off for this account.'
        : '';
  return `<form class="email-compose-form" novalidate>
    <header class="sheet-head">
      <div><p class="eyebrow">Email <span class="eyebrow-slash">/</span> ${esc(draftKindLabel(composer.kind))}</p><h2 class="sheet-title" id="email-compose-title">${composer.kind === 'new' ? 'New message' : esc(draftKindLabel(composer.kind))}</h2></div>
      ${closeSvgButton()}
    </header>
    <div class="sheet-body email-compose-body">
      <div class="email-compose-from">
        <span class="field-label">From</span>
        ${account ? `<span class="email-compose-account">${providerBadge(account.provider)} <strong>${esc(accountDisplayName(account))}</strong>${account.email && accountDisplayName(account) !== account.email ? ` &lt;${esc(account.email)}&gt;` : ''}</span>` : '<span class="email-compose-account is-warn">Account not connected</span>'}
      </div>
      ${account?.needsReconnect ? `<div class="email-send-permission">${icon('shield', 14)}<span><strong>This account needs to be reconnected before sending.</strong> You can still edit and save a local draft.</span><button type="button" class="link-btn" data-email-compose-action="account-settings">Reconnect in Account settings</button></div>` : ''}
      ${sendBlockedReason && !account?.needsReconnect ? `<div class="email-send-permission">${icon('shield', 14)}<span><strong>${esc(sendBlockedReason)}</strong> You can still edit and save a local draft.</span>${account && !account.send ? '<button type="button" class="link-btn" data-email-compose-action="account-settings">Enable sending in Account settings</button>' : ''}</div>` : ''}
      <div class="email-compose-fields">
        <label class="field"><span class="field-label">To <span class="req">Required</span></span><input type="text" data-composer-field="to" value="${esc(composer.to)}" placeholder="name@example.com, Friend &lt;friend@example.com&gt;" autocomplete="off" spellcheck="false" ${disabled ? 'disabled' : ''} /></label>
        <div class="email-compose-grid">
          <label class="field"><span class="field-label">Cc <span class="opt">Optional</span></span><input type="text" data-composer-field="cc" value="${esc(composer.cc)}" autocomplete="off" spellcheck="false" ${disabled ? 'disabled' : ''} /></label>
          <label class="field"><span class="field-label">Bcc <span class="opt">Optional</span></span><input type="text" data-composer-field="bcc" value="${esc(composer.bcc)}" autocomplete="off" spellcheck="false" ${disabled ? 'disabled' : ''} /></label>
        </div>
        <label class="field"><span class="field-label">Subject</span><input type="text" data-composer-field="subject" value="${esc(composer.subject)}" maxlength="500" autocomplete="off" ${disabled ? 'disabled' : ''} /></label>
        <label class="field"><span class="field-label">Message</span><textarea data-composer-field="body" rows="12" placeholder="Write your message…" ${disabled ? 'disabled' : ''}>${esc(composer.body)}</textarea></label>
      </div>
      <p class="field-help">Local draft only. Nothing is sent until you review the message and press Send email. beast never sends automatically.${account ? '' : ' Connect the account again to send this draft.'}</p>
      ${composer.error ? `<p class="form-error" role="alert">${esc(composer.error)}</p>` : ''}
      ${composer.status ? `<p class="field-status is-ok" role="status">${esc(composer.status)}</p>` : ''}
    </div>
    <footer class="sheet-foot email-compose-foot">
      <div class="email-compose-left">
        <button type="button" class="btn btn-outline btn-small" data-email-compose-action="save" ${disabled ? 'disabled' : ''}>${composer.saving ? 'Saving draft…' : 'Save draft'}</button>
        ${composer.id ? `<button type="button" class="btn btn-quiet btn-small" data-email-compose-action="delete" ${disabled ? 'disabled' : ''}>${icon('trash', 13)} Delete draft</button>` : ''}
      </div>
      <div class="email-modal-actions">
        <button type="button" class="btn btn-outline" data-email-compose-action="cancel" ${composer.sending ? 'disabled' : ''}>Cancel</button>
        <button type="button" class="btn btn-accent" data-email-compose-action="review" ${disabled || Boolean(sendBlockedReason) ? 'disabled' : ''} title="${esc(sendBlockedReason || 'Review recipients and content before sending')}">Review &amp; send…</button>
      </div>
    </footer>
  </form>`;
}

export function accountFromLine(account) {
  if (!account) return 'Account not connected';
  const name = accountDisplayName(account);
  if (account.email && name !== account.email) return `${name} <${account.email}>`;
  return account.email || name;
}

export function composeReviewMarkup(composer, account) {
  const toList = parseAddressList(composer.to);
  const ccList = parseAddressList(composer.cc);
  const bccList = parseAddressList(composer.bcc);
  const disabled = composer.saving || composer.sending;
  return `<header class="sheet-head">
      <div><p class="eyebrow">Email <span class="eyebrow-slash">/</span> Review before sending</p><h2 class="sheet-title" id="email-compose-title">Check your message</h2></div>
      ${closeSvgButton()}
    </header>
    <div class="sheet-body email-review-body">
      <div class="email-review-meta">
        <div><span class="field-label">From</span><strong>${esc(accountFromLine(account))}</strong></div>
        <div><span class="field-label">To</span><strong>${esc(formatAddressList(toList))}</strong></div>
        ${ccList.length ? `<div><span class="field-label">Cc</span><strong>${esc(formatAddressList(ccList))}</strong></div>` : ''}
        ${bccList.length ? `<div><span class="field-label">Bcc</span><strong>${esc(formatAddressList(bccList))}</strong></div>` : ''}
        <div><span class="field-label">Subject</span><strong>${esc(composer.subject || '(No subject)')}</strong></div>
      </div>
      <div class="email-review-message">${esc(composer.body || '(Empty message)')}</div>
      <p class="field-help">Nothing has been sent yet. Press <strong>Send email</strong> to send this message from ${esc(account?.email || 'the selected account')}.</p>
      ${composer.error ? `<p class="form-error" role="alert">${esc(composer.error)}</p>` : ''}
    </div>
    <footer class="sheet-foot">
      <span class="foot-note">Review recipients and content. Send only when you press Send email.</span>
      <div class="email-modal-actions">
        <button type="button" class="btn btn-outline" data-email-compose-action="back" ${disabled ? 'disabled' : ''}>Back to edit</button>
        <button type="button" class="btn btn-accent" data-email-compose-action="send" ${disabled || !account || !account.send || account.needsReconnect ? 'disabled' : ''}>${composer.sending ? 'Sending…' : 'Send email'}</button>
      </div>
    </footer>`;
}

export function composerPayload(composer) {
  return {
    id: composer.id || '',
    accountId: composer.accountId || '',
    kind: composer.kind || 'new',
    to: composer.to || '',
    cc: composer.cc || '',
    bcc: composer.bcc || '',
    subject: composer.subject || '',
    body: composer.body || '',
    inReplyTo: composer.inReplyTo || '',
    references: composer.references || '',
    threadId: composer.threadId || '',
    sourceMessageId: composer.sourceMessageId || '',
  };
}

export function openComposer(initial = {}, { trigger = null } = {}) {
  if (!state.status) return;
  const accounts = state.status.accounts;
  const fallbackAccount = accounts.find((account) => account.id === state.selectedAccountId) || accounts[0] || null;
  const accountId = initial.accountId !== undefined && initial.accountId !== null ? String(initial.accountId) : fallbackAccount?.id || '';
  if (!accountId && !initial.id) {
    showToast('Connect an account before composing mail.');
    return;
  }
  const composer = {
    id: String(initial.id || ''),
    accountId,
    kind: DRAFT_KINDS.has(initial.kind) ? initial.kind : 'new',
    to: String(initial.to || ''),
    cc: String(initial.cc || ''),
    bcc: String(initial.bcc || ''),
    subject: String(initial.subject || ''),
    body: String(initial.body || ''),
    inReplyTo: String(initial.inReplyTo || ''),
    references: String(initial.references || ''),
    threadId: String(initial.threadId || ''),
    sourceMessageId: String(initial.sourceMessageId || ''),
    createdAt: String(initial.createdAt || ''),
    updatedAt: String(initial.updatedAt || ''),
    dirty: Boolean(initial.dirty),
    saving: false,
    sending: false,
    mode: 'edit',
    error: '',
    status: '',
  };
  const accountForComposer = () => accountById(composer.accountId) || null;
  let root = null;
  let activeModal = null;
  let isOpen = () => false;

  const renderCompose = () => {
    if (!root || !isOpen()) return;
    const account = accountForComposer();
    root.innerHTML = composer.mode === 'review' ? composeReviewMarkup(composer, account) : composeEditMarkup(composer, account);
    if (composer.mode === 'review') {
      requestAnimationFrame(() => root.querySelector('#email-compose-title')?.focus?.({ preventScroll: true }));
    }
  };
  const sync = () => composerSync(composer, root);

  const saveDraft = async ({ keepOpen = true } = {}) => {
    if (composer.saving || composer.sending) return false;
    sync();
    composer.saving = true;
    composer.error = '';
    composer.status = '';
    if (activeModal) activeModal.busy = true;
    renderCompose();
    try {
      const raw = await invokeTauri('email_draft_save', { draft: composerPayload(composer) });
      const saved = normalizeDraft(raw?.draft || raw?.result || { ...composerPayload(composer), id: raw?.id || composer.id });
      if (saved.id) composer.id = saved.id;
      composer.updatedAt = saved.updatedAt || new Date().toISOString();
      composer.saving = false;
      if (activeModal) activeModal.busy = false;
      composer.dirty = false;
      composer.status = 'Draft saved on this PC.';
      const upToDate = normalizeDraft({ ...composerPayload(composer), id: composer.id, updatedAt: composer.updatedAt, createdAt: composer.createdAt });
      state.drafts = [upToDate, ...state.drafts.filter((entry) => entry.id !== upToDate.id)].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
      if (alive()) render();
      if (isOpen()) {
        if (keepOpen) renderCompose();
        else closeBaseModal({ restoreFocus: false, force: true });
      }
      showToast('Draft saved locally.');
      return true;
    } catch (error) {
      composer.saving = false;
      if (activeModal) activeModal.busy = false;
      composer.error = friendlyError(error, 'Could not save this draft.').message;
      if (isOpen()) renderCompose();
      return false;
    }
  };

  const validateForReview = () => {
    const toList = parseAddressList(composer.to);
    const bad = [...invalidAddressParts(composer.to), ...invalidAddressParts(composer.cc), ...invalidAddressParts(composer.bcc)];
    if (bad.length) return `Check these addresses: ${bad.slice(0, 4).join(', ')}${bad.length > 4 ? '…' : ''}`;
    if (!toList.length) return 'Add at least one valid recipient in To.';
    if (!composer.subject.trim() && !composer.body.trim()) return 'Add a subject or message text.';
    const account = accountForComposer();
    if (!account) return 'The account for this draft is not connected. Sign in again to send.';
    if (account.needsReconnect) return 'This account needs to be reconnected before sending. Open Account settings to reconnect.';
    if (!account.send) return 'Sending permission is off for this account. Enable sending in Account settings first.';
    return '';
  };

  const sendMessage = async () => {
    if (composer.sending) return;
    sync();
    const validation = validateForReview();
    if (validation) {
      composer.error = validation;
      composer.mode = 'edit';
      renderCompose();
      return;
    }
    const account = accountForComposer();
    composer.sending = true;
    composer.error = '';
    composer.status = '';
    if (activeModal) activeModal.busy = true;
    renderCompose();
    try {
      const raw = await invokeTauri('email_send', {
        accountId: composer.accountId,
        draftId: composer.id || '',
        kind: composer.kind,
        to: composer.to,
        cc: composer.cc,
        bcc: composer.bcc,
        subject: composer.subject,
        body: composer.body,
        inReplyTo: composer.inReplyTo || '',
        references: composer.references || '',
        threadId: composer.threadId || '',
        sourceMessageId: composer.sourceMessageId || '',
      });
      composer.sending = false;
      if (activeModal) activeModal.busy = false;
      composer.dirty = false;
      if (composer.id) state.drafts = state.drafts.filter((entry) => entry.id !== composer.id);
      if (isOpen()) closeBaseModal({ restoreFocus: false, force: true });
      const sentNotice = `Email sent from ${account?.email || 'your account'}.`;
      state.notice = sentNotice;
      if (alive()) render();
      showToast('Email sent.');
      await refreshDrafts({ renderAfter: false });
      await fetchStatusOnly().catch(() => {});
      if (alive()) {
        if (state.selectedAccountId) await loadFolders();
        else render();
        if (alive()) {
          state.notice = sentNotice;
          render();
        }
      }
    } catch (error) {
      composer.sending = false;
      if (activeModal) activeModal.busy = false;
      const info = friendlyError(error, 'Could not send this email.');
      if (isReconnectCode(info.code)) {
        markAccountNeedsReconnect(composer.accountId);
        if (alive()) render();
      }
      if (isOpen()) {
        composer.error = info.message;
        renderCompose();
      } else {
        showToast(info.message, { duration: 6500 });
      }
    }
  };

  const requestAccountSettings = async () => {
    if (composer.saving || composer.sending) return;
    if (composer.mode === 'edit') sync();
    if (composer.dirty && composerHasContent(composer)) {
      const saved = await saveDraft({ keepOpen: true });
      if (!saved) return;
    }
    const accountIdForModal = composer.accountId;
    const action = accountForComposer()?.needsReconnect ? 'reconnect' : 'enable-send';
    if (isOpen()) closeBaseModal({ restoreFocus: false, force: true });
    openAccountModal(accountIdForModal, { startAction: action });
  };

  const discardAndClose = () => {
    closeBaseModal({ restoreFocus: false, force: true });
  };

  const attemptClose = () => {
    if (!activeModal || !isOpen()) return;
    if (composer.saving || composer.sending) return;
    if (activeModal.busy) return;
    const dirty = composer.dirty || composerHasContent(composer) && !composer.id;
    if (!dirty) {
      closeBaseModal({ restoreFocus: false });
      return;
    }
    openConfirm({
      eyebrow: 'Unsaved draft',
      title: 'Discard this draft?',
      bodyHtml: '<p>This message has changes that are not saved. Save it as a local draft first if you want to keep it. Nothing has been sent.</p>',
      confirmLabel: 'Discard changes',
      cancelLabel: 'Keep editing',
      danger: true,
      onConfirm: async () => {
        composer.dirty = false;
        discardAndClose();
      },
    });
  };

  activeModal = openBaseModal({
    kind: 'email-compose',
    html: `<section class="modal sheet-modal sheet-modal--wide email-compose-modal" role="dialog" aria-modal="true" aria-labelledby="email-compose-title">
      <div class="email-modal-root" data-email-compose-root></div>
    </section>`,
    trigger,
    initialFocus: (layer) => layer.querySelector('[data-composer-field="to"]') || layer.querySelector('.email-modal-close'),
    beforeClose: () => {
      if (!activeModal || !isOpen()) return true;
      if (composer.saving || composer.sending || activeModal.busy) return false;
      const dirty = composer.dirty || composerHasContent(composer) && !composer.id;
      if (!dirty) return true;
      openConfirm({
        eyebrow: 'Unsaved draft',
        title: 'Discard this draft?',
        bodyHtml: '<p>This message has changes that are not saved. Save it as a local draft first if you want to keep it. Nothing has been sent.</p>',
        confirmLabel: 'Discard changes',
        cancelLabel: 'Keep editing',
        danger: true,
        onConfirm: async () => {
          composer.dirty = false;
          discardAndClose();
        },
      });
      return false;
    },
    onReady: (layer, signal) => {
      root = layer.querySelector('[data-email-compose-root]');
      isOpen = () => layer.isConnected;
      renderCompose();
      root.addEventListener(
        'input',
        (event) => {
          const target = event.target;
          if (!(target instanceof Element)) return;
          const field = target.closest('[data-composer-field]');
          if (!field) return;
          const name = field.dataset.composerField;
          if (name && 'value' in field) {
            composer[name] = field.value;
            composer.dirty = true;
          }
        },
        { signal }
      );
      root.addEventListener(
        'click',
        async (event) => {
          const target = event.target instanceof Element ? event.target : null;
          if (!target) return;
          if (target.closest('[data-email-close]')) {
            attemptClose();
            return;
          }
          const button = target.closest('[data-email-compose-action]');
          if (!button || button.disabled) return;
          const action = button.dataset.emailComposeAction;
          if (action === 'cancel') {
            attemptClose();
            return;
          }
          if (action === 'save') {
            await saveDraft({ keepOpen: true });
            return;
          }
          if (action === 'delete') {
            if (!composer.id || composer.saving || composer.sending) return;
            const draftId = composer.id;
            openConfirm({
              eyebrow: 'Local draft',
              title: 'Delete this draft?',
              bodyHtml: '<p>This removes the local draft from this PC. It cannot be undone.</p>',
              confirmLabel: 'Delete draft',
              cancelLabel: 'Keep draft',
              danger: true,
              onConfirm: async () => {
                try {
                  await invokeTauri('email_draft_delete', { draftId });
                  state.drafts = state.drafts.filter((entry) => entry.id !== draftId);
                  composer.id = '';
                  composer.dirty = false;
                  if (activeModal) activeModal.busy = false;
                  if (isOpen()) closeBaseModal({ restoreFocus: false, force: true });
                  showToast('Draft deleted.');
                  if (alive()) render();
                } catch (error) {
                  throw new Error(friendlyError(error, 'Could not delete that draft.').message);
                }
              },
            });
            return;
          }
          if (action === 'account-settings') {
            await requestAccountSettings();
            return;
          }
          if (action === 'review') {
            sync();
            const validation = validateForReview();
            if (validation) {
              composer.error = validation;
              composer.mode = 'edit';
              renderCompose();
              return;
            }
            composer.error = '';
            composer.status = '';
            composer.mode = 'review';
            renderCompose();
            return;
          }
          if (action === 'back') {
            composer.error = '';
            composer.mode = 'edit';
            renderCompose();
            root.querySelector('[data-composer-field="body"]')?.focus({ preventScroll: true });
            return;
          }
          if (action === 'send') {
            await sendMessage();
          }
        },
        { signal }
      );
      root.addEventListener(
        'submit',
        (event) => {
          event.preventDefault();
        },
        { signal }
      );
    },
  });
  return activeModal;
}
