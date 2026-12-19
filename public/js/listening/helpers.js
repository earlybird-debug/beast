/* Listening display helpers, markup builders, and small pure state helpers. */

import { invokeTauri, isDesktop, showToast } from '../core.js';
import { esc, hashIndex, icon } from '../utils.js';

export const MAX_TRACK_MS = 24 * 60 * 60 * 1000;
export const EXTERNAL_HOSTS = new Set([
  'open.spotify.com',
  'developer.spotify.com',
  'www.spotify.com',
  'support.spotify.com',
  'github.com',
]);
export const DASHBOARD_URL = 'https://developer.spotify.com/dashboard';
export const SPOTIFY_GUIDE_URL = 'https://github.com/earlybird-debug/beast/blob/main/docs/SPOTIFY.md';
export const LIBRARY_TABS = [
  ['playlists', 'Playlists'],
  ['tracks', 'Songs'],
  ['albums', 'Albums'],
  ['artists', 'Artists'],
];

export function coverProxyUrl(raw) {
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

export function safeExternalUrl(raw) {
  try {
    const url = new URL(String(raw || ''));
    if (url.protocol !== 'https:' || !EXTERNAL_HOSTS.has(url.hostname.toLowerCase())) return '';
    return url.href;
  } catch {
    return '';
  }
}

export function openExternal(raw) {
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

export function formatTime(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function formatCount(value) {
  const count = Number(value) || 0;
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(count);
}

export function countLabel(count, singular) {
  const number = Number(count) || 0;
  return `${number} ${number === 1 ? singular : `${singular}s`}`;
}

export function artistNames(artists) {
  if (!Array.isArray(artists)) return '';
  return artists
    .map((artist) => (typeof artist === 'string' ? artist : artist?.name))
    .filter((name) => typeof name === 'string' && name.trim())
    .map((name) => name.trim())
    .join(', ');
}

export function repeatLabel(mode) {
  if (mode === 'context') return 'Context';
  if (mode === 'track') return 'Track';
  return 'Off';
}

export function nextRepeatMode(mode) {
  if (mode === 'off') return 'context';
  if (mode === 'context') return 'track';
  return 'off';
}

export function maskClientId(clientId) {
  const value = String(clientId || '');
  if (value.length !== 32) return value;
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

export function errorHtml(error) {
  if (!error) return '';
  const message = typeof error === 'string' ? error : error.message || '';
  if (!message) return '';
  return `<p class="form-error spotify-inline-error" role="alert">${icon('alert', 14)} ${esc(message)}</p>`;
}

export function artMarkup({ imageUrl, title, toneKey, large = false }) {
  const src = coverProxyUrl(imageUrl);
  const tone = hashIndex(toneKey || title || 'beast', 4);
  const classes = ['spotify-art', 'spotify-art--tone-' + tone];
  if (large) classes.push('spotify-art--large');
  if (src) {
    return `<span class="${classes.join(' ')} spotify-art--remote"><img class="spotify-cover" src="${esc(src)}" alt="" referrerpolicy="no-referrer" loading="lazy" />${icon('music', large ? 34 : 22, 'spotify-art-fallback')}</span>`;
  }
  return `<span class="${classes.join(' ')} spotify-art--art" aria-hidden="true">${icon('music', large ? 46 : 30)}</span>`;
}

export function setupOpenButton(label = 'Open Listening setup') {
  return `<button type="button" class="btn btn-outline btn-small" data-action="open-settings" data-settings-section="spotify">${icon('settings', 14)}${esc(label)}</button>`;
}

export function localOpenButton() {
  return `<button type="button" class="btn btn-outline btn-small" data-listening-action="open-local" data-focus-key="open-local">${icon('folder', 14)}Local files</button>`;
}

export function trackPayload(track) {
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

export function trackContextPayload(track) {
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

export function playlistContextPayload(playlist) {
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

export function actionButton({ action, label, className = 'btn btn-outline btn-small', iconName = '', attrs = '', disabled = false, title = '', focusKey = '' }) {
  return `<button type="button" class="${esc(className)}" data-listening-action="${esc(action)}"${focusKey ? ` data-focus-key="${esc(focusKey)}"` : ''} ${attrs} ${disabled ? 'disabled' : ''}${title ? ` title="${esc(title)}"` : ''}>${iconName ? icon(iconName, 14) : ''}${esc(label)}</button>`;
}

export function externalButton(url, label, className = 'btn btn-outline btn-small', iconName = 'external', focusKey = '') {
  const href = safeExternalUrl(url);
  if (!href) return '';
  return `<button type="button" class="${esc(className)}" data-listening-external="${esc(href)}"${focusKey ? ` data-focus-key="${esc(focusKey)}"` : ''}>${iconName ? icon(iconName, 14) : ''}${esc(label)}</button>`;
}

export function iconButton({ action, iconName, label, attrs = '', disabled = false, className = 'listening-icon-btn', focusKey = '' }) {
  return `<button type="button" class="${esc(className)}" data-listening-action="${esc(action)}"${focusKey ? ` data-focus-key="${esc(focusKey)}"` : ''} ${attrs} aria-label="${esc(label)}" title="${esc(label)}" ${disabled ? 'disabled' : ''}>${icon(iconName, 15)}</button>`;
}

export function externalIconButton(url, label, focusKey = '') {
  const href = safeExternalUrl(url);
  if (!href) return '';
  return `<button type="button" class="listening-icon-btn" data-listening-external="${esc(href)}"${focusKey ? ` data-focus-key="${esc(focusKey)}"` : ''} aria-label="${esc(label)}" title="${esc(label)}">${icon('external', 15)}</button>`;
}

export function panelMarkup({ eyebrow, title, text, extra = '', actions = '', quiet = false }) {
  return `<article class="spotify-panel${quiet ? ' spotify-panel--quiet' : ''}">
    <p class="eyebrow">${esc(eyebrow)}</p>
    <h2 class="spotify-panel-title">${esc(title)}</h2>
    <p class="spotify-panel-text">${esc(text)}</p>
    ${extra}
    <div class="spotify-panel-actions">${actions}</div>
  </article>`;
}

export function emptyLibraryEntry() {
  return { loaded: false, loading: false, error: null, items: [], total: 0, nextOffset: null };
}

export function emptyLibrary() {
  return {
    playlists: emptyLibraryEntry(),
    tracks: emptyLibraryEntry(),
    albums: emptyLibraryEntry(),
    artists: emptyLibraryEntry(),
  };
}

export function normalizeSearchData(data) {
  return {
    tracks: Array.isArray(data?.tracks) ? data.tracks : [],
    albums: Array.isArray(data?.albums) ? data.albums : [],
    artists: Array.isArray(data?.artists) ? data.artists : [],
    playlists: Array.isArray(data?.playlists) ? data.playlists : [],
  };
}
