/* Listening (Spotify provider): synthetic demo preview, Soloist fallback onboarding/control,
   and the host page for the in-app Spotify Web Playback SDK player (listening.js).
   No credentials are ever stored here; OAuth tokens and the Soloist key live only in Windows
   Credential Manager and are handled only by the Rust backend. */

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
import { createListeningController, destroyListeningSession } from './listening.js';

const SOLOIST_KEY_URL = 'https://developer.spotify.com/dashboard/soloist';
const SOLOIST_DOWNLOADS_URL = 'https://developer.spotify.com/personal/documentation/soloist/reference/downloads-and-updates';
const OPEN_SPOTIFY_URL = 'https://open.spotify.com/';
const SPOTIFY_GUIDE_URL = 'https://github.com/earlybird-debug/beast/blob/main/docs/SPOTIFY.md';
const EXTERNAL_LINKS = {
  key: SOLOIST_KEY_URL,
  downloads: SOLOIST_DOWNLOADS_URL,
  spotify: OPEN_SPOTIFY_URL,
  guide: SPOTIFY_GUIDE_URL,
};
const EXTERNAL_HOSTS = new Set(['developer.spotify.com', 'open.spotify.com', 'www.spotify.com', 'support.spotify.com', 'github.com']);
const SPOTIFY_REPEAT_MODES = ['off', 'context', 'track'];
const TERMINAL_PHASES = new Set(['expired_build', 'start_failed', 'crashed', 'player_unavailable']);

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

async function spotifyFetch(path, options = {}) {
  let response;
  try {
    response = await fetch(path, { cache: 'no-store', ...options });
  } catch {
    throw new Error('The local Beast server could not be reached.');
  }
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (response.status === 429) {
    const error = new Error('Spotify asked Beast to slow down. Wait a little, then try again.');
    error.code = 'rate_limited';
    throw error;
  }
  if (!response.ok || data.ok === false) {
    throw new Error(typeof data.error === 'string' && data.error ? data.error : 'The local Spotify request failed.');
  }
  return data;
}

/* ------------------------------------------------------------------ */
/* Model helpers                                                       */
/* ------------------------------------------------------------------ */

function clampNumber(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

export function spotifyCoverProxyUrl(raw) {
  try {
    const url = new URL(String(raw || ''));
    if (url.protocol !== 'https:') return '';
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    const allowed =
      host === 'i.scdn.co' || host === 'mosaic.scdn.co' || host.endsWith('.scdn.co') || host.endsWith('.spotifycdn.com');
    if (!allowed) return '';
    return `/api/spotify/cover?url=${encodeURIComponent(url.href)}`;
  } catch {
    return '';
  }
}

export function spotifyOpenUrl(uri) {
  const match = String(uri || '').match(/^spotify:(track|album|playlist|episode|artist):([A-Za-z0-9]{22})$/);
  return match ? `https://open.spotify.com/${match[1]}/${match[2]}` : '';
}

function normalizeEntity(entity) {
  if (!entity || typeof entity !== 'object') {
    return { uri: '', title: '', artists: [], album: '', coverUrl: '', durationMs: 0, demo: false, tone: null };
  }
  const decorations = entity.decorations && typeof entity.decorations === 'object' ? entity.decorations : {};
  const identity = decorations.identity && typeof decorations.identity === 'object' ? decorations.identity : {};
  const creators = Array.isArray(decorations.creators) ? decorations.creators : [];
  const artists = creators
    .map((entry) => entry?.entity?.decorations?.identity?.name)
    .filter((name) => typeof name === 'string' && name.trim())
    .map((name) => name.trim().slice(0, 160))
    .slice(0, 6);
  const parent = decorations.parent?.entity?.decorations?.identity?.name;
  const covers = Array.isArray(decorations.visual_identity?.cover) ? decorations.visual_identity.cover : [];
  let coverUrl = '';
  for (const size of ['xlarge', 'large', 'default', 'small']) {
    const match = covers.find((cover) => cover?.size === size && typeof cover?.url === 'string' && cover.url);
    if (match) {
      coverUrl = spotifyCoverProxyUrl(match.url);
      if (coverUrl) break;
    }
  }
  const duration = Number(decorations.playback?.duration_ms);
  const demo = entity.mock?.demo === true;
  const tone = Number.isInteger(entity.mock?.tone) ? clampNumber(entity.mock.tone, 0, 0, 3) : null;
  return {
    uri: typeof entity.uri === 'string' ? entity.uri.slice(0, 220) : '',
    title: (typeof identity.name === 'string' && identity.name.trim().slice(0, 240)) || 'Untitled item',
    artists,
    album: typeof parent === 'string' ? parent.trim().slice(0, 160) : '',
    coverUrl,
    durationMs: Number.isFinite(duration) && duration > 0 ? Math.min(duration, 24 * 60 * 60 * 1000) : 0,
    demo,
    tone,
  };
}

function normalizeQueue(queue) {
  const previous = Array.isArray(queue?.previous) ? queue.previous : [];
  const upcoming = Array.isArray(queue?.upcoming) ? queue.upcoming : [];
  const mapEntry = (entry) => {
    const item = normalizeEntity(entry?.item);
    return {
      uid: typeof entry?.uid === 'string' ? entry.uid.slice(0, 220) : item.uri,
      source: ['context', 'queue', 'autoplay'].includes(entry?.source) ? entry.source : 'context',
      item,
    };
  };
  return {
    previous: previous.map(mapEntry).filter((entry) => entry.item.title && entry.item.title !== 'Untitled item').slice(0, 8),
    upcoming: upcoming.map(mapEntry).filter((entry) => entry.item.title && entry.item.title !== 'Untitled item').slice(0, 10),
  };
}

function buildPlayerModel({ playback, queue, loggedIn, deviceName, isActiveOverride }) {
  const snapshot = playback && typeof playback === 'object' ? playback : null;
  const itemEntity = snapshot?.item && typeof snapshot.item === 'object' ? normalizeEntity(snapshot.item) : null;
  const item = itemEntity && (itemEntity.uri || itemEntity.title !== 'Untitled item') ? itemEntity : null;
  const contextEntity = snapshot?.context && typeof snapshot.context === 'object' ? normalizeEntity(snapshot.context) : null;
  const rawStatus = snapshot?.status;
  const status = ['idle', 'playing', 'paused', 'buffering'].includes(rawStatus)
    ? rawStatus
    : item
      ? 'paused'
      : 'idle';
  const durationMs = item?.durationMs || 0;
  const positionSource = snapshot?.position && typeof snapshot.position === 'object' ? snapshot.position : {};
  const positionMs = clampNumber(positionSource.position_ms, 0, 0, durationMs || 24 * 60 * 60 * 1000);
  const timestampMs = Number(positionSource.timestamp_ms);
  const anchorTime = Number.isFinite(timestampMs) && timestampMs > 0 ? timestampMs : Date.now();
  const speed = status === 'playing' ? clampNumber(positionSource.speed, 1, 0, 4) : 0;
  const volume = clampNumber(snapshot?.volume, 0, 0, 100);
  const options = snapshot?.options && typeof snapshot.options === 'object' ? snapshot.options : {};
  const rawActions = snapshot?.available_actions && typeof snapshot.available_actions === 'object' ? snapshot.available_actions : {};
  const actions = {};
  for (const key of Object.keys(rawActions).slice(0, 30)) {
    if (/^[a-z_]{2,40}$/.test(key)) actions[key] = true;
  }
  const isActive = typeof isActiveOverride === 'boolean' ? isActiveOverride : snapshot?.is_active === true;
  const demo = item?.demo === true || snapshot?.demo === true;
  return {
    loggedIn: loggedIn === true,
    isActive,
    status,
    item,
    context: contextEntity && contextEntity.title !== 'Untitled item' ? contextEntity : null,
    position: { positionMs, timestampMs: anchorTime, speed },
    volume: Math.round(volume),
    shuffle: options.shuffle === true,
    repeat: SPOTIFY_REPEAT_MODES.includes(options.repeat) ? options.repeat : 'off',
    actions,
    queue: normalizeQueue(queue || snapshot?.queue),
    deviceName: String(deviceName || 'beast').slice(0, 40),
    demo,
    openUrl: demo || !item ? '' : spotifyOpenUrl(item.uri),
  };
}

function mockModel(payload) {
  return buildPlayerModel({
    playback: payload?.state,
    queue: payload?.state?.queue,
    loggedIn: payload?.loggedIn === true,
    deviceName: payload?.deviceName || 'Beast Demo',
    isActiveOverride: payload?.state?.is_active === true,
  });
}

function soloistModel(status, settings) {
  return buildPlayerModel({
    playback: status?.playback || null,
    queue: status?.queue || null,
    loggedIn: status?.loggedIn === true,
    deviceName: status?.deviceName || settings?.deviceName || 'beast',
    isActiveOverride: typeof status?.isActive === 'boolean' ? status.isActive : undefined,
  });
}

function formatTime(ms) {
  const totalSeconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    return `${hours}:${String(minutes % 60).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function repeatLabel(mode) {
  if (mode === 'context') return 'Context';
  if (mode === 'track') return 'Track';
  return 'Off';
}

function nextRepeatMode(mode) {
  if (mode === 'off') return 'context';
  if (mode === 'context') return 'track';
  return 'off';
}

function pathLooksLikeSoloist(value) {
  return /(^|[\\/])soloist\.exe$/i.test(String(value || '').trim());
}

function deriveSoloistPhase(controller) {
  const status = controller.status;
  if (!status) return 'loading';
  if (status.supported === false) return 'unsupported';
  const rawPhase = String(status.phase || '');
  if (rawPhase === 'unavailable') return 'player_unavailable';
  if (rawPhase === 'rate_limited') return 'rate_limited';
  if (rawPhase === 'starting') return 'starting';
  if (rawPhase === 'missing_key' || rawPhase === 'missing_executable') return rawPhase;
  if (rawPhase === 'expired_build' || rawPhase === 'start_failed' || rawPhase === 'crashed') {
    if (!controller.dismissTerminal) return rawPhase;
  }
  const configPhase = () => {
    if (status.keyPresent !== true) return 'missing_key';
    if (!pathLooksLikeSoloist(controller.settings.soloistPath)) return 'missing_executable';
    return 'ready_to_start';
  };
  if (!status.running) return configPhase();
  if (rawPhase === 'waiting_pairing') return 'waiting_pairing';
  if (!status.wsConnected) return 'player_unavailable';
  if (!status.loggedIn) return 'waiting_pairing';
  if (rawPhase === 'playing' || rawPhase === 'paused') return rawPhase;
  const playbackStatus = status.playback?.status;
  if (playbackStatus === 'playing' || playbackStatus === 'buffering') return 'playing';
  if (playbackStatus === 'paused') return 'paused';
  return 'ready';
}

/* ------------------------------------------------------------------ */
/* Player page markup                                                  */
/* ------------------------------------------------------------------ */

export function spotifyMarkup() {
  return `<section class="spotify-scene" aria-labelledby="spotify-title">
    <div id="spotify-root" data-spotify-root>
      <header class="spotify-head">
        <div class="spotify-head-copy">
          <p class="eyebrow">Listening <span class="eyebrow-slash">/</span> Spotify provider</p>
          <h1 class="page-title spotify-title" id="spotify-title">Listening<span class="title-dot">.</span></h1>
          <p class="page-sub">Your music, inside Beast. Connect your own Spotify account to search, browse, and play without a separate Spotify window.</p>
        </div>
        <div class="spotify-head-aside">
          <span class="spotify-badge">Spotify provider</span>
          <span class="spotify-mode-tag" data-spotify-mode-label>Off</span>
          <button type="button" class="btn btn-outline btn-small" data-action="open-settings" data-settings-section="spotify">${icon('settings', 14)} Setup</button>
        </div>
      </header>
      <div id="spotify-stage" class="spotify-stage">
        <p class="spotify-loading">Loading Listening…</p>
      </div>
      <footer class="spotify-attribution">
        <p>Spotify is the music provider. When connected, catalog metadata, cover art, and playback come from Spotify, and items link back to Spotify. Spotify and the Spotify logo are trademarks of Spotify AB. Beast is not affiliated with or endorsed by Spotify.</p>
        <p class="fine">Unofficial · Spotify has not reviewed or approved Beast. The five-user limit applies per Spotify Developer app Client ID, not to Beast overall. <button type="button" class="link-btn" data-spotify-external="guide">Open the Spotify guide</button> for setup, privacy, and limits.</p>
      </footer>
    </div>
  </section>`;
}

function coverMarkup(item, { large = false } = {}) {
  const cls = large ? 'spotify-art spotify-art--large' : 'spotify-art';
  const tone = Number.isInteger(item?.tone) ? clampNumber(item.tone, 0, 0, 3) : -1;
  const toneClass = tone >= 0 ? ` spotify-art--tone-${tone}` : '';
  if (item?.coverUrl) {
    return `<div class="${cls} spotify-art--remote${toneClass}"><img class="spotify-cover" src="${esc(item.coverUrl)}" alt="" referrerpolicy="no-referrer" />${icon('music', large ? 34 : 22, 'spotify-art-fallback')}</div>`;
  }
  return `<div class="${cls} spotify-art--art${toneClass}" aria-hidden="true">${icon('music', large ? 46 : 30)}${item?.demo ? '<span class="spotify-art-tag">DEMO</span>' : ''}</div>`;
}

function actionButton({ action, label, className = 'btn btn-outline btn-small', iconName = '', iconSize = 14, external = '', url = '', disabled = false, title = '' }) {
  const attrs = [
    `type="button"`,
    `class="${esc(className)}"`,
    action ? `data-spotify-action="${esc(action)}"` : '',
    external ? `data-spotify-external="${esc(external)}"` : '',
    url ? `data-spotify-url="${esc(url)}"` : '',
    disabled ? 'disabled' : '',
    title ? `title="${esc(title)}"` : '',
  ]
    .filter(Boolean)
    .join(' ');
  return `<button ${attrs}>${iconName ? icon(iconName, iconSize) : ''}${esc(label)}</button>`;
}

function settingsButton(label = 'Open Listening setup') {
  return `<button type="button" class="btn btn-outline btn-small" data-action="open-settings" data-settings-section="spotify">${icon('settings', 14)}${esc(label)}</button>`;
}

function panelMarkup({ eyebrow, title, text, extra = '', actions = '' }) {
  return `<article class="spotify-panel">
    <p class="eyebrow">${esc(eyebrow)}</p>
    <h2 class="spotify-panel-title">${esc(title)}</h2>
    <p class="spotify-panel-text">${esc(text)}</p>
    ${extra}
    <div class="spotify-panel-actions">${actions}</div>
  </article>`;
}

function errorMarkup(controller) {
  const message = controller.actionError || controller.fetchError;
  if (!message) return '';
  return `<p class="form-error spotify-inline-error" role="alert">${icon('alert', 14)} ${esc(message)}</p>`;
}

function noticeMarkup(controller) {
  if (!controller.notice) return '';
  return `<p class="spotify-notice" role="status">${esc(controller.notice)}</p>`;
}

function queueMarkup(model) {
  const upcoming = model.queue.upcoming.slice(0, 8);
  const previous = model.queue.previous.slice(0, 4);
  const itemMarkup = (entry) => `<li class="spotify-queue-item">
    ${coverMarkup(entry.item)}
    <span class="spotify-queue-copy">
      <strong>${esc(entry.item.title)}</strong>
      <small>${esc([entry.item.artists.join(', '), entry.item.album].filter(Boolean).join(' · ') || 'Spotify')}</small>
    </span>
  </li>`;
  return `<aside class="spotify-queue" aria-label="Playback queue">
    <div class="spotify-queue-head">
      <p class="eyebrow">Queue</p>
      <span class="fine">Read only</span>
    </div>
    ${
      upcoming.length
        ? `<ol class="spotify-queue-list">${upcoming.map(itemMarkup).join('')}</ol>`
        : `<p class="spotify-queue-empty">${model.item ? 'Nothing queued after this item.' : 'The queue appears after playback starts.'}</p>`
    }
    ${
      previous.length
        ? `<details class="spotify-queue-past"><summary>Earlier (${previous.length})</summary><ol class="spotify-queue-list">${previous.map(itemMarkup).join('')}</ol></details>`
        : ''
    }
  </aside>`;
}

function playerMarkup(controller, model) {
  const isPlaying = model.status === 'playing';
  const canControl = model.loggedIn && model.isActive;
  const hasAction = (name) => Object.prototype.hasOwnProperty.call(model.actions, name);
  const hasItem = Boolean(model.item);
  const durationMs = model.item?.durationMs || 0;
  const canSeek = canControl && hasItem && hasAction('seek') && durationMs > 0;
  const canShuffle = canControl && hasItem && hasAction('shuffle');
  const canRepeat = canControl && hasItem && hasAction('set_repeat');
  const canSkipNext = canControl && hasItem && hasAction('skip_next');
  const canSkipPrev = canControl && hasItem && hasAction('skip_prev');
  const canPlayPause = canControl && hasItem && (isPlaying ? hasAction('pause') : hasAction('play'));
  const canVolume = model.loggedIn && hasItem;
  const position = model.position;
  const currentPos = Math.max(0, Math.min(durationMs || 0, position.positionMs));
  const artistText = model.item?.artists?.join(', ') || 'Unknown artist';
  const contextText = model.context?.title && model.context.title !== 'Untitled item' ? model.context.title : '';
  const nextRepeat = nextRepeatMode(model.repeat);

  const demoBanner = model.demo
    ? `<div class="spotify-demo-banner">${icon('sparkle', 14)}<span><strong>Demo data</strong> · Synthetic tracks and cover tones. No Spotify connection, account, or audio.</span><button type="button" class="link-btn" data-spotify-action="off">Turn off demo</button></div>`
    : '';
  const inactiveBanner =
    !model.isActive && !model.demo
      ? `<div class="spotify-inactive-banner">${icon('devices', 15)}<span>Soloist is connected but is not the active Spotify Connect device. Beast will not move playback on its own.</span><button type="button" class="btn btn-outline btn-small" data-spotify-command="activate" ${model.loggedIn ? '' : 'disabled'}>Use this device</button></div>`
      : '';

  return `${demoBanner}${inactiveBanner}
    <div class="spotify-player">
      <section class="spotify-now" aria-label="Now playing">
        <div class="spotify-now-top">
          ${coverMarkup(model.item, { large: true })}
          <div class="spotify-meta">
            <p class="eyebrow">${esc(model.demo ? 'Demo track' : isPlaying ? 'Playing now' : model.status === 'buffering' ? 'Buffering' : 'Paused')}${contextText ? ` <span class="eyebrow-slash">/</span> ${esc(contextText)}` : ''}</p>
            <h2 class="spotify-track-title">${esc(model.item?.title || 'No active item')}</h2>
            <p class="spotify-track-sub">${esc(artistText)}${model.item?.album ? ` <span aria-hidden="true">·</span> ${esc(model.item.album)}` : ''}</p>
            <div class="spotify-meta-actions">
              ${model.openUrl ? `<button type="button" class="btn btn-outline btn-small" data-spotify-external="item" data-spotify-url="${esc(model.openUrl)}">${icon('external', 14)} Open in Spotify</button>` : ''}
              <span class="fine">${model.demo ? 'Not a real track' : model.isActive ? 'Local Soloist device' : 'Remote item'}</span>
            </div>
          </div>
        </div>

        <div class="spotify-progress">
          <span class="spotify-time" data-spotify-current-time>${formatTime(currentPos)}</span>
          <input type="range" class="spotify-range" min="0" max="${durationMs || 0}" step="1000" value="${Math.round(currentPos / 1000) * 1000}" data-spotify-seek aria-label="Seek position" ${canSeek ? '' : 'disabled'} />
          <span class="spotify-time">${formatTime(durationMs)}</span>
        </div>

        <div class="spotify-transport" role="group" aria-label="Playback controls">
          <button type="button" class="spotify-ctl" data-spotify-command="skip_prev" aria-label="Previous track" title="Previous track" ${canSkipPrev ? '' : 'disabled'}>${icon('skipPrev', 20)}</button>
          <button type="button" class="spotify-ctl spotify-ctl--primary" data-spotify-command="${isPlaying ? 'pause' : 'play'}" aria-label="${isPlaying ? 'Pause' : 'Play'}" title="${isPlaying ? 'Pause' : 'Play'}" ${canPlayPause ? '' : 'disabled'}>${icon(isPlaying ? 'pause' : 'play', 24)}</button>
          <button type="button" class="spotify-ctl" data-spotify-command="skip_next" aria-label="Next track" title="Next track" ${canSkipNext ? '' : 'disabled'}>${icon('skipNext', 20)}</button>
        </div>

        <div class="spotify-options">
          <button type="button" class="spotify-toggle${model.shuffle ? ' is-on' : ''}" data-spotify-command="set_shuffle" data-spotify-value="${model.shuffle ? 'false' : 'true'}" aria-pressed="${model.shuffle}" ${canShuffle ? '' : 'disabled'}>${icon('shuffle', 15)} Shuffle ${model.shuffle ? 'on' : 'off'}</button>
          <button type="button" class="spotify-toggle${model.repeat !== 'off' ? ' is-on' : ''}" data-spotify-command="set_repeat" data-spotify-value="${nextRepeat}" ${canRepeat ? '' : 'disabled'}>${icon('repeat', 15)} Repeat: ${repeatLabel(model.repeat)}</button>
          <label class="spotify-volume">
            <span class="sr-only">Volume</span>
            ${icon('volume', 16)}
            <input type="range" class="spotify-range" min="0" max="100" step="1" value="${model.volume}" data-spotify-volume aria-label="Volume" ${canVolume ? '' : 'disabled'} />
            <span class="fine" data-spotify-volume-label>${model.volume}%</span>
          </label>
        </div>
        ${errorMarkup(controller)}
      </section>
      ${queueMarkup(model)}
    </div>
    <div class="spotify-player-foot">
      ${model.demo ? settingsButton('Set up Soloist instead') : ''}
      <span class="fine">Playback and queue changes come from ${model.demo ? 'the local demo API' : 'Soloist over a loopback WebSocket'}.</span>
      <button type="button" class="btn btn-quiet btn-small" data-spotify-action="off">Turn off Listening</button>
      ${model.demo ? '' : '<button type="button" class="btn btn-quiet btn-small" data-spotify-action="stop">Stop player</button>'}
    </div>`;
}

function stageMarkup(controller) {
  const phase = controller.phase || 'loading';
  const settings = controller.settings || spotifySettings();
  const model = controller.model;
  const deviceName = model?.deviceName || controller.status?.deviceName || settings.deviceName || 'beast';
  const demoButton = actionButton({ action: 'demo', label: 'Open demo data', className: 'btn btn-accent btn-small', iconName: 'play', iconSize: 14 });
  const setupButton = settingsButton();
  const downloadsButton = actionButton({ label: 'Official Soloist downloads', external: 'downloads', iconName: 'external', iconSize: 14 });
  const openSpotifyButton = actionButton({ label: 'Open Spotify', external: 'spotify', iconName: 'external', iconSize: 14 });
  const stopButton = actionButton({ action: 'stop', label: 'Stop player', className: 'btn btn-outline btn-small', iconName: 'stop', iconSize: 14 });
  const startButton = actionButton({ action: 'start', label: 'Start Soloist', className: 'btn btn-accent btn-small', iconName: 'play', iconSize: 14 });
  const restartButton = actionButton({ action: 'restart', label: 'Start Soloist again', className: 'btn btn-accent btn-small', iconName: 'refresh', iconSize: 14 });

  if (phase === 'loading') {
    return `<article class="spotify-panel spotify-panel--quiet"><p class="spotify-loading">Loading Spotify controls…</p></article>`;
  }
  if (phase === 'off') {
    return panelMarkup({
      eyebrow: 'Not configured',
      title: 'Listening is not connected.',
      text: 'Beast is off for Listening. It never connects an account or starts a player without you. You can set up Spotify in Beast with your own account, or try synthetic demo data with no account and no audio.',
      extra: `<ul class="spotify-points"><li><strong>Spotify in Beast:</strong> official Web Playback SDK inside Beast's window. Needs the Windows x64 desktop app, Spotify Premium, and your own free Spotify Developer app Client ID (not a password). No soloist.exe and no separate Spotify window.</li><li><strong>Demo data:</strong> made-up tracks and cover tones. No Spotify requests and no audio.</li><li><strong>Soloist fallback:</strong> optional headless soloist.exe with your own Soloist API key and separate setup. Not used for the in-app player.</li></ul>`,
      actions: `${actionButton({ action: 'use-sdk', label: 'Use Spotify in Beast', className: 'btn btn-accent btn-small', iconName: 'play', iconSize: 14 })}${demoButton}${setupButton}`,
    });
  }
  if (phase === 'browser_unavailable') {
    return panelMarkup({
      eyebrow: 'Desktop only',
      title: 'Open the Beast desktop app for Soloist.',
      text: 'Soloist setup and local playback controls work only in the Beast desktop app on Windows x64. In a browser tab, the synthetic demo works without Spotify; the key is never collected here.',
      actions: `${demoButton}${settingsButton()}`,
    });
  }
  if (phase === 'unsupported') {
    return panelMarkup({
      eyebrow: 'Unsupported device',
      title: 'Soloist needs Windows x64.',
      text: `This build reports ${controller.status?.platform || 'an unsupported platform'}. Spotify Soloist's official Windows build is x86_64 only. You can still try the synthetic demo.`,
      actions: `${demoButton}${settingsButton()}`,
    });
  }
  if (phase === 'missing_key') {
    return panelMarkup({
      eyebrow: 'Soloist credentials',
      title: 'Add your own Soloist key.',
      text: 'The Spotify account that creates the Soloist API key must have Premium. Beast stores the key in Windows Credential Manager for this Windows user, never in library.json, backups, or logs, and passes it to Soloist only when you click Start Soloist.',
      extra: `<p class="spotify-path-note">${icon('shield', 14)} The key is separate from Spotify Connect pairing. You will choose this device in the Spotify app after Soloist starts.</p>`,
      actions: `<button type="button" class="btn btn-accent btn-small" data-action="open-settings" data-settings-section="spotify">${icon('settings', 14)} Open Listening setup</button>${demoButton}`,
    });
  }
  if (phase === 'missing_executable') {
    return panelMarkup({
      eyebrow: 'Soloist build',
      title: 'Choose the extracted soloist.exe.',
      text: 'Download the official Windows x64 build from Spotify, extract it, and select soloist.exe in Settings → Integrations → Listening. Beast does not download, bundle, mirror, or redistribute Soloist binaries. Builds expire after 90 days.',
      actions: `${setupButton}${downloadsButton}${demoButton}`,
    });
  }
  if (phase === 'ready_to_start') {
    return panelMarkup({
      eyebrow: 'Ready when you are',
      title: 'Start Soloist explicitly.',
      text: `Beast will run the selected soloist.exe with device name "${deviceName}" and your key, then connect only from the Rust backend over 127.0.0.1 on an OS-chosen port. It will not start the player or play music on its own. Pair by selecting "${deviceName}" in a Spotify app on this PC or same local network, then play from Spotify or Beast.`,
      extra: `<dl class="spotify-facts"><div><dt>Device name</dt><dd>${esc(deviceName)}</dd></div><div><dt>Key</dt><dd>Saved in Windows Credential Manager${controller.status?.keyPresent ? '' : ' (not saved)'}</dd></div><div><dt>Executable</dt><dd class="spotify-path">${esc(settings.soloistPath || 'Not selected')}</dd></div></dl>
        ${noticeMarkup(controller)}${errorMarkup(controller)}`,
      actions: `${startButton}${setupButton}${demoButton}`,
    });
  }
  if (phase === 'starting') {
    return panelMarkup({
      eyebrow: 'Starting',
      title: 'Launching Soloist…',
      text: 'Waiting for the local player to write its loopback WebSocket endpoint and say hello. If it exits with code 10, the build is expired; other startup failures are reported here.',
      extra: `${noticeMarkup(controller)}${errorMarkup(controller)}`,
      actions: `${stopButton}${setupButton}`,
    });
  }
  if (phase === 'waiting_pairing') {
    return panelMarkup({
      eyebrow: 'Waiting for pairing',
      title: `Choose "${deviceName}" in Spotify.`,
      text: 'Soloist is running and listening on loopback, but it has no Spotify Connect session yet. Open the Spotify app on this PC or same local network and select the device. Beast will not start playback for you.',
      extra: `<ol class="spotify-pairing-steps"><li>Open the Spotify app on this PC or another device on the same local network.</li><li>Open the device picker and choose <strong>${esc(deviceName)}</strong>.</li><li>Play a track from Spotify. Soloist stores the session in Beast's local <code>spotify-soloist</code> folder so later starts can restore it.</li></ol>
        ${noticeMarkup(controller)}${errorMarkup(controller)}`,
      actions: `${openSpotifyButton}${stopButton}${setupButton}`,
    });
  }
  if (phase === 'player_unavailable') {
    return panelMarkup({
      eyebrow: 'Player unreachable',
      title: 'Soloist stopped answering.',
      text: 'The loopback WebSocket closed while Soloist was still marked as running. Stop the player, then start it again. If it keeps closing, check that the executable matches the official Windows x64 build and that its data folder is writable.',
      extra: `${noticeMarkup(controller)}${errorMarkup(controller)}`,
      actions: `${restartButton}${stopButton}${setupButton}`,
    });
  }
  if (phase === 'expired_build') {
    return panelMarkup({
      eyebrow: 'Update needed',
      title: 'This Soloist build has expired.',
      text: 'Spotify Soloist builds expire 90 days after their build date; Soloist exited with code 10. Download a newer official Windows x64 build, extract soloist.exe, and choose it again in Settings. Beast does not auto-download or redistribute Soloist.',
      extra: `${errorMarkup(controller)}`,
      actions: `${downloadsButton}${setupButton}${restartButton}${demoButton}`,
    });
  }
  if (phase === 'start_failed') {
    return panelMarkup({
      eyebrow: 'Player did not start',
      title: 'Soloist could not start.',
      text: controller.actionError || controller.status?.message || 'Check that the API key is valid, that the build matches Windows x64, and that soloist.exe and its data folder are writable. Soloist exit code 1 is a general startup failure.',
      extra: `${noticeMarkup(controller)}`,
      actions: `${restartButton}${setupButton}${demoButton}`,
    });
  }
  if (phase === 'crashed') {
    return panelMarkup({
      eyebrow: 'Player stopped',
      title: 'Soloist stopped unexpectedly.',
      text: controller.actionError || controller.status?.message || `The local player exited${controller.status?.exitCode !== null && controller.status?.exitCode !== undefined ? ` with code ${controller.status.exitCode}` : ''}. Check the key and build, then start it again.`,
      extra: `${noticeMarkup(controller)}`,
      actions: `${restartButton}${setupButton}${demoButton}`,
    });
  }
  if (phase === 'rate_limited') {
    return panelMarkup({
      eyebrow: 'Slow down',
      title: 'Spotify asked Beast to wait.',
      text: 'Beast did not retry automatically. Wait a little before trying again.',
      extra: `${errorMarkup(controller)}`,
      actions: `${restartButton}${demoButton}${settingsButton()}`,
    });
  }
  if (phase === 'status_error') {
    return panelMarkup({
      eyebrow: 'Status unavailable',
      title: 'Beast could not read Soloist status.',
      text: controller.fetchError || 'The Rust backend did not answer. Make sure you are running the desktop app and try again.',
      extra: `${errorMarkup(controller)}`,
      actions: `${actionButton({ action: 'retry', label: 'Try again', className: 'btn btn-accent btn-small', iconName: 'refresh', iconSize: 14 })}${setupButton}${demoButton}`,
    });
  }
  if (phase === 'demo_error') {
    return panelMarkup({
      eyebrow: 'Demo unavailable',
      title: 'The demo player could not load.',
      text: controller.fetchError || 'The local server did not return demo data. Try again, or turn Spotify off.',
      extra: `${errorMarkup(controller)}`,
      actions: `${actionButton({ action: 'retry', label: 'Try again', className: 'btn btn-accent btn-small', iconName: 'refresh', iconSize: 14 })}${setupButton}${actionButton({ action: 'off', label: 'Turn off Listening', className: 'btn btn-quiet btn-small' })}`,
    });
  }
  if (phase === 'ready') {
    const inactive = model && !model.isActive;
    const text = inactive
      ? `Soloist is paired and connected as "${deviceName}", but another Spotify device is active. Use "Use this device" when you want playback to move here; Beast will not switch devices automatically.`
      : `Soloist is paired and ready as "${deviceName}", with no active item yet. Open a Spotify app, select "${deviceName}", and start playing there. Beast will not auto-play or launch Spotify.`;
    return panelMarkup({
      eyebrow: 'Connected',
      title: inactive ? 'Connected, not the active device.' : 'Soloist is ready.',
      text,
      extra: `<dl class="spotify-facts"><div><dt>Device</dt><dd>${esc(deviceName)}</dd></div><div><dt>Session</dt><dd>Stored locally by Soloist</dd></div><div><dt>Audio</dt><dd>Plays on this PC through Windows WASAPI</dd></div></dl>
        ${noticeMarkup(controller)}${errorMarkup(controller)}`,
      actions: `${inactive ? '<button type="button" class="btn btn-accent btn-small" data-spotify-command="activate">Use this device</button>' : ''}${openSpotifyButton}${stopButton}${setupButton}`,
    });
  }
  if ((phase === 'playing' || phase === 'paused' || phase === 'buffering') && model) {
    if (!model.item) {
      return panelMarkup({
        eyebrow: model.isActive ? 'Connected' : 'Connected, not active',
        title: 'No active item.',
        text: 'There is no current track. Play something from Spotify on this device; the controls appear here once Spotify sends an item.',
        extra: `${errorMarkup(controller)}`,
        actions: `${openSpotifyButton}${stopButton}${setupButton}`,
      });
    }
    return playerMarkup(controller, model);
  }
  if (model) return playerMarkup(controller, model);
  return panelMarkup({
    eyebrow: 'Listening',
    title: 'Nothing to show yet.',
    text: 'Choose Spotify in Beast, demo data, or finish Soloist setup to use this page.',
    actions: `${demoButton}${setupButton}`,
  });
}

/* ------------------------------------------------------------------ */
/* Controller                                                          */
/* ------------------------------------------------------------------ */

function playerSignature(model) {
  if (!model) return null;
  return {
    loggedIn: model.loggedIn,
    isActive: model.isActive,
    status: model.status,
    item: model.item
      ? [model.item.uri, model.item.title, model.item.artists, model.item.album, model.item.coverUrl, model.item.durationMs, model.item.tone, model.item.demo]
      : null,
    context: model.context ? [model.context.title, model.context.uri] : null,
    volume: model.volume,
    shuffle: model.shuffle,
    repeat: model.repeat,
    actions: Object.keys(model.actions).sort(),
    queuePrevious: model.queue.previous.map((entry) => entry.uid),
    queueUpcoming: model.queue.upcoming.map((entry) => entry.uid),
    deviceName: model.deviceName,
    demo: model.demo,
    openUrl: model.openUrl,
  };
}

function focusKeyFor(element) {
  if (!(element instanceof HTMLElement)) return null;
  if (element.id) return { id: element.id, key: '' };
  const attrs = [
    ['spotifyCommand', 'data-spotify-command'],
    ['spotifyAction', 'data-spotify-action'],
    ['spotifyExternal', 'data-spotify-external'],
  ];
  for (const [prop, attr] of attrs) {
    if (element.dataset[prop]) return { id: '', key: `[${attr}="${CSS.escape(element.dataset[prop])}"]` };
  }
  return null;
}

function render(controller) {
  const root = controller.root;
  if (!root || !root.isConnected) return;
  const stage = controller.stage;
  if (!stage) return;
  const modeLabel = root.querySelector('[data-spotify-mode-label]');
  if (modeLabel) {
    modeLabel.textContent =
      controller.mode === 'mock'
        ? 'Demo data'
        : controller.mode === 'soloist'
          ? 'Soloist local player'
          : controller.mode === 'sdk'
            ? 'Spotify in Beast'
            : 'Off';
  }
  if (controller.mode === 'sdk') {
    if (!stage.querySelector('[data-listening-root]')) {
      controller.listening?.destroy();
      controller.listening = null;
      stage.innerHTML = '<div class="listening-root" data-listening-root></div>';
    }
    if (!controller.listening) {
      controller.listening = createListeningController(stage.querySelector('[data-listening-root]'), {
        settings: controller.settings,
        patchSettings: (patch) => patchSpotifySettings(patch),
        setMode: (mode) => setModeFromPage(controller, mode),
      });
      controller.listening.mount();
    } else {
      controller.listening.update(controller.settings);
    }
    controller.lastSignature = '';
    return;
  }
  if (controller.listening) {
    controller.listening.destroy();
    controller.listening = null;
  }
  const signature = JSON.stringify({
    mode: controller.mode,
    phase: controller.phase,
    error: controller.fetchError || '',
    actionError: controller.actionError || '',
    notice: controller.notice || '',
    settings: controller.settings,
    statusPhase: controller.status?.phase || '',
    statusRunning: controller.status?.running === true,
    statusKey: controller.status?.keyPresent === true,
    statusSupported: controller.status?.supported !== false,
    statusWs: controller.status?.wsConnected === true,
    statusLoggedIn: controller.status?.loggedIn === true,
    statusExit: controller.status?.exitCode,
    statusMessage: controller.status?.message || '',
    player: playerSignature(controller.model),
  });
  if (signature === controller.lastSignature) {
    updateProgress(controller);
    return;
  }
  controller.lastSignature = signature;
  const focused = document.activeElement && stage.contains(document.activeElement) ? focusKeyFor(document.activeElement) : null;
  stage.innerHTML = stageMarkup(controller);
  if (focused) {
    const target = focused.id ? stage.querySelector(`#${CSS.escape(focused.id)}`) : stage.querySelector(focused.key);
    if (target && !target.disabled) {
      try {
        target.focus({ preventScroll: true });
      } catch {
        /* focus restoration is best-effort */
      }
    }
  }
  updateProgress(controller);
}

function updateProgress(controller) {
  if (!controller.root?.isConnected || !controller.stage) return;
  const model = controller.model;
  if (!model) return;
  const durationMs = model.item?.durationMs || 0;
  const elapsed = model.position.speed ? Math.max(0, Date.now() - model.position.timestampMs) : 0;
  const positionMs = Math.max(0, Math.min(durationMs || 24 * 60 * 60 * 1000, model.position.positionMs + elapsed * (model.position.speed || 0)));
  const seek = controller.stage.querySelector('[data-spotify-seek]');
  const currentLabel = controller.stage.querySelector('[data-spotify-current-time]');
  if (seek && !seek.disabled && document.activeElement !== seek) {
    seek.value = String(Math.round(positionMs / 1000) * 1000);
  }
  if (currentLabel && document.activeElement !== seek) currentLabel.textContent = formatTime(positionMs);
  const volume = controller.stage.querySelector('[data-spotify-volume]');
  const volumeLabel = controller.stage.querySelector('[data-spotify-volume-label]');
  if (volume && document.activeElement !== volume) volume.value = String(model.volume);
  if (volumeLabel && document.activeElement !== volume) volumeLabel.textContent = `${model.volume}%`;
}

function cleanup(controller) {
  if (controller.cleaned) return;
  controller.cleaned = true;
  clearInterval(controller.pollTimer);
  clearInterval(controller.progressTimer);
  controller.listening?.destroy();
  controller.listening = null;
  controller.abort.abort();
}

function resetSource(controller) {
  controller.listening?.destroy();
  controller.listening = null;
  controller.status = null;
  controller.model = null;
  controller.phase = controller.mode === 'off' ? 'off' : 'loading';
  controller.fetchError = '';
  controller.actionError = '';
  controller.notice = '';
  controller.dismissTerminal = false;
  controller.lastSignature = '';
}

function applyMockPayload(controller, payload) {
  controller.rawMock = payload;
  controller.model = mockModel(payload);
  controller.phase = controller.model.status === 'playing' ? 'playing' : controller.model.status === 'paused' ? 'paused' : 'ready';
}

async function refresh(controller, { force = false } = {}) {
  if (controller.cleaned || !controller.root?.isConnected) {
    cleanup(controller);
    return;
  }
  const settings = spotifySettings();
  controller.settings = settings;
  if (settings.mode !== controller.mode) {
    const previousMode = controller.mode;
    controller.mode = settings.mode;
    if (previousMode === 'sdk' && settings.mode !== 'sdk') destroyListeningSession();
    resetSource(controller);
  }
  if (force && document.hidden) return;
  if (controller.mode === 'off') {
    controller.phase = 'off';
    controller.model = null;
    controller.fetchError = '';
    render(controller);
    return;
  }
  if (controller.mode === 'sdk') {
    controller.phase = 'sdk';
    controller.model = null;
    controller.fetchError = '';
    render(controller);
    return;
  }
  if (controller.fetching || controller.busy) return;
  const requestSeq = controller.commandSeq;
  if (controller.mode === 'mock') {
    controller.fetching = true;
    try {
      const data = await spotifyFetch('/api/spotify/mock');
      if (controller.cleaned || !controller.root?.isConnected) return;
      if (controller.commandSeq !== requestSeq) return;
      controller.fetchError = '';
      applyMockPayload(controller, data);
    } catch (error) {
      if (controller.cleaned) return;
      controller.fetchError = error?.message || 'The demo data could not load.';
      controller.phase = error?.code === 'rate_limited' ? 'rate_limited' : 'demo_error';
    } finally {
      controller.fetching = false;
    }
    render(controller);
    return;
  }
  if (controller.mode === 'soloist') {
    if (!isDesktop()) {
      controller.phase = 'browser_unavailable';
      controller.model = null;
      controller.status = null;
      controller.fetchError = '';
      render(controller);
      return;
    }
    controller.fetching = true;
    try {
      const status = await invokeTauri('spotify_status');
      if (controller.cleaned || !controller.root?.isConnected) return;
      if (controller.commandSeq !== requestSeq) return;
      controller.fetchError = '';
      controller.status = status;
      controller.phase = deriveSoloistPhase(controller);
      controller.model = soloistModel(status, controller.settings);
    } catch (error) {
      if (controller.cleaned) return;
      controller.fetchError = error?.message || 'Could not read Soloist status from the desktop backend.';
      controller.phase = 'status_error';
    } finally {
      controller.fetching = false;
    }
    render(controller);
  }
}

async function setModeFromPage(controller, nextMode) {
  if (controller.busy) return;
  controller.busy = true;
  controller.actionError = '';
  try {
    const previousMode = controller.mode;
    await patchSpotifySettings({ mode: nextMode }, { dispatch: false });
    controller.settings = spotifySettings();
    controller.mode = nextMode;
    if (previousMode === 'sdk' && nextMode !== 'sdk') destroyListeningSession();
    resetSource(controller);
    render(controller);
    controller.busy = false;
    await refresh(controller, { force: true });
    if (nextMode === 'mock') showToast('Demo data opened. No Spotify account is connected.');
    else if (nextMode === 'off') showToast('Listening turned off.');
    else if (nextMode === 'sdk') showToast('Spotify in Beast opened.');
  } catch (error) {
    controller.actionError = error?.message || 'Could not change the Listening mode.';
    render(controller);
  } finally {
    controller.busy = false;
  }
}

async function startSoloist(controller) {
  if (controller.busy) return;
  if (!isDesktop()) {
    controller.actionError = 'Soloist controls work only in the Beast desktop app.';
    render(controller);
    return;
  }
  const settings = spotifySettings();
  controller.busy = true;
  controller.actionError = '';
  controller.notice = '';
  controller.dismissTerminal = false;
  controller.phase = 'starting';
  render(controller);
  try {
    const status = await invokeTauri('spotify_start', {
      executable: settings.soloistPath,
      deviceName: settings.deviceName,
    });
    controller.status = status;
    controller.phase = deriveSoloistPhase(controller);
    controller.model = soloistModel(status, controller.settings);
    controller.notice = status.phase === 'stopped' ? 'Soloist stopped.' : '';
  } catch (error) {
    controller.actionError = error?.message || 'Could not start Soloist.';
    controller.phase = 'start_failed';
  } finally {
    controller.busy = false;
    if (controller.root.isConnected) render(controller);
  }
}

async function stopSoloist(controller, { announce = true } = {}) {
  if (!isDesktop()) return;
  controller.busy = true;
  controller.actionError = '';
  try {
    const status = await invokeTauri('spotify_stop');
    controller.status = status || controller.status;
    controller.phase = deriveSoloistPhase(controller);
    controller.model = soloistModel(controller.status, controller.settings);
    if (announce) controller.notice = 'Soloist stopped. No playback is controlled now.';
  } catch (error) {
    controller.actionError = error?.message || 'Could not stop Soloist.';
  } finally {
    controller.busy = false;
    if (controller.root.isConnected) render(controller);
  }
}

async function restartSoloist(controller) {
  if (controller.busy) return;
  if (controller.status?.running) await stopSoloist(controller, { announce: false });
  await startSoloist(controller);
}

async function sendCommand(controller, command, value) {
  if (controller.busy) return;
  if (!['play', 'pause', 'skip_next', 'skip_prev', 'seek', 'set_volume', 'set_shuffle', 'set_repeat', 'activate', 'deactivate'].includes(command)) {
    controller.actionError = 'That Spotify control is not supported.';
    render(controller);
    return;
  }
  controller.busy = true;
  controller.commandSeq += 1;
  controller.actionError = '';
  try {
    if (controller.mode === 'mock') {
      const payload = { command };
      if (command === 'set_shuffle') payload.enabled = value === true || value === 'true';
      else if (command === 'set_repeat') payload.mode = String(value);
      else if (command === 'seek') payload.positionMs = Number(value);
      else if (command === 'set_volume') payload.volume = Number(value);
      const data = await spotifyFetch('/api/spotify/mock/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      });
      applyMockPayload(controller, data);
    } else if (controller.mode === 'soloist') {
      if (!isDesktop()) throw new Error('Soloist controls work only in the Beast desktop app.');
      let arg = null;
      if (command === 'set_shuffle') arg = value === true || value === 'true';
      else if (command === 'set_repeat') arg = String(value);
      else if (command === 'seek') arg = { positionMs: Math.round(Number(value)) };
      else if (command === 'set_volume') arg = { volume: Math.round(Number(value)) };
      const status = await invokeTauri('spotify_command', { command, value: arg });
      controller.status = status;
      controller.phase = deriveSoloistPhase(controller);
      controller.model = soloistModel(status, controller.settings);
    } else {
      return;
    }
  } catch (error) {
    controller.actionError = error?.message || 'That command could not be sent to Spotify.';
    if (error?.code === 'rate_limited') controller.phase = 'rate_limited';
  } finally {
    controller.busy = false;
    if (controller.root.isConnected) render(controller);
  }
}

function handleClick(controller, event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  const actionButton = target.closest('[data-spotify-action]');
  if (actionButton) {
    event.preventDefault();
    const action = actionButton.dataset.spotifyAction;
    if (action === 'demo') setModeFromPage(controller, 'mock');
    else if (action === 'use-sdk') setModeFromPage(controller, 'sdk');
    else if (action === 'off') setModeFromPage(controller, 'off');
    else if (action === 'start') startSoloist(controller);
    else if (action === 'restart') restartSoloist(controller);
    else if (action === 'stop') stopSoloist(controller);
    else if (action === 'retry') {
      controller.actionError = '';
      controller.fetchError = '';
      refresh(controller, { force: true });
    }
    return;
  }
  const externalButton = target.closest('[data-spotify-external]');
  if (externalButton) {
    event.preventDefault();
    const key = externalButton.dataset.spotifyExternal;
    const url = key === 'item' ? externalButton.dataset.spotifyUrl : EXTERNAL_LINKS[key];
    openExternal(url);
    return;
  }
  const commandButton = target.closest('[data-spotify-command]');
  if (commandButton && !commandButton.disabled) {
    event.preventDefault();
    const command = commandButton.dataset.spotifyCommand;
    const value = commandButton.dataset.spotifyValue ?? null;
    sendCommand(controller, command, value);
  }
}

function handleInput(controller, event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  if (target.matches('[data-spotify-seek]')) {
    const label = controller.stage?.querySelector('[data-spotify-current-time]');
    if (label) label.textContent = formatTime(Number(target.value));
  } else if (target.matches('[data-spotify-volume]')) {
    const label = controller.stage?.querySelector('[data-spotify-volume-label]');
    if (label) label.textContent = `${Math.round(Number(target.value))}%`;
  }
}

function handleChange(controller, event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  if (target.matches('[data-spotify-seek]')) {
    const value = Number(target.value);
    if (Number.isFinite(value)) sendCommand(controller, 'seek', value);
  } else if (target.matches('[data-spotify-volume]')) {
    const value = Number(target.value);
    if (Number.isFinite(value)) sendCommand(controller, 'set_volume', value);
  }
}

function handleSettingsChanged(controller) {
  if (controller.cleaned || !controller.root?.isConnected) {
    cleanup(controller);
    return;
  }
  const previous = controller.settings || {};
  const settings = spotifySettings();
  controller.settings = settings;
  const modeChanged = settings.mode !== controller.mode;
  if (modeChanged) {
    const previousMode = controller.mode;
    controller.mode = settings.mode;
    if (previousMode === 'sdk' && settings.mode !== 'sdk') destroyListeningSession();
    resetSource(controller);
    render(controller);
    refresh(controller, { force: true });
    return;
  }
  if (settings.mode === 'sdk') {
    render(controller);
    return;
  }
  if (settings.mode === 'soloist' && isDesktop()) {
    if (settings.soloistPath !== previous.soloistPath || settings.deviceName !== previous.deviceName) {
      controller.dismissTerminal = true;
    }
    refresh(controller, { force: true });
  } else if (settings.mode === 'mock') {
    refresh(controller, { force: true });
  } else if (settings.mode === 'off') {
    controller.phase = 'off';
    controller.model = null;
    render(controller);
  }
}

function createController(root) {
  const controller = {
    root,
    stage: root.querySelector('#spotify-stage'),
    abort: new AbortController(),
    mode: 'off',
    settings: spotifySettings(),
    status: null,
    rawMock: null,
    model: null,
    phase: 'loading',
    fetching: false,
    busy: false,
    commandSeq: 0,
    cleaned: false,
    fetchError: '',
    actionError: '',
    notice: '',
    dismissTerminal: false,
    lastSignature: '',
    pollTimer: null,
    progressTimer: null,
    listening: null,
  };
  const { signal } = controller.abort;
  root.addEventListener('click', (event) => handleClick(controller, event), { signal });
  root.addEventListener('input', (event) => handleInput(controller, event), { signal });
  root.addEventListener('change', (event) => handleChange(controller, event), { signal });
  root.addEventListener(
    'error',
    (event) => {
      const target = event.target;
      if (target instanceof HTMLImageElement && target.classList.contains('spotify-cover')) {
        target.classList.add('is-broken');
        target.closest('.spotify-art')?.classList.add('is-missing');
      }
    },
    { capture: true, signal }
  );
  window.addEventListener('beast:spotify-settings-changed', () => handleSettingsChanged(controller), { signal });
  window.addEventListener(
    'hashchange',
    () => {
      setTimeout(() => {
        if (!root.isConnected) cleanup(controller);
      }, 0);
    },
    { signal }
  );
  document.addEventListener(
    'visibilitychange',
    () => {
      if (!document.hidden && root.isConnected) refresh(controller, { force: true });
    },
    { signal }
  );
  controller.pollTimer = setInterval(() => {
    if (!root.isConnected) {
      cleanup(controller);
      return;
    }
    if (!document.hidden && !['off', 'sdk', 'browser_unavailable'].includes(controller.mode)) refresh(controller);
  }, 2000);
  controller.progressTimer = setInterval(() => {
    if (!root.isConnected) {
      cleanup(controller);
      return;
    }
    if (!document.hidden) updateProgress(controller);
  }, 500);
  return controller;
}

export function mountSpotifyView() {
  const root = document.querySelector('#spotify-root');
  if (!root) return;
  const controller = createController(root);
  controller.settings = spotifySettings();
  controller.mode = controller.settings.mode;
  resetSource(controller);
  render(controller);
  refresh(controller, { force: true });
}

export { spotifySettingsMarkup, bindSpotifySettings } from './spotify-settings.js';
