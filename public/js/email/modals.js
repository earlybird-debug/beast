/* Email setup, add-account, and account-settings modals. */

import { closeBaseModal, invokeTauri, openBaseModal, showToast } from '../core.js';
import { esc, icon } from '../utils.js';
import { state, alive } from './state.js';
import { DOCS_URL, PROVIDERS } from './constants.js';
import {
  accountById, accountDisplayName, applyStatus, configForProvider, formatBytes, friendlyError, providerInfo,
} from './model.js';
import { closeSvgButton, errorBoxMarkup, noticeMarkup, providerBadge, spinnerMarkup } from './ui.js';
import { setupGuideMarkup } from './setup-markup.js';
import { render } from './view.js';
import { fetchStatusOnly, loadFolders, refreshDrafts, reloadAfterDisconnect } from './data.js';
import { clearGoogleSecret, finishConnect, saveConfigFromForm } from './connection.js';
import { openExternalUrl } from './message-actions.js';

export function openSetupModal(trigger) {
  const modal = openBaseModal({
    kind: 'email-setup',
    html: `<section class="modal sheet-modal sheet-modal--wide email-setup-modal" role="dialog" aria-modal="true" aria-labelledby="email-setup-modal-title">
      <div class="email-modal-root" data-email-setup-root></div>
    </section>`,
    trigger,
    initialFocus: (layer) => layer.querySelector('[data-email-config="google"]') || layer.querySelector('.email-modal-close'),
    onReady: (layer, signal, active) => {
      const root = layer.querySelector('[data-email-setup-root]');
      root.innerHTML = `<header class="sheet-head">
        <div><p class="eyebrow">Email <span class="eyebrow-slash">/</span> Local setup</p><h2 class="sheet-title" id="email-setup-modal-title">Connection setup</h2></div>
        ${closeSvgButton()}
      </header>
      <div class="sheet-body">${setupGuideMarkup({ allowConnect: false })}</div>
      <footer class="sheet-foot"><span class="foot-note">Client IDs are saved in email-config.json. The optional Google client secret is saved only in Windows Credential Manager. Never paste passwords or tokens.</span><button type="button" class="btn btn-outline" data-email-close>Close</button></footer>`;
      root.addEventListener(
        'click',
        (event) => {
          const target = event.target instanceof Element ? event.target : null;
          if (!target) return;
          if (target.closest('[data-email-close]')) {
            if (active.busy) return;
            closeBaseModal();
            return;
          }
          if (target.closest('[data-email-action="clear-google-secret"]')) {
            clearGoogleSecret(target.closest('[data-email-action="clear-google-secret"]'));
            return;
          }
          if (target.closest('a[data-email-external]')) {
            event.preventDefault();
            openExternalUrl(target.closest('a[data-email-external]')?.getAttribute('href') || '');
          }
        },
        { signal }
      );
      root.addEventListener(
        'submit',
        async (event) => {
          const form = event.target instanceof Element ? event.target.closest('.email-setup-form') : null;
          if (!form) return;
          event.preventDefault();
          await saveConfigFromForm(form);
        },
        { signal }
      );
    },
  });
  return modal;
}

export function authWaitingMarkup({ title, detail, cancelling = false }) {
  return `<div class="email-auth-wait email-auth-wait--modal" role="status">
    <span class="email-spinner" aria-hidden="true"></span>
    <div><strong>${esc(title)}</strong><span>${esc(detail)}</span></div>
    <button type="button" class="btn btn-outline btn-small" data-email-action="cancel-auth" ${cancelling ? 'disabled' : ''}>${cancelling ? 'Cancelling…' : 'Cancel'}</button>
  </div>`;
}

export function addAccountMarkup(modalState) {
  const busy = modalState.busy;
  const connectLocked = Boolean(state.connectBusy);
  const providers = Object.values(PROVIDERS).map((info) => {
    const hasId = Boolean(configForProvider(info.id));
    const title = hasId ? (connectLocked && !busy ? 'Another sign-in is already in progress' : '') : 'Add this provider’s client ID in Connection setup first';
    return `<div class="email-add-provider">
      ${providerBadge(info.id)}
      <div class="email-connect-copy"><strong>${esc(info.label)}</strong><span>${esc(info.providerLabel)} · ${esc(info.service)}</span></div>
      <button type="button" class="btn btn-outline btn-small" data-email-action="connect-add" data-provider="${info.id}" data-email-provider-connect ${!hasId || busy || connectLocked ? 'disabled' : ''} title="${esc(title)}">Connect ${esc(info.label)}</button>
    </div>`;
  }).join('');
  if (busy) {
    return `<header class="sheet-head"><div><p class="eyebrow">Email <span class="eyebrow-slash">/</span> Add account</p><h2 class="sheet-title" id="email-add-title">Connect a mailbox</h2></div>${closeSvgButton()}</header>
      <div class="sheet-body">
        ${authWaitingMarkup({
          title: `Finish signing in with ${providerInfo(busy.provider).label} in your browser.`,
          detail: 'Beast opened your system browser and is waiting for the provider to return to this PC. No password is entered in Beast.',
          cancelling: Boolean(busy.cancelling),
        })}
        ${modalState.error ? errorBoxMarkup(modalState.error) : ''}
      </div>`;
  }
  const missingConfig = !configForProvider('google') && !configForProvider('microsoft');
  return `<header class="sheet-head"><div><p class="eyebrow">Email <span class="eyebrow-slash">/</span> Add account</p><h2 class="sheet-title" id="email-add-title">Connect a mailbox</h2></div>${closeSvgButton()}</header>
    <div class="sheet-body">
      <p class="modal-lede">Choose Gmail or Outlook. Sign-in opens in your system browser. Read permission comes first; send permission stays off until you enable it in Account settings.</p>
      ${modalState.error ? errorBoxMarkup(modalState.error) : ''}
      ${modalState.notice ? noticeMarkup(modalState.notice, 'ok') : ''}
      <div class="email-connect-list">${providers}</div>
      <label class="email-checkbox"><input type="checkbox" data-email-add-remember /><span>Remember this connection on this PC</span></label>
      <p class="field-help">Optional. Unchecked keeps this connection for this session only; it signs out when Beast quits. Checked stores a refresh token in Windows Credential Manager until you disconnect.</p>
      ${missingConfig ? `<div class="email-inline-note">${icon('help', 14)} <span>Add a public OAuth client ID for Gmail or Outlook before connecting.</span> <button type="button" class="link-btn" data-email-action="open-setup">Open connection setup</button></div>` : ''}
    </div>
    <footer class="sheet-foot"><span class="foot-note">Beast never asks for your mailbox password.</span><button type="button" class="btn btn-outline" data-email-close>Cancel</button></footer>`;
}

export function openAddAccountModal(trigger) {
  const modalState = { busy: null, error: '', notice: '' };
  let root = null;
  const renderModal = () => {
    if (!root) return;
    root.innerHTML = addAccountMarkup(modalState);
  };
  const modal = openBaseModal({
    kind: 'email-add-account',
    html: `<section class="modal sheet-modal email-add-modal" role="dialog" aria-modal="true" aria-labelledby="email-add-title">
      <div class="email-modal-root" data-email-add-root></div>
    </section>`,
    trigger,
    onClose: () => {
      if (modalState.busy) {
        invokeTauri('email_cancel_connect').catch(() => {});
      }
    },
    onReady: (layer, signal, active) => {
      root = layer.querySelector('[data-email-add-root]');
      renderModal();
      root.addEventListener(
        'click',
        async (event) => {
          const target = event.target instanceof Element ? event.target : null;
          if (!target) return;
          if (target.closest('[data-email-close]')) {
            if (active.busy) return;
            closeBaseModal();
            return;
          }
          const actionEl = target.closest('[data-email-action]');
          if (!actionEl || actionEl.disabled) return;
          const action = actionEl.dataset.emailAction;
          if (action === 'open-setup') {
            closeBaseModal({ restoreFocus: false, force: true });
            openSetupModal(actionEl);
            return;
          }
          if (action === 'cancel-auth') {
            if (!modalState.busy || modalState.busy.cancelling) return;
            modalState.busy.cancelling = true;
            renderModal();
            invokeTauri('email_cancel_connect').catch(() => {});
            return;
          }
          if (action === 'connect-add') {
            if (modalState.busy) return;
            if (state.connectBusy) {
              showToast('Finish or cancel the current sign-in first.');
              return;
            }
            const provider = actionEl.dataset.provider;
            if (!configForProvider(provider)) return;
            const remember = Boolean(root.querySelector('[data-email-add-remember]')?.checked);
            const previousIds = new Set((state.status?.accounts || []).map((account) => account.id));
            const busy = { provider, remember, cancelling: false };
            modalState.busy = busy;
            state.connectBusy = busy;
            modalState.error = '';
            modalState.notice = '';
            renderModal();
            try {
              const raw = await invokeTauri('email_connect', { provider, remember });
              modalState.busy = null;
              await finishConnect(raw, previousIds, { modal, provider, remember });
            } catch (error) {
              modalState.busy = null;
              if (state.connectBusy === busy) state.connectBusy = null;
              const info = friendlyError(error, 'Could not connect that account.');
              if (modal.layer.isConnected) {
                modalState.error = info.message;
                renderModal();
              } else {
                showToast(info.message, { duration: 6500 });
              }
            }
          }
        },
        { signal }
      );
    },
  });
  return modal;
}

export function disconnectResultMarkup(result) {
  const permissionsUrl = String(result?.permissionsUrl || '');
  return `<header class="sheet-head"><div><p class="eyebrow">Email <span class="eyebrow-slash">/</span> Account disconnected</p><h2 class="sheet-title" id="email-account-title">Mailbox disconnected</h2></div>${closeSvgButton()}</header>
    <div class="sheet-body">
      ${noticeMarkup(result?.message || 'Local credentials and cached mail were removed. Remembered connection tokens were deleted from Windows Credential Manager.', 'ok')}
      <p class="field-help">Local drafts saved on this PC stay in Beast until you delete them. Provider-side access can also be removed from the provider's permissions page.</p>
      ${permissionsUrl ? `<div class="email-account-actions"><button type="button" class="btn btn-outline btn-small" data-email-action="open-permissions" data-url="${esc(permissionsUrl)}">${icon('external', 14)} Open provider permissions</button></div>` : ''}
    </div>
    <footer class="sheet-foot"><span class="foot-note">Any connected drafts need this account connected again to send.</span><button type="button" class="btn btn-accent" data-email-close>Done</button></footer>`;
}

export function accountModalMarkup(modalState) {
  if (modalState.mode === 'disconnect-result') return disconnectResultMarkup(modalState.result);
  const account = accountById(modalState.accountId);
  if (!account) {
    return `<header class="sheet-head"><div><p class="eyebrow">Email <span class="eyebrow-slash">/</span> Account</p><h2 class="sheet-title" id="email-account-title">Account unavailable</h2></div>${closeSvgButton()}</header>
      <div class="sheet-body"><p class="modal-lede">This account is no longer connected.</p></div>
      <footer class="sheet-foot"><span></span><button type="button" class="btn btn-outline" data-email-close>Close</button></footer>`;
  }
  const info = providerInfo(account.provider);
  const busy = modalState.busy;
  const header = `<header class="sheet-head"><div><p class="eyebrow">Email <span class="eyebrow-slash">/</span> Account settings</p><h2 class="sheet-title" id="email-account-title">${esc(account.email || accountDisplayName(account))}</h2></div>${closeSvgButton()}</header>`;
  if (modalState.mode === 'confirm-disconnect') {
    return `${header}<div class="sheet-body">
      <p class="modal-lede">Disconnect <strong>${esc(account.email || accountDisplayName(account))}</strong> from Beast?</p>
      <ul class="email-plain-list">
        <li>Tokens are deleted from Windows Credential Manager.</li>
        <li>Cached mail for this account is removed from this PC.</li>
        <li>Beast tries to revoke access automatically. If that fails, a link opens the provider's permissions page.</li>
        <li>Local drafts stay on this PC until you delete them.</li>
      </ul>
      ${modalState.error ? errorBoxMarkup(modalState.error) : ''}
    </div>
    <footer class="sheet-foot"><span class="foot-note">You can reconnect at any time.</span><div class="email-modal-actions"><button type="button" class="btn btn-outline" data-email-action="cancel-disconnect" ${busy ? 'disabled' : ''}>Keep connected</button><button type="button" class="btn btn-danger" data-email-action="confirm-disconnect" ${busy ? 'disabled' : ''}>${busy ? 'Disconnecting…' : 'Disconnect account'}</button></div></footer>`;
  }
  if (busy?.kind === 'auth') {
    const label = busy.action === 'enable-send' ? 'Enable sending permission' : 'Reconnect account';
    return `${header}<div class="sheet-body">
      <p class="modal-lede">${esc(label)} for <strong>${esc(account.email)}</strong>.</p>
      ${authWaitingMarkup({
        title: busy.cancelling ? 'Cancelling sign-in…' : `Finish signing in with ${info.label} in your browser.`,
        detail: busy.action === 'enable-send' ? 'Approve sending access in the browser. beast asks only when you choose to enable sending.' : 'Approve access again to renew this remembered connection.',
        cancelling: Boolean(busy.cancelling),
      })}
      ${modalState.error ? errorBoxMarkup(modalState.error) : ''}
    </div>`;
  }
  if (busy?.kind === 'disconnect') {
    return `${header}<div class="sheet-body">${spinnerMarkup('Disconnecting account and removing local credentials…')}</div>`;
  }
  const cacheSize = account.cacheBytes !== null ? formatBytes(account.cacheBytes) : null;
  const totalCache = formatBytes(state.status?.cacheTotalBytes || 0);
  return `${header}
    <div class="sheet-body">
      <div class="email-account-summary">
        ${providerBadge(account.provider)}
        <div><strong>${esc(account.email || accountDisplayName(account))}</strong><span>${esc(info.label)} · ${esc(info.service)}</span></div>
        <span class="email-account-state${account.needsReconnect ? ' is-warn' : ''}">${account.needsReconnect ? 'Needs reconnect' : account.remembered ? 'Remembered on this PC' : 'Session only'}</span>
      </div>
      ${modalState.error ? errorBoxMarkup(modalState.error) : ''}
      ${modalState.notice ? noticeMarkup(modalState.notice, 'ok') : ''}
      <section class="email-account-section">
        <h3>Permissions</h3>
        <ul class="email-permission-list">
          <li><span>Read mail</span><strong class="is-on">${icon('check', 13)} On</strong></li>
          <li><span>Send mail</span><strong class="${account.send ? 'is-on' : 'is-off'}">${account.send ? `${icon('check', 13)} On` : 'Off'}</strong></li>
        </ul>
        <p class="field-help">Read access lets beast list folders and load messages you open. Send access is requested only when you enable it here. beast never requests mailbox delete, label management, or full-account access.</p>
        <div class="email-account-actions">
          ${account.send ? '' : `<button type="button" class="btn btn-accent btn-small" data-email-action="enable-send" ${busy ? 'disabled' : ''}>${icon('mail', 14)} Enable sending permission</button>`}
          ${account.needsReconnect ? `<button type="button" class="btn btn-accent btn-small" data-email-action="reconnect" ${busy ? 'disabled' : ''}>${icon('refresh', 14)} Reconnect account</button>` : ''}
        </div>
      </section>
      <section class="email-account-section">
        <h3>Local mail cache</h3>
        <label class="email-checkbox"><input type="checkbox" data-email-cache-toggle ${account.cacheEnabled ? 'checked' : ''} ${busy || !account.remembered ? 'disabled' : ''} /><span>Cache mail on this PC</span></label>
        <p class="field-help">${account.remembered ? 'Off by default. Cached headers and messages are encrypted with Windows DPAPI for your Windows user in <code>data/email-cache/</code>. Cache data is excluded from Beast backups and removed when you clear it or disconnect.' : 'Available for remembered connections only. Session-only connections keep nothing on disk after Beast quits; turn on “Remember this connection” and reconnect to use the cache.'}</p>
        <p class="email-cache-size">${cacheSize ? `This account: ${esc(cacheSize)} · ` : ''}All cached mail: ${esc(totalCache)}</p>
        <div class="email-account-actions">
          <button type="button" class="btn btn-outline btn-small" data-email-action="clear-cache" ${busy || !(state.status?.cacheTotalBytes || cacheSize) ? 'disabled' : ''}>${icon('trash', 14)} Clear cache</button>
        </div>
      </section>
      <section class="email-account-section">
        <h3>Remembered connection</h3>
        <p class="field-help">${account.remembered
          ? 'This connection is remembered: a refresh token is kept in Windows Credential Manager for your Windows user. Disconnect to remove it.'
          : 'This connection is session-only: tokens stay in memory and sign out when Beast quits. Reconnect with “Remember this connection” enabled to keep it across restarts.'}</p>
      </section>
      <section class="email-account-section email-account-section--danger">
        <h3>Disconnect</h3>
        <p class="field-help">Deletes local credentials, cached mail, and the connection record. beast tries to revoke provider access; if it cannot, it gives you the provider permissions page.</p>
        <div class="email-account-actions">
          <button type="button" class="btn btn-danger btn-small" data-email-action="disconnect" ${busy ? 'disabled' : ''}>${icon('trash', 14)} Disconnect account</button>
        </div>
      </section>
      <p class="field-help">Need provider setup help or privacy details? <a href="${DOCS_URL}" data-email-external>Read docs/EMAIL.md</a>.</p>
    </div>
    <footer class="sheet-foot"><span class="foot-note">Tokens never enter the page or library files.</span><button type="button" class="btn btn-outline" data-email-close>Close</button></footer>`;
}

export function openAccountModal(accountId, { startReconnect = false, startAction = '', trigger = null } = {}) {
  const modalState = { accountId, mode: 'main', busy: null, error: '', notice: '', result: null };
  let root = null;
  let isOpen = () => false;
  let activeModal = null;
  const renderModal = () => {
    if (!root || !isOpen()) return;
    if (activeModal) activeModal.busy = Boolean(modalState.busy && modalState.busy.kind !== 'auth');
    root.innerHTML = accountModalMarkup(modalState);
  };
  const runAccountAuth = async (action) => {
    if (modalState.busy) return;
    if (state.connectBusy) {
      showToast('Finish or cancel the current sign-in first.');
      return;
    }
    const account = accountById(modalState.accountId);
    if (!account) return;
    const busy = { kind: 'auth', action, provider: account.provider, cancelling: false };
    modalState.busy = busy;
    state.connectBusy = busy;
    modalState.error = '';
    modalState.notice = '';
    renderModal();
    try {
      const raw = action === 'enable-send'
        ? await invokeTauri('email_enable_send', { accountId: modalState.accountId })
        : await invokeTauri('email_reconnect', { accountId: modalState.accountId });
      applyStatus(raw);
      modalState.busy = null;
      if (state.connectBusy === busy) state.connectBusy = null;
      modalState.mode = 'main';
      modalState.error = '';
      modalState.notice = action === 'enable-send' ? 'Sending permission enabled for this account.' : 'Account reconnected.';
      await refreshDrafts({ renderAfter: false });
      if (state.selectedAccountId) await loadFolders();
      else render();
      if (isOpen()) renderModal();
      showToast(action === 'enable-send' ? 'Sending permission enabled.' : 'Account reconnected.');
    } catch (error) {
      modalState.busy = null;
      if (state.connectBusy === busy) state.connectBusy = null;
      modalState.mode = 'main';
      const info = friendlyError(error, action === 'enable-send' ? 'Could not enable sending.' : 'Could not reconnect this account.');
      modalState.error = info.message;
      if (isOpen()) renderModal();
    }
  };
  const modal = openBaseModal({
    kind: 'email-account',
    html: `<section class="modal sheet-modal sheet-modal--wide email-account-modal" role="dialog" aria-modal="true" aria-labelledby="email-account-title">
      <div class="email-modal-root" data-email-account-root></div>
    </section>`,
    trigger,
    onClose: () => {
      if (modalState.busy?.kind === 'auth') {
        invokeTauri('email_cancel_connect').catch(() => {});
      }
    },
    onReady: (layer, signal, active) => {
      activeModal = active;
      root = layer.querySelector('[data-email-account-root]');
      isOpen = () => layer.isConnected;
      renderModal();
      root.addEventListener(
        'click',
        async (event) => {
          const target = event.target instanceof Element ? event.target : null;
          if (!target) return;
          if (target.closest('a[data-email-external]')) {
            const link = target.closest('a[data-email-external]');
            event.preventDefault();
            openExternalUrl(link?.getAttribute('href') || '');
            return;
          }
          if (target.closest('[data-email-close]')) {
            if (active.busy) return;
            closeBaseModal();
            return;
          }
          const actionEl = target.closest('[data-email-action]');
          if (!actionEl || actionEl.disabled) return;
          const action = actionEl.dataset.emailAction;
          if (action === 'enable-send') {
            await runAccountAuth('enable-send');
            return;
          }
          if (action === 'reconnect') {
            await runAccountAuth('reconnect');
            return;
          }
          if (action === 'cancel-auth') {
            if (!modalState.busy || modalState.busy.cancelling) return;
            modalState.busy.cancelling = true;
            renderModal();
            invokeTauri('email_cancel_connect').catch(() => {});
            return;
          }
          if (action === 'disconnect') {
            modalState.mode = 'confirm-disconnect';
            modalState.error = '';
            modalState.notice = '';
            renderModal();
            return;
          }
          if (action === 'cancel-disconnect') {
            if (modalState.busy) return;
            modalState.mode = 'main';
            modalState.error = '';
            renderModal();
            return;
          }
          if (action === 'confirm-disconnect') {
            if (modalState.busy) return;
            modalState.busy = { kind: 'disconnect' };
            modalState.error = '';
            renderModal();
            try {
              const result = await invokeTauri('email_disconnect', { accountId: modalState.accountId });
              modalState.busy = null;
              modalState.result = {
                revoked: Boolean(result?.revoked),
                message: String(result?.message || (result?.revoked ? 'Account disconnected and provider access was revoked.' : 'Account disconnected. You may need to remove beast access on the provider permissions page.')),
                permissionsUrl: String(result?.permissionsUrl || ''),
              };
              modalState.mode = 'disconnect-result';
              await reloadAfterDisconnect(modalState.accountId);
              if (isOpen()) renderModal();
              showToast('Account disconnected.');
            } catch (error) {
              modalState.busy = null;
              modalState.mode = 'confirm-disconnect';
              modalState.error = friendlyError(error, 'Could not disconnect that account.').message;
              if (isOpen()) renderModal();
            }
            return;
          }
          if (action === 'clear-cache') {
            if (modalState.busy) return;
            modalState.busy = { kind: 'cache' };
            modalState.error = '';
            renderModal();
            try {
              const result = await invokeTauri('email_clear_cache', { accountId: modalState.accountId });
              await fetchStatusOnly().catch(() => {});
              modalState.busy = null;
              modalState.notice = `Cleared ${formatBytes(result?.clearedBytes || 0)} of cached mail.`;
              if (isOpen()) renderModal();
              showToast(modalState.notice);
            } catch (error) {
              modalState.busy = null;
              modalState.error = friendlyError(error, 'Could not clear the cache.').message;
              if (isOpen()) renderModal();
            }
            return;
          }
          if (action === 'open-permissions') {
            openExternalUrl(actionEl.dataset.url || '');
          }
        },
        { signal }
      );
      root.addEventListener(
        'change',
        async (event) => {
          const target = event.target;
          if (!(target instanceof HTMLInputElement) || !target.matches('[data-email-cache-toggle]')) return;
          if (modalState.busy) return;
          const enabled = target.checked;
          modalState.busy = { kind: 'cache' };
          modalState.error = '';
          modalState.notice = '';
          renderModal();
          try {
            const raw = await invokeTauri('email_set_cache', { accountId: modalState.accountId, enabled });
            applyStatus(raw);
            modalState.busy = null;
            modalState.notice = enabled ? 'Local cache turned on for this account.' : 'Local cache turned off and cleared.';
            if (isOpen()) renderModal();
            showToast(modalState.notice);
          } catch (error) {
            modalState.busy = null;
            modalState.error = friendlyError(error, 'Could not change the cache setting.').message;
            if (isOpen()) renderModal();
          }
        },
        { signal }
      );
      if (startReconnect || startAction === 'reconnect') runAccountAuth('reconnect');
      else if (startAction === 'enable-send') runAccountAuth('enable-send');
    },
  });
  return modal;
}
