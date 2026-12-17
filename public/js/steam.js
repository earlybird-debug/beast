/* Optional Steam Web API setup. The API key lives only in memory or Windows Credential Manager. */

import {
  state,
  api,
  showToast,
  isDesktop,
  invokeTauri,
  normalizeAppSettings,
  markSettingsWrite,
} from './core.js';
import { esc, icon } from './utils.js';

const SECRET_NAME = 'steam-api-key';
let sessionKey = '';

export function hasSteamKeyInMemory() {
  return Boolean(sessionKey);
}

export async function readSteamKey() {
  if (sessionKey) return sessionKey;
  if (!isDesktop()) return '';
  try {
    const stored = await invokeTauri('secret_get', { name: SECRET_NAME });
    if (typeof stored === 'string' && stored.trim()) {
      sessionKey = stored.trim();
      return sessionKey;
    }
  } catch {
    /* A missing or unreadable key is treated as not set. */
  }
  return '';
}

async function saveSteamKey(value) {
  const key = String(value || '').trim();
  if (!key) return { saved: false, message: '' };
  if (key.length < 10 || key.length > 200 || /[\s&?]/.test(key)) {
    throw new Error('Enter a valid Steam Web API key.');
  }
  sessionKey = key;
  if (isDesktop()) {
    await invokeTauri('secret_set', { name: SECRET_NAME, value: key });
    return { saved: true, persisted: true, message: 'Key saved in Windows Credential Manager.' };
  }
  return {
    saved: true,
    persisted: false,
    message: 'Key kept in memory for this browser tab only. Use the desktop app to store it securely.',
  };
}

async function clearSteamKey() {
  sessionKey = '';
  if (isDesktop()) await invokeTauri('secret_delete', { name: SECRET_NAME });
}

export async function refreshSteamStats({ notify = true } = {}) {
  const settings = normalizeAppSettings(state.library.settings);
  const steamId = String(settings.steam?.steamId || '').trim();
  if (!/^\d{17}$/.test(steamId)) {
    throw new Error('Add your 17-digit SteamID64 in Settings → Integrations first.');
  }
  let key = await readSteamKey();
  if (!key) {
    throw new Error(isDesktop()
      ? 'Add your Steam Web API key in Settings → Integrations first.'
      : 'Paste a Steam Web API key in Settings → Integrations first. In a browser it stays in memory for this tab only.');
  }
  try {
    const data = await api('/api/steam/stats', { method: 'POST', body: { apiKey: key, steamId } });
    state.steamStats = data;
    state.steamStatus = 'loaded';
    if (notify) {
      window.dispatchEvent(new CustomEvent('beast:steam-changed'));
    }
    return data;
  } catch (error) {
    state.steamStatus = 'error';
    throw error;
  }
}

export function steamSettingsMarkup() {
  return `<section class="settings-section" id="settings-integrations" aria-labelledby="settings-integrations-title">
    <div class="settings-section-head">
      <div>
        <p class="eyebrow">Integrations <span class="eyebrow-slash">/</span> Optional</p>
        <h3 id="settings-integrations-title">Steam playtime and friends</h3>
      </div>
      <span class="fine">Official Steam Web API</span>
    </div>
    <p class="settings-lede">Steam stats are optional. Add your own Steam Web API key and SteamID64, then press <strong>Fetch Steam stats</strong> in this section or refresh from Games &amp; Apps. beast only asks Steam when you press Fetch; the key is never saved in library.json, backups, or logs.</p>
    <div class="settings-subsection steam-setup">
      <label class="field"><span class="field-label">SteamID64 <span class="opt">17 digits</span></span><input id="settings-steam-id" type="text" inputmode="numeric" maxlength="17" autocomplete="off" spellcheck="false" placeholder="e.g. 76561198000000000" /></label>
      <label class="field"><span class="field-label">Steam Web API key <span class="opt">Stored with Windows Credential Manager on desktop</span></span><input id="settings-steam-key" type="password" maxlength="200" autocomplete="off" spellcheck="false" placeholder="Paste your own key" /></label>
      <p class="field-help" id="settings-steam-key-status">Checking the secure store…</p>
      <p class="field-help">Get a key from <button type="button" class="link-btn" data-steam-api-page>Steam Web API key page</button>, then make sure your Steam profile and friend list are public if you want friend activity. Private profiles hide friends; beast explains when Steam returns no friends.</p>
      <div class="steam-setup-actions">
        <button type="button" class="btn btn-accent btn-small" id="settings-steam-save">Save Steam setup</button>
        <button type="button" class="btn btn-outline btn-small" id="settings-steam-fetch">${icon('refresh', 14)} Fetch Steam stats</button>
        <button type="button" class="btn btn-quiet btn-small" id="settings-steam-clear-key">Remove saved key</button>
      </div>
      <p class="field-help" id="settings-steam-result" role="status"></p>
      <p class="field-help">What is sent: Steam Web API requests carry your key and SteamID64 when you press Fetch. Returned playtime and friend activity stay in memory for this session and are not written to ordinary app data. Beast-tracked playtime is always saved separately on this PC.</p>
    </div>
  </section>`;
}

export function bindSteamSettings(layer, signal, active, options = {}) {
  const section = layer.querySelector('#settings-integrations');
  if (!section) return;
  const settings = normalizeAppSettings(state.library.settings);
  const idInput = section.querySelector('#settings-steam-id');
  const keyInput = section.querySelector('#settings-steam-key');
  const keyStatus = section.querySelector('#settings-steam-key-status');
  const result = section.querySelector('#settings-steam-result');
  const saveButton = section.querySelector('#settings-steam-save');
  const fetchButton = section.querySelector('#settings-steam-fetch');
  const clearButton = section.querySelector('#settings-steam-clear-key');
  const apiPageButton = section.querySelector('[data-steam-api-page]');
  let busy = false;

  if (idInput) idInput.value = settings.steam.steamId || '';

  const refreshKeyStatus = async () => {
    if (keyStatus) keyStatus.textContent = 'Checking the secure store…';
    const stored = await readSteamKey();
    if (keyStatus) {
      keyStatus.textContent = stored
        ? isDesktop()
          ? 'A key is saved in Windows Credential Manager for this Windows user.'
          : 'A key is held in memory for this browser tab only.'
        : isDesktop()
          ? 'No key saved. Paste your key, then choose Save Steam setup.'
          : 'No key in memory. In a browser the key is used for this tab only; desktop stores it with Windows Credential Manager.';
    }
  };

  const persistSteamId = async () => {
    const raw = idInput?.value.trim() || '';
    if (raw && !/^\d{17}$/.test(raw)) throw new Error('SteamID64 must be exactly 17 digits.');
    const data = await api('/api/settings', { method: 'PATCH', body: { steam: { steamId: raw } } });
    state.library.settings = normalizeAppSettings(data.settings);
    markSettingsWrite();
    return raw;
  };

  saveButton?.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    saveButton.disabled = true;
    try {
      await persistSteamId();
      const keyValue = keyInput?.value.trim() || '';
      if (keyValue) {
        const info = await saveSteamKey(keyValue);
        if (keyInput) keyInput.value = '';
        if (keyStatus) keyStatus.textContent = info.message;
        if (result) result.textContent = info.persisted
          ? 'SteamID64 saved and API key stored in Windows Credential Manager.'
          : 'SteamID64 saved. ' + info.message;
      } else {
        if (result) result.textContent = 'SteamID64 saved. Paste a key if you have not saved one yet.';
      }
      await refreshKeyStatus();
      showToast('Steam setup saved.');
    } catch (error) {
      if (result) result.textContent = error?.message || 'Could not save Steam setup.';
      showToast(error?.message || 'Could not save Steam setup.', { duration: 5500 });
    } finally {
      busy = false;
      if (saveButton.isConnected) saveButton.disabled = false;
    }
  }, { signal });

  fetchButton?.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    fetchButton.disabled = true;
    if (result) result.textContent = 'Asking Steam for playtime and friends…';
    try {
      await persistSteamId();
      const pendingKey = keyInput?.value.trim() || '';
      if (pendingKey) {
        await saveSteamKey(pendingKey);
        if (keyInput) keyInput.value = '';
      }
      const data = await refreshSteamStats({ notify: false });
      const friendsText = data.friends?.available
        ? `${data.friends.onlineCount} ${data.friends.onlineCount === 1 ? 'friend' : 'friends'} online`
        : data.friends?.reason || 'Friends unavailable';
      if (result) result.textContent = `Loaded ${data.ownedGames.length} Steam ${data.ownedGames.length === 1 ? 'game' : 'games'} · ${friendsText}.`;
      await refreshKeyStatus();
      showToast(`Steam stats loaded: ${data.ownedGames.length} games · ${friendsText}.`, { duration: 5000 });
      options.onChanged?.();
    } catch (error) {
      const message = typeof error === 'string' ? error : error?.message || 'Could not fetch Steam stats.';
      if (result) result.textContent = message;
      showToast(message, { duration: 7000 });
      await refreshKeyStatus();
    } finally {
      busy = false;
      fetchButton.disabled = false;
    }
  }, { signal });

  clearButton?.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    clearButton.disabled = true;
    try {
      await clearSteamKey();
      state.steamStats = null;
      if (result) result.textContent = 'Saved Steam key removed.';
      await refreshKeyStatus();
      showToast('Steam API key removed.');
      options.onChanged?.();
    } catch (error) {
      const message = typeof error === 'string' ? error : error?.message || 'Could not remove the key.';
      if (result) result.textContent = message;
      showToast(message, { duration: 5500 });
    } finally {
      busy = false;
      if (clearButton.isConnected) clearButton.disabled = false;
    }
  }, { signal });

  apiPageButton?.addEventListener('click', () => {
    const url = 'https://steamcommunity.com/dev/apikey';
    if (isDesktop()) {
      invokeTauri('launch_target', { target: url, args: null, workingDir: null }).catch(() => {});
    } else {
      window.open(url, '_blank', 'noopener');
    }
  }, { signal });

  refreshKeyStatus();
}
