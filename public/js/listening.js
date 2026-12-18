/* Listening: Spotify in Beast using the official Web Playback SDK and Beast's Rust Web API proxy.
   - Audio plays inside Beast's Tauri WebView2 through Spotify's SDK; no Spotify Desktop window or soloist.exe.
   - The Rust backend owns OAuth PKCE, token storage, refresh, and the allowlisted Web API requests.
   - The page only receives a short-lived access token at runtime for the SDK's getOAuthToken callback.
   - Demo data and Soloist remain separate modes in spotify.js; this module never presents demo data as live. */

import { closeBaseModal, invokeTauri, isDesktop, openBaseModal, openConfirm, showToast } from './core.js';
import { esc, hashIndex, icon } from './utils.js';
import {
  SPOTIFY_CLIENT_ID_PATTERN,
  SPOTIFY_REDIRECT_URI,
  normalizeSdkError,
  sdkAccessToken,
  sdkApi,
  sdkBeginAuth,
  sdkCancelAuth,
  sdkDisconnect,
  sdkStatus,
} from './spotify-sdk-client.js';

const MAX_TRACK_MS = 24 * 60 * 60 * 1000;
const EXTERNAL_HOSTS = new Set([
  'open.spotify.com',
  'developer.spotify.com',
  'www.spotify.com',
  'support.spotify.com',
  'github.com',
]);
const DASHBOARD_URL = 'https://developer.spotify.com/dashboard';
const SPOTIFY_GUIDE_URL = 'https://github.com/earlybird-debug/beast/blob/main/docs/SPOTIFY.md';
const LIBRARY_TABS = [
  ['playlists', 'Playlists'],
  ['tracks', 'Songs'],
  ['albums', 'Albums'],
  ['artists', 'Artists'],
];

/* ------------------------------------------------------------------ */
/* Small display helpers                                               */
/* ------------------------------------------------------------------ */

function coverProxyUrl(raw) {
  const value = String(raw || '');
  // Optimistic preview after a playlist cover upload; CSP allows data: images.
  if (/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(value) && value.length <= 360000) return value;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return '';
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (
      host === 'i.scdn.co' ||
      host === 'mosaic.scdn.co' ||
      host.endsWith('.scdn.co') ||
      host.endsWith('.spotifycdn.com')
    ) {
      return `/api/spotify/cover?url=${encodeURIComponent(url.href)}`;
    }
  } catch {
    /* fall through to no cover */
  }
  return '';
}

function safeExternalUrl(raw) {
  try {
    const url = new URL(String(raw || ''));
    if (url.protocol !== 'https:' || !EXTERNAL_HOSTS.has(url.hostname.toLowerCase())) return '';
    return url.href;
  } catch {
    return '';
  }
}

function openExternal(raw) {
  const href = safeExternalUrl(raw);
  if (!href) return;
  if (isDesktop()) {
    invokeTauri('launch_target', { target: href, args: null, workingDir: null }).catch(() => {
      showToast('Could not open that page.', { duration: 5000 });
    });
  } else {
    window.open(href, '_blank', 'noopener,noreferrer');
  }
}

function formatTime(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function formatCount(value) {
  const count = Number(value) || 0;
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(count);
}

function countLabel(count, singular) {
  const number = Number(count) || 0;
  return `${number} ${number === 1 ? singular : `${singular}s`}`;
}

function artistNames(artists) {
  if (!Array.isArray(artists)) return '';
  return artists
    .map((artist) => (typeof artist === 'string' ? artist : artist?.name))
    .filter((name) => typeof name === 'string' && name.trim())
    .map((name) => name.trim())
    .join(', ');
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

function maskClientId(clientId) {
  const value = String(clientId || '');
  if (value.length !== 32) return value;
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

function errorHtml(error) {
  if (!error) return '';
  const message = typeof error === 'string' ? error : error.message || '';
  if (!message) return '';
  return `<p class="form-error spotify-inline-error" role="alert">${icon('alert', 14)} ${esc(message)}</p>`;
}

function artMarkup({ imageUrl, title, toneKey, large = false }) {
  const src = coverProxyUrl(imageUrl);
  const tone = hashIndex(toneKey || title || 'beast', 4);
  const classes = ['spotify-art', 'spotify-art--tone-' + tone];
  if (large) classes.push('spotify-art--large');
  if (src) {
    return `<span class="${classes.join(' ')} spotify-art--remote"><img class="spotify-cover" src="${esc(src)}" alt="" referrerpolicy="no-referrer" loading="lazy" />${icon('music', large ? 34 : 22, 'spotify-art-fallback')}</span>`;
  }
  return `<span class="${classes.join(' ')} spotify-art--art" aria-hidden="true">${icon('music', large ? 46 : 30)}</span>`;
}

function setupOpenButton(label = 'Open Listening setup') {
  return `<button type="button" class="btn btn-outline btn-small" data-action="open-settings" data-settings-section="spotify">${icon('settings', 14)}${esc(label)}</button>`;
}

function localOpenButton() {
  return `<button type="button" class="btn btn-outline btn-small" data-listening-action="open-local" data-focus-key="open-local">${icon('folder', 14)}Local files</button>`;
}

function trackPayload(track) {
  return esc(
    JSON.stringify({
      uri: track.uri || '',
      title: track.title || 'Untitled track',
      artists: (track.artists || []).map((artist) => (typeof artist === 'string' ? artist : artist?.name)).filter(Boolean),
      albumTitle: track.album?.title || '',
      imageUrl: track.imageUrl || track.album?.imageUrl || '',
      durationMs: track.durationMs || 0,
      url: track.url || '',
    })
  );
}

function trackContextPayload(track) {
  const artists = (Array.isArray(track.artists) ? track.artists : [])
    .map((artist) => (typeof artist === 'string' ? { id: '', name: artist } : { id: artist?.id || '', name: artist?.name || '' }))
    .filter((artist) => artist.id || artist.name);
  const rawAlbum = track.album && typeof track.album === 'object' ? track.album : {};
  const album = { id: rawAlbum.id || '', title: rawAlbum.title || '', imageUrl: rawAlbum.imageUrl || '' };
  return esc(
    JSON.stringify({
      id: track.id || '',
      uri: track.uri || '',
      title: track.title || 'Untitled track',
      artists,
      album,
      imageUrl: track.imageUrl || album.imageUrl || '',
      durationMs: track.durationMs || 0,
      url: track.url || '',
    })
  );
}

function playlistContextPayload(playlist) {
  return esc(
    JSON.stringify({
      id: playlist.id || '',
      uri: playlist.uri || '',
      title: playlist.title || 'Untitled playlist',
      description: playlist.description || '',
      ownerName: playlist.ownerName || '',
      trackCount: Number(playlist.trackCount) || 0,
      collaborative: playlist.collaborative === true,
      url: playlist.url || '',
    })
  );
}

function actionButton({ action, label, className = 'btn btn-outline btn-small', iconName = '', attrs = '', disabled = false, title = '', focusKey = '' }) {
  return `<button type="button" class="${esc(className)}" data-listening-action="${esc(action)}"${focusKey ? ` data-focus-key="${esc(focusKey)}"` : ''} ${attrs} ${disabled ? 'disabled' : ''}${title ? ` title="${esc(title)}"` : ''}>${iconName ? icon(iconName, 14) : ''}${esc(label)}</button>`;
}

function externalButton(url, label, className = 'btn btn-outline btn-small', iconName = 'external', focusKey = '') {
  const href = safeExternalUrl(url);
  if (!href) return '';
  return `<button type="button" class="${esc(className)}" data-listening-external="${esc(href)}"${focusKey ? ` data-focus-key="${esc(focusKey)}"` : ''}>${iconName ? icon(iconName, 14) : ''}${esc(label)}</button>`;
}

function iconButton({ action, iconName, label, attrs = '', disabled = false, className = 'listening-icon-btn', focusKey = '' }) {
  return `<button type="button" class="${esc(className)}" data-listening-action="${esc(action)}"${focusKey ? ` data-focus-key="${esc(focusKey)}"` : ''} ${attrs} aria-label="${esc(label)}" title="${esc(label)}" ${disabled ? 'disabled' : ''}>${icon(iconName, 15)}</button>`;
}

function externalIconButton(url, label, focusKey = '') {
  const href = safeExternalUrl(url);
  if (!href) return '';
  return `<button type="button" class="listening-icon-btn" data-listening-external="${esc(href)}"${focusKey ? ` data-focus-key="${esc(focusKey)}"` : ''} aria-label="${esc(label)}" title="${esc(label)}">${icon('external', 15)}</button>`;
}

function panelMarkup({ eyebrow, title, text, extra = '', actions = '', quiet = false }) {
  return `<article class="spotify-panel${quiet ? ' spotify-panel--quiet' : ''}">
    <p class="eyebrow">${esc(eyebrow)}</p>
    <h2 class="spotify-panel-title">${esc(title)}</h2>
    <p class="spotify-panel-text">${esc(text)}</p>
    ${extra}
    <div class="spotify-panel-actions">${actions}</div>
  </article>`;
}

/* ------------------------------------------------------------------ */
/* Module-level SDK session (survives route changes within Beast)      */
/* ------------------------------------------------------------------ */

const session = {
  key: '',
  player: null,
  deviceId: '',
  playerStatus: 'idle', // idle | loading | connecting | ready | not_ready | error
  playerErrorCode: '',
  playerError: '',
  playbackError: '',
  playbackErrorCode: '',
  playback: null,
  volume: 80,
  initGeneration: 0,
  sdkPromise: null,
  listeners: new Set(),
};

function emitSession() {
  updateMiniIsland();
  for (const listener of [...session.listeners]) {
    try {
      listener();
    } catch {
      /* A detached view must not break the player state. */
    }
  }
}

function addSessionListener(listener) {
  session.listeners.add(listener);
  return () => session.listeners.delete(listener);
}

function disconnectPlayer() {
  const player = session.player;
  session.player = null;
  session.deviceId = '';
  session.playback = null;
  if (player) {
    try {
      const result = player.disconnect?.();
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch {
      /* ignore disconnect errors */
    }
  }
}

function sessionKey(settings) {
  return `${settings?.clientId || ''}|${settings?.sdkDeviceName || 'beast'}`;
}

/** Stops and clears the in-app player. Called when leaving SDK mode or disconnecting the account. */
export function destroyListeningSession() {
  session.initGeneration += 1;
  disconnectPlayer();
  session.key = '';
  session.playerStatus = 'idle';
  session.playerErrorCode = '';
  session.playerError = '';
  session.playbackError = '';
  session.playbackErrorCode = '';
  session.sdkPromise = null;
  emitSession();
}

export function clearListeningPlaybackError() {
  session.playbackError = '';
  session.playbackErrorCode = '';
  emitSession();
}

/* Persistent mini-player shown outside the Listening route. */
const miniIsland = { el: null, signature: '', busy: false, bound: false };

function onListeningRoute() {
  return String(location.hash || '').startsWith('#/spotify');
}

function ensureMiniIsland() {
  if (!miniIsland.bound) {
    window.addEventListener('hashchange', updateMiniIsland);
    miniIsland.bound = true;
  }
  if (!miniIsland.el) {
    const el = document.createElement('div');
    el.className = 'listening-island';
    el.hidden = true;
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', 'Spotify mini player');
    el.addEventListener('click', onMiniIslandClick);
    document.body.appendChild(el);
    miniIsland.el = el;
  }
  return miniIsland.el;
}

function updateMiniIsland() {
  if (typeof document === 'undefined' || !document.body) return;
  const el = ensureMiniIsland();
  const playback = session.playback;
  const track = playback?.track || null;
  const show = Boolean(track) && session.playerStatus === 'ready' && !onListeningRoute();
  el.hidden = !show;
  if (!show) {
    miniIsland.signature = '';
    return;
  }
  const playing = playback?.paused === false;
  const title = track.title || 'Untitled track';
  const artists = artistNames(track.artists) || 'Spotify';
  const signature = [track.uri || title, title, artists, track.imageUrl || '', playing ? '1' : '0', miniIsland.busy ? 'b' : ''].join('|');
  if (signature === miniIsland.signature) return;
  miniIsland.signature = signature;
  const disabled = miniIsland.busy ? 'disabled' : '';
  el.innerHTML = `
    <button type="button" class="listening-island-meta" data-island-action="open" title="Open Listening" aria-label="Open Listening for ${esc(title)}">
      ${artMarkup({ imageUrl: track.imageUrl, title, toneKey: track.uri || title })}
      <span class="listening-island-copy">
        <span class="listening-island-kicker">${playing ? 'Playing now' : 'Paused'}</span>
        <strong>${esc(title)}</strong>
        <small>${esc(artists)}</small>
      </span>
    </button>
    <div class="listening-island-controls" role="group" aria-label="Playback controls">
      <button type="button" class="listening-island-btn" data-island-action="previous" aria-label="Previous track" title="Previous track" ${disabled}>${icon('skipPrev', 16)}</button>
      <button type="button" class="listening-island-btn is-primary" data-island-action="toggle" aria-label="${playing ? 'Pause' : 'Play'}" title="${playing ? 'Pause' : 'Play'}" ${disabled}>${icon(playing ? 'pause' : 'play', 17)}</button>
      <button type="button" class="listening-island-btn" data-island-action="next" aria-label="Next track" title="Next track" ${disabled}>${icon('skipNext', 16)}</button>
    </div>`;
}

function onMiniIslandClick(event) {
  const target = event.target instanceof Element ? event.target.closest('[data-island-action]') : null;
  if (!target || target.disabled) return;
  const action = target.dataset.islandAction || '';
  if (action === 'open') {
    location.hash = '#/spotify';
    return;
  }
  runMiniIslandAction(action).catch(() => {});
}

async function runMiniIslandAction(action) {
  if (miniIsland.busy || !session.playback?.track) return;
  miniIsland.busy = true;
  updateMiniIsland();
  try {
    await activateSdkElement();
    if (action === 'toggle') {
      if (session.playback?.paused) await sdkCall('resume');
      else await sdkCall('pause');
    } else if (action === 'previous') {
      await sdkCall('previousTrack');
    } else if (action === 'next') {
      await sdkCall('nextTrack');
    }
  } catch (error) {
    const info = normalizeSdkError(error, 'Spotify could not control playback.');
    showToast(info.message, { duration: 5000 });
  } finally {
    miniIsland.busy = false;
    updateMiniIsland();
  }
}

function setPlayerError(generation, code, message) {
  if (generation !== session.initGeneration) return;
  disconnectPlayer();
  session.playerStatus = 'error';
  session.playerErrorCode = code;
  session.playerError = message;
  emitSession();
}

function payloadDetail(payload) {
  const message = typeof payload?.message === 'string' ? payload.message.trim() : '';
  return message ? ` (${message.slice(0, 180)})` : '';
}

function normalizeSdkTrack(track) {
  if (!track || typeof track !== 'object') return null;
  const album = track.album && typeof track.album === 'object' ? track.album : {};
  const images = Array.isArray(album.images) ? album.images : Array.isArray(track.images) ? track.images : [];
  let imageUrl = '';
  let bestWidth = -1;
  for (const image of images) {
    const url = typeof image?.url === 'string' ? image.url : '';
    if (!url) continue;
    const width = Number(image.width) || 0;
    if (width > bestWidth) {
      bestWidth = width;
      imageUrl = url;
    }
  }
  const artists = Array.isArray(track.artists)
    ? track.artists
        .map((artist) => {
          if (typeof artist === 'string') return { id: '', name: artist.trim() };
          const name = typeof artist?.name === 'string' ? artist.name.trim() : '';
          const rawId =
            typeof artist?.id === 'string'
              ? artist.id
              : typeof artist?.uri === 'string'
                ? artist.uri.split(':')[2] || ''
                : '';
          const id = /^[A-Za-z0-9]{22}$/.test(rawId) ? rawId : '';
          return { id, name };
        })
        .filter((artist) => artist.id || artist.name)
    : [];
  const uri = typeof track.uri === 'string' ? track.uri : '';
  const match = uri.match(/^spotify:(track|episode):([A-Za-z0-9]{22})$/);
  const kind = match ? match[1] : 'track';
  const id = typeof track.id === 'string' ? track.id : '';
  const openId = match ? match[2] : id;
  const rawAlbumId =
    typeof album.id === 'string' ? album.id : typeof album.uri === 'string' ? album.uri.split(':')[2] || '' : '';
  const albumId = /^[A-Za-z0-9]{22}$/.test(rawAlbumId) ? rawAlbumId : '';
  const albumTitle = typeof album.name === 'string' ? album.name.trim().slice(0, 300) : '';
  return {
    id,
    uri,
    title: typeof track.name === 'string' && track.name.trim() ? track.name.trim().slice(0, 300) : 'Playing from Spotify',
    artists: artists.length ? artists : [{ id: '', name: 'Unknown artist' }],
    albumTitle,
    album: { id: albumId, title: albumTitle, imageUrl },
    imageUrl,
    durationMs: Math.max(0, Number(track.duration_ms) || 0),
    url: openId && /^[A-Za-z0-9]{22}$/.test(openId) ? `https://open.spotify.com/${kind}/${openId}` : '',
  };
}

function applySdkState(state) {
  if (!state || typeof state !== 'object') return;
  const track = normalizeSdkTrack(state.track_window?.current_track);
  const durationMs = Math.max(0, Number(state.duration) || track?.durationMs || 0);
  const positionMs = Math.min(durationMs || MAX_TRACK_MS, Math.max(0, Number(state.position) || 0));
  session.playback = {
    paused: state.paused === true,
    positionMs,
    durationMs,
    timestampMs: Date.now(),
    shuffle: state.shuffle === true,
    repeat: state.repeat_mode === 2 ? 'track' : state.repeat_mode === 1 ? 'context' : 'off',
    contextUri: typeof state.context?.uri === 'string' ? state.context.uri : '',
    track,
  };
}

function loadSdkScript() {
  if (window.Spotify && typeof window.Spotify.Player === 'function') return Promise.resolve();
  if (session.sdkPromise) return session.sdkPromise;
  session.sdkPromise = new Promise((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(() => {
      finish(new Error('The Spotify player script did not load in time. Check your connection and try again.'));
    }, 15000);
    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) {
        session.sdkPromise = null;
        reject(error);
      } else {
        resolve();
      }
    }
    const previous = window.onSpotifyWebPlaybackSDKReady;
    window.onSpotifyWebPlaybackSDKReady = () => {
      try {
        if (typeof previous === 'function') previous();
      } catch {
        /* ignore earlier handlers */
      }
      if (window.Spotify && typeof window.Spotify.Player === 'function') finish(null);
      else finish(new Error('The Spotify player script loaded without its Player API.'));
    };
    let script = document.querySelector('script[data-beast-spotify-sdk]');
    if (script && (script.dataset.failed === 'true' || script.dataset.loaded === 'true')) {
      script.remove();
      script = null;
    }
    if (!script) {
      script = document.createElement('script');
      script.src = 'https://sdk.scdn.co/spotify-player.js';
      script.async = true;
      script.dataset.beastSpotifySdk = 'true';
      script.addEventListener('load', () => {
        script.dataset.loaded = 'true';
      });
      script.addEventListener('error', () => {
        script.dataset.failed = 'true';
        finish(new Error('Could not load the Spotify player script. Check your connection and try again.'));
      });
      document.head.appendChild(script);
    }
  });
  return session.sdkPromise;
}

function requestSdkToken(generation, callback) {
  sdkAccessToken()
    .then((token) => {
      try {
        callback(generation === session.initGeneration ? token : '');
      } catch {
        /* SDK callback errors are handled by SDK events. */
      }
    })
    .catch((error) => {
      if (generation === session.initGeneration) {
        const info = normalizeSdkError(error, 'Could not get a Spotify access token.');
        if (info.code === 'rate_limited' || info.code === 'quota_exceeded') {
          setPlayerError(generation, 'rate_limited', info.message);
        } else if (info.code === 'network' || info.code === 'spotify_unavailable') {
          setPlayerError(generation, 'network_error', info.message);
        } else {
          setPlayerError(
            generation,
            'authentication_error',
            info.code === 'auth_revoked' || info.code === 'auth_required'
              ? info.message
              : 'Spotify sign-in could not be refreshed. Reconnect your Spotify account in Beast.'
          );
        }
      }
      try {
        callback('');
      } catch {
        /* ignore */
      }
    });
}

/** Creates or reuses the single Spotify Web Playback SDK player. */
export function ensureListeningSession(settings, { force = false } = {}) {
  if (!isDesktop() || !settings?.clientId) return;
  const key = sessionKey(settings);
  if (!force && session.key === key && (session.player || session.playerStatus === 'error' || session.playerStatus === 'not_ready')) {
    return;
  }
  session.initGeneration += 1;
  const generation = session.initGeneration;
  disconnectPlayer();
  session.key = key;
  session.playerStatus = 'loading';
  session.playerErrorCode = '';
  session.playerError = '';
  session.playbackError = '';
  session.playbackErrorCode = '';
  emitSession();

  loadSdkScript()
    .then(() => {
      if (generation !== session.initGeneration) return;
      if (!window.Spotify || typeof window.Spotify.Player !== 'function') {
        setPlayerError(generation, 'initialization_error', 'The Spotify player API is unavailable in this WebView.');
        return;
      }
      let player;
      try {
        player = new window.Spotify.Player({
          name: settings.sdkDeviceName || 'beast',
          getOAuthToken: (callback) => {
            requestSdkToken(generation, callback);
          },
          volume: Math.max(0, Math.min(1, session.volume / 100)),
        });
      } catch {
        setPlayerError(generation, 'initialization_error', 'Beast could not create the Spotify player in this window.');
        return;
      }
      const listen = (name, handler) => {
        try {
          if (typeof player.addListener === 'function') player.addListener(name, handler);
          else if (typeof player.on === 'function') player.on(name, handler);
        } catch {
          /* ignore individual listener registration errors */
        }
      };
      listen('ready', (payload) => {
        if (generation !== session.initGeneration) return;
        session.playerStatus = 'ready';
        session.deviceId = typeof payload?.device_id === 'string' ? payload.device_id : '';
        session.playerError = '';
        session.playerErrorCode = '';
        emitSession();
      });
      listen('not_ready', () => {
        if (generation !== session.initGeneration) return;
        session.playerStatus = 'not_ready';
        session.deviceId = '';
        session.playerError = 'Spotify disconnected the in-app player. Another device may have taken over, or the session may need to reconnect.';
        emitSession();
      });
      listen('player_state_changed', (state) => {
        if (generation !== session.initGeneration) return;
        applySdkState(state);
        emitSession();
      });
      listen('initialization_error', (payload) => {
        if (generation !== session.initGeneration) return;
        setPlayerError(
          generation,
          'initialization_error',
          'Beast could not start Spotify playback in this WebView. Protected media or DRM may be unavailable on this PC.' + payloadDetail(payload)
        );
      });
      listen('authentication_error', () => {
        if (generation !== session.initGeneration) return;
        setPlayerError(generation, 'authentication_error', 'Spotify did not accept this sign-in session. Reconnect your Spotify account in Beast.');
      });
      listen('account_error', () => {
        if (generation !== session.initGeneration) return;
        setPlayerError(
          generation,
          'account_error',
          'Spotify Premium is required for in-app playback. Free and mobile-only Premium accounts cannot use the Web Playback SDK.'
        );
      });
      listen('playback_error', (payload) => {
        if (generation !== session.initGeneration) return;
        session.playbackErrorCode = 'playback_error';
        session.playbackError = 'Spotify could not play that item.' + payloadDetail(payload);
        emitSession();
      });
      listen('autoplay_failed', () => {
        if (generation !== session.initGeneration) return;
        session.playbackErrorCode = 'autoplay_failed';
        session.playbackError = 'The WebView blocked autoplay. Press Play again to start audio.';
        emitSession();
      });
      session.player = player;
      session.playerStatus = 'connecting';
      emitSession();
      Promise.resolve(player.connect())
        .then(() => {})
        .catch(() => {
          if (generation === session.initGeneration && session.playerStatus !== 'ready') {
            setPlayerError(generation, 'initialization_error', 'Beast could not connect its Spotify player. Try again.');
          }
        });
    })
    .catch((error) => {
      if (generation !== session.initGeneration) return;
      setPlayerError(generation, 'initialization_error', error?.message || 'Could not load the Spotify player script.');
    });
}

async function sdkCall(method, ...args) {
  const player = session.player;
  if (!player || typeof player[method] !== 'function') {
    throw Object.assign(new Error('The in-app Spotify player is not ready yet.'), { code: 'player_not_ready' });
  }
  return player[method](...args);
}

async function activateSdkElement() {
  try {
    if (session.player && typeof session.player.activateElement === 'function') await session.player.activateElement();
  } catch {
    /* activateElement is best-effort; autoplay_failed covers the blocked case */
  }
}

/* ------------------------------------------------------------------ */
/* Listening UI controller                                             */
/* ------------------------------------------------------------------ */

function emptyLibraryEntry() {
  return { loaded: false, loading: false, error: null, items: [], total: 0, nextOffset: null };
}

function emptyLibrary() {
  return {
    playlists: emptyLibraryEntry(),
    tracks: emptyLibraryEntry(),
    albums: emptyLibraryEntry(),
    artists: emptyLibraryEntry(),
  };
}

function normalizeSearchData(data) {
  return {
    tracks: Array.isArray(data?.tracks) ? data.tracks : [],
    albums: Array.isArray(data?.albums) ? data.albums : [],
    artists: Array.isArray(data?.artists) ? data.artists : [],
    playlists: Array.isArray(data?.playlists) ? data.playlists : [],
  };
}

export function createListeningController(container, { settings, patchSettings, setMode }) {
  const abort = new AbortController();
  const signal = abort.signal;
  let mounted = true;
  let body = null;
  let live = null;
  let progressTimer = null;
  let authPollTimer = null;
  let authPollStarted = 0;
  let queueTimer = null;
  let unsubscribeSession = null;
  let lastHtml = '';
  let lastPlayerErrorCode = '';
  let localAudio = null;
  let beastQueueSeq = 0;
  let listeningMenu = null;
  let listeningMenuCleanup = null;
  const libraryLoads = new Map();

  function newBeastQueueId() {
    beastQueueSeq += 1;
    return `bq-${Date.now().toString(36)}-${beastQueueSeq}`;
  }

  function loadBeastQueue() {
    try {
      const saved = JSON.parse(localStorage.getItem('beast.listening.beastQueue') || '[]');
      if (!Array.isArray(saved)) return [];
      return saved
        .filter((entry) => entry && typeof entry === 'object' && typeof entry.uri === 'string' && entry.uri.startsWith('spotify:track:'))
        .slice(0, 200)
        .map((entry) => ({
          ...entry,
          queueId: typeof entry.queueId === 'string' && entry.queueId ? entry.queueId : newBeastQueueId(),
        }));
    } catch {
      return [];
    }
  }

  function saveBeastQueue() {
    try {
      localStorage.setItem('beast.listening.beastQueue', JSON.stringify(state.beastQueue.slice(0, 200)));
    } catch {
      /* storage is optional */
    }
  }

  function loadPinnedPlaylists() {
    try {
      const saved = JSON.parse(localStorage.getItem('beast.listening.pinnedPlaylists') || '[]');
      if (!Array.isArray(saved)) return [];
      return [...new Set(saved.filter((id) => typeof id === 'string' && /^[A-Za-z0-9]{22}$/.test(id)))].slice(0, 100);
    } catch {
      return [];
    }
  }

  function savePinnedPlaylists() {
    try {
      localStorage.setItem('beast.listening.pinnedPlaylists', JSON.stringify(state.pinnedPlaylists.slice(0, 100)));
    } catch {
      /* storage is optional */
    }
  }

  const state = {
    settings,
    status: null,
    statusLoading: true,
    statusError: '',
    view: 'browse',
    section: 'home',
    libraryKind: 'playlists',
    library: emptyLibrary(),
    search: { query: '', submitted: '', loading: false, error: null, data: null },
    detail: null,
    queue: { loading: false, error: null, items: [], currentlyPlaying: null, loadedAt: 0 },
    beastQueue: loadBeastQueue(),
    pinnedPlaylists: loadPinnedPlaylists(),
    localOnly: false,
    local: { loaded: false, loading: false, error: null, tracks: [], roots: [], formats: [], filter: '', sort: 'title' },
    localPlayer: { trackId: '', playing: false, currentMs: 0, durationMs: 0, volume: 80 },
    localArtEdit: null,
    queueOpen: (() => {
      try {
        return localStorage.getItem('beast.listening.queueOpen') !== '0';
      } catch {
        return true;
      }
    })(),
    notice: '',
    actionError: null,
    setupClientId: settings?.clientId || '',
    setupError: '',
    busy: false,
    lastTrackUri: '',
    likedOverrides: new Map(),
  };

  function playerReady() {
    return session.playerStatus === 'ready' && Boolean(session.deviceId);
  }

  function readyDeviceId() {
    if (!playerReady()) {
      throw Object.assign(new Error('Beast player is not ready yet. Wait for it to reconnect, then try again.'), { code: 'player_not_ready' });
    }
    return session.deviceId;
  }

  function setActionError(error, fallback) {
    const info = normalizeSdkError(error, fallback || 'Spotify could not complete that request.');
    state.actionError = { code: info.code, message: info.message, retryAfter: info.retryAfter };
    if (info.code === 'auth_revoked' || info.code === 'auth_required') refreshStatus({ silent: true });
    return info;
  }

  /* ----------------------------- lifecycle ----------------------------- */

  function mount() {
    container.innerHTML = '<p class="sr-only" role="status" aria-live="polite" data-listening-live></p><div data-listening-body><p class="spotify-loading">Loading Listening…</p></div>';
    body = container.querySelector('[data-listening-body]');
    live = container.querySelector('[data-listening-live]');
    container.addEventListener('click', onClick, { signal });
    container.addEventListener('submit', onSubmit, { signal });
    container.addEventListener('input', onInput, { signal });
    container.addEventListener('change', onChange, { signal });
    container.addEventListener('error', onImageError, { capture: true, signal });
    container.addEventListener('contextmenu', onContextMenu, { signal });
    container.addEventListener('dblclick', onDoubleClick, { signal });
    container.addEventListener('keydown', onContextKeydown, { signal });
    document.addEventListener(
      'visibilitychange',
      () => {
        if (!document.hidden && mounted) refreshStatus({ silent: true });
      },
      { signal }
    );
    unsubscribeSession = addSessionListener(onSessionEvent);
    window.addEventListener('beast:spotify-auth-changed', onAuthChanged, { signal });
    progressTimer = setInterval(() => {
      if (!document.hidden) updateProgress();
    }, 500);
    render();
    refreshStatus();
  }

  function destroy() {
    if (!mounted) return;
    mounted = false;
    closeListeningMenu();
    abort.abort();
    clearInterval(progressTimer);
    clearInterval(authPollTimer);
    clearTimeout(queueTimer);
    authPollTimer = null;
    if (localAudio) {
      localAudio.pause();
      localAudio.removeAttribute('src');
      localAudio = null;
    }
    unsubscribeSession?.();
    unsubscribeSession = null;
    container.innerHTML = '';
  }

  function update(nextSettings) {
    if (!mounted) return;
    const previous = state.settings || {};
    state.settings = nextSettings;
    if (nextSettings?.clientId) state.setupClientId = nextSettings.clientId;
    if (previous.clientId !== nextSettings?.clientId || previous.sdkDeviceName !== nextSettings?.sdkDeviceName) {
      const key = sessionKey(nextSettings);
      if (session.player || (session.key && session.key !== key)) destroyListeningSession();
      state.notice = '';
      state.actionError = null;
    }
    syncSession();
    render();
  }

  function syncSession() {
    if (!isDesktop() || !state.status?.supported || !state.status?.authorized || !state.settings?.clientId) return;
    ensureListeningSession(state.settings);
  }

  function resetAuthorizedData() {
    state.library = emptyLibrary();
    state.search = { query: '', submitted: '', loading: false, error: null, data: null };
    state.detail = null;
    state.view = 'browse';
    state.section = 'home';
    state.queue = { loading: false, error: null, items: [], currentlyPlaying: null, loadedAt: 0 };
    state.beastQueue = [];
    state.lastTrackUri = '';
    state.likedOverrides = new Map();
    state.notice = '';
  }

  function onAuthChanged(event) {
    if (!mounted) return;
    const detail = event?.detail || {};
    if (detail.authorized === false) {
      if (state.status) {
        state.status = {
          ...state.status,
          authorized: false,
          authPhase: detail.authPhase || 'idle',
          authMessage: detail.authMessage || '',
        };
      }
      state.actionError = null;
      resetAuthorizedData();
      render();
    }
    refreshStatus({ silent: true });
  }

  /* ------------------------------ status ------------------------------ */

  function startAuthPolling() {
    if (authPollTimer) return;
    authPollStarted = Date.now();
    authPollTimer = setInterval(() => {
      if (!mounted) {
        stopAuthPolling();
        return;
      }
      if (Date.now() - authPollStarted > 330_000) {
        stopAuthPolling();
        return;
      }
      refreshStatus({ silent: true });
    }, 1000);
  }

  function stopAuthPolling() {
    if (authPollTimer) clearInterval(authPollTimer);
    authPollTimer = null;
  }

  async function refreshStatus({ silent = false } = {}) {
    if (!mounted) return;
    if (!isDesktop()) {
      state.status = null;
      state.statusLoading = false;
      state.statusError = '';
      render();
      return;
    }
    if (!silent) {
      state.statusLoading = !state.status;
      state.statusError = '';
    }
    try {
      const next = await sdkStatus();
      if (!mounted) return;
      const previous = state.status;
      state.status = next;
      state.statusLoading = false;
      state.statusError = '';
      if (next?.authPhase !== 'error' && next?.authPhase !== 'revoked') {
        if (state.actionError && ['auth_error', 'auth_revoked', 'auth_required'].includes(state.actionError.code)) state.actionError = null;
      }
      const activeAuth = next?.authPhase === 'waiting' || next?.authPhase === 'exchanging';
      if (activeAuth) startAuthPolling();
      else stopAuthPolling();
      if (next?.authorized) {
        syncSession();
        if (previous && !previous.authorized) {
          state.notice = 'Spotify connected.';
          showToast('Spotify connected.');
        }
        maybeLoadConnectedData();
      } else {
        if (session.player || session.playerStatus !== 'idle' || session.key) destroyListeningSession();
        resetAuthorizedData();
      }
      const wasActive = previous?.authPhase === 'waiting' || previous?.authPhase === 'exchanging';
      if (wasActive && !activeAuth) {
        if (next?.authPhase === 'error') {
          state.actionError = { code: 'auth_error', message: next.authMessage || 'Spotify sign-in failed. Try connecting again.' };
        } else if (next?.authPhase === 'cancelled') {
          state.notice = next.authMessage || 'Spotify sign-in cancelled.';
        } else if (next?.authPhase === 'revoked') {
          state.actionError = { code: 'auth_revoked', message: next.authMessage || 'Spotify access was revoked. Connect again.' };
        }
      }
      render();
    } catch (error) {
      if (!mounted) return;
      state.statusLoading = false;
      state.statusError = normalizeSdkError(error, 'Could not read the Spotify connection status from the desktop backend.').message;
      render();
    }
  }

  function maybeLoadConnectedData() {
    if (!mounted || !state.status?.authorized) return;
    const entry = state.library[state.libraryKind];
    if (!entry.loaded && !entry.loading && !entry.error) loadLibrary(state.libraryKind);
    if (playerReady() && !state.queue.loadedAt && !state.queue.loading && !state.queue.error) fetchQueue();
  }

  function onSessionEvent() {
    if (!mounted) return;
    const errorCode = session.playerErrorCode;
    if (errorCode && errorCode !== lastPlayerErrorCode) {
      lastPlayerErrorCode = errorCode;
      if (['authentication_error', 'rate_limited', 'network_error'].includes(errorCode)) refreshStatus({ silent: true });
    } else if (!errorCode) {
      lastPlayerErrorCode = '';
    }
    if (state.notice === 'Starting playback in Beast…' && session.playback?.track) {
      state.notice = '';
    }
    const trackUri = session.playback?.track?.uri || '';
    if (trackUri !== state.lastTrackUri) {
      state.lastTrackUri = trackUri;
      if (playerReady()) {
        clearTimeout(queueTimer);
        queueTimer = setTimeout(() => {
          if (mounted) fetchQueue({ silent: true });
        }, 800);
      }
    }
    maybeLoadConnectedData();
    render();
  }

  /* ----------------------------- playback ----------------------------- */

  async function simplePlayerAction(work, fallback) {
    if (state.busy) return;
    state.busy = true;
    state.actionError = null;
    try {
      await work();
    } catch (error) {
      setActionError(error, fallback);
    } finally {
      state.busy = false;
      render();
    }
  }

  async function playContext(contextUri, offsetUri = '') {
    if (state.busy) return;
    if (state.localPlayer.trackId) stopLocalPlayback({ clear: true });
    state.busy = true;
    state.actionError = null;
    state.notice = '';
    try {
      const deviceId = readyDeviceId();
      await activateSdkElement();
      const params = { deviceId, contextUri };
      if (offsetUri) params.offsetUri = offsetUri;
      await sdkApi('play', params);
      state.notice = 'Starting playback in Beast…';
    } catch (error) {
      setActionError(error, 'Spotify could not start playback.');
    } finally {
      state.busy = false;
      render();
    }
  }

  async function playTrack(uri) {
    if (state.busy) return;
    if (state.localPlayer.trackId) stopLocalPlayback({ clear: true });
    state.busy = true;
    state.actionError = null;
    state.notice = '';
    try {
      const deviceId = readyDeviceId();
      await activateSdkElement();
      await sdkApi('play', { deviceId, uris: [uri] });
      state.notice = 'Starting playback in Beast…';
    } catch (error) {
      setActionError(error, 'Spotify could not play that track.');
    } finally {
      state.busy = false;
      render();
    }
  }

  async function addToQueue(uri) {
    if (state.busy) return;
    state.busy = true;
    state.actionError = null;
    try {
      const deviceId = readyDeviceId();
      await sdkApi('queue_add', { deviceId, uri });
      state.notice = 'Added to the Spotify queue.';
    } catch (error) {
      setActionError(error, 'Spotify could not add that track to the queue.');
    } finally {
      state.busy = false;
      render();
    }
  }

  async function toggleShuffle() {
    if (state.busy) return;
    const next = !(session.playback?.shuffle === true);
    state.busy = true;
    state.actionError = null;
    try {
      const deviceId = readyDeviceId();
      await sdkApi('shuffle', { deviceId, state: next });
      if (session.playback) session.playback.shuffle = next;
      state.notice = next ? 'Shuffle on.' : 'Shuffle off.';
    } catch (error) {
      setActionError(error, 'Spotify could not change shuffle.');
    } finally {
      state.busy = false;
      render();
    }
  }

  async function cycleRepeat() {
    if (state.busy) return;
    const next = nextRepeatMode(session.playback?.repeat || 'off');
    state.busy = true;
    state.actionError = null;
    try {
      const deviceId = readyDeviceId();
      await sdkApi('repeat', { deviceId, state: next });
      if (session.playback) session.playback.repeat = next;
      state.notice = `Repeat: ${repeatLabel(next)}.`;
    } catch (error) {
      setActionError(error, 'Spotify could not change repeat.');
    } finally {
      state.busy = false;
      render();
    }
  }

  async function fetchQueue({ silent = false } = {}) {
    if (state.queue.loading || !playerReady()) return;
    state.queue.loading = true;
    if (!silent) state.queue.error = null;
    render();
    try {
      const data = await sdkApi('queue_get', { deviceId: session.deviceId });
      if (!mounted) return;
      state.queue.items = Array.isArray(data?.queue) ? data.queue : [];
      state.queue.currentlyPlaying = data?.currentlyPlaying || null;
      state.queue.error = null;
      state.queue.loadedAt = Date.now();
    } catch (error) {
      if (!mounted) return;
      const info = normalizeSdkError(error, 'Spotify did not return the queue.');
      state.queue.error = info;
      if (info.code === 'auth_revoked' || info.code === 'auth_required') refreshStatus({ silent: true });
    } finally {
      if (mounted) {
        state.queue.loading = false;
        render();
      }
    }
  }

  /* ----------------------------- library ------------------------------ */

  async function loadLibrary(kind, { append = false } = {}) {
    const entry = state.library[kind];
    if (!entry) return;
    if (entry.loading) {
      if (!append) await (libraryLoads.get(kind) || Promise.resolve());
      return;
    }
    if (!append && entry.loaded && !entry.error) return;
    const offset = append ? entry.nextOffset ?? entry.items.length : 0;
    entry.loading = true;
    entry.error = null;
    if (!append) entry.items = [];
    render();
    const task = (async () => {
      try {
        const data = await sdkApi('library', { kind, limit: 50, offset });
        if (!mounted || state.library[kind] !== entry) return;
        const items = Array.isArray(data?.items) ? data.items : [];
        entry.items = append ? [...entry.items, ...items] : items;
        entry.total = Number(data?.total) || entry.items.length;
        entry.nextOffset = data?.nextOffset ?? null;
        entry.loaded = true;
        entry.error = null;
      } catch (error) {
        if (!mounted || state.library[kind] !== entry) return;
        const info = normalizeSdkError(error, 'Could not load your Spotify library.');
        entry.error = info;
        if (!append) entry.loaded = false;
        if (info.code === 'auth_revoked' || info.code === 'auth_required') refreshStatus({ silent: true });
      } finally {
        if (mounted && state.library[kind] === entry) {
          entry.loading = false;
          render();
        }
      }
    })();
    if (!append) libraryLoads.set(kind, task);
    try {
      await task;
    } finally {
      if (!append && libraryLoads.get(kind) === task) libraryLoads.delete(kind);
    }
  }

  function refreshLibrary(kind = state.libraryKind) {
    const entry = state.library[kind];
    if (!entry || entry.loading) return;
    entry.loaded = false;
    entry.items = [];
    entry.nextOffset = null;
    entry.error = null;
    loadLibrary(kind);
  }

  async function runSearch(rawQuery) {
    const query = String(rawQuery ?? '').trim();
    if (!query) {
      state.search = { query: '', submitted: '', loading: false, error: null, data: null };
      state.section = 'home';
      state.view = 'browse';
      render();
      return;
    }
    if (query.length > 160) {
      state.search.error = { code: 'invalid_query', message: 'Search for at most 160 characters.' };
      render();
      return;
    }
    Object.assign(state.search, { query, submitted: query, loading: true, error: null, data: null });
    state.section = 'search';
    state.view = 'search';
    render();
    try {
      const data = await sdkApi('search', { q: query, limit: 10 });
      if (!mounted || state.search.submitted !== query) return;
      state.search.data = normalizeSearchData(data);
      state.search.error = null;
    } catch (error) {
      if (!mounted || state.search.submitted !== query) return;
      state.search.error = normalizeSdkError(error, 'Spotify search failed.');
      if (['auth_revoked', 'auth_required'].includes(state.search.error.code)) refreshStatus({ silent: true });
    } finally {
      if (mounted && state.search.submitted === query) {
        state.search.loading = false;
        render();
      }
    }
  }

  function openDetail(type, id, title, from) {
    if (!['playlist', 'album', 'artist'].includes(type) || !/^[A-Za-z0-9]{22}$/.test(String(id || ''))) return;
    state.detail = {
      type,
      id,
      title: title || '',
      returnSection: from === 'search' ? 'search' : from === 'library' ? 'library' : state.section,
      loading: true,
      loadingMore: false,
      error: null,
      data: null,
      fallbackUrl: `https://open.spotify.com/${type}/${id}`,
    };
    state.view = 'detail';
    loadDetail();
  }

  async function loadDetail({ more = false } = {}) {
    const detail = state.detail;
    if (!detail) return;
    if (more) {
      if (detail.loadingMore || detail.data?.nextOffset === null || detail.data?.nextOffset === undefined) return;
      detail.loadingMore = true;
    } else {
      detail.loading = true;
      detail.error = null;
      detail.data = null;
    }
    render();
    try {
      let data;
      if (detail.type === 'playlist') {
        data = await sdkApi('playlist', { id: detail.id, offset: more ? detail.data?.nextOffset ?? 0 : 0 });
      } else if (detail.type === 'album') {
        data = await sdkApi('album', { id: detail.id });
      } else {
        data = await sdkApi('artist', { id: detail.id });
      }
      if (!mounted || state.detail !== detail) return;
      if (detail.type === 'playlist' && more && detail.data) {
        detail.data.tracks = [...(detail.data.tracks || []), ...(Array.isArray(data?.tracks) ? data.tracks : [])];
        detail.data.nextOffset = data?.nextOffset ?? null;
        detail.data.total = data?.total ?? detail.data.total;
      } else {
        detail.data = data;
      }
      detail.error = null;
    } catch (error) {
      if (!mounted || state.detail !== detail) return;
      detail.error = normalizeSdkError(error, `Spotify could not open that ${detail.type}.`);
      if (['auth_revoked', 'auth_required'].includes(detail.error.code)) refreshStatus({ silent: true });
    } finally {
      if (mounted && state.detail === detail) {
        detail.loading = false;
        detail.loadingMore = false;
        render();
      }
    }
  }

  function backFromDetail() {
    state.section = state.detail?.returnSection || 'library';
    state.detail = null;
    state.view = 'browse';
    render();
  }

  /* ----------------------------- actions ------------------------------ */

  async function connectAccount() {
    if (state.busy) return;
    const clientId = state.settings?.clientId || '';
    if (!clientId) {
      state.setupError = 'Save your 32-character Spotify Client ID first.';
      render();
      return;
    }
    state.busy = true;
    state.actionError = null;
    state.notice = '';
    try {
      const result = await sdkBeginAuth(clientId);
      if (!mounted) return;
      state.status = result;
      state.statusLoading = false;
      if (result?.authPhase === 'waiting' || result?.authPhase === 'exchanging') {
        state.notice = 'Opening Spotify sign-in in your browser…';
        startAuthPolling();
      } else if (result?.authPhase === 'error') {
        state.actionError = { code: 'auth_error', message: result.authMessage || 'Spotify sign-in could not start.' };
      }
    } catch (error) {
      if (!mounted) return;
      const info = normalizeSdkError(error, 'Could not start Spotify sign-in.');
      state.actionError = { code: info.code, message: info.message };
      try {
        state.status = await sdkStatus();
      } catch {
        /* keep existing status */
      }
    } finally {
      if (mounted) {
        state.busy = false;
        render();
      }
    }
  }

  async function cancelAuth() {
    if (state.busy) return;
    state.busy = true;
    try {
      const next = await sdkCancelAuth();
      if (!mounted) return;
      state.status = next || state.status;
      stopAuthPolling();
      state.actionError = null;
      state.notice = next?.authMessage || 'Spotify sign-in cancelled.';
    } catch (error) {
      if (mounted) setActionError(error, 'Could not cancel Spotify sign-in.');
    } finally {
      if (mounted) {
        state.busy = false;
        render();
      }
    }
  }

  async function saveClientIdFromSetup() {
    if (state.busy) return;
    const input = body?.querySelector('#listening-setup-client-id');
    const raw = String(input?.value ?? state.setupClientId ?? '').trim();
    if (!SPOTIFY_CLIENT_ID_PATTERN.test(raw)) {
      state.setupError = 'Enter the 32-character Client ID (letters and numbers only) from your Spotify Developer app. Do not paste a Client Secret or password.';
      render();
      return;
    }
    state.busy = true;
    state.setupError = '';
    try {
      const saved = await patchSettings({ clientId: raw.toLowerCase() });
      if (!mounted) return;
      if (saved) state.settings = saved;
      state.setupClientId = state.settings?.clientId || raw.toLowerCase();
      state.notice = 'Client ID saved. Connect your Spotify account when you are ready.';
      showToast('Spotify Client ID saved.');
      if (isDesktop() && state.status?.supported) refreshStatus({ silent: true });
    } catch (error) {
      if (mounted) state.setupError = normalizeSdkError(error, 'Could not save the Client ID.').message;
    } finally {
      if (mounted) {
        state.busy = false;
        render();
      }
    }
  }

  async function copyRedirectUri() {
    try {
      await navigator.clipboard.writeText(SPOTIFY_REDIRECT_URI);
      state.notice = 'Redirect URI copied.';
    } catch {
      state.notice = 'Select the redirect URI shown above and copy it.';
    }
    render();
  }

  async function retryPlayer() {
    if (state.busy) return;
    state.busy = true;
    state.actionError = null;
    try {
      const next = await sdkStatus();
      if (!mounted) return;
      state.status = next;
      if (next?.authorized && state.settings?.clientId) {
        destroyListeningSession();
        ensureListeningSession(state.settings, { force: true });
        state.notice = 'Starting the Beast player again…';
      } else {
        await refreshStatus({ silent: true });
      }
    } catch (error) {
      if (mounted) setActionError(error, 'Could not restart the Spotify player.');
    } finally {
      if (mounted) {
        state.busy = false;
        render();
      }
    }
  }

  function confirmDisconnect() {
    if (state.busy) return;
    openConfirm({
      eyebrow: 'Spotify in Beast',
      title: 'Disconnect Spotify?',
      bodyHtml:
        '<p>This stops the in-Beast player, removes the saved Spotify authorization from Windows Credential Manager (<code>beast:spotify-auth</code>), and clears loaded library data from this page. Your Client ID and other Beast data stay saved. You can also remove Beast\'s access in your Spotify account settings.</p>',
      confirmLabel: 'Disconnect Spotify',
      danger: true,
      onConfirm: async () => {
        try {
          const next = await sdkDisconnect();
          destroyListeningSession();
          stopAuthPolling();
          if (mounted) {
            state.status = next;
            state.statusLoading = false;
            state.statusError = '';
            state.actionError = null;
            state.notice = 'Spotify disconnected. Saved authorization was removed.';
            state.library = emptyLibrary();
            state.detail = null;
            state.view = 'browse';
            state.search = { query: '', submitted: '', loading: false, error: null, data: null };
            state.queue = { loading: false, error: null, items: [], currentlyPlaying: null, loadedAt: 0 };
            state.lastTrackUri = '';
            state.likedOverrides = new Map();
            render();
          }
          showToast('Spotify disconnected.');
        } catch (error) {
          const info = normalizeSdkError(error, 'Could not disconnect Spotify.');
          if (mounted) {
            state.actionError = { code: info.code, message: info.message };
            render();
          }
          throw new Error(info.message);
        }
      },
    });
  }

  function switchTab(kind) {
    if (!['playlists', 'tracks', 'albums', 'artists'].includes(kind)) return;
    state.libraryKind = kind;
    state.section = 'library';
    state.view = 'browse';
    state.detail = null;
    render();
    const entry = state.library[kind];
    if (state.status?.authorized && !entry.loaded && !entry.loading && !entry.error) loadLibrary(kind);
  }

  function switchSection(section) {
    if (!['home', 'search', 'library', 'local'].includes(section)) return;
    state.section = section;
    state.detail = null;
    state.view = 'browse';
    render();
    if (section === 'local' && !state.local.loaded && !state.local.loading) loadLocalMusic();
    if (section === 'search') {
      const input = body?.querySelector('#listening-search-input');
      if (input instanceof HTMLInputElement) input.focus({ preventScroll: true });
    }
    if (section === 'library') {
      const entry = state.library[state.libraryKind];
      if (state.status?.authorized && !entry.loaded && !entry.loading && !entry.error) loadLibrary(state.libraryKind);
    }
  }

  function toggleQueuePanel() {
    state.queueOpen = !state.queueOpen;
    try {
      localStorage.setItem('beast.listening.queueOpen', state.queueOpen ? '1' : '0');
    } catch {
      /* preference is optional */
    }
    render();
  }

  function beastQueueAdd(track) {
    if (!track?.uri) return;
    state.beastQueue = [...state.beastQueue, { ...track, queueId: newBeastQueueId() }].slice(0, 200);
    saveBeastQueue();
    state.notice = 'Added to the Beast queue.';
    state.queueOpen = true;
    try {
      localStorage.setItem('beast.listening.queueOpen', '1');
    } catch {
      /* preference is optional */
    }
    render();
  }

  function beastQueueIndex(queueId) {
    return state.beastQueue.findIndex((entry) => entry.queueId === queueId);
  }

  function beastQueueClear() {
    if (!state.beastQueue.length) return;
    state.beastQueue = [];
    saveBeastQueue();
    state.notice = 'Cleared the Beast queue.';
    render();
  }

  function beastQueueRemove(queueId) {
    const index = beastQueueIndex(queueId);
    if (index < 0) return;
    state.beastQueue = state.beastQueue.filter((_, entryIndex) => entryIndex !== index);
    saveBeastQueue();
    state.notice = 'Removed from the Beast queue.';
    render();
  }

  function beastQueueMove(queueId, direction) {
    const index = beastQueueIndex(queueId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= state.beastQueue.length) return;
    const next = [...state.beastQueue];
    [next[index], next[target]] = [next[target], next[index]];
    state.beastQueue = next;
    saveBeastQueue();
    render();
  }

  async function playBeastQueueItem(queueId) {
    const index = beastQueueIndex(queueId);
    const item = state.beastQueue[index];
    if (!item || state.busy) return;
    if (state.localPlayer.trackId) stopLocalPlayback({ clear: true });
    state.busy = true;
    state.actionError = null;
    state.notice = '';
    try {
      const deviceId = readyDeviceId();
      await activateSdkElement();
      const remaining = state.beastQueue.filter((_, entryIndex) => entryIndex !== index);
      const sent = [item, ...remaining.slice(0, 99)];
      const uris = sent.map((entry) => entry.uri);
      await sdkApi('play', { deviceId, uris });
      const sentIds = new Set(sent.map((entry) => entry.queueId));
      state.beastQueue = state.beastQueue.filter((entry) => !sentIds.has(entry.queueId));
      saveBeastQueue();
      state.notice = 'Playing from the Beast queue.';
    } catch (error) {
      setActionError(error, 'Spotify could not play from the Beast queue.');
    } finally {
      state.busy = false;
      render();
    }
  }

  async function localApi(pathname, options = {}) {
    const res = await fetch(pathname, {
      ...options,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.ok === false) throw new Error(data?.error || 'Local music could not complete that request.');
    return data;
  }

  function applyLocalMusic(data) {
    state.local = {
      ...state.local,
      loaded: true,
      loading: false,
      error: null,
      tracks: Array.isArray(data?.tracks) ? data.tracks : [],
      roots: Array.isArray(data?.roots) ? data.roots : [],
      formats: Array.isArray(data?.formats) ? data.formats : state.local.formats,
    };
  }

  async function loadLocalMusic() {
    if (state.local.loading) return;
    state.local.loading = true;
    if (!state.local.loaded) render();
    try {
      const data = await localApi('/api/local-music');
      if (!mounted) return;
      applyLocalMusic(data);
    } catch (error) {
      if (!mounted) return;
      state.local.error = { message: error?.message || 'Could not load local music.' };
    } finally {
      if (mounted) {
        state.local.loading = false;
        render();
      }
    }
  }

  async function addLocalPath(rawPath, kind) {
    const value = String(rawPath || '').trim();
    if (!value) {
      showToast('Choose a folder or audio file first.');
      return;
    }
    try {
      const data = await localApi('/api/local-music/add', {
        method: 'POST',
        body: JSON.stringify({ path: value, kind: kind || undefined }),
      });
      if (!mounted) return;
      applyLocalMusic(data);
      state.notice = `Added ${Number(data.added) || 0} local ${Number(data.added) === 1 ? 'track' : 'tracks'}. Originals were not changed.`;
      render();
    } catch (error) {
      state.local.error = { message: error?.message || 'That folder or file could not be added.' };
      render();
    }
  }

  async function chooseLocalMusic(kind) {
    if (!isDesktop()) {
      showToast('Enter a folder or file path in Local files.');
      return;
    }
    try {
      const picked = await invokeTauri('pick_project_path', { kind });
      if (picked) await addLocalPath(picked, kind);
    } catch (error) {
      state.local.error = { message: error?.message || 'The folder picker could not open.' };
      render();
    }
  }

  async function rescanLocalMusic() {
    if (state.local.loading) return;
    state.local.loading = true;
    render();
    try {
      const data = await localApi('/api/local-music/rescan', { method: 'POST', body: '{}' });
      if (!mounted) return;
      applyLocalMusic(data);
      state.notice = 'Local music refreshed.';
    } catch (error) {
      state.local.error = { message: error?.message || 'Local music could not be refreshed.' };
    } finally {
      if (mounted) {
        state.local.loading = false;
        render();
      }
    }
  }

  function localTrackById(id) {
    return state.local.tracks.find((track) => track.id === id) || null;
  }

  function localVisibleTracks() {
    const query = String(state.local.filter || '').trim().toLowerCase();
    const list = state.local.tracks.filter((track) => {
      if (!query) return true;
      return [track.title, track.artist, track.album, track.format].some((value) => String(value || '').toLowerCase().includes(query));
    });
    const sort = state.local.sort;
    list.sort((a, b) => {
      if (sort === 'added') return String(b.addedAt || '').localeCompare(String(a.addedAt || ''));
      if (sort === 'artist') return String(a.artist || '\uffff').localeCompare(String(b.artist || '\uffff')) || String(a.title || '').localeCompare(String(b.title || ''));
      if (sort === 'album') return String(a.album || '\uffff').localeCompare(String(b.album || '\uffff')) || String(a.title || '').localeCompare(String(b.title || ''));
      return String(a.title || '').localeCompare(String(b.title || ''));
    });
    return list;
  }

  function ensureLocalAudio() {
    if (localAudio) return localAudio;
    const audio = new Audio();
    audio.preload = 'metadata';
    audio.volume = Math.max(0, Math.min(1, state.localPlayer.volume / 100));
    audio.addEventListener('timeupdate', () => {
      if (!mounted || !state.localPlayer.trackId) return;
      state.localPlayer.currentMs = Math.round((audio.currentTime || 0) * 1000);
      updateProgress();
    });
    const syncDuration = () => {
      if (!mounted || !state.localPlayer.trackId) return;
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        state.localPlayer.durationMs = Math.round(audio.duration * 1000);
        updateProgress();
      }
    };
    audio.addEventListener('durationchange', syncDuration);
    audio.addEventListener('loadedmetadata', syncDuration);
    audio.addEventListener('play', () => {
      if (!mounted || !state.localPlayer.trackId) return;
      state.localPlayer.playing = true;
      render();
    });
    audio.addEventListener('pause', () => {
      if (!mounted || !state.localPlayer.trackId || !state.localPlayer.playing) return;
      state.localPlayer.playing = false;
      render();
    });
    audio.addEventListener('ended', () => {
      if (!mounted) return;
      state.localPlayer.playing = false;
      state.localPlayer.currentMs = state.localPlayer.durationMs || 0;
      render();
    });
    audio.addEventListener('error', () => {
      if (!mounted || !state.localPlayer.trackId) return;
      state.localPlayer.playing = false;
      state.local.error = { message: 'Beast could not play that local file. Check that it still exists and is a supported format.' };
      render();
    });
    localAudio = audio;
    return audio;
  }

  function stopLocalPlayback({ clear = true, notify = false } = {}) {
    if (localAudio) {
      try {
        localAudio.pause();
      } catch {
        /* ignore audio pause errors */
      }
    }
    if (clear) {
      state.localPlayer = { ...state.localPlayer, trackId: '', playing: false, currentMs: 0, durationMs: 0 };
    } else {
      state.localPlayer = { ...state.localPlayer, playing: false };
    }
    if (notify && mounted) render();
  }

  async function playLocalTrack(id) {
    const track = localTrackById(id);
    if (!track) return;
    const audio = ensureLocalAudio();
    if (state.localPlayer.trackId === id) {
      if (audio.paused) {
        try {
          await audio.play();
        } catch {
          state.local.error = { message: 'Beast could not play that local file.' };
          render();
        }
      } else {
        audio.pause();
      }
      return;
    }
    if (playerReady() && session.playback?.paused === false) {
      sdkCall('pause').catch(() => {});
    }
    audio.pause();
    audio.src = track.src;
    audio.volume = Math.max(0, Math.min(1, state.localPlayer.volume / 100));
    try {
      audio.currentTime = 0;
    } catch {
      /* ignore before metadata is ready */
    }
    state.localPlayer = { ...state.localPlayer, trackId: id, playing: false, currentMs: 0, durationMs: 0 };
    state.local.error = null;
    state.actionError = null;
    try {
      await audio.play();
      state.localPlayer.playing = true;
      state.notice = 'Playing local file.';
    } catch {
      state.local.error = { message: 'Beast could not play that local file. Check that it still exists and is a supported format.' };
    }
    if (mounted) render();
  }

  function playAdjacentLocal(direction) {
    const list = localVisibleTracks();
    if (!list.length) return;
    const current = list.findIndex((track) => track.id === state.localPlayer.trackId);
    const nextIndex = current < 0 ? 0 : (current + direction + list.length) % list.length;
    playLocalTrack(list[nextIndex].id);
  }

  function loadLocalImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Beast could not read that image.'));
      img.src = src;
    });
  }

  async function renderLocalCoverCrop(sourceDataUrl, position) {
    const img = await loadLocalImage(sourceDataUrl);
    if (!img.naturalWidth || !img.naturalHeight) throw new Error('That image has no readable size.');
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Beast could not prepare that image.');
    ctx.fillStyle = '#000505';
    ctx.fillRect(0, 0, size, size);
    const scale = Math.max(size / img.naturalWidth, size / img.naturalHeight);
    const drawWidth = img.naturalWidth * scale;
    const drawHeight = img.naturalHeight * scale;
    const drawX = (size - drawWidth) / 2;
    const drawY = (size - drawHeight) * (Math.max(0, Math.min(100, Number(position) || 50)) / 100);
    ctx.drawImage(img, drawX, drawY, drawWidth, drawHeight);
    return canvas.toDataURL('image/jpeg', 0.86);
  }

  async function handleLocalArtFile(file) {
    const edit = state.localArtEdit;
    if (!edit) return;
    if (!file || !String(file.type || '').startsWith('image/')) {
      edit.error = 'Choose a PNG, JPEG, or WebP image.';
      render();
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      edit.error = 'Choose an image smaller than 12 MB.';
      render();
      return;
    }
    try {
      const sourceDataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Beast could not read that image.'));
        reader.readAsDataURL(file);
      });
      const probe = await loadLocalImage(sourceDataUrl);
      if (!probe.naturalWidth || !probe.naturalHeight) throw new Error('That image has no readable size.');
      if (!state.localArtEdit || state.localArtEdit.id !== edit.id) return;
      state.localArtEdit.sourceDataUrl = sourceDataUrl;
      state.localArtEdit.error = '';
    } catch (error) {
      if (state.localArtEdit) state.localArtEdit.error = error?.message || 'Beast could not read that image.';
    }
    if (mounted) render();
  }

  async function saveLocalCover() {
    const edit = state.localArtEdit;
    if (!edit?.id) return;
    if (!edit.sourceDataUrl) {
      edit.error = 'Choose a cover image first.';
      render();
      return;
    }
    try {
      const dataUrl = await renderLocalCoverCrop(edit.sourceDataUrl, edit.position);
      const data = await localApi(`/api/local-music/${edit.id}/cover`, {
        method: 'POST',
        body: JSON.stringify({ dataUrl, position: edit.position }),
      });
      if (!mounted) return;
      if (data.track) {
        state.local.tracks = state.local.tracks.map((track) => (track.id === data.track.id ? data.track : track));
      }
      state.localArtEdit = null;
      state.notice = 'Artwork saved in Beast. Original audio and tags were not changed.';
      render();
    } catch (error) {
      if (state.localArtEdit) state.localArtEdit.error = error?.message || 'That cover could not be saved.';
      if (mounted) render();
    }
  }

  async function handleAction(element) {
    const action = element.dataset.listeningAction;
    switch (action) {
      case 'demo':
        if (setMode) setMode('mock');
        break;
      case 'connect':
        await connectAccount();
        break;
      case 'cancel-auth':
        await cancelAuth();
        break;
      case 'retry-status':
      case 'retry-auth-status':
        await refreshStatus();
        break;
      case 'save-client-id':
        await saveClientIdFromSetup();
        break;
      case 'copy-redirect':
        await copyRedirectUri();
        break;
      case 'disconnect':
        confirmDisconnect();
        break;
      case 'reconnect-player':
        await retryPlayer();
        break;
      case 'dismiss-playback-error':
        clearListeningPlaybackError();
        break;
      case 'search-clear':
        state.search = { query: '', submitted: '', loading: false, error: null, data: null };
        state.section = 'home';
        state.view = 'browse';
        render();
        break;
      case 'nav':
        switchSection(element.dataset.listeningSection);
        break;
      case 'toggle-queue':
        toggleQueuePanel();
        break;
      case 'open-local':
        state.localOnly = true;
        state.section = 'local';
        state.detail = null;
        state.actionError = null;
        render();
        if (!state.local.loaded && !state.local.loading) loadLocalMusic();
        break;
      case 'local-back':
        state.localOnly = false;
        state.section = 'home';
        state.detail = null;
        render();
        break;
      case 'local-add-folder':
        await chooseLocalMusic('folder');
        break;
      case 'local-add-file':
        await chooseLocalMusic('file');
        break;
      case 'local-add-path': {
        const input = body?.querySelector('#listening-local-path');
        const value = input instanceof HTMLInputElement ? input.value : '';
        await addLocalPath(value);
        if (mounted) render();
        break;
      }
      case 'local-rescan':
        await rescanLocalMusic();
        break;
      case 'local-refresh':
        await loadLocalMusic();
        break;
      case 'local-play':
        await playLocalTrack(element.dataset.localId || '');
        break;
      case 'local-next':
        playAdjacentLocal(1);
        break;
      case 'local-prev':
        playAdjacentLocal(-1);
        break;
      case 'local-close':
        stopLocalPlayback({ clear: true, notify: true });
        break;
      case 'local-art-edit': {
        const track = localTrackById(element.dataset.localId || '');
        if (track) {
          state.localArtEdit = {
            id: track.id,
            sourceDataUrl: track.hasCover ? `${track.coverUrl}&t=${Date.now()}` : '',
            position: track.coverPosition ?? 50,
            error: '',
          };
          render();
        }
        break;
      }
      case 'local-cover-cancel':
        state.localArtEdit = null;
        render();
        break;
      case 'local-cover-save':
        await saveLocalCover();
        break;
      case 'search-retry':
        await runSearch(state.search.submitted || state.search.query);
        break;
      case 'tab':
        switchTab(element.dataset.listeningTab);
        break;
      case 'library-refresh':
        refreshLibrary(state.libraryKind);
        break;
      case 'library-more':
        await loadLibrary(state.libraryKind, { append: true });
        break;
      case 'open-detail':
        openDetail(
          element.dataset.listeningType,
          element.dataset.listeningId,
          element.dataset.listeningTitle || '',
          state.section
        );
        break;
      case 'back-to-browse':
        backFromDetail();
        break;
      case 'edit-playlist': {
        let playlist = null;
        try {
          playlist = JSON.parse(element.dataset.listeningPlaylist || 'null');
        } catch {
          playlist = null;
        }
        if (playlist?.id) openEditPlaylistModal(playlist, element);
        break;
      }
      case 'detail-retry':
        await loadDetail();
        break;
      case 'detail-refresh':
        await loadDetail();
        break;
      case 'detail-more':
        await loadDetail({ more: true });
        break;
      case 'play-context':
        await playContext(element.dataset.listeningUri || '', element.dataset.listeningOffset || '');
        break;
      case 'play-track':
        await playTrack(element.dataset.listeningUri || '');
        break;
      case 'queue-add':
        await addToQueue(element.dataset.listeningUri || '');
        break;
      case 'beast-queue-add': {
        let track = null;
        try {
          track = JSON.parse(element.dataset.listeningTrack || 'null');
        } catch {
          track = null;
        }
        if (track?.uri) beastQueueAdd(track);
        break;
      }
      case 'beast-queue-play':
        await playBeastQueueItem(element.dataset.listeningId || '');
        break;
      case 'beast-queue-clear':
        beastQueueClear();
        break;
      case 'beast-queue-remove':
        beastQueueRemove(element.dataset.listeningId || '');
        break;
      case 'beast-queue-up':
        beastQueueMove(element.dataset.listeningId || '', -1);
        break;
      case 'beast-queue-down':
        beastQueueMove(element.dataset.listeningId || '', 1);
        break;
      case 'queue-refresh':
        await fetchQueue();
        break;
      case 'toggle-shuffle':
        await toggleShuffle();
        break;
      case 'cycle-repeat':
        await cycleRepeat();
        break;
      case 'pause':
        await simplePlayerAction(() => sdkCall('pause'), 'Spotify could not pause playback.');
        break;
      case 'resume':
        await simplePlayerAction(async () => {
          await activateSdkElement();
          await sdkCall('resume');
        }, 'Spotify could not resume playback.');
        break;
      case 'next':
        await simplePlayerAction(() => sdkCall('nextTrack'), 'Spotify could not skip to the next track.');
        break;
      case 'previous':
        await simplePlayerAction(() => sdkCall('previousTrack'), 'Spotify could not go to the previous track.');
        break;
      default:
        break;
    }
  }

  /* ---------------------- menus and playlist edits -------------------- */

  function safeId(value) {
    return typeof value === 'string' && /^[A-Za-z0-9]{22}$/.test(value) ? value : '';
  }

  function isTrackLiked(uri) {
    if (!uri) return false;
    if (state.likedOverrides.has(uri)) return state.likedOverrides.get(uri) === true;
    return Boolean(state.library.tracks.loaded && state.library.tracks.items.some((track) => track.uri === uri));
  }

  function isPlaylistPinned(playlistId) {
    return Boolean(playlistId) && state.pinnedPlaylists.includes(playlistId);
  }

  function orderPlaylistsWithPins(items) {
    const list = Array.isArray(items) ? items : [];
    return [...list.filter((item) => isPlaylistPinned(item?.id)), ...list.filter((item) => !isPlaylistPinned(item?.id))];
  }

  function togglePlaylistPin(playlist) {
    const id = safeId(playlist?.id || '');
    if (!id) return;
    const pinned = isPlaylistPinned(id);
    state.pinnedPlaylists = pinned
      ? state.pinnedPlaylists.filter((entry) => entry !== id)
      : [id, ...state.pinnedPlaylists.filter((entry) => entry !== id)].slice(0, 100);
    savePinnedPlaylists();
    state.notice = pinned
      ? `Unpinned “${playlist.title || 'playlist'}” from the top of your library.`
      : `Pinned “${playlist.title || 'playlist'}” to the top of your library.`;
    showToast(state.notice);
    render();
  }

  function updatePlaylistLocally(playlistId, patch) {
    if (!playlistId || !patch) return;
    const apply = (item) => {
      if (item && item.id === playlistId) Object.assign(item, patch);
    };
    Object.values(state.library).forEach((entry) => {
      if (Array.isArray(entry?.items)) entry.items.forEach(apply);
    });
    if (Array.isArray(state.search.data?.playlists)) state.search.data.playlists.forEach(apply);
    if (state.detail?.type === 'playlist' && state.detail.id === playlistId && state.detail.data?.playlist) {
      Object.assign(state.detail.data.playlist, patch);
      if (typeof patch.title === 'string') state.detail.title = patch.title;
    }
  }

  function removePlaylistLocally(playlistId) {
    if (isPlaylistPinned(playlistId)) {
      state.pinnedPlaylists = state.pinnedPlaylists.filter((entry) => entry !== playlistId);
      savePinnedPlaylists();
    }
    const entry = state.library.playlists;
    if (Array.isArray(entry?.items)) {
      const before = entry.items.length;
      entry.items = entry.items.filter((item) => item.id !== playlistId);
      if (entry.items.length !== before) entry.total = Math.max(0, Number(entry.total || before) - (before - entry.items.length));
    }
    if (Array.isArray(state.search.data?.playlists)) {
      state.search.data.playlists = state.search.data.playlists.filter((item) => item.id !== playlistId);
    }
    if (state.detail?.type === 'playlist' && state.detail.id === playlistId) {
      state.section = state.detail.returnSection || 'library';
      state.detail = null;
      state.view = 'browse';
    }
  }

  function closeListeningMenu({ restoreFocus = false } = {}) {
    const returnTo = listeningMenu?.trigger || null;
    listeningMenuCleanup?.();
    listeningMenuCleanup = null;
    listeningMenu?.element?.remove();
    listeningMenu = null;
    if (restoreFocus && returnTo?.isConnected) {
      try {
        returnTo.focus({ preventScroll: true });
      } catch {
        /* focus restoration is best-effort */
      }
    }
  }

  function contextFromElement(target) {
    if (!(target instanceof Element) || !container.contains(target)) return null;
    if (target.closest('input, textarea, select, [contenteditable="true"]')) return null;
    const nowPlaying = target.closest('[data-listen-context="now-playing"]');
    if (nowPlaying) {
      const track = session.playback?.track;
      if (track?.uri) {
        return {
          type: 'track',
          element: nowPlaying,
          track,
          playlistId: '',
          contextUri: session.playback?.contextUri || '',
        };
      }
    }
    const row = target.closest('[data-listen-context="track"]');
    if (row) {
      let track = null;
      try {
        track = JSON.parse(row.dataset.listenTrack || 'null');
      } catch {
        track = null;
      }
      if (track?.uri) {
        return {
          type: 'track',
          element: row,
          track,
          playlistId: row.dataset.listenPlaylistId || '',
          contextUri: row.dataset.listenContextUri || '',
        };
      }
    }
    const playlistEl = target.closest('[data-listen-context="playlist"]');
    if (playlistEl) {
      let playlist = null;
      try {
        playlist = JSON.parse(playlistEl.dataset.listenPlaylist || 'null');
      } catch {
        playlist = null;
      }
      if (playlist?.id) return { type: 'playlist', element: playlistEl, playlist };
    }
    return null;
  }

  function showMenuError(error, fallback) {
    const info = setActionError(error, fallback);
    showToast(info.message, { duration: 5000 });
    return info;
  }

  async function copyLink(raw, successMessage) {
    const href = safeExternalUrl(raw);
    if (!href) {
      showToast('That link is not available.', { duration: 5000 });
      return;
    }
    try {
      await navigator.clipboard.writeText(href);
      state.notice = successMessage;
      showToast(successMessage);
    } catch {
      showToast('Could not copy the link. Open it in Spotify instead.', { duration: 5000 });
    }
    render();
  }

  async function setTrackLiked(track, save) {
    if (!track?.uri || state.busy) return;
    state.busy = true;
    state.actionError = null;
    try {
      await sdkApi(save ? 'save_track' : 'remove_saved_track', { uri: track.uri });
      state.likedOverrides.set(track.uri, save);
      const entry = state.library.tracks;
      if (entry?.loaded) {
        if (save) {
          if (!entry.items.some((item) => item.uri === track.uri)) {
            entry.items = [
              {
                id: track.id || '',
                uri: track.uri,
                title: track.title,
                artists: track.artists,
                album: track.album,
                imageUrl: track.imageUrl || track.album?.imageUrl || '',
                durationMs: track.durationMs || 0,
                url: track.url || '',
              },
              ...entry.items,
            ];
            entry.total = Number(entry.total || 0) + 1;
          }
        } else {
          const before = entry.items.length;
          entry.items = entry.items.filter((item) => item.uri !== track.uri);
          if (entry.items.length !== before) entry.total = Math.max(0, Number(entry.total || before) - (before - entry.items.length));
        }
      }
      state.notice = save ? 'Added to Liked Songs.' : 'Removed from Liked Songs.';
      showToast(state.notice);
    } catch (error) {
      showMenuError(error, 'Spotify could not update Liked Songs.');
    } finally {
      state.busy = false;
      render();
    }
  }

  async function removeTrackFromPlaylist(track, playlistId) {
    if (!track?.uri || !safeId(playlistId) || state.busy) return;
    state.busy = true;
    state.actionError = null;
    try {
      await sdkApi('playlist_remove', { playlistId, uri: track.uri });
      if (state.detail?.type === 'playlist' && state.detail.id === playlistId && state.detail.data) {
        const list = Array.isArray(state.detail.data.tracks) ? state.detail.data.tracks : [];
        const index = list.findIndex((item) => item.uri === track.uri);
        if (index >= 0) list.splice(index, 1);
        state.detail.data.total = Math.max(0, Number(state.detail.data.total ?? list.length + 1) - 1);
        if (state.detail.data.playlist) {
          state.detail.data.playlist.trackCount = Math.max(0, Number(state.detail.data.playlist.trackCount || 0) - 1);
        }
      }
      const entry = state.library.playlists;
      if (entry?.loaded) {
        const item = entry.items.find((playlist) => playlist.id === playlistId);
        if (item) item.trackCount = Math.max(0, Number(item.trackCount || 0) - 1);
      }
      state.notice = `Removed “${track.title || 'track'}” from the playlist.`;
      showToast(state.notice);
    } catch (error) {
      showMenuError(error, 'Spotify could not remove that track from the playlist.');
    } finally {
      state.busy = false;
      render();
    }
  }

  async function openAddToPlaylistModal(track, trigger) {
    if (!track?.uri) return;
    const entry = state.library.playlists;
    if (state.status?.authorized && !entry.loaded && !entry.error) {
      if (entry.loading) await (libraryLoads.get('playlists') || Promise.resolve());
      else await loadLibrary('playlists');
    }
    if (!mounted) return;
    const playlists = (state.library.playlists.items || []).filter((item) => item?.id);
    const loading = state.library.playlists.loading && !playlists.length;
    const loadError = state.library.playlists.error?.message || '';
    const listHtml = loading
      ? `<p class="listening-muted loading-line">${icon('refresh', 14)} Loading playlists…</p>`
      : playlists.length
        ? `<div class="listening-pick-list" role="list">${playlists
            .map(
              (playlist) => `<button type="button" class="listening-pick-item" role="listitem" data-pick-playlist="${esc(playlist.id)}" data-playlist-title="${esc(playlist.title || 'playlist')}">
                ${artMarkup({ imageUrl: playlist.imageUrl, title: playlist.title, toneKey: playlist.uri || playlist.id })}
                <span class="listening-pick-copy">
                  <strong>${esc(playlist.title || 'Untitled playlist')}</strong>
                  <small>${esc([playlist.ownerName || 'Spotify', countLabel(playlist.trackCount, 'track')].join(' · '))}</small>
                </span>
              </button>`
            )
            .join('')}</div>`
        : `<p class="listening-muted">${esc(loadError || 'No playlists loaded yet. Open Library, load Playlists, then try again.')}</p>`;
    openBaseModal({
      kind: 'listening-add-to-playlist',
      trigger,
      html: `<section class="modal sheet-modal listening-pick-modal" role="dialog" aria-modal="true" aria-labelledby="listening-pick-title">
        <header class="sheet-head">
          <div><p class="eyebrow">Add to playlist</p><h2 class="sheet-title" id="listening-pick-title">${esc(track.title || 'Choose a playlist')}</h2></div>
          <button type="button" class="icon-btn" data-close-modal aria-label="Close">${icon('close', 18)}</button>
        </header>
        <div class="sheet-body">
          <p class="modal-lede">Choose a playlist you own or collaborate on. Spotify will reject playlists your account cannot change.</p>
          <p class="form-error spotify-inline-error" data-pick-error role="alert" hidden></p>
          ${listHtml}
        </div>
        <footer class="sheet-foot"><span></span><div class="foot-actions"><button type="button" class="btn btn-outline" data-close-modal>Cancel</button></div></footer>
      </section>`,
      initialFocus: playlists.length ? '.listening-pick-item' : '[data-close-modal]',
      onReady: (layer, modalSignal) => {
        const errorEl = layer.querySelector('[data-pick-error]');
        layer.querySelectorAll('[data-pick-playlist]').forEach((button) => {
          button.addEventListener(
            'click',
            async () => {
              if (button.disabled) return;
              const playlistId = button.dataset.pickPlaylist || '';
              const playlistTitle = button.dataset.playlistTitle || 'the playlist';
              const buttons = [...layer.querySelectorAll('[data-pick-playlist]')];
              buttons.forEach((entry) => {
                entry.disabled = true;
              });
              if (errorEl) {
                errorEl.hidden = true;
                errorEl.textContent = '';
              }
              try {
                await sdkApi('playlist_add', { playlistId, uri: track.uri });
                if (!mounted) return;
                const entry = state.library.playlists;
                if (entry?.loaded) {
                  const item = entry.items.find((playlist) => playlist.id === playlistId);
                  if (item) item.trackCount = Number(item.trackCount || 0) + 1;
                }
                state.notice = `Added “${track.title || 'track'}” to ${playlistTitle}.`;
                showToast(state.notice);
                if (layer.isConnected) closeBaseModal({ restoreFocus: false });
                render();
              } catch (error) {
                const info = normalizeSdkError(error, 'Spotify could not add that track to the playlist.');
                if (errorEl) {
                  errorEl.textContent = info.message;
                  errorEl.hidden = false;
                }
                buttons.forEach((entry) => {
                  entry.disabled = false;
                });
              }
            },
            { signal: modalSignal }
          );
        });
      },
    });
  }

  function drawPlaylistCover(img, size, crop) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Beast could not prepare that cover image.');
    ctx.fillStyle = '#000505';
    ctx.fillRect(0, 0, size, size);
    const zoomValue = Number(crop?.zoom);
    const xValue = Number(crop?.x);
    const yValue = Number(crop?.y);
    const zoom = Number.isFinite(zoomValue) ? Math.max(1, Math.min(3, zoomValue)) : 1;
    const x = Number.isFinite(xValue) ? Math.max(0, Math.min(100, xValue)) : 50;
    const y = Number.isFinite(yValue) ? Math.max(0, Math.min(100, yValue)) : 50;
    const baseScale = Math.max(size / img.naturalWidth, size / img.naturalHeight);
    const drawWidth = img.naturalWidth * baseScale * zoom;
    const drawHeight = img.naturalHeight * baseScale * zoom;
    const offsetX = -(drawWidth - size) * (x / 100);
    const offsetY = -(drawHeight - size) * (y / 100);
    ctx.drawImage(img, offsetX, offsetY, drawWidth, drawHeight);
    return canvas;
  }

  function playlistCoverUpload(img, crop) {
    const limit = 256 * 1024;
    for (const quality of [0.86, 0.8, 0.72, 0.64, 0.56, 0.48]) {
      const dataUrl = drawPlaylistCover(img, 512, crop).toDataURL('image/jpeg', quality);
      const base64 = dataUrl.split(',')[1] || '';
      if (base64.length <= limit) return { dataUrl, base64 };
    }
    throw new Error('That cover is too detailed to fit Spotify\'s 256 KB limit. Choose a simpler or smaller image.');
  }

  function findPlaylistLocally(playlistId) {
    if (!playlistId) return null;
    if (state.detail?.type === 'playlist' && state.detail.id === playlistId && state.detail.data?.playlist) return state.detail.data.playlist;
    const lists = [state.search.data?.playlists, ...Object.values(state.library).map((entry) => entry?.items)];
    for (const list of lists) {
      if (!Array.isArray(list)) continue;
      const found = list.find((item) => item?.id === playlistId);
      if (found) return found;
    }
    return null;
  }

  function openEditPlaylistModal(playlist, trigger) {
    if (!safeId(playlist?.id) || !state.status?.authorized) return;
    const live = findPlaylistLocally(playlist.id) || playlist;
    const currentTitle = live.title || 'Untitled playlist';
    const currentDescription = live.description || '';
    const currentImage = coverProxyUrl(live.imageUrl || '');
    openBaseModal({
      kind: 'listening-edit-playlist',
      trigger,
      html: `<section class="modal sheet-modal listening-edit-modal" role="dialog" aria-modal="true" aria-labelledby="listening-edit-title">
        <header class="sheet-head">
          <div><p class="eyebrow">Edit playlist</p><h2 class="sheet-title" id="listening-edit-title">Details and cover</h2></div>
          <button type="button" class="icon-btn" data-close-modal aria-label="Close">${icon('close', 18)}</button>
        </header>
        <form class="listening-edit-form" data-edit-playlist-form>
          <div class="sheet-body">
            <div class="listening-cover-editor">
              <div class="listening-cover-stage">
                <img class="listening-cover-preview" data-cover-preview alt="Playlist cover preview" ${currentImage ? `src="${esc(currentImage)}"` : 'hidden'} />
                <span class="listening-cover-empty" data-cover-empty ${currentImage ? 'hidden' : ''} aria-hidden="true">${icon('image', 28)}</span>
              </div>
              <div class="listening-cover-controls">
                <span class="field-label">Playlist cover <span class="opt">PNG, JPEG, or WebP</span></span>
                <div class="listening-cover-actions">
                  <label class="btn btn-outline btn-small listening-cover-pick">${icon('upload', 14)}<span>Choose image</span><input type="file" accept="image/png,image/jpeg,image/webp" data-cover-file /></label>
                  <button type="button" class="link-btn" data-cover-reset hidden>Reset adjustment</button>
                </div>
                <p class="fine">Spotify needs a square JPEG under 256 KB. Beast converts it.</p>
                <div class="listening-cover-adjust" data-cover-adjust hidden>
                  <label class="spotify-volume listening-cover-slider"><span>Zoom</span><input type="range" class="spotify-range" min="1" max="3" step="0.05" value="1" data-cover-zoom aria-label="Cover zoom" /><span class="fine" data-cover-zoom-label>1.0×</span></label>
                  <label class="spotify-volume listening-cover-slider"><span>Horizontal</span><input type="range" class="spotify-range" min="0" max="100" step="1" value="50" data-cover-x aria-label="Cover horizontal position" /><span class="fine" data-cover-x-label>50%</span></label>
                  <label class="spotify-volume listening-cover-slider"><span>Vertical</span><input type="range" class="spotify-range" min="0" max="100" step="1" value="50" data-cover-y aria-label="Cover vertical position" /><span class="fine" data-cover-y-label>50%</span></label>
                </div>
              </div>
            </div>
            <p class="form-error spotify-inline-error" data-cover-error role="alert" hidden></p>
            <label class="field" for="listening-playlist-name">
              <span class="field-label">Name</span>
              <input id="listening-playlist-name" type="text" maxlength="100" autocomplete="off" spellcheck="false" value="${esc(currentTitle)}" />
            </label>
            <label class="field listening-edit-desc" for="listening-playlist-description">
              <span class="field-label">Description <span class="opt">Optional · 300 characters max</span></span>
              <textarea id="listening-playlist-description" rows="3" maxlength="300" spellcheck="false">${esc(currentDescription)}</textarea>
            </label>
            <p class="fine">Only the playlist owner can change details and cover. Spotify limits name to 100 and description to 300 characters in Beast.</p>
            <p class="form-error spotify-inline-error" data-edit-error role="alert" hidden></p>
          </div>
          <footer class="sheet-foot">
            <span class="fine" data-edit-status></span>
            <div class="foot-actions">
              <button type="button" class="btn btn-outline" data-close-modal>Cancel</button>
              <button type="submit" class="btn btn-accent" data-edit-save>Save changes</button>
            </div>
          </footer>
        </form>
      </section>`,
      initialFocus: '#listening-playlist-name',
      onReady: (layer, modalSignal) => {
        const form = layer.querySelector('[data-edit-playlist-form]');
        const fileInput = layer.querySelector('[data-cover-file]');
        const preview = layer.querySelector('[data-cover-preview]');
        const empty = layer.querySelector('[data-cover-empty]');
        const adjust = layer.querySelector('[data-cover-adjust]');
        const reset = layer.querySelector('[data-cover-reset]');
        const zoomInput = layer.querySelector('[data-cover-zoom]');
        const xInput = layer.querySelector('[data-cover-x]');
        const yInput = layer.querySelector('[data-cover-y]');
        const zoomLabel = layer.querySelector('[data-cover-zoom-label]');
        const xLabel = layer.querySelector('[data-cover-x-label]');
        const yLabel = layer.querySelector('[data-cover-y-label]');
        const coverError = layer.querySelector('[data-cover-error]');
        const editError = layer.querySelector('[data-edit-error]');
        const statusEl = layer.querySelector('[data-edit-status]');
        const saveButton = layer.querySelector('[data-edit-save]');
        const crop = { zoom: 1, x: 50, y: 50 };
        let coverImg = null;
        let coverChanged = false;
        let saving = false;
        const showError = (el, message) => {
          if (!el) return;
          el.textContent = message;
          el.hidden = !message;
        };
        const syncLabels = () => {
          if (zoomLabel) zoomLabel.textContent = `${crop.zoom.toFixed(2).replace(/0$/, '')}×`;
          if (xLabel) xLabel.textContent = `${Math.round(crop.x)}%`;
          if (yLabel) yLabel.textContent = `${Math.round(crop.y)}%`;
        };
        const refreshPreview = () => {
          syncLabels();
          if (!preview || !coverImg) return;
          try {
            preview.src = drawPlaylistCover(coverImg, 240, crop).toDataURL('image/jpeg', 0.82);
            preview.hidden = false;
            if (empty) empty.hidden = true;
          } catch {
            /* keep the previous preview */
          }
        };
        fileInput?.addEventListener(
          'change',
          async () => {
            const file = fileInput instanceof HTMLInputElement ? fileInput.files?.[0] : null;
            if (!file) return;
            showError(coverError, '');
            showError(editError, '');
            if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
              showError(coverError, 'Choose a PNG, JPEG, or WebP image.');
              fileInput.value = '';
              return;
            }
            if (file.size > 12 * 1024 * 1024) {
              showError(coverError, 'Choose an image smaller than 12 MB.');
              fileInput.value = '';
              return;
            }
            try {
              const sourceDataUrl = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result || ''));
                reader.onerror = () => reject(new Error('Beast could not read that image.'));
                reader.readAsDataURL(file);
              });
              const image = await loadLocalImage(sourceDataUrl);
              if (!layer.isConnected) return;
              if (!image.naturalWidth || !image.naturalHeight) throw new Error('That image has no readable size.');
              coverImg = image;
              coverChanged = true;
              crop.zoom = 1;
              crop.x = 50;
              crop.y = 50;
              if (zoomInput) zoomInput.value = '1';
              if (xInput) xInput.value = '50';
              if (yInput) yInput.value = '50';
              if (adjust) adjust.hidden = false;
              if (reset) reset.hidden = false;
              refreshPreview();
            } catch (error) {
              showError(coverError, error?.message || 'Beast could not read that cover image.');
              fileInput.value = '';
            }
          },
          { signal: modalSignal }
        );
        zoomInput?.addEventListener(
          'input',
          () => {
            crop.zoom = Math.max(1, Math.min(3, Number(zoomInput.value) || 1));
            refreshPreview();
          },
          { signal: modalSignal }
        );
        xInput?.addEventListener(
          'input',
          () => {
            crop.x = Math.max(0, Math.min(100, Number(xInput.value) || 0));
            refreshPreview();
          },
          { signal: modalSignal }
        );
        yInput?.addEventListener(
          'input',
          () => {
            crop.y = Math.max(0, Math.min(100, Number(yInput.value) || 0));
            refreshPreview();
          },
          { signal: modalSignal }
        );
        reset?.addEventListener(
          'click',
          () => {
            crop.zoom = 1;
            crop.x = 50;
            crop.y = 50;
            if (zoomInput) zoomInput.value = '1';
            if (xInput) xInput.value = '50';
            if (yInput) yInput.value = '50';
            refreshPreview();
          },
          { signal: modalSignal }
        );
        form?.addEventListener(
          'submit',
          async (event) => {
            event.preventDefault();
            if (saving) return;
            const nameInput = layer.querySelector('#listening-playlist-name');
            const descriptionInput = layer.querySelector('#listening-playlist-description');
            const name = String(nameInput?.value || '').trim();
            const description = String(descriptionInput?.value || '').trim();
            showError(editError, '');
            showError(coverError, '');
            if (!name) {
              showError(editError, 'Enter a playlist name.');
              nameInput?.focus();
              return;
            }
            if (name.length > 100) {
              showError(editError, 'Playlist name must be 100 characters or less.');
              nameInput?.focus();
              return;
            }
            if (description.length > 300) {
              showError(editError, 'Playlist description must be 300 characters or less.');
              descriptionInput?.focus();
              return;
            }
            let cover = null;
            if (coverChanged && coverImg) {
              try {
                cover = playlistCoverUpload(coverImg, crop);
              } catch (error) {
                showError(coverError, error?.message || 'Beast could not prepare that cover image.');
                return;
              }
            }
            saving = true;
            if (saveButton) {
              saveButton.disabled = true;
              saveButton.textContent = 'Saving…';
            }
            if (statusEl) statusEl.textContent = cover ? 'Saving details and cover…' : 'Saving details…';
            let stage = 'details';
            try {
              await sdkApi('playlist_update', { playlistId: playlist.id, name, description });
              if (!mounted) return;
              updatePlaylistLocally(playlist.id, { title: name, description });
              if (cover) {
                stage = 'cover';
                await sdkApi('playlist_cover', { playlistId: playlist.id, imageBase64: cover.base64 });
                if (!mounted) return;
                updatePlaylistLocally(playlist.id, { imageUrl: cover.dataUrl });
              }
              state.notice = cover ? 'Playlist details and cover saved.' : 'Playlist details saved.';
              showToast(state.notice);
              if (layer.isConnected) closeBaseModal({ restoreFocus: false });
              render();
            } catch (error) {
              const info = normalizeSdkError(error, stage === 'cover' ? 'Spotify could not change the playlist cover.' : 'Spotify could not save playlist details.');
              showError(stage === 'cover' ? coverError : editError, info.message);
              saving = false;
              if (saveButton) {
                saveButton.disabled = false;
                saveButton.textContent = 'Save changes';
              }
              if (statusEl) statusEl.textContent = '';
              render();
            }
          },
          { signal: modalSignal }
        );
      },
    });
  }

  function confirmDeletePlaylist(playlist) {
    openConfirm({
      eyebrow: 'Spotify playlist',
      title: `Delete “${playlist.title || 'this playlist'}”?`,
      bodyHtml: `<p>Spotify's API cannot permanently delete a playlist from Beast. This removes <strong>${esc(playlist.title || 'the playlist')}</strong> from your Spotify library. Followers keep their copy, and you can restore it later by opening the playlist in Spotify.</p>`,
      confirmLabel: 'Remove from library',
      danger: true,
      onConfirm: async () => {
        try {
          await sdkApi('playlist_unfollow', { playlistId: playlist.id });
          if (!mounted) return;
          removePlaylistLocally(playlist.id);
          state.notice = 'Playlist removed from your Spotify library.';
          showToast(state.notice);
          render();
        } catch (error) {
          const info = normalizeSdkError(error, 'Spotify could not remove that playlist from your library.');
          render();
          throw new Error(info.message);
        }
      },
    });
  }

  function trackMenuGroups(track, { playlistId = '', contextUri = '', trigger }) {
    const uri = track.uri || '';
    const canPlay = playerReady() && !state.busy && Boolean(uri || contextUri);
    const canQueue = playerReady() && !state.busy && Boolean(uri);
    const liked = isTrackLiked(uri);
    const artist = (Array.isArray(track.artists) ? track.artists : []).find((entry) => entry && safeId(entry.id));
    const albumId = safeId(track.album?.id);
    const link = safeExternalUrl(track.url);
    const groups = [
      [{ label: 'Play', iconName: 'play', disabled: !canPlay, run: () => (contextUri ? playContext(contextUri, uri) : playTrack(uri)) }],
      [
        { label: 'Add to queue', iconName: 'plus', disabled: !canQueue, run: () => addToQueue(uri) },
        {
          label: 'Add to Beast queue',
          iconName: 'list',
          disabled: !canQueue,
          run: () =>
            beastQueueAdd({
              uri,
              title: track.title || 'Untitled track',
              artists: (Array.isArray(track.artists) ? track.artists : []).map((entry) => (typeof entry === 'string' ? entry : entry?.name)).filter(Boolean),
              albumTitle: track.album?.title || '',
              imageUrl: track.imageUrl || track.album?.imageUrl || '',
              durationMs: track.durationMs || 0,
              url: track.url || '',
            }),
        },
        {
          label: liked ? 'Remove from Liked Songs' : 'Add to Liked Songs',
          iconName: liked ? 'check' : 'star',
          disabled: !state.status?.authorized || !uri || state.busy,
          run: () => setTrackLiked(track, !liked),
        },
        {
          label: 'Add to playlist…',
          iconName: 'folder',
          disabled: !state.status?.authorized || !uri || state.busy,
          run: () => openAddToPlaylistModal(track, trigger),
        },
      ],
    ];
    if (playlistId) {
      groups[1].push({
        label: 'Remove from this playlist',
        iconName: 'close',
        disabled: !state.status?.authorized || !safeId(playlistId) || state.busy,
        run: () => removeTrackFromPlaylist(track, playlistId),
      });
    }
    const navGroup = [];
    if (artist) navGroup.push({ label: 'Go to artist', iconName: 'mic', run: () => openDetail('artist', artist.id, artist.name || '', state.section) });
    if (albumId) navGroup.push({ label: 'Go to album', iconName: 'disc', run: () => openDetail('album', albumId, track.album?.title || '', state.section) });
    if (link) {
      navGroup.push({ label: 'Copy Spotify link', iconName: 'link', run: () => copyLink(track.url, 'Track link copied.') });
      navGroup.push({ label: 'Open in Spotify', iconName: 'external', run: () => openExternal(track.url) });
    }
    if (navGroup.length) groups.push(navGroup);
    return groups.filter((group) => group.length);
  }

  function playlistMenuGroups(playlist, trigger) {
    const canPlay = playerReady() && !state.busy && Boolean(playlist.uri);
    const link = safeExternalUrl(playlist.url);
    const pinned = isPlaylistPinned(playlist.id);
    const groups = [
      [
        { label: 'Play playlist', iconName: 'play', disabled: !canPlay, run: () => playContext(playlist.uri) },
        {
          label: pinned ? 'Unpin from top' : 'Pin to top of library',
          iconName: 'pin',
          disabled: !safeId(playlist.id),
          run: () => togglePlaylistPin(playlist),
        },
      ],
      [
        {
          label: 'Edit details',
          iconName: 'pencil',
          disabled: !state.status?.authorized || !safeId(playlist.id) || state.busy,
          run: () => openEditPlaylistModal(playlist, trigger),
        },
        {
          label: 'Delete playlist',
          iconName: 'trash',
          danger: true,
          disabled: !state.status?.authorized || !safeId(playlist.id) || state.busy,
          run: () => confirmDeletePlaylist(playlist),
        },
      ],
    ];
    if (link) {
      groups.push([
        { label: 'Copy link', iconName: 'link', run: () => copyLink(playlist.url, 'Playlist link copied.') },
        { label: 'Open in Spotify', iconName: 'external', run: () => openExternal(playlist.url) },
      ]);
    }
    return groups.filter((group) => group.length);
  }

  function openListeningMenu(context, x, y, trigger = context.element) {
    closeListeningMenu();
    const groups =
      context.type === 'playlist'
        ? playlistMenuGroups(context.playlist, trigger)
        : trackMenuGroups(context.track, { playlistId: context.playlistId, contextUri: context.contextUri, trigger });
    if (!groups.length) return;
    const menu = document.createElement('div');
    menu.className = 'context-menu listening-context-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', context.type === 'playlist' ? 'Playlist actions' : 'Song actions');
    const actions = [];
    const rows = [];
    groups.forEach((group, groupIndex) => {
      if (groupIndex > 0) rows.push('<div class="listening-context-sep" role="separator"></div>');
      group.forEach((item) => {
        const index = actions.length;
        actions.push(item);
        rows.push(
          `<button type="button" class="context-menu-item listening-context-item${item.danger ? ' is-danger' : ''}" role="menuitem" data-menu-index="${index}" ${item.disabled ? 'disabled' : ''}>${icon(item.iconName || 'chevronDown', 15)}<span>${esc(item.label)}</span></button>`
        );
      });
    });
    menu.innerHTML = rows.join('');
    document.body.appendChild(menu);
    listeningMenu = { element: menu, trigger, actions };
    const rect = menu.getBoundingClientRect();
    const pad = 8;
    const left = Math.min(Math.max(pad, x), Math.max(pad, window.innerWidth - rect.width - pad));
    const top = Math.min(Math.max(pad, y), Math.max(pad, window.innerHeight - rect.height - pad));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    const buttons = [...menu.querySelectorAll('[data-menu-index]')].filter((button) => !button.disabled);
    const focusAt = (index) => {
      const button = buttons[(index + buttons.length) % buttons.length];
      if (!button) return;
      try {
        button.focus({ preventScroll: true });
      } catch {
        button.focus();
      }
    };
    focusAt(0);
    const onKey = (event) => {
      const current = buttons.indexOf(document.activeElement);
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        closeListeningMenu({ restoreFocus: true });
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        focusAt(current + 1);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        focusAt(current - 1);
      } else if (event.key === 'Home') {
        event.preventDefault();
        focusAt(0);
      } else if (event.key === 'End') {
        event.preventDefault();
        focusAt(buttons.length - 1);
      } else if (event.key === 'Tab') {
        closeListeningMenu();
      }
    };
    const onPointer = (event) => {
      if (!menu.contains(event.target)) closeListeningMenu();
    };
    const onScroll = (event) => {
      if (event?.target instanceof Node && menu.contains(event.target)) return;
      closeListeningMenu();
    };
    const onResize = () => closeListeningMenu();
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('blur', onResize);
    listeningMenuCleanup = () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('blur', onResize);
    };
    menu.addEventListener('click', (event) => {
      const button = event.target instanceof Element ? event.target.closest('[data-menu-index]') : null;
      if (!button || button.disabled) return;
      const item = actions[Number(button.dataset.menuIndex)];
      closeListeningMenu({ restoreFocus: true });
      if (!item) return;
      Promise.resolve()
        .then(() => item.run())
        .catch((error) => showMenuError(error, 'Spotify could not complete that action.'));
    });
  }

  function onContextMenu(event) {
    const context = contextFromElement(event.target);
    if (!context) return;
    event.preventDefault();
    openListeningMenu(context, event.clientX, event.clientY, context.element);
  }

  function onContextKeydown(event) {
    if (!(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) return;
    const context = contextFromElement(event.target);
    if (!context) return;
    event.preventDefault();
    const rect = context.element.getBoundingClientRect();
    openListeningMenu(context, rect.left + Math.min(28, Math.max(8, rect.width / 2)), rect.top + Math.min(rect.height, 44), context.element);
  }

  function onDoubleClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('button, a, input, textarea, select, label, .listening-local-art-editor')) return;
    const localRow = target.closest('[data-listen-local]');
    if (localRow && container.contains(localRow)) {
      event.preventDefault();
      playLocalTrack(localRow.dataset.listenLocal || '').catch(() => {});
      return;
    }
    const row = target.closest('[data-listen-context="track"]');
    if (!row || !container.contains(row)) return;
    let track = null;
    try {
      track = JSON.parse(row.dataset.listenTrack || 'null');
    } catch {
      track = null;
    }
    if (!track?.uri) return;
    event.preventDefault();
    const contextUri = row.dataset.listenContextUri || '';
    if (contextUri) playContext(contextUri, track.uri);
    else playTrack(track.uri);
  }

  /* ----------------------------- events ------------------------------- */

  function onClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const external = target.closest('[data-listening-external]');
    if (external) {
      event.preventDefault();
      openExternal(external.dataset.listeningExternal);
      return;
    }
    const actionElement = target.closest('[data-listening-action]');
    if (!actionElement || actionElement.disabled) return;
    event.preventDefault();
    handleAction(actionElement).catch((error) => {
      if (!mounted) return;
      setActionError(error, 'Spotify could not complete that action.');
      render();
    });
  }

  function onSubmit(event) {
    const localForm = event.target instanceof Element ? event.target.closest('[data-listening-form="local-add"]') : null;
    if (localForm) {
      event.preventDefault();
      const input = localForm.querySelector('#listening-local-path');
      addLocalPath(input?.value || '').catch(() => {});
      return;
    }
    const form = event.target instanceof Element ? event.target.closest('[data-listening-form="search"]') : null;
    if (!form) return;
    event.preventDefault();
    const input = form.querySelector('#listening-search-input');
    runSearch(input?.value || '').catch((error) => {
      if (!mounted) return;
      state.search.error = normalizeSdkError(error, 'Spotify search failed.');
      if (mounted) render();
    });
  }

  function onInput(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.matches('[data-listening-input="search"]')) {
      state.search.query = target.value;
      const clearButton = body?.querySelector('[data-listening-action="search-clear"]');
      if (clearButton) clearButton.hidden = !target.value.trim();
    } else if (target.matches('[data-listening-input="setup-client-id"]')) {
      state.setupClientId = target.value;
      if (state.setupError) state.setupError = '';
    } else if (target.matches('[data-listening-input="local-filter"]')) {
      state.local.filter = target.value;
      render();
    } else if (target.matches('[data-listening-range="local-cover-position"]')) {
      if (state.localArtEdit) state.localArtEdit.position = Math.max(0, Math.min(100, Math.round(Number(target.value) || 50)));
      const label = body?.querySelector('[data-local-cover-position-label]');
      if (label && state.localArtEdit) label.textContent = `${state.localArtEdit.position}%`;
      const preview = body?.querySelector('[data-local-cover-preview]');
      if (preview instanceof HTMLElement && state.localArtEdit) preview.style.objectPosition = `50% ${state.localArtEdit.position}%`;
    } else if (target.matches('[data-listening-seek]')) {
      const label = body?.querySelector('[data-listening-current-time]');
      if (label) label.textContent = formatTime(Number(target.value));
    } else if (target.matches('[data-listening-volume]')) {
      const label = body?.querySelector('[data-listening-volume-label]');
      if (label) label.textContent = `${Math.round(Number(target.value))}%`;
    } else if (target.matches('[data-local-seek]')) {
      const label = body?.querySelector('[data-local-current-time]');
      if (label) label.textContent = formatTime(Number(target.value));
    } else if (target.matches('[data-local-volume]')) {
      const label = body?.querySelector('[data-local-volume-label]');
      if (label) label.textContent = `${Math.round(Number(target.value))}%`;
    }
  }

  function onChange(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.matches('[data-listening-select="local-sort"]')) {
      state.local.sort = target.value === 'artist' || target.value === 'album' || target.value === 'added' ? target.value : 'title';
      render();
    } else if (target.matches('[data-listening-input="local-cover-file"]')) {
      const file = target instanceof HTMLInputElement ? target.files?.[0] : null;
      handleLocalArtFile(file);
    } else if (target.matches('[data-local-seek]')) {
      const audio = ensureLocalAudio();
      const ms = Math.max(0, Number(target.value) || 0);
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        audio.currentTime = Math.min(audio.duration, ms / 1000);
        state.localPlayer.currentMs = ms;
        updateProgress();
      }
    } else if (target.matches('[data-local-volume]')) {
      const percent = Math.max(0, Math.min(100, Math.round(Number(target.value) || 0)));
      state.localPlayer.volume = percent;
      if (localAudio) localAudio.volume = percent / 100;
      const label = body?.querySelector('[data-local-volume-label]');
      if (label) label.textContent = `${percent}%`;
    } else if (target.matches('[data-listening-seek]')) {
      const positionMs = Math.max(0, Number(target.value) || 0);
      if (session.playback) {
        session.playback.positionMs = positionMs;
        session.playback.timestampMs = Date.now();
      }
      updateProgress();
      sdkCall('seek', positionMs).catch((error) => {
        if (!mounted) return;
        setActionError(error, 'Spotify could not seek in this track.');
        render();
      });
    } else if (target.matches('[data-listening-volume]')) {
      const percent = Math.max(0, Math.min(100, Math.round(Number(target.value) || 0)));
      session.volume = percent;
      const label = body?.querySelector('[data-listening-volume-label]');
      if (label) label.textContent = `${percent}%`;
      sdkCall('setVolume', percent / 100).catch((error) => {
        if (!mounted) return;
        setActionError(error, 'Spotify could not change the volume.');
        render();
      });
    }
  }

  function onImageError(event) {
    const target = event.target;
    if (target instanceof HTMLImageElement && target.classList.contains('spotify-cover')) {
      target.classList.add('is-broken');
      target.closest('.spotify-art')?.classList.add('is-missing');
    }
  }

  /* ----------------------------- rendering ----------------------------- */

  function captureFocus() {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !body || !body.contains(active)) return null;
    const id = active.id || '';
    const focusKey = active.dataset.focusKey || '';
    if (!id && !focusKey) return null;
    const result = { id, focusKey, selectionStart: null, selectionEnd: null };
    if (active instanceof HTMLInputElement && ['text', 'search'].includes(active.type)) {
      try {
        result.selectionStart = active.selectionStart;
        result.selectionEnd = active.selectionEnd;
      } catch {
        /* selection is not always available */
      }
    }
    return result;
  }

  function restoreFocus(focused) {
    if (!focused || !body) return;
    let element = null;
    if (focused.id) element = body.querySelector(`#${focused.id}`);
    if (!element && focused.focusKey) {
      element = [...body.querySelectorAll('[data-focus-key]')].find((entry) => entry.dataset.focusKey === focused.focusKey) || null;
    }
    if (!element || element.disabled) return;
    try {
      element.focus({ preventScroll: true });
      if (
        element instanceof HTMLInputElement &&
        focused.selectionStart !== null &&
        focused.selectionEnd !== null &&
        ['text', 'search'].includes(element.type)
      ) {
        element.setSelectionRange(focused.selectionStart, focused.selectionEnd);
      }
    } catch {
      /* focus restoration is best-effort */
    }
  }

  function render() {
    if (!mounted || !body) return;
    if (live) live.textContent = state.notice || '';
    const focused = captureFocus();
    const html = mainHtml();
    if (html !== lastHtml) {
      lastHtml = html;
      body.innerHTML = html;
    }
    restoreFocus(focused);
    updateProgress();
  }

  function updateProgress() {
    if (!mounted || !body) return;
    const localSeek = body.querySelector('[data-local-seek]');
    if (localSeek instanceof HTMLInputElement) {
      const lp = state.localPlayer;
      const duration = Math.max(0, lp.durationMs || 0);
      const position = Math.max(0, Math.min(duration || MAX_TRACK_MS, lp.currentMs || 0));
      localSeek.max = String(Math.max(1000, duration || MAX_TRACK_MS));
      if (document.activeElement !== localSeek) localSeek.value = String(Math.round(position / 1000) * 1000);
      const currentLabel = body.querySelector('[data-local-current-time]');
      if (currentLabel) currentLabel.textContent = formatTime(position);
      const durationLabel = body.querySelector('[data-local-duration]');
      if (durationLabel) durationLabel.textContent = formatTime(duration);
      const localVolume = body.querySelector('[data-local-volume]');
      const localVolumeLabel = body.querySelector('[data-local-volume-label]');
      if (localVolume instanceof HTMLInputElement && document.activeElement !== localVolume) localVolume.value = String(lp.volume);
      if (localVolumeLabel && document.activeElement !== localVolume) localVolumeLabel.textContent = `${lp.volume}%`;
    }
    const seek = body.querySelector('[data-listening-seek]');
    const timeLabel = body.querySelector('[data-listening-current-time]');
    const playback = session.playback;
    if (seek && playback?.track) {
      const duration = playback.durationMs || playback.track.durationMs || 0;
      const elapsed = playback.paused ? 0 : Math.max(0, Date.now() - playback.timestampMs);
      const position = Math.max(0, Math.min(duration || MAX_TRACK_MS, playback.positionMs + elapsed));
      if (document.activeElement !== seek) {
        seek.value = String(Math.round(position / 1000) * 1000);
        if (timeLabel) timeLabel.textContent = formatTime(position);
      }
    }
    const volume = body.querySelector('[data-listening-volume]');
    const volumeLabel = body.querySelector('[data-listening-volume-label]');
    if (volume && document.activeElement !== volume) volume.value = String(session.volume);
    if (volumeLabel && document.activeElement !== volume) volumeLabel.textContent = `${session.volume}%`;
  }

  function mainHtml() {
    if (state.localOnly) return localOnlyHtml();
    if (!isDesktop()) {
      return panelMarkup({
        eyebrow: 'Desktop only',
        title: 'Open the Beast desktop app for Spotify in Beast.',
        text: 'In-app playback uses Spotify\'s official Web Playback SDK inside Beast\'s Tauri WebView on Windows x64. This browser tab can use the synthetic demo instead; it never collects Spotify credentials.',
        actions: `${actionButton({ action: 'demo', label: 'Preview demo data', className: 'btn btn-accent btn-small', iconName: 'play', focusKey: 'demo' })}${setupOpenButton()}${localOpenButton()}`,
      });
    }
    if (state.statusLoading && !state.status) {
      return panelMarkup({
        eyebrow: 'Spotify in Beast',
        title: 'Checking Spotify setup…',
        text: 'Beast is checking the local secure store and Spotify connection state.',
        quiet: true,
        actions: setupOpenButton(),
      });
    }
    if (state.statusError && !state.status) {
      return panelMarkup({
        eyebrow: 'Status unavailable',
        title: 'Beast could not read the Spotify connection.',
        text: state.statusError,
        actions: `${actionButton({ action: 'retry-status', label: 'Try again', className: 'btn btn-accent btn-small', iconName: 'refresh', focusKey: 'retry-status' })}${setupOpenButton()}`,
      });
    }
    const status = state.status;
    if (status && status.supported === false) {
      return panelMarkup({
        eyebrow: 'Unsupported platform',
        title: 'Spotify in Beast needs Windows x64.',
        text: `This build reports ${status.platform || 'an unsupported platform'}. The in-app Web Playback SDK player is supported only in Beast's Windows x64 desktop app. Demo mode still works.`,
        actions: `${actionButton({ action: 'demo', label: 'Preview demo data', className: 'btn btn-accent btn-small', iconName: 'play', focusKey: 'demo' })}${setupOpenButton()}`,
      });
    }
    if (!state.settings?.clientId) return setupNeededHtml();
    if (status && (status.authPhase === 'waiting' || status.authPhase === 'exchanging')) return authenticatingHtml();
    if (!status || !status.authorized) return notConnectedHtml();
    return connectedHtml();
  }

  function setupNeededHtml() {
    return `<article class="spotify-panel listening-setup-panel">
      <p class="eyebrow">Spotify in Beast <span class="eyebrow-slash">/</span> Setup</p>
      <h2 class="spotify-panel-title">Connect your own Spotify app.</h2>
      <p class="spotify-panel-text">Play Spotify inside Beast with the Web Playback SDK. You need the Windows x64 desktop app, Spotify Premium, and a free Spotify Developer Client ID.</p>
      <ol class="spotify-setup-steps listening-setup-steps">
        <li><strong>Create a Spotify Developer app.</strong> Open the <button type="button" class="link-btn" data-listening-external="${esc(DASHBOARD_URL)}">Spotify Developer Dashboard</button>.</li>
        <li><strong>Add this Redirect URI:</strong> <code class="listening-redirect">${esc(SPOTIFY_REDIRECT_URI)}</code> <span class="opt">Use 127.0.0.1, not localhost.</span> <button type="button" class="link-btn" data-listening-action="copy-redirect" data-focus-key="copy-redirect">Copy</button></li>
        <li><strong>Paste the Client ID.</strong> It is a 32-character identifier, not a password and not a secret. Beast uses OAuth PKCE and never asks for a Client Secret.</li>
        <li><strong>Connect Spotify.</strong> Sign in through Spotify's official page in your browser.</li>
      </ol>
      <div class="listening-setup-form">
        <label class="field" for="listening-setup-client-id">
          <span class="field-label">Spotify Client ID <span class="opt">32 letters and numbers · not a secret</span></span>
          <input id="listening-setup-client-id" type="text" maxlength="32" autocomplete="off" spellcheck="false" placeholder="Paste your 32-character Client ID" value="${esc(state.setupClientId)}" data-listening-input="setup-client-id" data-focus-key="setup-client-id" />
        </label>
        <button type="button" class="btn btn-accent btn-small" data-listening-action="save-client-id" data-focus-key="save-client-id" ${state.busy ? 'disabled' : ''}>${icon('check', 14)}Save Client ID</button>
      </div>
      ${state.setupError ? `<p class="form-error spotify-inline-error" role="alert">${icon('alert', 14)} ${esc(state.setupError)}</p>` : ''}
      ${errorHtml(state.actionError)}
      <details class="listening-privacy-details">
        <summary>Privacy and permissions</summary>
        <p>Beast requests streaming playback, playback state and control, user-read-email and user-read-private (required by Spotify's Web Playback SDK), library read and modify (Liked Songs), followed artists read, and playlist read, edit, and cover upload for playlists you own or can change. Beast does not show your email, profile details, or private listening history.</p>
        <p>Beast stores your sign-in in Windows Credential Manager. Spotify has not reviewed or approved Beast. Live Spotify features are unofficial and provided as-is. The five-user limit applies per Spotify Developer app Client ID, not to Beast overall: each app can be used by its owner plus up to five other Spotify users, and each person can create their own app. Do not resell or redistribute access. <button type="button" class="link-btn" data-listening-external="${esc(SPOTIFY_GUIDE_URL)}">Open the Spotify guide</button>.</p>
      </details>
      <div class="spotify-panel-actions">${setupOpenButton()}${localOpenButton()}${actionButton({ action: 'demo', label: 'Preview demo data', className: 'btn btn-quiet btn-small', iconName: 'play', focusKey: 'demo' })}</div>
    </article>`;
  }

  function authenticatingHtml() {
    const status = state.status;
    return panelMarkup({
      eyebrow: 'Authenticating with Spotify',
      title: 'Finish signing in with Spotify.',
      text: 'Beast opened Spotify\'s official sign-in page in your system browser. Enter your Spotify details only in that browser page. When you approve access, Beast updates here automatically.',
      extra: `<p class="listening-auth-state" role="status">${icon('clock', 14)} ${esc(status?.authMessage || 'Waiting for Spotify sign-in…')}</p>${errorHtml(state.actionError)}`,
      actions: `${actionButton({ action: 'retry-auth-status', label: 'Check status now', className: 'btn btn-outline btn-small', iconName: 'refresh', focusKey: 'retry-auth-status', disabled: state.busy })}${actionButton({ action: 'cancel-auth', label: 'Cancel sign-in', className: 'btn btn-quiet btn-small', iconName: 'close', focusKey: 'cancel-auth', disabled: state.busy })}${setupOpenButton()}`,
    });
  }

  function notConnectedHtml() {
    const status = state.status;
    const authMessage =
      status?.authPhase === 'error' || status?.authPhase === 'revoked' || status?.authPhase === 'cancelled'
        ? status.authMessage || ''
        : '';
    const alert =
      status?.authPhase === 'error' || status?.authPhase === 'revoked'
        ? `<p class="form-error spotify-inline-error" role="alert">${icon('alert', 14)} ${esc(authMessage || (status.authPhase === 'revoked' ? 'Spotify authorization expired or was revoked. Connect again.' : 'Spotify sign-in did not complete.'))}</p>`
        : authMessage
          ? `<p class="spotify-notice">${esc(authMessage)}</p>`
          : '';
    return panelMarkup({
      eyebrow: 'Not connected',
      title: 'Connect your Spotify account.',
      text: 'Your Client ID is saved. Sign in through Spotify in your browser. Beast never asks for your Spotify password.',
      extra: `${alert}${errorHtml(state.actionError)}<dl class="spotify-facts">
        <div><dt>Client ID</dt><dd>Saved (${esc(maskClientId(state.settings?.clientId || ''))})</dd></div>
        <div><dt>Player</dt><dd>Inside Beast</dd></div>
        <div><dt>Account</dt><dd>Spotify Premium required</dd></div>
      </dl>`,
      actions: `${actionButton({ action: 'connect', label: status?.authPhase === 'revoked' ? 'Reconnect Spotify' : 'Connect Spotify', className: 'btn btn-accent btn-small', iconName: 'play', focusKey: 'connect', disabled: state.busy })}${setupOpenButton()}${localOpenButton()}${actionButton({ action: 'demo', label: 'Preview demo data', className: 'btn btn-quiet btn-small', iconName: 'play', focusKey: 'demo' })}`,
    });
  }

  function connectedHtml() {
    const authWarning =
      state.status?.authPhase === 'error' && state.status?.authMessage
        ? `<p class="form-error spotify-inline-error" role="alert">${icon('alert', 14)} ${esc(state.status.authMessage)}</p>`
        : '';
    const ready = session.playerStatus === 'ready';
    return `<div class="listening-connected${ready ? ' has-player' : ''}">
      ${connectedBarHtml()}
      ${state.notice ? `<p class="spotify-notice listening-notice">${esc(state.notice)}</p>` : ''}
      ${authWarning}
      ${ready || state.localPlayer.trackId ? '' : playerAreaHtml()}
      <div class="listening-shell${ready && state.queueOpen ? '' : ' is-queue-collapsed'}">
        <div class="listening-main-column">${browseAreaHtml()}</div>
        ${ready ? queueHtml() : ''}
      </div>
      ${state.localPlayer.trackId ? localDockHtml() : ready ? playerGridHtml() : ''}
    </div>`;
  }

  function connectedBarHtml() {
    const status = session.playerStatus;
    const label =
      status === 'ready'
        ? 'In-app player ready'
        : status === 'error'
          ? 'Player needs attention'
          : status === 'not_ready'
            ? 'Player reconnecting'
            : 'Starting player';
    return `<div class="listening-bar">
      <span class="listening-status-pill${status === 'ready' ? ' is-ready' : status === 'error' ? ' is-error' : ''}"><span class="listening-dot" aria-hidden="true"></span>${esc(label)}</span>
      <span class="fine listening-bar-meta">Spotify · in-app${session.deviceId ? ` · ${esc(state.settings?.sdkDeviceName || 'beast')}` : ''}</span>
      <span class="listening-bar-actions">${setupOpenButton('Setup')}${actionButton({ action: 'disconnect', label: 'Disconnect', className: 'btn btn-quiet btn-small', iconName: 'stop', focusKey: 'disconnect', disabled: state.busy })}</span>
    </div>`;
  }

  function playerAreaHtml() {
    const status = session.playerStatus;
    if (status === 'error') return playerErrorHtml();
    if (status === 'not_ready') {
      return panelMarkup({
        eyebrow: 'Player not ready',
        title: 'Beast player is not ready.',
        text: session.playerError || 'Spotify disconnected the in-app player. Another device may be active, or the player needs to reconnect.',
        extra: `${errorHtml(state.actionError)}<p class="fine listening-auth-state">${icon('devices', 14)} Your library stays available below. Playback buttons unlock when Spotify reports the device ready.</p>`,
        actions: `${actionButton({ action: 'reconnect-player', label: 'Reconnect player', className: 'btn btn-accent btn-small', iconName: 'refresh', focusKey: 'reconnect-player', disabled: state.busy })}${setupOpenButton()}${actionButton({ action: 'disconnect', label: 'Disconnect', className: 'btn btn-quiet btn-small' })}`,
      });
    }
    if (status !== 'ready') {
      return panelMarkup({
        eyebrow: 'Connected',
        title: status === 'connecting' ? 'Starting the Beast player…' : 'Preparing Spotify in Beast…',
        text: 'Beast is connecting Spotify\'s official Web Playback SDK inside this window. Playback controls unlock when Spotify reports the device ready. You can browse your library below meanwhile.',
        quiet: true,
        extra: `${errorHtml(state.actionError)}<p class="fine listening-auth-state">${icon('clock', 14)} ${esc(state.status?.authMessage || 'Connecting to Spotify…')}</p>`,
        actions: `${setupOpenButton()}`,
      });
    }
    return playerGridHtml();
  }

  function playerErrorHtml() {
    const code = session.playerErrorCode;
    const base = {
      eyebrow: 'Player unavailable',
      title: 'Spotify playback needs attention.',
      text: session.playerError || 'Beast could not use Spotify\'s player in this WebView.',
      buttons: `${actionButton({ action: 'reconnect-player', label: 'Try again', className: 'btn btn-accent btn-small', iconName: 'refresh', focusKey: 'reconnect-player', disabled: state.busy })}${setupOpenButton()}${actionButton({ action: 'demo', label: 'Preview demo data', className: 'btn btn-quiet btn-small', iconName: 'play' })}`,
    };
    if (code === 'account_error') {
      base.eyebrow = 'Account tier';
      base.title = 'Spotify Premium is required.';
      base.text =
        session.playerError ||
        'Spotify\'s Web Playback SDK only plays for Premium accounts (mobile-only Premium is not supported). Your library may still be visible, but playback needs Premium.';
      base.buttons = `${actionButton({ action: 'reconnect-player', label: 'Try player again', className: 'btn btn-accent btn-small', iconName: 'refresh', focusKey: 'reconnect-player', disabled: state.busy })}${setupOpenButton()}${actionButton({ action: 'disconnect', label: 'Disconnect', className: 'btn btn-quiet btn-small' })}`;
    } else if (code === 'authentication_error') {
      base.eyebrow = 'Session expired';
      base.title = 'Connect Spotify again.';
      base.text = session.playerError || 'Spotify did not accept the current sign-in. Reconnect your account to keep listening in Beast.';
      base.buttons = `${actionButton({ action: 'connect', label: 'Reconnect Spotify', className: 'btn btn-accent btn-small', iconName: 'play', focusKey: 'reconnect-spotify', disabled: state.busy })}${actionButton({ action: 'reconnect-player', label: 'Try player again', className: 'btn btn-outline btn-small', iconName: 'refresh', focusKey: 'reconnect-player', disabled: state.busy })}${setupOpenButton()}`;
    } else if (code === 'rate_limited') {
      base.eyebrow = 'Slow down';
      base.title = 'Spotify asked Beast to wait.';
      base.text = session.playerError || 'Spotify rate-limited requests. Wait a moment, then try connecting the player again.';
    } else if (code === 'network_error') {
      base.eyebrow = 'Connection';
      base.title = 'Beast could not reach Spotify.';
      base.text = session.playerError || 'Check your internet connection, then try again.';
    } else if (code === 'initialization_error') {
      base.eyebrow = 'WebView playback';
      base.title = 'In-app playback is unavailable here.';
      base.text =
        session.playerError ||
        'Beast could not start Spotify playback in this WebView. Protected media or DRM may be unavailable on this PC.';
    }
    return panelMarkup({
      ...base,
      actions: base.buttons,
      extra: `${errorHtml(state.actionError)}<p class="fine listening-auth-state">${icon('devices', 14)} You can still search and browse Spotify below. Playback stays unavailable until the player starts.</p>`,
    });
  }

  function playerGridHtml() {
    const playback = session.playback;
    const track = playback?.track || null;
    const hasTrack = Boolean(track);
    const playing = hasTrack && playback?.paused === false;
    const durationMs = playback?.durationMs || track?.durationMs || 0;
    const positionMs = playback ? Math.min(durationMs || MAX_TRACK_MS, Math.max(0, playback.positionMs)) : 0;
    const volume = session.volume;
    const shuffle = playback?.shuffle === true;
    const repeat = playback?.repeat || 'off';
    const canOptions = hasTrack && Boolean(playback) && !state.busy;
    const artists = track ? artistNames(track.artists) || 'Unknown artist' : '';
    const banner = session.playbackError
      ? `<div class="spotify-inactive-banner listening-alert-banner" role="alert">${icon('alert', 15)}<span>${esc(session.playbackError)}</span><button type="button" class="link-btn" data-listening-action="dismiss-playback-error" data-focus-key="dismiss-playback-error">Dismiss</button></div>`
      : '';
    const art = track
      ? artMarkup({ imageUrl: track.imageUrl, title: track.title, toneKey: track.uri || track.title })
      : `<span class="spotify-art spotify-art--art spotify-art--tone-0" aria-hidden="true">${icon('music', 22)}</span>`;
    const queueLabel = state.queueOpen ? 'Collapse queue' : 'Show queue';
    return `${banner}
    <div class="spotify-player listening-player listening-dock" role="region" aria-label="Player">
      <div class="listening-dock-row">
        <div class="spotify-now listening-dock-now">
          <div class="spotify-now-top" data-listen-context="now-playing" tabindex="0" aria-haspopup="menu" title="Right-click or press Shift+F10 for track actions">
            ${art}
            <div class="spotify-meta">
              <p class="eyebrow">${hasTrack ? (playing ? 'Playing now' : 'Paused') : 'Ready'} <span class="eyebrow-slash">/</span> Spotify</p>
              <h2 class="spotify-track-title">${esc(track?.title || 'Nothing playing yet')}</h2>
              <p class="spotify-track-sub">${hasTrack ? esc(artists) : 'Choose a song to play.'}</p>
            </div>
          </div>
        </div>
        <div class="listening-dock-controls">
          <div class="spotify-transport" role="group" aria-label="Playback controls">
            ${iconButton({ action: 'previous', iconName: 'skipPrev', label: 'Previous track', disabled: !hasTrack || state.busy, className: 'spotify-ctl listening-ctl-small', focusKey: 'previous' })}
            <button type="button" class="spotify-ctl spotify-ctl--primary listening-ctl-primary" data-listening-action="${playing ? 'pause' : 'resume'}" data-focus-key="play-pause" aria-label="${playing ? 'Pause' : 'Play'}" title="${playing ? 'Pause' : 'Play'}" ${!hasTrack || state.busy ? 'disabled' : ''}>${icon(playing ? 'pause' : 'play', 20)}</button>
            ${iconButton({ action: 'next', iconName: 'skipNext', label: 'Next track', disabled: !hasTrack || state.busy, className: 'spotify-ctl listening-ctl-small', focusKey: 'next' })}
          </div>
          <div class="spotify-progress">
            <span class="spotify-time" data-listening-current-time>${formatTime(positionMs)}</span>
            <input type="range" class="spotify-range" min="0" max="${Math.max(1000, durationMs || 0)}" step="1000" value="${Math.round(positionMs / 1000) * 1000}" data-listening-seek data-focus-key="seek" aria-label="Seek position" ${hasTrack && durationMs > 0 ? '' : 'disabled'} />
            <span class="spotify-time">${formatTime(durationMs)}</span>
          </div>
        </div>
        <div class="listening-dock-side">
          <div class="listening-dock-actions">
            ${iconButton({ action: 'toggle-shuffle', iconName: 'shuffle', label: `Shuffle: ${shuffle ? 'on' : 'off'}`, disabled: !canOptions, className: `spotify-toggle listening-icon-toggle${shuffle ? ' is-on' : ''}`, focusKey: 'shuffle', attrs: `aria-pressed="${shuffle}"` })}
            ${iconButton({ action: 'cycle-repeat', iconName: 'repeat', label: `Repeat: ${repeatLabel(repeat)}`, disabled: !canOptions, className: `spotify-toggle listening-icon-toggle${repeat !== 'off' ? ' is-on' : ''}`, focusKey: 'repeat' })}
            ${iconButton({ action: 'toggle-queue', iconName: 'list', label: queueLabel, disabled: false, className: `spotify-toggle listening-icon-toggle${state.queueOpen ? ' is-on' : ''}`, focusKey: 'toggle-queue', attrs: `aria-expanded="${state.queueOpen}"` })}
            ${track?.url ? externalIconButton(track.url, 'Open current track in Spotify', 'open-current') : ''}
          </div>
          <label class="spotify-volume">
            <span class="sr-only">Volume</span>
            ${icon('volume', 15)}
            <input type="range" class="spotify-range" min="0" max="100" step="1" value="${volume}" data-listening-volume data-focus-key="volume" aria-label="Volume" />
            <span class="fine" data-listening-volume-label>${volume}%</span>
          </label>
          <button type="button" class="listening-device" data-action="open-settings" data-settings-section="spotify" title="Spotify output and player settings">${icon('devices', 14)}<span>Beast WebView</span></button>
        </div>
      </div>
      ${errorHtml(state.actionError)}
    </div>`;
  }

  function queueHtml() {
    const items = state.queue.items.slice(0, 25);
    let spotifyContent = '';
    if (state.queue.loading && !items.length) {
      spotifyContent = '<p class="spotify-queue-empty">Loading Spotify queue…</p>';
    } else if (state.queue.error) {
      spotifyContent = `<p class="form-error spotify-inline-error" role="alert">${icon('alert', 14)} ${esc(state.queue.error.message)}</p><button type="button" class="btn btn-outline btn-small" data-listening-action="queue-refresh" data-focus-key="queue-retry" ${state.queue.loading ? 'disabled' : ''}>Try again</button>`;
    } else if (!items.length) {
      spotifyContent = `<p class="spotify-queue-empty">${session.playback?.track ? 'No Spotify tracks are queued after this one.' : 'Spotify queue items appear here while something is playing.'}</p>`;
    } else {
      spotifyContent = `<ol class="spotify-queue-list">${items
        .map(
          (track, index) => `<li class="spotify-queue-item">
            ${artMarkup({ imageUrl: track.imageUrl || track.album?.imageUrl || '', title: track.title, toneKey: track.uri || String(index) })}
            <span class="spotify-queue-copy">
              <strong>${esc(track.title)}</strong>
              <small>${esc([artistNames(track.artists), track.album?.title].filter(Boolean).join(' · ') || 'Spotify')}</small>
            </span>
          </li>`
        )
        .join('')}</ol>`;
    }
    const beastItems = state.beastQueue;
    const beastContent = beastItems.length
      ? `<ol class="spotify-queue-list">${beastItems
          .map((track, index) => {
            const queueId = track.queueId || track.uri || String(index);
            const attrs = `data-listening-id="${esc(queueId)}"`;
            return `<li class="spotify-queue-item beast-queue-item" data-queue-id="${esc(queueId)}">
              ${artMarkup({ imageUrl: track.imageUrl || '', title: track.title, toneKey: track.uri || String(index) })}
              <span class="spotify-queue-copy">
                <strong>${esc(track.title || 'Untitled track')}</strong>
                <small>${esc(artistNames(track.artists) || 'Spotify')}</small>
              </span>
              <span class="listening-queue-actions">
                ${iconButton({ action: 'beast-queue-play', iconName: 'play', label: `Play ${track.title || 'track'} from Beast queue`, className: 'listening-icon-btn listening-queue-btn', focusKey: `beast-play-${index}`, attrs })}
                ${iconButton({ action: 'beast-queue-up', iconName: 'chevronUp', label: `Move ${track.title || 'track'} up`, disabled: index === 0, className: 'listening-icon-btn listening-queue-btn', focusKey: `beast-up-${index}`, attrs })}
                ${iconButton({ action: 'beast-queue-down', iconName: 'chevronDown', label: `Move ${track.title || 'track'} down`, disabled: index === beastItems.length - 1, className: 'listening-icon-btn listening-queue-btn', focusKey: `beast-down-${index}`, attrs })}
                ${iconButton({ action: 'beast-queue-remove', iconName: 'close', label: `Remove ${track.title || 'track'} from Beast queue`, className: 'listening-icon-btn listening-queue-btn', focusKey: `beast-remove-${index}`, attrs })}
              </span>
            </li>`;
          })
          .join('')}</ol>`
      : '<p class="spotify-queue-empty">Add songs to build your own Beast queue.</p>';
    return `<aside class="spotify-queue listening-queue-panel" aria-label="Queue">
      <div class="spotify-queue-head">
        <p class="eyebrow">Queue</p>
        <div class="listening-queue-head-actions">
          <button type="button" class="link-btn" data-listening-action="queue-refresh" data-focus-key="queue-refresh" title="Refresh Spotify queue" ${state.queue.loading || !playerReady() ? 'disabled' : ''}>${icon('refresh', 13)} Refresh</button>
          <button type="button" class="link-btn" data-listening-action="toggle-queue" data-focus-key="queue-collapse" title="Collapse queue" aria-label="Collapse queue">${icon('close', 14)}</button>
        </div>
      </div>
      <section class="listening-queue-section" aria-label="Beast queue">
        <div class="listening-queue-subhead"><h3>Beast queue</h3><span class="fine">Plays in Beast order</span>${beastItems.length ? '<button type="button" class="link-btn" data-listening-action="beast-queue-clear" data-focus-key="beast-queue-clear" title="Clear Beast queue">Clear</button>' : ''}</div>
        ${beastContent}
      </section>
      <section class="listening-queue-section" aria-label="Spotify queue">
        <div class="listening-queue-subhead"><h3>Spotify queue</h3><span class="fine">Read-only</span></div>
        ${spotifyContent}
        <details class="spotify-queue-help"><summary>Spotify queue limits</summary><p>Spotify lets Beast add tracks to the queue. Its API does not allow removing or reordering queued items. Use the Beast queue above to put tracks in your own order.</p></details>
      </section>
    </aside>`;
  }

  function browseAreaHtml() {
    const section = state.detail ? 'home' : state.section;
    const headings = {
      home: ['Home', 'Your music, ready to play'],
      search: ['Search', 'Find something to play'],
      library: ['Library', 'Your Spotify library'],
      local: ['Local files', 'Your music on this PC'],
    };
    const navItems = [
      ['home', 'Home', 'home'],
      ['search', 'Search', 'search'],
      ['library', 'Library', 'library'],
      ['local', 'Local files', 'folder'],
    ];
    const nav = navItems
      .map(
        ([id, label, iconName]) =>
          `<button type="button" class="listening-nav-btn${section === id && !state.detail ? ' is-active' : ''}" data-listening-action="nav" data-listening-section="${id}" data-focus-key="nav-${id}" ${section === id && !state.detail ? 'aria-current="page"' : ''}>${icon(iconName, 15)}${esc(label)}</button>`
      )
      .join('');
    const [eyebrow, title] = state.detail
      ? [state.detail.type, state.detail.title || `Open ${state.detail.type}`]
      : headings[state.section] || headings.home;
    let content = '';
    if (state.detail) content = detailHtml();
    else if (state.section === 'search') content = searchSectionHtml();
    else if (state.section === 'library') content = libraryHtml();
    else if (state.section === 'local') content = localSectionHtml();
    else content = homeHtml();
    return `<section class="listening-browse" aria-labelledby="listening-browse-title">
      <div class="listening-nav-row">
        <nav class="listening-nav" aria-label="Listening sections">${nav}</nav>
        <form class="listening-search" data-listening-form="search" role="search">
          ${icon('search', 16)}
          <input id="listening-search-input" type="search" maxlength="160" autocomplete="off" spellcheck="false" placeholder="Search Spotify" aria-label="Search Spotify" value="${esc(state.search.query)}" data-listening-input="search" data-focus-key="search-input" />
          <button type="button" class="btn btn-quiet btn-small" data-listening-action="search-clear" data-focus-key="search-clear" aria-label="Clear search" ${state.search.query ? '' : 'hidden'}>Clear</button>
          <button type="submit" class="btn btn-accent btn-small" data-focus-key="search-submit">${icon('search', 14)}Search</button>
        </form>
      </div>
      <div class="listening-browse-head">
        <div>
          <p class="eyebrow">${esc(eyebrow)} <span class="eyebrow-slash">/</span> Spotify</p>
          <h2 class="listening-browse-title" id="listening-browse-title">${esc(title)}</h2>
        </div>
      </div>
      ${content}
    </section>`;
  }

  function homeHtml() {
    const entry = state.library.playlists;
    const tiles = [
      ['search', 'Search', 'search', 'Find songs, albums, and artists'],
      ['tracks', 'Saved songs', 'music', 'Songs you saved'],
      ['playlists', 'Playlists', 'list', 'Playlists you own or follow'],
      ['albums', 'Albums', 'disc', 'Albums you saved'],
      ['artists', 'Artists', 'mic', 'Artists you follow'],
    ];
    const tileHtml = tiles
      .map(([id, label, iconName, hint]) => {
        const isSearch = id === 'search';
        const attrs = isSearch
          ? `data-listening-action="nav" data-listening-section="search"`
          : `data-listening-action="tab" data-listening-tab="${id}"`;
        return `<button type="button" class="listening-tile" ${attrs} data-focus-key="home-tile-${id}">${icon(iconName, 18)}<span><strong>${esc(label)}</strong><small>${esc(hint)}</small></span></button>`;
      })
      .join('');
    let playlists = '';
    if (entry.loading && !entry.items.length) {
      playlists = `<p class="listening-muted loading-line">${icon('refresh', 14)} Loading playlists…</p>`;
    } else if (entry.error) {
      playlists = `<div class="listening-inline-panel" role="alert">${icon('alert', 16)}<div><strong>Playlists did not load.</strong><p>${esc(entry.error.message)}</p></div><div class="listening-inline-actions"><button type="button" class="btn btn-outline btn-small" data-listening-action="library-refresh" data-focus-key="home-playlists-retry">Try again</button></div></div>`;
    } else if (entry.items.length) {
      playlists = collectionGridHtml('playlist', orderPlaylistsWithPins(entry.items).slice(0, 8));
    } else if (entry.loaded) {
      playlists = `<div class="listening-empty"><p class="listening-muted">No Spotify playlists yet. Search for music or open your library.</p></div>`;
    }
    return `<div class="listening-home">
      <div class="listening-tile-grid">${tileHtml}</div>
      <section class="listening-home-section" aria-label="Your playlists">
        <div class="listening-result-head"><h3>Your playlists</h3>${entry.items.length ? `<button type="button" class="link-btn" data-listening-action="nav" data-listening-section="library" data-focus-key="home-open-library">Open library</button>` : ''}</div>
        ${playlists}
      </section>
    </div>`;
  }

  function searchSectionHtml() {
    if (!state.search.submitted && !state.search.loading && !state.search.error && !state.search.data) {
      return `<div class="listening-empty"><p class="eyebrow">Search</p><h3>What do you want to hear?</h3><p class="spotify-panel-text">Search Spotify for songs, albums, artists, or playlists.</p></div>`;
    }
    return searchHtml();
  }

  function libraryHtml() {
    const kind = state.libraryKind;
    const tabs = LIBRARY_TABS.map(
      ([id, label]) =>
        `<button type="button" role="tab" class="listening-tab${kind === id ? ' is-active' : ''}" aria-selected="${kind === id}" data-listening-action="tab" data-listening-tab="${id}" data-focus-key="tab-${id}">${label}</button>`
    ).join('');
    const refreshDisabled = state.library[kind].loading || state.busy;
    return `<div class="listening-tabs-row">
        <div class="listening-tabs" role="tablist" aria-label="Your Spotify library">${tabs}</div>
        <button type="button" class="btn btn-quiet btn-small" data-listening-action="library-refresh" data-focus-key="library-refresh" ${refreshDisabled ? 'disabled' : ''}>${icon('refresh', 13)}Refresh</button>
      </div>
      <div class="listening-results" role="tabpanel">${libraryBodyHtml(kind, state.library[kind])}</div>`;
  }

  function libraryBodyHtml(kind, entry) {
    const label = LIBRARY_TABS.find(([id]) => id === kind)?.[1]?.toLowerCase() || 'library';
    if (entry.loading && !entry.items.length) {
      return `<p class="listening-muted loading-line">${icon('refresh', 14)} Loading your ${esc(label)} from Spotify…</p>`;
    }
    if (entry.error) {
      const scopeHint = entry.error.code === 'scope_missing' ? setupOpenButton('Open Listening setup') : '';
      return `<div class="listening-inline-panel" role="alert">${icon('alert', 16)}<div><strong>Spotify could not load your ${esc(label)}.</strong><p>${esc(entry.error.message)}</p></div><div class="listening-inline-actions"><button type="button" class="btn btn-outline btn-small" data-listening-action="library-refresh" data-focus-key="library-retry" ${entry.loading ? 'disabled' : ''}>Try again</button>${scopeHint}</div></div>`;
    }
    if (!entry.loaded) {
      return `<p class="listening-muted loading-line">${icon('refresh', 14)} Loading your ${esc(label)} from Spotify…</p>`;
    }
    if (!entry.items.length) {
      const emptyCopy = {
        playlists: 'No playlists were returned for this Spotify account. Playlists you create or follow appear here.',
        tracks: 'No saved songs were returned for this Spotify account. Save songs in Spotify or search for something to play.',
        albums: 'No saved albums were returned for this Spotify account. Save albums in Spotify or search for one.',
        artists: 'No followed artists were returned for this Spotify account. Follow artists in Spotify or search for one.',
      }[kind];
      return `<div class="listening-empty"><p class="eyebrow">Your library</p><h3>Nothing here yet.</h3><p class="spotify-panel-text">${esc(emptyCopy)}</p><div class="listening-empty-actions"><button type="button" class="btn btn-outline btn-small" data-listening-action="library-refresh" data-focus-key="library-refresh-empty">${icon('refresh', 13)}Refresh</button>${setupOpenButton()}</div></div>`;
    }
    let content = '';
    if (kind === 'tracks') content = trackListHtml(entry.items, { contextUri: '', numbered: false });
    else {
      const items = kind === 'playlists' ? orderPlaylistsWithPins(entry.items) : entry.items;
      content = collectionGridHtml(kind === 'playlists' ? 'playlist' : kind === 'albums' ? 'album' : 'artist', items);
    }
    const footer = entry.loading
      ? `<p class="listening-muted loading-line">${icon('refresh', 13)} Loading more…</p>`
      : entry.nextOffset !== null && entry.nextOffset !== undefined
        ? `<div class="listening-more"><button type="button" class="btn btn-outline btn-small" data-listening-action="library-more" data-focus-key="library-more">Load more ${esc(label)}</button><span class="fine">Showing ${entry.items.length} of ${entry.total}</span></div>`
        : `<p class="fine listening-count">Showing ${entry.items.length} of ${entry.total} ${esc(label)} from your Spotify library${kind === 'artists' && entry.total > entry.items.length ? ' · first page only' : ''}.</p>`;
    return `${content}${footer}`;
  }

  function collectionGridHtml(type, items) {
    const cards = items
      .map((item) => {
        const isArtist = type === 'artist';
        const title = isArtist ? item.name || 'Unknown artist' : item.title || 'Untitled';
        let subtitle = '';
        let description = '';
        if (type === 'playlist') {
          subtitle = [item.ownerName || 'Spotify', countLabel(item.trackCount, 'track')].join(' · ');
          description = item.description || '';
        } else if (type === 'album') {
          const year = typeof item.releaseDate === 'string' ? item.releaseDate.slice(0, 4) : '';
          subtitle = [artistNames(item.artists), year, item.totalTracks ? countLabel(item.totalTracks, 'track') : ''].filter(Boolean).join(' · ') || 'Album';
        } else {
          subtitle = [Array.isArray(item.genres) ? item.genres.slice(0, 2).join(', ') : '', item.followers ? `${formatCount(item.followers)} followers` : ''].filter(Boolean).join(' · ') || 'Artist';
        }
        const kicker = type === 'playlist' ? 'Playlist' : type === 'album' ? 'Album' : 'Artist';
        const pinned = type === 'playlist' && isPlaylistPinned(item.id);
        const contextAttrs = type === 'playlist' ? ` data-listen-context="playlist" data-listen-playlist="${playlistContextPayload(item)}"` : '';
        return `<article class="listening-card${pinned ? ' is-pinned' : ''}"${contextAttrs}>
          <button type="button" class="listening-card-hit" data-listening-action="open-detail" data-listening-type="${type}" data-listening-id="${esc(item.id)}" data-listening-title="${esc(title)}" data-focus-key="card-${type}-${esc(item.id)}" aria-label="Open ${type} ${esc(title)}">
            ${artMarkup({ imageUrl: item.imageUrl, title, toneKey: item.uri || item.id })}
            <span class="listening-card-copy">
              <span class="listening-card-kicker">${kicker}${pinned ? `<span class="listening-pin-badge">${icon('pin', 10)}Pinned</span>` : ''}</span>
              <strong class="listening-card-title">${esc(title)}</strong>
              <small class="listening-card-meta">${esc(subtitle)}</small>
              ${description ? `<small class="listening-card-desc">${esc(description)}</small>` : ''}
            </span>
          </button>
          <div class="listening-card-foot">${externalButton(item.url, 'Open in Spotify', 'link-btn listening-card-link', 'external', `card-open-${type}-${esc(item.id)}`)}</div>
        </article>`;
      })
      .join('');
    return `<div class="listening-card-grid">${cards}</div>`;
  }

  function trackListHtml(tracks, { contextUri = '', numbered = false } = {}) {
    return `<ol class="listening-track-list">${tracks.map((track, index) => trackRowHtml(track, { index, contextUri, numbered })).join('')}</ol>`;
  }

  function trackRowHtml(track, { index, contextUri, numbered, playlistId = '' }) {
    const title = track.title || 'Untitled track';
    const subtitle = [artistNames(track.artists), track.album?.title].filter(Boolean).join(' · ') || 'Spotify';
    const canPlay = playerReady() && !state.busy;
    const playAttrs = contextUri
      ? `data-listening-uri="${esc(contextUri)}" data-listening-offset="${esc(track.uri)}" data-listening-action="play-context"`
      : `data-listening-uri="${esc(track.uri)}" data-listening-action="play-track"`;
    const playDisabled = !canPlay || !(contextUri || track.uri) ? 'disabled' : '';
    const titleAttr = canPlay ? `Play ${title}` : 'Player must be ready to play';
    const queueDisabled = canPlay && track.uri ? '' : 'disabled';
    const queueTitle = canPlay ? `Add ${title} to Spotify queue` : 'Player must be ready to add to queue';
    const beastTitle = canPlay ? `Add ${title} to Beast queue` : 'Player must be ready to add to Beast queue';
    return `<li class="listening-track" data-listen-context="track" data-listen-track="${trackContextPayload(track)}" data-listen-context-uri="${esc(contextUri || '')}" data-listen-playlist-id="${esc(playlistId || '')}" title="Double-click to play">
      <span class="listening-track-index" aria-hidden="true">${numbered ? index + 1 : icon('music', 14)}</span>
      ${artMarkup({ imageUrl: track.imageUrl || track.album?.imageUrl || '', title, toneKey: track.uri || String(index) })}
      <span class="listening-track-copy">
        <strong>${esc(title)}</strong>
        <small>${esc(subtitle)}</small>
      </span>
      <span class="listening-track-time">${formatTime(track.durationMs)}</span>
      <span class="listening-track-actions">
        <button type="button" class="listening-icon-btn" ${playAttrs} data-focus-key="play-${esc(track.id)}-${index}" aria-label="${esc(titleAttr)}" title="${esc(titleAttr)}" ${playDisabled}>${icon('play', 15)}</button>
        <button type="button" class="listening-icon-btn" data-listening-action="queue-add" data-listening-uri="${esc(track.uri)}" data-focus-key="queue-${esc(track.id)}-${index}" aria-label="${esc(queueTitle)}" title="${esc(queueTitle)}" ${queueDisabled}>${icon('plus', 15)}</button>
        <button type="button" class="listening-icon-btn" data-listening-action="beast-queue-add" data-listening-track="${trackPayload(track)}" data-focus-key="beast-queue-${esc(track.id)}-${index}" aria-label="${esc(beastTitle)}" title="${esc(beastTitle)}" ${queueDisabled}>${icon('list', 15)}</button>
        ${externalIconButton(track.url, `Open ${title} in Spotify`, `open-${esc(track.id)}-${index}`)}
      </span>
    </li>`;
  }

  function searchHtml() {
    const search = state.search;
    if (search.loading) {
      return `<div class="listening-results" role="status"><p class="listening-muted loading-line">${icon('refresh', 14)} Searching Spotify for “${esc(search.submitted)}”…</p></div>`;
    }
    if (search.error) {
      const scopeHint = search.error.code === 'scope_missing' ? setupOpenButton('Open Listening setup') : '';
      return `<div class="listening-results"><div class="listening-inline-panel" role="alert">${icon('alert', 16)}<div><strong>Spotify search failed.</strong><p>${esc(search.error.message)}</p></div><div class="listening-inline-actions"><button type="button" class="btn btn-outline btn-small" data-listening-action="search-retry" data-focus-key="search-retry">Try again</button>${scopeHint}</div></div></div>`;
    }
    const data = search.data;
    if (!data) return '';
    const total = data.tracks.length + data.albums.length + data.artists.length + data.playlists.length;
    if (!total) {
      return `<div class="listening-results"><div class="listening-empty"><p class="eyebrow">Search</p><h3>No results for “${esc(search.submitted)}”.</h3><p class="spotify-panel-text">Try a different spelling or a simpler song, album, artist, or playlist name.</p><div class="listening-empty-actions"><button type="button" class="btn btn-outline btn-small" data-listening-action="search-clear" data-focus-key="search-clear-empty">Back to your library</button></div></div></div>`;
    }
    const sections = [];
    if (data.tracks.length) {
      sections.push(`<section class="listening-result-section"><div class="listening-result-head"><h3>Songs</h3><span class="fine">${data.tracks.length} shown</span></div>${trackListHtml(data.tracks, { contextUri: '', numbered: false })}</section>`);
    }
    if (data.artists.length) {
      sections.push(`<section class="listening-result-section"><div class="listening-result-head"><h3>Artists</h3><span class="fine">${data.artists.length} shown</span></div>${collectionGridHtml('artist', data.artists)}</section>`);
    }
    if (data.albums.length) {
      sections.push(`<section class="listening-result-section"><div class="listening-result-head"><h3>Albums</h3><span class="fine">${data.albums.length} shown</span></div>${collectionGridHtml('album', data.albums)}</section>`);
    }
    if (data.playlists.length) {
      sections.push(`<section class="listening-result-section"><div class="listening-result-head"><h3>Playlists</h3><span class="fine">${data.playlists.length} shown</span></div>${collectionGridHtml('playlist', data.playlists)}</section>`);
    }
    return `<div class="listening-results">
      <p class="listening-results-lede">Results for <strong>“${esc(search.submitted)}”</strong>. Spotify's current Web API limit is 10 items per type.</p>
      ${sections.join('')}
    </div>`;
  }

  function detailBackButton() {
    return `<button type="button" class="btn btn-quiet btn-small listening-back" data-listening-action="back-to-browse" data-focus-key="detail-back">${icon('arrowLeft', 14)}Back</button>`;
  }

  function detailHtml() {
    const detail = state.detail;
    if (!detail) return '';
    const back = detailBackButton();
    if (detail.loading) {
      return `<div class="listening-results listening-detail">${back}<p class="listening-muted loading-line">${icon('refresh', 14)} Loading ${esc(detail.type)} from Spotify…</p></div>`;
    }
    if (detail.error) {
      const restricted = detail.error.code === 'playlist_restricted';
      const title = restricted ? 'Spotify does not share this playlist\'s tracks.' : `Beast could not open this ${detail.type}.`;
      const showRetry = !restricted && detail.error.code !== 'not_found';
      return `<div class="listening-results listening-detail">${back}
        <article class="spotify-panel listening-detail-error">
          <p class="eyebrow">${esc(detail.type)} <span class="eyebrow-slash">/</span> Unavailable</p>
          <h2 class="spotify-panel-title">${esc(title)}</h2>
          <p class="spotify-panel-text">${esc(detail.error.message || 'Try again, or open this item in Spotify.')}</p>
          <div class="spotify-panel-actions">
            ${showRetry ? actionButton({ action: 'detail-retry', label: 'Try again', className: 'btn btn-accent btn-small', iconName: 'refresh', focusKey: 'detail-retry', disabled: state.busy }) : ''}
            ${externalButton(detail.fallbackUrl, 'Open in Spotify', 'btn btn-outline btn-small', 'external', 'detail-open-error')}
            ${setupOpenButton()}
          </div>
        </article>
      </div>`;
    }
    const data = detail.data;
    if (!data) return '';
    if (detail.type === 'artist') {
      const artist = data.artist;
      if (!artist) return '';
      const meta = [Array.isArray(artist.genres) ? artist.genres.slice(0, 3).join(', ') : '', artist.followers ? `${formatCount(artist.followers)} followers` : ''].filter(Boolean).join(' · ') || 'Artist on Spotify';
      return `<div class="listening-results listening-detail">${back}
        <article class="listening-detail-hero">
          ${artMarkup({ imageUrl: artist.imageUrl, title: artist.name, toneKey: artist.id, large: true })}
          <div class="listening-detail-copy">
            <p class="eyebrow">Artist <span class="eyebrow-slash">/</span> Spotify provider</p>
            <h2 class="listening-detail-title">${esc(artist.name || 'Unknown artist')}</h2>
            <p class="spotify-track-sub">${esc(meta)}</p>
            <div class="spotify-meta-actions">${externalButton(artist.url, 'Open in Spotify', 'btn btn-outline btn-small', 'external', 'artist-open')}</div>
          </div>
        </article>
        <p class="spotify-panel-text listening-artist-note">Top tracks and related artist lists are not available through Spotify's current Web API access for this app. Open this artist in Spotify to explore their music. Songs and albums you search for or save in your library can still be played in Beast.</p>
      </div>`;
    }
    const meta = detail.type === 'playlist' ? data.playlist : data.album;
    if (!meta) return '';
    const tracks = Array.isArray(data.tracks) ? data.tracks : [];
    const title = meta.title || detail.title || `Untitled ${detail.type}`;
    const subtitle =
      detail.type === 'playlist'
        ? [meta.ownerName || 'Spotify', countLabel(meta.trackCount, 'track'), meta.collaborative ? 'Collaborative' : ''].filter(Boolean).join(' · ')
        : [artistNames(meta.artists), typeof meta.releaseDate === 'string' ? meta.releaseDate.slice(0, 4) : '', countLabel(meta.totalTracks || data.total, 'track')].filter(Boolean).join(' · ');
    const canPlay = playerReady() && !state.busy && tracks.length > 0 && Boolean(meta.uri);
    const openUrl = meta.url || detail.fallbackUrl;
    const loadMore =
      detail.loadingMore
        ? `<p class="listening-muted loading-line">${icon('refresh', 14)} Loading more tracks…</p>`
        : data.nextOffset !== null && data.nextOffset !== undefined
          ? `<div class="listening-more"><button type="button" class="btn btn-outline btn-small" data-listening-action="detail-more" data-focus-key="detail-more">Load more tracks</button><span class="fine">Showing ${tracks.length} of ${data.total}</span></div>`
          : data.total > tracks.length
            ? `<p class="fine listening-count">Showing ${tracks.length} of ${data.total} items. Open in Spotify for the rest.</p>`
            : '';
    const heroContextAttrs = detail.type === 'playlist' ? ` data-listen-context="playlist" data-listen-playlist="${playlistContextPayload(meta)}"` : '';
    return `<div class="listening-results listening-detail">${back}
      <article class="listening-detail-hero"${heroContextAttrs}>
        ${artMarkup({ imageUrl: meta.imageUrl, title, toneKey: meta.id, large: true })}
        <div class="listening-detail-copy">
          <p class="eyebrow">${detail.type === 'playlist' ? 'Playlist' : 'Album'} <span class="eyebrow-slash">/</span> Spotify provider</p>
          <h2 class="listening-detail-title">${esc(title)}</h2>
          <p class="spotify-track-sub">${esc(subtitle)}</p>
          ${meta.description ? `<p class="listening-detail-desc">${esc(meta.description)}</p>` : ''}
          <div class="spotify-meta-actions">
            <button type="button" class="btn btn-accent btn-small" data-listening-action="play-context" data-listening-uri="${esc(meta.uri || '')}" data-focus-key="detail-play-all" ${canPlay ? '' : 'disabled'}>${icon('play', 14)}Play ${detail.type === 'playlist' ? 'playlist' : 'album'}</button>
            ${detail.type === 'playlist' ? `<button type="button" class="btn btn-outline btn-small" data-listening-action="edit-playlist" data-listening-playlist="${playlistContextPayload(meta)}" data-focus-key="detail-edit-playlist" ${state.status?.authorized && !state.busy ? '' : 'disabled'}>${icon('pencil', 14)}Edit details</button>` : ''}
            ${externalButton(openUrl, 'Open in Spotify', 'btn btn-outline btn-small', 'external', 'detail-open')}
            <button type="button" class="btn btn-quiet btn-small" data-listening-action="detail-refresh" data-focus-key="detail-refresh" ${state.busy || detail.loading ? 'disabled' : ''}>${icon('refresh', 13)}Refresh</button>
          </div>
        </div>
      </article>
      ${detail.type === 'playlist' ? '<p class="fine listening-count">Playlist tracks come from Spotify and are available only for playlists you own or collaborate on.</p>' : ''}
      ${tracks.length ? `<ol class="listening-track-list listening-detail-tracks">${tracks.map((track, index) => trackRowHtml(track, { index, contextUri: meta.uri, numbered: true, playlistId: detail.type === 'playlist' ? meta.id : '' })).join('')}</ol>` : `<div class="listening-empty"><h3>No playable tracks returned.</h3><p class="spotify-panel-text">Spotify returned no tracks Beast can show here. The ${detail.type} may be empty, or it may contain episodes or unavailable items.</p></div>`}
      ${loadMore}
    </div>`;
  }

  function localCoverMarkup(track) {
    if (track.hasCover && track.coverUrl) {
      const position = Number.isFinite(Number(track.coverPosition)) ? Number(track.coverPosition) : 50;
      return `<span class="spotify-art spotify-art--remote listening-local-cover"><img class="spotify-cover" src="${esc(track.coverUrl)}" alt="" referrerpolicy="no-referrer" loading="lazy" style="object-position:50% ${position}%" />${icon('music', 22, 'spotify-art-fallback')}</span>`;
    }
    return artMarkup({ imageUrl: '', title: track.title, toneKey: track.id });
  }

  function localArtEditorHtml(track) {
    const edit = state.localArtEdit;
    if (!edit || edit.id !== track.id) return '';
    const preview = edit.sourceDataUrl
      ? `<img src="${esc(edit.sourceDataUrl)}" class="listening-local-art-preview" data-local-cover-preview alt="" style="object-position:50% ${edit.position}%" />`
      : `<span class="listening-local-art-preview listening-local-art-empty" aria-hidden="true">${icon('image', 24)}</span>`;
    return `<li class="listening-local-art-editor">
      <div class="listening-local-art-preview-wrap">${preview}</div>
      <div class="listening-local-art-controls">
        <strong>Artwork for ${esc(track.title)}</strong>
        <label class="field listening-local-art-file">
          <span class="field-label">Choose an image <span class="opt">PNG, JPEG, or WebP</span></span>
          <input id="listening-local-cover-file-${esc(track.id)}" type="file" accept="image/png,image/jpeg,image/webp" data-listening-input="local-cover-file" data-focus-key="local-cover-file-${esc(track.id)}" />
        </label>
        <label class="spotify-volume listening-local-art-position">
          <span class="sr-only">Vertical artwork position</span>
          <input type="range" class="spotify-range" min="0" max="100" step="1" value="${edit.position}" data-listening-range="local-cover-position" data-focus-key="local-cover-position-${esc(track.id)}" aria-label="Vertical artwork position" />
          <span class="fine" data-local-cover-position-label>${edit.position}%</span>
        </label>
        ${edit.error ? `<p class="form-error spotify-inline-error" role="alert">${icon('alert', 14)} ${esc(edit.error)}</p>` : ''}
        <div class="listening-local-art-actions">
          <button type="button" class="btn btn-accent btn-small" data-listening-action="local-cover-save" data-focus-key="local-cover-save-${esc(track.id)}" ${edit.sourceDataUrl ? '' : 'disabled'}>${icon('check', 14)}Save artwork</button>
          <button type="button" class="btn btn-quiet btn-small" data-listening-action="local-cover-cancel" data-focus-key="local-cover-cancel-${esc(track.id)}">Cancel</button>
        </div>
        <span class="fine">Saved inside Beast. Original audio and tags stay unchanged.</span>
      </div>
    </li>`;
  }

  function localTrackRowHtml(track, isCurrent) {
    const playing = isCurrent && state.localPlayer.playing;
    const subtitle = [track.artist || 'Unknown artist', track.album].filter(Boolean).join(' · ');
    const playLabel = `${playing ? 'Pause' : 'Play'} ${track.title || 'local track'}`;
    return `<li class="listening-track listening-local-track${isCurrent ? ' is-current' : ''}" data-listen-local="${esc(track.id)}" title="Double-click to play">
        <span class="listening-track-index" aria-hidden="true">${playing ? icon('volume', 14) : icon('music', 14)}</span>
        ${localCoverMarkup(track)}
        <span class="listening-track-copy">
          <strong>${esc(track.title || 'Untitled track')}</strong>
          <small>${esc(subtitle)} <span class="listening-source-tag">Local · ${esc(track.format || 'File')}</span></small>
        </span>
        <span class="listening-track-actions">
          <button type="button" class="listening-icon-btn" data-listening-action="local-play" data-local-id="${esc(track.id)}" data-focus-key="local-play-${esc(track.id)}" aria-label="${esc(playLabel)}" title="${esc(playLabel)}">${icon(playing ? 'pause' : 'play', 15)}</button>
          <button type="button" class="listening-icon-btn" data-listening-action="local-art-edit" data-local-id="${esc(track.id)}" data-focus-key="local-art-${esc(track.id)}" aria-label="Artwork for ${esc(track.title || 'local track')}" title="Artwork">${icon('image', 15)}</button>
        </span>
      </li>${localArtEditorHtml(track)}`;
  }

  function localSectionHtml() {
    const local = state.local;
    const list = localVisibleTracks();
    const formats = (local.formats.length ? local.formats : ['MP3', 'M4A', 'AAC', 'WAV', 'FLAC', 'OGG', 'OPUS']).join(', ');
    let content = '';
    if (local.loading && !local.loaded) {
      content = `<p class="listening-muted loading-line">${icon('refresh', 14)} Loading local music…</p>`;
    } else if (local.error && !local.tracks.length) {
      content = `<div class="listening-inline-panel" role="alert">${icon('alert', 16)}<div><strong>Local music did not load.</strong><p>${esc(local.error.message || '')}</p></div><div class="listening-inline-actions"><button type="button" class="btn btn-outline btn-small" data-listening-action="local-refresh" data-focus-key="local-retry">Try again</button></div></div>`;
    } else if (!local.tracks.length) {
      content = `<div class="listening-empty"><p class="eyebrow">Local files</p><h3>Add music from your PC.</h3><p class="spotify-panel-text">Choose a folder or audio files. Beast scans only what you choose and leaves originals unchanged.</p><div class="listening-empty-actions"><button type="button" class="btn btn-outline btn-small" data-listening-action="local-add-folder" data-focus-key="local-empty-folder">${icon('folder', 14)}Add folder</button><button type="button" class="btn btn-quiet btn-small" data-listening-action="local-add-file" data-focus-key="local-empty-file">${icon('music', 14)}Add file</button></div></div>`;
    } else if (!list.length) {
      content = `<div class="listening-empty"><p class="listening-muted">No local tracks match “${esc(local.filter)}”.</p></div>`;
    } else {
      content = `<ol class="listening-track-list listening-local-list">${list.map((track) => localTrackRowHtml(track, track.id === state.localPlayer.trackId)).join('')}</ol><p class="fine listening-count">${list.length} of ${local.tracks.length} local ${local.tracks.length === 1 ? 'track' : 'tracks'}. Only folders you add are scanned.</p>`;
    }
    const roots = local.roots.length ? `<p class="fine listening-local-roots">Sources: ${local.roots.map((root) => `${icon(root.kind === 'folder' ? 'folder' : 'music', 12)} ${esc(root.label)}`).join(' · ')}</p>` : '';
    return `<div class="listening-local">
      <div class="listening-local-toolbar">
        <div class="listening-local-actions">
          <button type="button" class="btn btn-accent btn-small" data-listening-action="local-add-folder" data-focus-key="local-add-folder">${icon('folder', 14)}Add folder</button>
          <button type="button" class="btn btn-outline btn-small" data-listening-action="local-add-file" data-focus-key="local-add-file">${icon('music', 14)}Add file</button>
          <button type="button" class="btn btn-quiet btn-small" data-listening-action="local-rescan" data-focus-key="local-rescan" ${local.loading ? 'disabled' : ''}>${icon('refresh', 13)}Refresh</button>
        </div>
        ${local.tracks.length ? `<div class="listening-local-filters">
          <label class="listening-local-filter"><span class="sr-only">Filter local tracks</span>${icon('search', 14)}<input id="listening-local-filter" type="search" autocomplete="off" placeholder="Filter local tracks" value="${esc(local.filter)}" data-listening-input="local-filter" data-focus-key="local-filter" /></label>
          <label class="listening-local-sort"><span class="sr-only">Sort local tracks</span><select data-listening-select="local-sort" data-focus-key="local-sort">${[['title', 'Title'], ['artist', 'Artist'], ['album', 'Album'], ['added', 'Recently added']].map(([value, label]) => `<option value="${value}" ${local.sort === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
        </div>` : ''}
      </div>
      <details class="listening-local-path">
        <summary>Enter a folder or file path</summary>
        <form class="listening-local-add-form" data-listening-form="local-add">
          <label class="sr-only" for="listening-local-path">Folder or audio file path</label>
          <input id="listening-local-path" type="text" autocomplete="off" spellcheck="false" placeholder="Folder or audio file path" data-focus-key="local-path" />
          <button type="submit" class="btn btn-outline btn-small">Add path</button>
        </form>
      </details>
      <details class="listening-local-help">
        <summary>Local files, artwork, and formats</summary>
        <p>Supported formats: ${esc(formats)}. Beast plays files through this app's audio engine, reads basic MP3 tags, and saves artwork and cropping inside Beast. It never edits your original audio files or embedded tags.</p>
        <p>Local files stay separate from Spotify. They are not added to Spotify playlists or synced to other devices.</p>
      </details>
      ${roots}
      ${local.error && local.tracks.length ? `<p class="form-error spotify-inline-error" role="alert">${icon('alert', 14)} ${esc(local.error.message || '')}</p>` : ''}
      ${local.loading && local.loaded ? `<p class="listening-muted loading-line">${icon('refresh', 13)} Refreshing local files…</p>` : ''}
      ${content}
    </div>`;
  }

  function localDockHtml({ inline = false } = {}) {
    const lp = state.localPlayer;
    const track = localTrackById(lp.trackId);
    if (!track) return '';
    const playing = lp.playing;
    const durationMs = Math.max(0, lp.durationMs || 0);
    const positionMs = Math.max(0, Math.min(durationMs || MAX_TRACK_MS, lp.currentMs || 0));
    const playLabel = `${playing ? 'Pause' : 'Play'} ${track.title || 'local track'}`;
    const controlAttrs = `data-local-id="${esc(track.id)}"`;
    return `<div class="spotify-player listening-player listening-dock listening-local-dock${inline ? ' is-inline' : ''}" role="region" aria-label="Local player">
      <div class="listening-dock-row">
        <div class="spotify-now listening-dock-now">
          <div class="spotify-now-top">
            ${localCoverMarkup(track)}
            <div class="spotify-meta">
              <p class="eyebrow">${playing ? 'Playing now' : 'Paused'} <span class="eyebrow-slash">/</span> Local file</p>
              <h2 class="spotify-track-title">${esc(track.title || 'Untitled track')}</h2>
              <p class="spotify-track-sub">${esc(track.artist || 'Unknown artist')} · ${esc(track.format || 'Local')}</p>
            </div>
          </div>
        </div>
        <div class="listening-dock-controls">
          <div class="spotify-transport" role="group" aria-label="Local playback controls">
            ${iconButton({ action: 'local-prev', iconName: 'skipPrev', label: 'Previous local track', className: 'spotify-ctl listening-ctl-small', focusKey: 'local-prev' })}
            <button type="button" class="spotify-ctl spotify-ctl--primary listening-ctl-primary" data-listening-action="local-play" ${controlAttrs} data-focus-key="local-play-current" aria-label="${esc(playLabel)}" title="${esc(playLabel)}">${icon(playing ? 'pause' : 'play', 20)}</button>
            ${iconButton({ action: 'local-next', iconName: 'skipNext', label: 'Next local track', className: 'spotify-ctl listening-ctl-small', focusKey: 'local-next' })}
          </div>
          <div class="spotify-progress">
            <span class="spotify-time" data-local-current-time>${formatTime(positionMs)}</span>
            <input type="range" class="spotify-range" min="0" max="${Math.max(1000, durationMs || MAX_TRACK_MS)}" step="1000" value="${Math.round(positionMs / 1000) * 1000}" data-local-seek data-focus-key="local-seek" aria-label="Seek local track" ${durationMs > 0 ? '' : 'disabled'} />
            <span class="spotify-time" data-local-duration>${formatTime(durationMs)}</span>
          </div>
        </div>
        <div class="listening-dock-side">
          <div class="listening-dock-actions">
            ${iconButton({ action: 'local-close', iconName: 'close', label: 'Close local player', className: 'spotify-toggle listening-icon-toggle', focusKey: 'local-close' })}
          </div>
          <label class="spotify-volume">
            <span class="sr-only">Local volume</span>
            ${icon('volume', 15)}
            <input type="range" class="spotify-range" min="0" max="100" step="1" value="${lp.volume}" data-local-volume data-focus-key="local-volume" aria-label="Local volume" />
            <span class="fine" data-local-volume-label>${lp.volume}%</span>
          </label>
          <span class="listening-device">${icon('music', 14)}<span>Local · ${esc(track.format || 'File')}</span></span>
        </div>
      </div>
    </div>`;
  }

  function localOnlyHtml() {
    return `<div class="listening-connected listening-local-only">
      <div class="listening-bar">
        <span class="listening-status-pill is-ready"><span class="listening-dot" aria-hidden="true"></span>Local files</span>
        <span class="fine listening-bar-meta">Plays inside Beast · Spotify not connected</span>
        <span class="listening-bar-actions">${actionButton({ action: 'local-back', label: 'Back to Spotify', className: 'btn btn-quiet btn-small', iconName: 'arrowLeft', focusKey: 'local-back' })}</span>
      </div>
      ${state.notice ? `<p class="spotify-notice listening-notice">${esc(state.notice)}</p>` : ''}
      <div class="listening-shell is-queue-collapsed">
        <div class="listening-main-column">
          <section class="listening-browse">
            <div class="listening-browse-head">
              <div><p class="eyebrow">Local files <span class="eyebrow-slash">/</span> This PC</p><h2 class="listening-browse-title">Your music on this PC</h2></div>
            </div>
            ${localSectionHtml()}
          </section>
        </div>
      </div>
      ${state.localPlayer.trackId ? localDockHtml() : ''}
    </div>`;
  }

  return { mount, update, destroy };
}
