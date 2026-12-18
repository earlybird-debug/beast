/* Settings → Integrations → Listening (Spotify provider).
   Covers the in-app Web Playback SDK route, the clearly separated Soloist fallback, and demo mode.
   The Client ID is non-secret configuration. Refresh tokens stay in Windows Credential Manager and
   are never shown or collected here; Soloist keys use their own separate secure-store entry. */

import {
  state,
  api,
  showToast,
  isDesktop,
  invokeTauri,
  normalizeAppSettings,
  markSettingsWrite,
  closeBaseModal,
  openConfirm,
} from './core.js';
import { esc, icon } from './utils.js';
import { destroyListeningSession } from './listening.js';
import {
  SPOTIFY_CLIENT_ID_PATTERN,
  SPOTIFY_REDIRECT_URI,
  normalizeSdkError,
  sdkBeginAuth,
  sdkCancelAuth,
  sdkDisconnect,
  sdkStatus,
} from './spotify-sdk-client.js';

const SOLOIST_KEY_URL = 'https://developer.spotify.com/dashboard/soloist';
const SOLOIST_DOWNLOADS_URL = 'https://developer.spotify.com/personal/documentation/soloist/reference/downloads-and-updates';
const DASHBOARD_URL = 'https://developer.spotify.com/dashboard';
const SPOTIFY_GUIDE_URL = 'https://github.com/earlybird-debug/beast/blob/main/docs/SPOTIFY.md';
const EXTERNAL_LINKS = {
  key: SOLOIST_KEY_URL,
  downloads: SOLOIST_DOWNLOADS_URL,
  dashboard: DASHBOARD_URL,
  guide: SPOTIFY_GUIDE_URL,
};
const EXTERNAL_HOSTS = new Set(['developer.spotify.com', 'open.spotify.com', 'www.spotify.com', 'support.spotify.com', 'github.com']);

function spotifySettings() {
  return normalizeAppSettings(state.library.settings).spotify;
}

async function patchSpotifySettings(patch, { dispatch = true } = {}) {
  markSettingsWrite();
  const data = await api('/api/settings', { method: 'PATCH', body: { spotify: patch } });
  state.library.settings = normalizeAppSettings(data.settings);
  markSettingsWrite();
  if (dispatch) window.dispatchEvent(new CustomEvent('beast:spotify-settings-changed'));
  return state.library.settings.spotify;
}

function openExternal(raw) {
  let url;
  try {
    url = new URL(String(raw || ''));
  } catch {
    return;
  }
  if (url.protocol !== 'https:' || !EXTERNAL_HOSTS.has(url.hostname.toLowerCase())) return;
  if (isDesktop()) {
    invokeTauri('launch_target', { target: url.href, args: null, workingDir: null }).catch(() => {
      showToast('Could not open that page.', { duration: 5000 });
    });
  } else {
    window.open(url.href, '_blank', 'noopener,noreferrer');
  }
}

function pathLooksLikeSoloist(value) {
  return /(^|[\\/])soloist\.exe$/i.test(String(value || '').trim());
}

export function spotifySettingsMarkup() {
  return `<section class="settings-section" id="settings-spotify" aria-labelledby="settings-spotify-title">
    <div class="settings-section-head">
      <div>
        <p class="eyebrow">Integrations <span class="eyebrow-slash">/</span> Listening</p>
        <h3 id="settings-spotify-title">Listening (Spotify provider)</h3>
      </div>
      <span class="fine">Off by default · unofficial</span>
    </div>
    <p class="settings-lede">Play Spotify inside Beast, preview demo data, or use the Soloist fallback. Live playback needs the Windows desktop app, Spotify Premium, and your own Spotify Developer Client ID. Spotify has not reviewed or approved Beast; live features are unofficial.</p>
    <div class="settings-subsection spotify-settings">
      <label class="field" for="settings-spotify-mode">
        <span class="field-label">Mode</span>
        <select id="settings-spotify-mode">
          <option value="off">Off — no Listening features</option>
          <option value="sdk">Spotify in Beast — in-app player (desktop, Premium, own Client ID)</option>
          <option value="mock">Demo data — synthetic preview, no account or audio</option>
          <option value="soloist">Soloist fallback — needs soloist.exe + Soloist API key</option>
        </select>
      </label>
      <p class="field-help" id="settings-spotify-mode-status" role="status">Checking…</p>

      <div id="settings-spotify-sdk" class="spotify-setup" hidden>
        <div class="settings-subhead"><h4>Spotify in Beast</h4><span class="fine">In-app player</span></div>
        <p class="field-help">Spotify plays inside Beast with the Web Playback SDK. Beast uses OAuth PKCE; never enter a Spotify password or Client Secret here.</p>
        <ol class="spotify-setup-steps">
          <li><strong>Create a Spotify Developer app.</strong> Use the <button type="button" class="link-btn" data-spotify-external="dashboard">Spotify Developer Dashboard</button>.</li>
          <li><strong>Add this Redirect URI:</strong> <code class="listening-redirect">${esc(SPOTIFY_REDIRECT_URI)}</code> <span class="opt">Use 127.0.0.1, not localhost.</span></li>
          <li><strong>Paste the Client ID.</strong> It is a 32-character identifier, not a secret.</li>
        </ol>

        <div class="spotify-setup-grid">
          <label class="field" for="settings-spotify-client-id">
            <span class="field-label">Spotify Client ID <span class="opt">32 letters and numbers · not a secret</span></span>
            <input id="settings-spotify-client-id" type="text" maxlength="32" autocomplete="off" spellcheck="false" placeholder="Paste your 32-character Client ID" />
            <span class="field-help">Saved in Beast's local settings as non-secret configuration. It identifies your Spotify Developer app.</span>
            <div class="spotify-setup-actions">
              <button type="button" class="btn btn-outline btn-small" id="settings-spotify-save-client">Save Client ID</button>
            </div>
          </label>
          <label class="field" for="settings-spotify-sdk-name">
            <span class="field-label">Player name <span class="opt">1–40 characters</span></span>
            <input id="settings-spotify-sdk-name" type="text" maxlength="40" autocomplete="off" spellcheck="false" placeholder="beast" />
            <span class="field-help">Shown in Spotify's device list. Applies when the player restarts.</span>
            <div class="spotify-setup-actions">
              <button type="button" class="btn btn-outline btn-small" id="settings-spotify-save-sdk-name">Save player name</button>
            </div>
          </label>
        </div>

        <div class="spotify-key-setup">
          <div class="settings-subhead"><h4>Account</h4><span class="fine">Spotify sign-in in your browser</span></div>
          <p class="field-help" id="settings-spotify-sdk-status" role="status">Checking the Spotify connection…</p>
          <div class="spotify-setup-actions">
            <button type="button" class="btn btn-accent btn-small" id="settings-spotify-connect">Connect Spotify</button>
            <button type="button" class="btn btn-outline btn-small" id="settings-spotify-cancel-auth" hidden>Cancel sign-in</button>
            <button type="button" class="btn btn-quiet btn-small" id="settings-spotify-sdk-disconnect" hidden>Disconnect &amp; remove authorization</button>
          </div>
          <p class="field-help" id="settings-spotify-sdk-result" role="status"></p>
        </div>

        <details class="settings-privacy-details">
          <summary>Privacy and permissions</summary>
          <p>The Client ID is non-secret configuration in <code>library.json</code>. The refresh token stays in Windows Credential Manager as <code>beast:spotify-auth</code>; Beast never shows it to the page, backups, or logs. Disconnect deletes the saved authorization.</p>
          <p>Premium is required for in-app playback. Search returns up to 10 items per type. Playlist edits and cover changes need owner access; adding or removing playlist tracks needs owner or collaborator access. Spotify's API allows adding to the queue but not removing or reordering queued items.</p>
          <p>Spotify has not reviewed or approved Beast. Spotify's Personal access is for personal, non-commercial use. The five-user limit applies per Spotify Developer app Client ID, not to Beast overall: each app can be used by its owner plus up to five other Spotify users, and each person can create their own app. <button type="button" class="link-btn" data-spotify-external="guide">Open the Spotify guide</button>.</p>
          <p>Permissions: <code>streaming</code>, <code>user-read-playback-state</code>, <code>user-modify-playback-state</code>, <code>user-read-email</code>, <code>user-read-private</code>, <code>playlist-read-private</code>, <code>playlist-read-collaborative</code>, <code>user-library-read</code>, <code>user-follow-read</code>, <code>user-library-modify</code>, <code>playlist-modify-public</code>, <code>playlist-modify-private</code>, <code>ugc-image-upload</code>. Beast does not show your email or request listening history.</p>
        </details>
        <div class="spotify-setup-links">
          <button type="button" class="btn btn-outline btn-small" id="settings-spotify-open-sdk-page">${icon('music', 14)} Open Listening page</button>
          <span class="fine">Playback starts only when you choose something to play.</span>
        </div>
      </div>

      <div id="settings-spotify-soloist" class="spotify-setup" hidden>
        <div class="settings-subhead"><h4>Soloist fallback</h4><span class="fine">Not bundled</span></div>
        <p class="field-help">Soloist is a separate player. It needs its own key and an extracted <code>soloist.exe</code>; Beast does not bundle it.</p>
        <ol class="spotify-setup-steps">
          <li><strong>Create a Soloist API key.</strong> Use <button type="button" class="link-btn" data-spotify-external="key">Spotify Soloist API keys</button>. Never share the key.</li>
          <li><strong>Get the official Windows x64 build.</strong> Use <button type="button" class="link-btn" data-spotify-external="downloads">Spotify's Downloads page</button> and keep <code>soloist.exe</code> in a folder you choose.</li>
        </ol>

        <div class="spotify-setup-grid">
          <label class="field" for="settings-spotify-name">
            <span class="field-label">Spotify Connect device name <span class="opt">1–40 characters</span></span>
            <input id="settings-spotify-name" type="text" maxlength="40" autocomplete="off" spellcheck="false" placeholder="beast" />
            <span class="field-help">Shown in Spotify's device picker. Beast never starts the player automatically.</span>
          </label>
          <div class="field">
            <span class="field-label">soloist.exe path <span class="opt">Extracted official build</span></span>
            <p class="spotify-path" id="settings-spotify-path">No soloist.exe selected.</p>
            <div class="spotify-setup-actions">
              <button type="button" class="btn btn-outline btn-small" id="settings-spotify-pick">${icon('folder', 14)} Choose soloist.exe</button>
              <button type="button" class="btn btn-quiet btn-small" id="settings-spotify-clear-path">Clear path</button>
            </div>
          </div>
        </div>
        <div class="spotify-setup-actions spotify-name-actions">
          <button type="button" class="btn btn-outline btn-small" id="settings-spotify-save-name">Save device name</button>
        </div>

        <div class="spotify-key-setup">
          <label class="field" for="settings-spotify-key">
            <span class="field-label">Soloist API key <span class="opt">Windows Credential Manager on desktop</span></span>
            <input id="settings-spotify-key" type="password" maxlength="4096" autocomplete="off" spellcheck="false" placeholder="Paste your own Soloist API key" />
          </label>
          <div class="spotify-setup-actions">
            <button type="button" class="btn btn-accent btn-small" id="settings-spotify-save-key">Save key</button>
            <button type="button" class="btn btn-quiet btn-small" id="settings-spotify-disconnect">Disconnect &amp; clear local session</button>
          </div>
        </div>
        <p class="field-help" id="settings-spotify-key-status">Checking the secure store…</p>
        <p class="field-help" id="settings-spotify-result" role="status"></p>
        <details class="settings-privacy-details">
          <summary>Privacy and permissions</summary>
          <p>Beast stores the Soloist key as <code>beast:spotify-soloist-key</code> in Windows Credential Manager and never writes it to <code>library.json</code>, backups, or logs. Soloist receives the key as a startup argument, so local processes can see it while it runs. Its WebSocket has no authentication or TLS; Beast binds it only to <code>127.0.0.1</code> on an OS-chosen port. Beast does not download, bundle, mirror, or redistribute Soloist binaries. Disconnect stops Soloist and clears its local session, cache, and saved key.</p>
        </details>
        <div class="spotify-setup-links">
          <button type="button" class="btn btn-outline btn-small" id="settings-spotify-open-player">${icon('music', 14)} Open Listening page</button>
          <span class="fine">Start and stop the Soloist player from the Listening page.</span>
        </div>
      </div>
    </div>
    <p class="field-help">Spotify and the Spotify logo are trademarks of Spotify AB. Beast links items back to Spotify.</p>
  </section>`;
}

export function bindSpotifySettings(layer, signal) {
  const section = layer.querySelector('#settings-spotify');
  if (!section) return;
  const modeSelect = section.querySelector('#settings-spotify-mode');
  const modeStatus = section.querySelector('#settings-spotify-mode-status');
  const sdkBox = section.querySelector('#settings-spotify-sdk');
  const soloistBox = section.querySelector('#settings-spotify-soloist');
  const sdkClientInput = section.querySelector('#settings-spotify-client-id');
  const saveClientButton = section.querySelector('#settings-spotify-save-client');
  const sdkNameInput = section.querySelector('#settings-spotify-sdk-name');
  const saveSdkNameButton = section.querySelector('#settings-spotify-save-sdk-name');
  const sdkStatusLine = section.querySelector('#settings-spotify-sdk-status');
  const sdkConnectButton = section.querySelector('#settings-spotify-connect');
  const sdkCancelButton = section.querySelector('#settings-spotify-cancel-auth');
  const sdkDisconnectButton = section.querySelector('#settings-spotify-sdk-disconnect');
  const sdkResult = section.querySelector('#settings-spotify-sdk-result');
  const openSdkPageButton = section.querySelector('#settings-spotify-open-sdk-page');
  const nameInput = section.querySelector('#settings-spotify-name');
  const saveNameButton = section.querySelector('#settings-spotify-save-name');
  const pathStatus = section.querySelector('#settings-spotify-path');
  const pickButton = section.querySelector('#settings-spotify-pick');
  const clearPathButton = section.querySelector('#settings-spotify-clear-path');
  const keyInput = section.querySelector('#settings-spotify-key');
  const saveKeyButton = section.querySelector('#settings-spotify-save-key');
  const disconnectButton = section.querySelector('#settings-spotify-disconnect');
  const keyStatus = section.querySelector('#settings-spotify-key-status');
  const result = section.querySelector('#settings-spotify-result');
  const openPlayerButton = section.querySelector('#settings-spotify-open-player');
  const desktop = isDesktop();
  let busy = false;
  let soloistStatus = null;
  let sdkState = null;
  let sdkStatusError = '';
  let sdkPollTimer = null;
  let sdkPollStarted = 0;

  const current = () => spotifySettings();
  const setResult = (message) => {
    if (result) result.textContent = message || '';
  };
  const setSdkResult = (message) => {
    if (sdkResult) sdkResult.textContent = message || '';
  };

  const refreshPath = () => {
    const path = current().soloistPath;
    if (pathStatus) pathStatus.textContent = path || 'No soloist.exe selected.';
    if (clearPathButton) clearPathButton.disabled = busy || !desktop || !path;
    if (pickButton) pickButton.disabled = busy || !desktop;
  };

  const refreshModeStatus = () => {
    if (!modeStatus) return;
    const settings = current();
    if (settings.mode === 'off') {
      modeStatus.textContent = 'Listening is off. No player runs and no Spotify requests are made.';
    } else if (settings.mode === 'mock') {
      modeStatus.textContent = 'Demo data only: synthetic tracks and cover tones, no account, no audio, no Spotify requests.';
    } else if (settings.mode === 'sdk') {
      modeStatus.textContent = desktop
        ? 'Spotify in Beast: the in-app Web Playback SDK player. No soloist.exe or Spotify Desktop window is used.'
        : 'Spotify in Beast needs the Beast desktop app on Windows x64. This browser tab can use demo data; it never collects Spotify credentials.';
    } else if (!desktop) {
      modeStatus.textContent = 'Soloist needs the Beast desktop app on Windows x64. This browser tab can use demo data; it never collects a Soloist key.';
    } else if (soloistStatus && soloistStatus.supported === false) {
      modeStatus.textContent = `Soloist is not supported on this build (${soloistStatus.platform || 'unsupported platform'}). Use demo data or the in-app player instead.`;
    } else if (soloistStatus && soloistStatus.keyPresent) {
      modeStatus.textContent = `Soloist fallback configuration: a key is saved in Windows Credential Manager${settings.soloistPath ? '' : '; choose soloist.exe to finish setup.'}`;
    } else {
      modeStatus.textContent = 'Soloist fallback setup is incomplete: save your own Soloist API key and choose the extracted soloist.exe.';
    }
  };

  const stopSdkPolling = () => {
    if (sdkPollTimer) clearInterval(sdkPollTimer);
    sdkPollTimer = null;
  };

  const startSdkPolling = () => {
    if (sdkPollTimer) return;
    sdkPollStarted = Date.now();
    sdkPollTimer = setInterval(() => {
      if (!section.isConnected || Date.now() - sdkPollStarted > 330_000) {
        stopSdkPolling();
        return;
      }
      refreshSdkStatus({ silent: true });
    }, 1000);
  };

  const refreshSdkUi = () => {
    const settings = current();
    const clientId = settings.clientId || '';
    const activeAuth = sdkState?.authPhase === 'waiting' || sdkState?.authPhase === 'exchanging';
    if (sdkClientInput && document.activeElement !== sdkClientInput) sdkClientInput.value = clientId;
    if (sdkNameInput && document.activeElement !== sdkNameInput) sdkNameInput.value = settings.sdkDeviceName || 'beast';
    if (sdkClientInput) sdkClientInput.disabled = busy;
    if (sdkNameInput) sdkNameInput.disabled = busy;
    if (saveClientButton) saveClientButton.disabled = busy;
    if (saveSdkNameButton) saveSdkNameButton.disabled = busy;
    if (sdkConnectButton) {
      sdkConnectButton.disabled = busy || !desktop || !clientId || sdkState?.supported === false;
      sdkConnectButton.textContent = sdkState?.authorized ? 'Reconnect Spotify' : 'Connect Spotify';
    }
    if (sdkCancelButton) {
      sdkCancelButton.hidden = !activeAuth;
      sdkCancelButton.disabled = busy || !desktop;
    }
    if (sdkDisconnectButton) {
      sdkDisconnectButton.hidden = !sdkState?.authorized;
      sdkDisconnectButton.disabled = busy || !desktop;
    }
    if (sdkStatusLine) {
      if (!desktop) {
        sdkStatusLine.textContent = 'In-app playback and secure sign-in work in the Beast desktop app on Windows x64. Demo mode works in this browser tab.';
      } else if (sdkStatusError) {
        sdkStatusLine.textContent = sdkStatusError;
      } else if (sdkState?.supported === false) {
        sdkStatusLine.textContent = `Spotify in Beast is not supported on this build (${sdkState.platform || 'unsupported platform'}).`;
      } else if (!clientId) {
        sdkStatusLine.textContent = 'Add your 32-character Spotify Client ID to continue. It is not a password or secret.';
      } else if (activeAuth) {
        sdkStatusLine.textContent = sdkState?.authMessage || 'Waiting for Spotify sign-in in your browser…';
      } else if (sdkState?.authorized) {
        sdkStatusLine.textContent = `Connected. The refresh token is saved in Windows Credential Manager${sdkState.authPhase === 'error' && sdkState.authMessage ? ` · ${sdkState.authMessage}` : ''}.`;
      } else if (sdkState?.authPhase === 'revoked') {
        sdkStatusLine.textContent = sdkState.authMessage || 'Spotify access expired or was revoked. Connect again.';
      } else if (sdkState?.authPhase === 'error') {
        sdkStatusLine.textContent = sdkState.authMessage || 'Spotify sign-in did not complete. Try connecting again.';
      } else if (sdkState?.authPhase === 'cancelled') {
        sdkStatusLine.textContent = sdkState.authMessage || 'Spotify sign-in cancelled.';
      } else if (sdkState) {
        sdkStatusLine.textContent = 'Client ID saved. Press Connect Spotify to sign in with your Spotify account in the system browser.';
      } else {
        sdkStatusLine.textContent = 'Checking the Spotify connection…';
      }
    }
  };

  const refreshSdkStatus = async ({ silent = false } = {}) => {
    if (!desktop) {
      sdkState = null;
      sdkStatusError = '';
      refreshSdkUi();
      return;
    }
    if (!silent) {
      sdkStatusError = '';
      refreshSdkUi();
    }
    try {
      const previous = sdkState;
      const next = await sdkStatus();
      if (!section.isConnected) return;
      sdkState = next;
      sdkStatusError = '';
      const activeAuth = next?.authPhase === 'waiting' || next?.authPhase === 'exchanging';
      if (activeAuth) startSdkPolling();
      else stopSdkPolling();
      if (previous && !previous.authorized && next?.authorized) {
        setSdkResult('Spotify connected. Open the Listening page to start the in-app player.');
        showToast('Spotify connected.');
      } else if (previous && (previous.authPhase === 'waiting' || previous.authPhase === 'exchanging') && !activeAuth) {
        if (next?.authPhase === 'error') setSdkResult(next.authMessage || 'Spotify sign-in did not complete.');
        else if (next?.authPhase === 'cancelled') setSdkResult(next.authMessage || 'Sign-in cancelled.');
        else if (next?.authPhase === 'revoked') setSdkResult(next.authMessage || 'Spotify access was revoked.');
      }
      refreshSdkUi();
    } catch (error) {
      if (!section.isConnected) return;
      sdkStatusError = normalizeSdkError(error, 'Could not read the Spotify connection status.').message;
      refreshSdkUi();
    }
  };

  const refreshSoloistStatus = async () => {
    if (!desktop) {
      soloistStatus = null;
      if (keyStatus) keyStatus.textContent = 'Soloist setup and the secure store are available in the Beast desktop app on Windows x64. Demo mode works in this browser tab.';
      refreshModeStatus();
      return;
    }
    if (keyStatus) keyStatus.textContent = 'Checking the secure store…';
    try {
      soloistStatus = await invokeTauri('spotify_status');
      if (keyStatus) {
        keyStatus.textContent = soloistStatus?.keyPresent
          ? 'A Soloist key is saved in Windows Credential Manager for this Windows user. The key is never shown again.'
          : 'No Soloist key is saved. Paste your own key and choose Save key.';
      }
    } catch (error) {
      if (keyStatus) keyStatus.textContent = error?.message || 'Could not read the secure store status.';
    }
    refreshModeStatus();
  };

  const syncVisibility = () => {
    const settings = current();
    const mode = settings.mode;
    if (modeSelect) modeSelect.value = mode;
    if (sdkBox) sdkBox.hidden = mode !== 'sdk';
    if (soloistBox) soloistBox.hidden = mode !== 'soloist';
    refreshPath();
    refreshModeStatus();
    refreshSdkUi();
    if (saveKeyButton) saveKeyButton.disabled = busy || !desktop;
    if (disconnectButton) disconnectButton.disabled = busy || !desktop;
    if (keyInput) {
      keyInput.disabled = !desktop;
      if (!desktop) keyInput.placeholder = 'Soloist setup is available in the Beast desktop app';
    }
  };

  const initial = current();
  if (nameInput) nameInput.value = initial.deviceName || 'beast';
  if (sdkClientInput) sdkClientInput.value = initial.clientId || '';
  if (sdkNameInput) sdkNameInput.value = initial.sdkDeviceName || 'beast';
  syncVisibility();
  refreshSoloistStatus();
  if (desktop) refreshSdkStatus({ silent: true });

  signal?.addEventListener('abort', () => {
    stopSdkPolling();
  });

  section.querySelectorAll('[data-spotify-external]').forEach((button) => {
    button.addEventListener('click', () => openExternal(EXTERNAL_LINKS[button.dataset.spotifyExternal]), { signal });
  });

  modeSelect?.addEventListener(
    'change',
    async () => {
      if (busy) return;
      const next = modeSelect.value;
      const previousMode = current().mode;
      busy = true;
      modeSelect.disabled = true;
      setResult('');
      setSdkResult('');
      try {
        await patchSpotifySettings({ mode: next });
        if (previousMode === 'sdk' && next !== 'sdk') destroyListeningSession();
        syncVisibility();
        if (next === 'sdk') {
          setSdkResult('In-app player selected. Add your Client ID, then connect your Spotify account.');
          if (desktop) refreshSdkStatus({ silent: true });
        }
        setResult(
          next === 'soloist'
            ? 'Soloist fallback selected. Finish setup below, then open the Listening page to start the player explicitly.'
            : next === 'mock'
              ? 'Demo mode selected. No Spotify account is connected.'
              : next === 'sdk'
                ? 'Spotify in Beast selected. Add your Client ID and connect your Spotify account.'
                : 'Listening turned off.'
        );
        showToast(next === 'mock' ? 'Spotify demo mode on.' : next === 'sdk' ? 'Spotify in Beast selected.' : next === 'soloist' ? 'Soloist fallback selected.' : 'Listening off.');
      } catch (error) {
        if (modeSelect) modeSelect.value = current().mode;
        syncVisibility();
        setResult(error?.message || 'Could not change the Listening mode.');
        showToast(error?.message || 'Could not change the Listening mode.', { duration: 5500 });
      } finally {
        busy = false;
        modeSelect.disabled = false;
        syncVisibility();
      }
    },
    { signal }
  );

  saveClientButton?.addEventListener(
    'click',
    async () => {
      if (busy) return;
      const value = String(sdkClientInput?.value || '').trim().toLowerCase();
      if (!SPOTIFY_CLIENT_ID_PATTERN.test(value)) {
        setSdkResult('Enter the 32-character Client ID from your Spotify Developer app. Do not paste a Client Secret or password.');
        return;
      }
      const existing = current().clientId;
      if (existing && sdkState?.authorized && value !== existing) {
        setSdkResult('Disconnect Spotify first before changing to a different Client ID.');
        return;
      }
      busy = true;
      setSdkResult('');
      try {
        const saved = await patchSpotifySettings({ clientId: value });
        if (sdkClientInput) sdkClientInput.value = saved.clientId;
        setSdkResult('Client ID saved. It is not a secret or password.');
        showToast('Spotify Client ID saved.');
        if (desktop) await refreshSdkStatus({ silent: true });
      } catch (error) {
        setSdkResult(normalizeSdkError(error, 'Could not save the Client ID.').message);
      } finally {
        busy = false;
        syncVisibility();
      }
    },
    { signal }
  );

  saveSdkNameButton?.addEventListener(
    'click',
    async () => {
      if (busy) return;
      const value = String(sdkNameInput?.value || '').trim();
      if (!value || value.length > 40 || /[\u0000-\u001f\u007f]/.test(value)) {
        setSdkResult('Choose a player device name from 1 to 40 printable characters.');
        return;
      }
      busy = true;
      setSdkResult('');
      const previousName = current().sdkDeviceName;
      try {
        const saved = await patchSpotifySettings({ sdkDeviceName: value });
        if (saved.sdkDeviceName !== previousName && !document.querySelector('.spotify-scene')) destroyListeningSession();
        if (sdkNameInput) sdkNameInput.value = saved.sdkDeviceName;
        setSdkResult(`Player device name saved as "${saved.sdkDeviceName}". It applies the next time the in-app player starts.`);
        showToast('Spotify player name saved.');
      } catch (error) {
        setSdkResult(normalizeSdkError(error, 'Could not save the player device name.').message);
      } finally {
        busy = false;
        syncVisibility();
      }
    },
    { signal }
  );

  sdkConnectButton?.addEventListener(
    'click',
    async () => {
      if (busy) return;
      if (!desktop) {
        setSdkResult('Spotify sign-in works in the Beast desktop app on Windows x64.');
        return;
      }
      const settings = current();
      const typed = String(sdkClientInput?.value || '').trim().toLowerCase();
      if (!settings.clientId || typed !== settings.clientId) {
        setSdkResult('Save your 32-character Client ID first, then press Connect Spotify.');
        return;
      }
      busy = true;
      setSdkResult('');
      try {
        const next = await sdkBeginAuth(settings.clientId);
        sdkState = next;
        if (next?.authPhase === 'waiting' || next?.authPhase === 'exchanging') {
          setSdkResult('Opening Spotify sign-in in your system browser. Finish there, then return to Beast.');
          startSdkPolling();
        } else if (next?.authPhase === 'error') {
          setSdkResult(next.authMessage || 'Spotify sign-in could not start.');
        }
      } catch (error) {
        setSdkResult(normalizeSdkError(error, 'Could not start Spotify sign-in.').message);
        try {
          sdkState = await sdkStatus();
        } catch {
          /* keep current status */
        }
      } finally {
        busy = false;
        syncVisibility();
      }
    },
    { signal }
  );

  sdkCancelButton?.addEventListener(
    'click',
    async () => {
      if (busy) return;
      busy = true;
      try {
        const next = await sdkCancelAuth();
        sdkState = next || sdkState;
        stopSdkPolling();
        setSdkResult('Spotify sign-in cancelled.');
      } catch (error) {
        setSdkResult(normalizeSdkError(error, 'Could not cancel Spotify sign-in.').message);
      } finally {
        busy = false;
        syncVisibility();
      }
    },
    { signal }
  );

  sdkDisconnectButton?.addEventListener(
    'click',
    () => {
      if (busy) return;
      if (!desktop) {
        setSdkResult('Disconnecting Spotify works in the Beast desktop app.');
        return;
      }
      openConfirm({
        eyebrow: 'Spotify in Beast',
        title: 'Disconnect Spotify?',
        bodyHtml:
          '<p>This stops the in-Beast player and deletes the saved Spotify authorization from Windows Credential Manager (<code>beast:spotify-auth</code>). Your Client ID and other Beast data stay saved. You can also remove Beast\'s access in your Spotify account settings.</p>',
        confirmLabel: 'Disconnect Spotify',
        danger: true,
        onConfirm: async () => {
          const removed = await sdkDisconnect();
          destroyListeningSession();
          sdkState = removed;
          stopSdkPolling();
          syncVisibility();
          setSdkResult('Disconnected. Saved authorization was removed from Windows Credential Manager.');
          showToast('Spotify disconnected.');
          window.dispatchEvent(
            new CustomEvent('beast:spotify-auth-changed', {
              detail: { authorized: false, authPhase: 'idle', authMessage: 'Spotify authorization removed from Beast.' },
            })
          );
          window.dispatchEvent(new CustomEvent('beast:spotify-settings-changed'));
          if (removed && removed.authorized) throw new Error('The saved Spotify authorization is still reported as present.');
        },
      });
    },
    { signal }
  );

  openSdkPageButton?.addEventListener(
    'click',
    () => {
      closeBaseModal({ restoreFocus: false });
      if (location.hash === '#/spotify') window.dispatchEvent(new HashChangeEvent('hashchange'));
      else location.hash = '#/spotify';
    },
    { signal }
  );

  saveNameButton?.addEventListener(
    'click',
    async () => {
      if (busy) return;
      const value = nameInput?.value.trim() || '';
      if (!value || value.length > 40 || /[\u0000-\u001f\u007f]/.test(value)) {
        setResult('Choose a device name from 1 to 40 printable characters.');
        return;
      }
      busy = true;
      saveNameButton.disabled = true;
      setResult('');
      try {
        const saved = await patchSpotifySettings({ deviceName: value });
        if (nameInput) nameInput.value = saved.deviceName;
        setResult(`Soloist device name saved as "${saved.deviceName}".`);
        showToast('Soloist device name saved.');
        refreshModeStatus();
      } catch (error) {
        setResult(error?.message || 'Could not save the device name.');
        showToast(error?.message || 'Could not save the device name.', { duration: 5500 });
      } finally {
        busy = false;
        if (saveNameButton.isConnected) saveNameButton.disabled = false;
        syncVisibility();
      }
    },
    { signal }
  );

  pickButton?.addEventListener(
    'click',
    async () => {
      if (busy) return;
      if (!desktop) {
        setResult('Choosing soloist.exe works in the Beast desktop app.');
        return;
      }
      busy = true;
      pickButton.disabled = true;
      setResult('');
      try {
        const picked = await invokeTauri('spotify_pick_executable');
        if (typeof picked === 'string' && picked.trim()) {
          const saved = await patchSpotifySettings({ soloistPath: picked.trim() });
          refreshPath();
          setResult(
            pathLooksLikeSoloist(saved.soloistPath)
              ? 'soloist.exe path saved.'
              : 'That file is not named soloist.exe. Choose the soloist.exe file from the extracted official build.'
          );
          showToast('Soloist path saved.');
        }
      } catch (error) {
        setResult(error?.message || 'Could not choose soloist.exe.');
        showToast(error?.message || 'Could not choose soloist.exe.', { duration: 5500 });
      } finally {
        busy = false;
        syncVisibility();
      }
    },
    { signal }
  );

  clearPathButton?.addEventListener(
    'click',
    async () => {
      if (busy) return;
      busy = true;
      setResult('');
      try {
        await patchSpotifySettings({ soloistPath: '' });
        refreshPath();
        setResult('soloist.exe path cleared.');
        showToast('Soloist path cleared.');
      } catch (error) {
        setResult(error?.message || 'Could not clear the soloist.exe path.');
      } finally {
        busy = false;
        syncVisibility();
      }
    },
    { signal }
  );

  saveKeyButton?.addEventListener(
    'click',
    async () => {
      if (busy) return;
      if (!desktop) {
        setResult('Soloist keys are stored only in the Beast desktop app. The browser never collects one.');
        return;
      }
      const value = keyInput?.value.trim() || '';
      if (!value) {
        setResult('Paste your own Soloist API key first.');
        return;
      }
      if (value.length < 10 || value.length > 4096 || !/^[\x21-\x7e]+$/.test(value)) {
        setResult('Enter a valid Soloist API key: printable characters with no spaces.');
        return;
      }
      busy = true;
      saveKeyButton.disabled = true;
      setResult('');
      try {
        await invokeTauri('spotify_set_key', { value });
        if (keyInput) keyInput.value = '';
        await refreshSoloistStatus();
        setResult('Key saved in Windows Credential Manager. Start Soloist from the Listening page when you are ready.');
        showToast('Soloist key saved.');
        window.dispatchEvent(new CustomEvent('beast:spotify-settings-changed'));
      } catch (error) {
        setResult(error?.message || 'Could not save the Soloist key.');
        showToast(error?.message || 'Could not save the Soloist key.', { duration: 5500 });
      } finally {
        busy = false;
        syncVisibility();
      }
    },
    { signal }
  );

  disconnectButton?.addEventListener(
    'click',
    async () => {
      if (busy) return;
      if (!desktop) {
        setResult('Disconnecting Soloist works in the Beast desktop app.');
        return;
      }
      openConfirm({
        eyebrow: 'Spotify Soloist fallback',
        title: 'Disconnect Soloist?',
        bodyHtml:
          '<p>This stops Soloist, deletes the saved Soloist API key from Windows Credential Manager, and removes Beast\'s local <code>spotify-soloist</code> session and cache folder. You can still revoke the key in Spotify\'s dashboard. The in-app Spotify connection and demo settings are kept.</p>',
        confirmLabel: 'Disconnect & clear',
        danger: true,
        onConfirm: async () => {
          const removed = await invokeTauri('spotify_disconnect');
          if (keyInput) keyInput.value = '';
          await refreshSoloistStatus();
          setResult('Disconnected. Saved Soloist key and local session/cache were removed.');
          showToast('Spotify Soloist disconnected.');
          window.dispatchEvent(new CustomEvent('beast:spotify-settings-changed'));
          if (removed && removed.keyPresent) throw new Error('The saved Soloist key is still reported as present.');
        },
      });
    },
    { signal }
  );

  openPlayerButton?.addEventListener(
    'click',
    () => {
      closeBaseModal({ restoreFocus: false });
      if (location.hash === '#/spotify') window.dispatchEvent(new HashChangeEvent('hashchange'));
      else location.hash = '#/spotify';
    },
    { signal }
  );
}
