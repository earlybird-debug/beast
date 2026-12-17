/* Settings: secure in-app updater status, check, download/install progress, and restart. */

import { state, api, loadInfo, showToast } from './core.js';
import { esc, icon } from './utils.js';

function isDesktop() {
  return typeof (window.__TAURI_INTERNALS__?.invoke || window.__TAURI__?.core?.invoke) === 'function';
}

async function invokeTauri(command, args = {}) {
  const invoke = window.__TAURI_INTERNALS__?.invoke || window.__TAURI__?.core?.invoke;
  if (typeof invoke !== 'function') throw new Error('Updates work in the beast desktop app.');
  return invoke(command, args);
}

function formatBytes(value) {
  const bytes = Number(value) || 0;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatBuildLabel(build) {
  if (!build || typeof build !== 'object') return 'Build info unavailable';
  const hash = typeof build.sourceHash === 'string' ? build.sourceHash.slice(0, 8) : '';
  const built = typeof build.builtAt === 'string' && build.builtAt ? new Date(build.builtAt) : null;
  if (built && !Number.isNaN(built.getTime())) {
    const pad = (value) => String(value).padStart(2, '0');
    const stamp = `${built.getFullYear()}-${pad(built.getMonth() + 1)}-${pad(built.getDate())} ${pad(built.getHours())}:${pad(built.getMinutes())}`;
    return hash ? `${stamp} · ${hash}` : stamp;
  }
  return hash ? `Source run · ${hash}` : 'Build info unavailable';
}

function buildTitle(build) {
  if (!build || typeof build !== 'object') return 'Build information is not available.';
  const parts = [];
  if (build.builtAt && !Number.isNaN(Date.parse(build.builtAt))) parts.push(`Built ${new Date(build.builtAt).toLocaleString()}`);
  else parts.push('Running from source, not a packaged build');
  if (build.sourceHash) parts.push(`Source fingerprint ${build.sourceHash}`);
  return parts.join(' · ');
}

function inlineLogHtml(content) {
  const lines = String(content || '').split(/\r?\n/);
  const out = [];
  let inList = false;
  const inline = (text) => esc(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>');
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (/^\s*[-*]\s+/.test(line)) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${inline(line.replace(/^\s*[-*]\s+/, ''))}</li>`);
      continue;
    }
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
    if (!line.trim()) continue;
    if (line.startsWith('### ')) out.push(`<h5>${inline(line.slice(4))}</h5>`);
    else if (line.startsWith('## ')) out.push(`<h4>${inline(line.slice(3))}</h4>`);
    else if (line.startsWith('# ')) out.push(`<h4>${inline(line.slice(2))}</h4>`);
    else out.push(`<p>${inline(line)}</p>`);
  }
  if (inList) out.push('</ul>');
  return out.join('');
}

export function updaterSettingsMarkup() {
  const version = state.info?.version || '0.3.0';
  const build = state.info?.build;
  return `<section class="settings-section" id="settings-updates" aria-labelledby="settings-updates-title">
    <div class="settings-section-head">
      <div>
        <p class="eyebrow">11 <span class="eyebrow-slash">/</span> Updates</p>
        <h3 id="settings-updates-title">Stay up to date</h3>
      </div>
      <span class="fine">Current version <b id="updater-current">${esc(version)}</b> · Build <span id="updater-build" title="${esc(buildTitle(build))}">${esc(formatBuildLabel(build))}</span></span>
    </div>
    <p class="settings-lede">beast checks for a newer stable release only when you ask. Updates are verified with a signing key before they are installed. You choose when to download and install.</p>
    <div class="updater-panel" id="updater-panel">
      <div class="updater-row">
        <div class="updater-status-copy">
          <span class="updater-status" id="updater-status" role="status">Checking update setup…</span>
          <span class="field-help" id="updater-help">No update has been downloaded.</span>
        </div>
        <button type="button" class="btn btn-outline btn-small" id="updater-check" disabled>${icon('refresh', 14)} Check for updates</button>
      </div>
      <div class="updater-available" id="updater-available" hidden>
        <div class="updater-available-head">
          <div>
            <p class="eyebrow">New stable release</p>
            <h4 id="updater-version">Version —</h4>
          </div>
          <span class="fine" id="updater-date"></span>
        </div>
        <div class="updater-notes" id="updater-notes"></div>
        <div class="updater-install-row">
          <button type="button" class="btn btn-accent btn-small" id="updater-install">${icon('download', 14)} Download and install</button>
          <span class="fine">The installer is verified before it runs.</span>
        </div>
      </div>
      <div class="updater-progress" id="updater-progress" hidden>
        <div class="updater-progress-head"><span id="updater-progress-label">Preparing…</span><span id="updater-progress-value"></span></div>
        <div class="updater-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" id="updater-bar"><span id="updater-bar-fill"></span></div>
      </div>
      <div class="updater-done" id="updater-done" hidden>
        <p id="updater-done-text"></p>
        <button type="button" class="btn btn-accent btn-small" id="updater-restart">${icon('refresh', 14)} Restart beast</button>
      </div>
      <p class="form-error" id="updater-error" role="alert" hidden></p>
    </div>
    <div class="updater-userlog-row">
      <button type="button" class="link-btn" id="updater-user-log-toggle" aria-expanded="false" aria-controls="updater-user-log">Read the plain-language update log</button>
      <span class="fine">Matches USER_CHANGELOG.md in this build. New versions come only from the configured signed GitHub release feed.</span>
    </div>
    <div class="updater-user-log" id="updater-user-log" hidden></div>
  </section>`;
}

export function bindUpdaterSettings(layer, signal, active) {
  const panel = layer.querySelector('#updater-panel');
  if (!panel) return;
  const current = layer.querySelector('#updater-current');
  const buildEl = layer.querySelector('#updater-build');
  const status = layer.querySelector('#updater-status');
  const help = layer.querySelector('#updater-help');
  const checkButton = layer.querySelector('#updater-check');
  const available = layer.querySelector('#updater-available');
  const versionEl = layer.querySelector('#updater-version');
  const dateEl = layer.querySelector('#updater-date');
  const notesEl = layer.querySelector('#updater-notes');
  const installButton = layer.querySelector('#updater-install');
  const progress = layer.querySelector('#updater-progress');
  const progressLabel = layer.querySelector('#updater-progress-label');
  const progressValue = layer.querySelector('#updater-progress-value');
  const bar = layer.querySelector('#updater-bar');
  const barFill = layer.querySelector('#updater-bar-fill');
  const done = layer.querySelector('#updater-done');
  const doneText = layer.querySelector('#updater-done-text');
  const restartButton = layer.querySelector('#updater-restart');
  const errorEl = layer.querySelector('#updater-error');

  let busy = false;
  let pollTimer = null;
  let configured = false;
  let userLogLoaded = false;
  const userLogToggle = layer.querySelector('#updater-user-log-toggle');
  const userLog = layer.querySelector('#updater-user-log');
  userLogToggle?.addEventListener('click', async () => {
    if (!userLog) return;
    const opening = userLog.hidden;
    if (!opening) {
      userLog.hidden = true;
      userLogToggle.setAttribute('aria-expanded', 'false');
      return;
    }
    userLog.hidden = false;
    userLogToggle.setAttribute('aria-expanded', 'true');
    if (userLogLoaded) return;
    userLog.innerHTML = '<p class="field-help">Loading update log…</p>';
    try {
      const data = await api('/api/update-log');
      userLog.innerHTML = inlineLogHtml(data.content) || '<p class="field-help">No update log is bundled with this build.</p>';
      userLogLoaded = true;
    } catch (error) {
      userLog.innerHTML = `<p class="form-error">${esc(error?.message || 'Could not load the update log.')}</p>`;
    }
  }, { signal });

  const showError = (message) => {
    errorEl.textContent = message || '';
    errorEl.hidden = !message;
  };
  const setStatus = (text, hint = '') => {
    status.textContent = text;
    if (hint !== undefined) help.textContent = hint;
  };
  const setProgress = (percent, label, value) => {
    const safe = Math.max(0, Math.min(100, Math.round(percent)));
    barFill.style.width = `${safe}%`;
    bar.setAttribute('aria-valuenow', String(safe));
    if (label !== undefined) progressLabel.textContent = label;
    if (value !== undefined) progressValue.textContent = value;
  };
  const stopPolling = () => {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  };
  const setBusy = (next) => {
    busy = next;
    active.busy = next;
    checkButton.disabled = next || !configured;
    installButton.disabled = next;
  };

  const loadStatus = async () => {
    try {
      if (!state.info || !state.info.build) await loadInfo();
    } catch {
      /* keep the fallback version and build labels */
    }
    if (current && state.info?.version) current.textContent = state.info.version;
    if (buildEl) {
      buildEl.textContent = formatBuildLabel(state.info?.build);
      buildEl.title = buildTitle(state.info?.build);
    }
    if (!isDesktop()) {
      configured = false;
      setStatus('Updates work in the beast desktop app.', 'This browser tab shows the current version only.');
      checkButton.disabled = true;
      return;
    }
    try {
      const info = await invokeTauri('updater_status');
      if (info?.currentVersion && current) current.textContent = info.currentVersion;
      configured = info?.configured === true;
      if (configured) {
        setStatus('Ready to check for a stable release.', 'Updates are verified with the public signing key.');
        checkButton.disabled = false;
      } else {
        setStatus('Update setup is still required.', info?.reason || 'The signing key or release endpoint is not configured.');
        checkButton.disabled = true;
      }
    } catch (error) {
      configured = false;
      setStatus('Update setup could not be checked.', typeof error === 'string' ? error : error?.message || '');
      checkButton.disabled = true;
    }
  };

  checkButton.addEventListener(
    'click',
    async () => {
      if (busy || !configured) return;
      showError('');
      available.hidden = true;
      done.hidden = true;
      progress.hidden = true;
      setBusy(true);
      setStatus('Checking for a newer stable release…', '');
      try {
        const result = await invokeTauri('updater_check');
        if (result?.currentVersion && current) current.textContent = result.currentVersion;
        if (result?.configured === false) {
          configured = false;
          setStatus('Update setup is still required.', result.reason || 'The signing key or release endpoint is not configured.');
          return;
        }
        if (result?.available) {
          setStatus(`Version ${result.version} is available.`, 'Nothing is downloaded until you choose to install.');
          versionEl.textContent = `Version ${result.version}`;
          dateEl.textContent = result.date ? new Date(result.date).toLocaleDateString() : '';
          notesEl.textContent = result.notes || 'No release notes were provided.';
          available.hidden = false;
          installButton.focus({ preventScroll: true });
        } else {
          setStatus('beast is up to date.', `You have version ${result?.currentVersion || current?.textContent || ''}.`);
        }
      } catch (error) {
        const message = typeof error === 'string' ? error : error?.message || 'Could not check for updates.';
        setStatus('Could not check for updates.', 'Check your internet connection and try again.');
        showError(message);
      } finally {
        setBusy(false);
      }
    },
    { signal }
  );

  installButton.addEventListener(
    'click',
    async () => {
      if (busy || !configured) return;
      showError('');
      available.hidden = true;
      done.hidden = true;
      progress.hidden = false;
      setProgress(0, 'Starting download…', '');
      setBusy(true);
      setStatus('Downloading the update…', 'Keep beast open until the installer finishes.');
      stopPolling();
      pollTimer = setInterval(async () => {
        try {
          const stateInfo = await invokeTauri('updater_progress');
          if (!stateInfo) return;
          if (stateInfo.phase === 'downloading') {
            const total = Number(stateInfo.total) || 0;
            const downloaded = Number(stateInfo.downloaded) || 0;
            const percent = total > 0 ? (downloaded / total) * 100 : 0;
            setProgress(percent, 'Downloading…', total > 0 ? `${formatBytes(downloaded)} / ${formatBytes(total)}` : formatBytes(downloaded));
          } else if (stateInfo.phase === 'installing') {
            setProgress(100, 'Installing…', '');
          } else if (stateInfo.phase === 'done') {
            setProgress(100, 'Installed', '');
          }
        } catch {
          /* progress polling is best-effort */
        }
      }, 300);
      try {
        const result = await invokeTauri('updater_install');
        stopPolling();
        setProgress(100, 'Installed', '');
        progress.hidden = true;
        done.hidden = false;
        doneText.textContent = result?.version
          ? `Version ${result.version} is installed. Restart beast to use it.`
          : 'The update is installed. Restart beast to use it.';
        setStatus('Update installed.', 'Restart beast to finish.');
        restartButton.focus({ preventScroll: true });
      } catch (error) {
        stopPolling();
        progress.hidden = true;
        const message = typeof error === 'string' ? error : error?.message || 'The update could not be installed.';
        setStatus('Update did not finish.', 'Nothing was changed if verification failed.');
        showError(message);
      } finally {
        setBusy(false);
      }
    },
    { signal }
  );

  restartButton.addEventListener(
    'click',
    async () => {
      try {
        await invokeTauri('updater_restart');
      } catch (error) {
        showToast(typeof error === 'string' ? error : error?.message || 'Could not restart beast.', { duration: 6000 });
      }
    },
    { signal }
  );

  signal.addEventListener('abort', stopPolling);
  loadStatus();
}
