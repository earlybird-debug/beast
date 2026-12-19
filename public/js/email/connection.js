/* Email provider client-ID setup and account connection flows. */

import { closeBaseModal, invokeTauri, showToast } from '../core.js';
import { state, alive } from './state.js';
import { applyStatus, configForProvider, friendlyError, providerInfo } from './model.js';
import { render } from './view.js';
import { loadFolders, refreshDrafts } from './data.js';

export function syncConnectButtons(scope = document) {
  scope.querySelectorAll('[data-email-provider-connect]').forEach((button) => {
    const provider = button.dataset.provider || '';
    const hasId = Boolean(configForProvider(provider));
    const busy = Boolean(state.connectBusy);
    button.disabled = !hasId || busy;
    button.title = hasId ? '' : 'Save this provider’s client ID first';
  });
}

const GOOGLE_CLIENT_ID_RE = /^\d+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/;
const MICROSOFT_CLIENT_ID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export function validateConfigInputs(google, microsoft) {
  if (google) {
    if (google.length > 500 || /[\s\u0000-\u001f\u007f]/.test(google) || !GOOGLE_CLIENT_ID_RE.test(google)) {
      return 'Check the Google client ID. It must end with .apps.googleusercontent.com. Paste only the public Client ID, not a secret, password, or token.';
    }
  }
  if (microsoft) {
    if (microsoft.length > 500 || /[\s\u0000-\u001f\u007f]/.test(microsoft) || !MICROSOFT_CLIENT_ID_RE.test(microsoft)) {
      return 'Check the Microsoft application (client) ID. It must be a UUID such as 00000000-0000-0000-0000-000000000000. Paste only the public Client ID, not a secret, password, or token.';
    }
  }
  return '';
}

export function validateGoogleSecret(secret) {
  if (!secret) return '';
  if (secret.length < 8 || secret.length > 512 || !/^[\x21-\x7e]+$/.test(secret)) {
    return 'That doesn’t look like a Google Desktop client secret. Paste only the secret from the Google Cloud client page.';
  }
  return '';
}

export function setSecretStatus(form, saved) {
  const statusEl = form?.querySelector('[data-email-google-secret-status]');
  if (statusEl) statusEl.textContent = saved ? 'Saved in Windows Credential Manager.' : 'No secret saved.';
  const removeButton = form?.querySelector('[data-email-action="clear-google-secret"]');
  if (removeButton) removeButton.hidden = !saved;
}

export function setFormError(form, message) {
  const errorEl = form.querySelector('[data-email-setup-error]');
  if (!errorEl) return;
  errorEl.textContent = message || '';
  errorEl.hidden = !message;
}

export function setFormStatus(form, message) {
  const statusEl = form.querySelector('[data-email-setup-status]');
  if (statusEl) statusEl.textContent = message || '';
}

export async function saveConfigFromForm(form) {
  if (!form) return;
  const googleInput = form.querySelector('[data-email-config="google"]');
  const microsoftInput = form.querySelector('[data-email-config="microsoft"]');
  const secretInput = form.querySelector('[data-email-config="google-secret"]');
  const google = String(googleInput?.value || '').trim();
  const microsoft = String(microsoftInput?.value || '').trim();
  const googleSecret = String(secretInput?.value || '').trim();
  const validation = validateConfigInputs(google, microsoft) || validateGoogleSecret(googleSecret);
  setFormError(form, validation);
  if (validation) {
    (googleSecret ? secretInput : googleInput)?.focus?.();
    return;
  }
  const saveButton = form.querySelector('[data-email-setup-save]');
  if (saveButton) saveButton.disabled = true;
  setFormStatus(form, 'Saving…');
  let configSaved = false;
  try {
    let raw = await invokeTauri('email_config_set', { config: { googleClientId: google, microsoftClientId: microsoft } });
    configSaved = true;
    applyStatus(raw);
    let secretSaved = false;
    if (googleSecret) {
      raw = await invokeTauri('email_google_secret_set', { secret: googleSecret });
      applyStatus(raw);
      secretSaved = true;
    }
    if (secretInput) secretInput.value = '';
    state.setupError = '';
    state.setupErrorInfo = null;
    const noticeText = secretSaved ? 'Client IDs and Google client secret saved on this PC.' : 'Client IDs saved on this PC.';
    state.setupNotice = noticeText;
    if (googleInput) googleInput.value = state.status.config.googleClientId;
    if (microsoftInput) microsoftInput.value = state.status.config.microsoftClientId;
    setFormStatus(form, 'Saved on this PC.');
    setFormError(form, '');
    setSecretStatus(form, Boolean(state.status.googleClientSecretSet));
    syncConnectButtons(document);
    const scope = form.closest('.modal-layer') || document;
    const setupNotice = scope.querySelector('.email-setup-intro .email-notice');
    if (setupNotice) setupNotice.textContent = noticeText;
    if (state.root && !state.status.accounts.length) {
      render();
    }
  } catch (error) {
    const info = friendlyError(error, 'Could not save the client IDs.');
    setFormError(form, info.message);
    setFormStatus(form, configSaved ? 'Client IDs saved; secret not saved.' : 'Not saved.');
  } finally {
    if (saveButton && saveButton.isConnected) saveButton.disabled = false;
  }
}

export async function clearGoogleSecret(button) {
  if (!state.status?.googleClientSecretSet) return;
  if (button) button.disabled = true;
  try {
    const raw = await invokeTauri('email_google_secret_set', { secret: '' });
    applyStatus(raw);
    state.setupError = '';
    state.setupErrorInfo = null;
    state.setupNotice = 'Google client secret removed from Windows Credential Manager.';
    const form = button?.closest?.('.email-setup-form') || null;
    if (form) {
      const secretInput = form.querySelector('[data-email-config="google-secret"]');
      if (secretInput) secretInput.value = '';
      setSecretStatus(form, false);
      setFormError(form, '');
      setFormStatus(form, 'Secret removed.');
      const scope = form.closest('.modal-layer') || document;
      const notice = scope.querySelector('.email-setup-intro .email-notice');
      if (notice) notice.textContent = state.setupNotice;
    }
    if (state.root && !state.status.accounts.length) render();
  } catch (error) {
    const info = friendlyError(error, 'Could not remove the Google client secret.');
    const form = button?.closest?.('.email-setup-form') || null;
    if (form) {
      setFormError(form, info.message);
      setFormStatus(form, 'Not removed.');
    } else {
      state.setupError = info.message;
      state.setupErrorInfo = info;
      render();
    }
  } finally {
    if (button && button.isConnected) button.disabled = false;
  }
}

export async function finishConnect(raw, previousIds, { modal = null, provider, remember }) {
  applyStatus(raw);
  state.connectBusy = null;
  state.setupError = '';
  state.setupErrorInfo = null;
  if (modal && modal.layer?.isConnected) closeBaseModal({ restoreFocus: false, force: true });
  const accounts = state.status.accounts;
  const newAccount =
    accounts.find((account) => !previousIds.has(account.id)) ||
    accounts.find((account) => account.provider === provider && account.email) ||
    accounts[accounts.length - 1] ||
    null;
  if (newAccount) {
    state.selectedAccountId = newAccount.id;
    state.folders = [];
    state.foldersAccountId = '';
    state.foldersError = '';
    state.selectedFolderId = '';
    state.messages = [];
    state.messagesError = '';
    state.messagesErrorCode = '';
    state.selectedMessageId = '';
    state.message = null;
    state.thread = [];
    state.sanitized = new Map();
    state.loadedImages = new Map();
    state.query = '';
    state.submittedQuery = '';
    state.notice = '';
    render();
    await refreshDrafts({ renderAfter: false });
    render();
    await loadFolders();
  } else {
    render();
  }
  showToast(`${providerInfo(provider).label} connected${newAccount?.email ? ` as ${newAccount.email}` : ''}.`);
}

export async function startMainConnect(provider, remember) {
  if (state.connectBusy) return;
  if (!configForProvider(provider)) {
    state.setupError = `Save the ${providerInfo(provider).providerLabel} client ID first.`;
    render();
    return;
  }
  const previousIds = new Set((state.status?.accounts || []).map((account) => account.id));
  state.connectBusy = { provider, remember, cancelling: false };
  state.setupError = '';
  state.setupErrorInfo = null;
  state.setupNotice = '';
  render();
  try {
    const raw = await invokeTauri('email_connect', { provider, remember });
    if (!alive()) {
      state.connectBusy = null;
      return;
    }
    await finishConnect(raw, previousIds, { modal: null, provider, remember });
  } catch (error) {
    if (!alive()) {
      state.connectBusy = null;
      return;
    }
    const info = friendlyError(error, 'Could not connect that account.');
    state.connectBusy = null;
    state.setupError = info.message;
    state.setupErrorInfo = info;
    render();
  }
}

export async function cancelConnect(cancellingSetter) {
  cancellingSetter?.(true);
  try {
    await invokeTauri('email_cancel_connect');
  } catch {
    /* The pending connect request reports cancellation. */
  }
}
