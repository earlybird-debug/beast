/* Pinterest connection settings: a server-side token stored on this device, never sent back to the browser. */

import { api, openConfirm, showToast } from './core.js';
import { icon } from './utils.js';
import { PINTEREST_COUNTRIES } from './pinterest-meta.js';

export function pinterestSettingsMarkup() {
  return `<section class="settings-section" id="settings-pinterest" aria-labelledby="settings-pinterest-title">
    <div class="settings-section-head">
      <div>
        <p class="eyebrow">10 <span class="eyebrow-slash">/</span> Pinterest</p>
        <h3 id="settings-pinterest-title">Connect Pinterest</h3>
      </div>
      <span class="fine" id="settings-pinterest-status">Checking…</span>
    </div>
    <p class="settings-lede">Pinterest suggests Pins through its official API. beast is read-only: it never scrapes Pinterest and never posts or saves Pins for you. The token stays on this device in beast’s server data and is never sent back to this screen.</p>
    <form class="pinterest-connect" id="settings-pinterest-form" novalidate hidden>
      <label class="field" for="settings-pinterest-token">
        <span class="field-label">Pinterest access token <span class="opt">pins:read and boards:read</span></span>
        <input id="settings-pinterest-token" type="password" maxlength="4096" autocomplete="off" spellcheck="false" placeholder="Paste a Pinterest access token" />
        <span class="field-help">Create an app at developers.pinterest.com and generate a token with pins:read and boards:read scopes. Public Pin search needs Pinterest partner beta approval; without it, beast searches your own Pins. Tokens expire, so return here to replace one.</span>
      </label>
      <div class="pinterest-connect-row">
        <label class="field" for="settings-pinterest-country">
          <span class="field-label">Country for public Pin search</span>
          <select id="settings-pinterest-country">
            ${PINTEREST_COUNTRIES.map((country) => `<option value="${country.code}">${country.name}</option>`).join('')}
          </select>
        </label>
        <div class="pinterest-connect-actions">
          <button type="submit" class="btn btn-accent btn-small" id="settings-pinterest-save">${icon('check', 14)} Save token</button>
          <button type="button" class="btn btn-outline btn-small" id="settings-pinterest-check">Check connection</button>
          <button type="button" class="btn btn-quiet btn-small" id="settings-pinterest-remove" hidden>Remove token</button>
        </div>
      </div>
    </form>
    <div class="pinterest-env-note" id="settings-pinterest-env" hidden>
      <p class="field-help"></p>
      <button type="button" class="btn btn-quiet btn-small" id="settings-pinterest-remove-saved" hidden>Remove saved token</button>
    </div>
    <div class="pinterest-message-row">
      <p class="field-help pinterest-message" id="settings-pinterest-message" role="status" aria-live="polite"></p>
      <button type="button" class="btn btn-outline btn-small" id="settings-pinterest-back" hidden>Back to Discover</button>
    </div>
  </section>`;
}

export function bindPinterestSettings(layer, signal, { focusOnLoad = false, discoveryItemId = null, trigger = null } = {}) {
  const section = layer.querySelector('#settings-pinterest');
  if (!section) return;
  const statusElement = section.querySelector('#settings-pinterest-status');
  const form = section.querySelector('#settings-pinterest-form');
  const tokenInput = section.querySelector('#settings-pinterest-token');
  const countrySelect = section.querySelector('#settings-pinterest-country');
  const saveButton = section.querySelector('#settings-pinterest-save');
  const checkButton = section.querySelector('#settings-pinterest-check');
  const removeButton = section.querySelector('#settings-pinterest-remove');
  const removeSavedButton = section.querySelector('#settings-pinterest-remove-saved');
  const envNote = section.querySelector('#settings-pinterest-env');
  const envText = envNote.querySelector('p');
  const message = section.querySelector('#settings-pinterest-message');
  const backButton = section.querySelector('#settings-pinterest-back');
  let busy = false;
  let actionSeq = 0;

  if (discoveryItemId) backButton.hidden = false;

  const setBusy = (value) => {
    busy = value;
    saveButton.disabled = value;
    checkButton.disabled = value;
    removeButton.disabled = value;
    removeSavedButton.disabled = value;
  };

  const setMessage = (text, tone = '') => {
    message.textContent = text;
    message.dataset.tone = tone;
  };

  const statusLabel = (status) => {
    if (!status?.configured) return 'Not connected';
    if (status.verified) return 'Connected';
    return status.source === 'env' ? 'Environment token' : 'Token saved';
  };

  const applyStatus = (status, { keepMessage = false } = {}) => {
    const configured = status?.configured === true;
    const source = status?.source || 'none';
    const envManaged = source === 'env';
    statusElement.textContent = statusLabel(status);
    statusElement.classList.toggle('is-connected', configured && status?.verified === true);
    form.hidden = envManaged;
    envNote.hidden = !envManaged;
    removeButton.hidden = source !== 'settings';
    removeSavedButton.hidden = !(envManaged && status?.storedToken === true);
    countrySelect.value = status?.country || 'US';
    if (envManaged) {
      const country = PINTEREST_COUNTRIES.find((entry) => entry.code === (status?.country || 'US'))?.name || 'United States';
      envText.textContent = `Pinterest uses the PINTEREST_ACCESS_TOKEN environment variable on the server (public Pin search country: ${country}). Update that variable and restart beast to change it.`;
    }
    if (!keepMessage) setMessage('');
    section.dataset.source = source;
  };

  const loadStatus = async () => {
    try {
      const status = await api('/api/pinterest');
      if (signal.aborted) return;
      applyStatus(status);
      if (focusOnLoad) {
        section.scrollIntoView({ block: 'start' });
        if (!form.hidden) tokenInput.focus({ preventScroll: true });
      }
    } catch (error) {
      if (signal.aborted) return;
      statusElement.textContent = 'Status unavailable';
      setMessage(error?.message || 'Could not check the Pinterest connection.', 'error');
    }
  };

  form.addEventListener(
    'submit',
    async (event) => {
      event.preventDefault();
      if (busy) return;
      const token = tokenInput.value.trim();
      if (!token) {
        setMessage('Paste a Pinterest access token first.', 'error');
        tokenInput.focus();
        return;
      }
      const op = ++actionSeq;
      setBusy(true);
      setMessage('Saving token…');
      try {
        const status = await api('/api/pinterest', { method: 'PUT', body: { token, country: countrySelect.value } });
        if (op !== actionSeq || signal.aborted) return;
        tokenInput.value = '';
        applyStatus(status, { keepMessage: true });
        setMessage('Token saved on this device. Use Check connection to verify it.', 'ok');
        showToast('Pinterest token saved.');
      } catch (error) {
        if (op === actionSeq && !signal.aborted) setMessage(error?.message || 'Could not save the Pinterest token.', 'error');
      } finally {
        if (op === actionSeq) setBusy(false);
      }
    },
    { signal }
  );

  checkButton.addEventListener(
    'click',
    async () => {
      if (busy) return;
      const op = ++actionSeq;
      setBusy(true);
      setMessage('Checking Pinterest…');
      try {
        const result = await api('/api/pinterest/check', { method: 'POST' });
        if (op !== actionSeq || signal.aborted) return;
        if (result?.status) applyStatus(result.status, { keepMessage: true });
        setMessage(result?.message || (result?.connected ? 'Pinterest accepted the token.' : 'Pinterest did not accept the token.'), result?.connected ? 'ok' : 'error');
      } catch (error) {
        if (op === actionSeq && !signal.aborted) setMessage(error?.message || 'Pinterest could not be reached right now.', 'error');
      } finally {
        if (op === actionSeq) setBusy(false);
      }
    },
    { signal }
  );

  const requestRemove = () => {
    if (busy) return;
    openConfirm({
      eyebrow: 'Pinterest',
      title: 'Remove Pinterest token?',
      bodyHtml: '<p>Pinterest will be disconnected in beast until you add a token again. Your saved items and shelves stay in your library.</p>',
      confirmLabel: 'Remove token',
      danger: true,
      onConfirm: async () => {
        if (busy) throw new Error('Another Pinterest action is still running.');
        const op = ++actionSeq;
        setBusy(true);
        setMessage('Removing token…');
        try {
          const status = await api('/api/pinterest', { method: 'DELETE' });
          if (op !== actionSeq || signal.aborted) return;
          applyStatus(status, { keepMessage: true });
          setMessage(status.source === 'env' ? 'Saved Pinterest token removed. The environment token is still in use.' : 'Pinterest token removed.', '');
          showToast('Pinterest token removed.');
        } catch (error) {
          throw new Error(error?.message || 'Could not remove the Pinterest token.');
        } finally {
          if (op === actionSeq) setBusy(false);
        }
      },
    });
  };
  removeButton.addEventListener('click', requestRemove, { signal });
  removeSavedButton.addEventListener('click', requestRemove, { signal });

  backButton.addEventListener(
    'click',
    () => {
      if (busy || !discoveryItemId) return;
      import('./core.js').then(({ closeBaseModal }) => {
        closeBaseModal({ restoreFocus: false });
        import('./discovery.js').then(({ openDiscovery }) => openDiscovery(discoveryItemId, trigger || null));
      });
    },
    { signal }
  );

  loadStatus();
}
