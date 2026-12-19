/* Module-level Spotify Web Playback SDK session and mini-player.
   Survives route changes inside Beast; the controller subscribes to session updates. */

import { isDesktop, showToast } from '../core.js';
import { esc, icon } from '../utils.js';
import { normalizeSdkError, sdkAccessToken } from '../spotify-sdk-client.js';
import { MAX_TRACK_MS, artistNames, artMarkup } from './helpers.js';

export const session = {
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

export function addSessionListener(listener) {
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

export function sessionKey(settings) {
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

export async function sdkCall(method, ...args) {
  const player = session.player;
  if (!player || typeof player[method] !== 'function') {
    throw Object.assign(new Error('The in-app Spotify player is not ready yet.'), { code: 'player_not_ready' });
  }
  return player[method](...args);
}

export async function activateSdkElement() {
  try {
    if (session.player && typeof session.player.activateElement === 'function') await session.player.activateElement();
  } catch {
    /* activateElement is best-effort; autoplay_failed covers the blocked case */
  }
}
