/* Listening: Spotify in Hera using the official Web Playback SDK and Hera's Rust Web API proxy.
   - Audio plays inside Hera's Tauri WebView2 through Spotify's SDK; no Spotify Desktop window or soloist.exe.
   - The Rust backend owns OAuth PKCE, token storage, refresh, and the allowlisted Web API requests.
   - The page only receives a short-lived access token at runtime for the SDK's getOAuthToken callback.
   - Demo data and Soloist remain separate modes in spotify.js; this module never presents demo data as live.
   - Rendering lives in ./listening/spotify-views.js and ./listening/local-views.js; the SDK session lives in ./listening/session.js. */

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
import {
  MAX_TRACK_MS,
  LIBRARY_TABS,
  DASHBOARD_URL,
  SPOTIFY_GUIDE_URL,
  coverProxyUrl,
  safeExternalUrl,
  openExternal,
  formatTime,
  formatCount,
  countLabel,
  artistNames,
  repeatLabel,
  nextRepeatMode,
  maskClientId,
  errorHtml,
  artMarkup,
  setupOpenButton,
  localOpenButton,
  trackPayload,
  trackContextPayload,
  playlistContextPayload,
  actionButton,
  externalButton,
  iconButton,
  externalIconButton,
  panelMarkup,
  emptyLibraryEntry,
  emptyLibrary,
  normalizeSearchData,
} from './listening/helpers.js';
import {
  session,
  addSessionListener,
  sessionKey,
  destroyListeningSession,
  clearListeningPlaybackError,
  ensureListeningSession,
  sdkCall,
  activateSdkElement,
} from './listening/session.js';
import { createSpotifyViews } from './listening/spotify-views.js';
import { createLocalViews } from './listening/local-views.js';

export { destroyListeningSession, clearListeningPlaybackError, ensureListeningSession };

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
  let pendingFocusKey = '';
  let localAudio = null;
  let heraQueueSeq = 0;
  let listeningMenu = null;
  let listeningMenuCleanup = null;
  const libraryLoads = new Map();

  function newHeraQueueId() {
    heraQueueSeq += 1;
    return `bq-${Date.now().toString(36)}-${heraQueueSeq}`;
  }

  const LEGACY_LISTENING_KEYS = {
    'hera.listening.heraQueue': 'beast.listening.beastQueue',
    'hera.listening.pinnedPlaylists': 'beast.listening.pinnedPlaylists',
    'hera.listening.queueOpen': 'beast.listening.queueOpen',
  };

  function readListeningStorage(key) {
    try {
      return localStorage.getItem(key) ?? localStorage.getItem(LEGACY_LISTENING_KEYS[key] || key);
    } catch {
      return null;
    }
  }

  function loadHeraQueue() {
    try {
      const saved = JSON.parse(readListeningStorage('hera.listening.heraQueue') || '[]');
      if (!Array.isArray(saved)) return [];
      return saved
        .filter((entry) => entry && typeof entry === 'object' && typeof entry.uri === 'string' && entry.uri.startsWith('spotify:track:'))
        .slice(0, 200)
        .map((entry) => ({
          ...entry,
          queueId: typeof entry.queueId === 'string' && entry.queueId ? entry.queueId : newHeraQueueId(),
        }));
    } catch {
      return [];
    }
  }

  function saveHeraQueue() {
    try {
      localStorage.setItem('hera.listening.heraQueue', JSON.stringify(state.heraQueue.slice(0, 200)));
    } catch {
      /* storage is optional */
    }
  }

  function loadPinnedPlaylists() {
    try {
      const saved = JSON.parse(readListeningStorage('hera.listening.pinnedPlaylists') || '[]');
      if (!Array.isArray(saved)) return [];
      return [...new Set(saved.filter((id) => typeof id === 'string' && /^[A-Za-z0-9]{22}$/.test(id)))].slice(0, 100);
    } catch {
      return [];
    }
  }

  function savePinnedPlaylists() {
    try {
      localStorage.setItem('hera.listening.pinnedPlaylists', JSON.stringify(state.pinnedPlaylists.slice(0, 100)));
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
    heraQueue: loadHeraQueue(),
    pinnedPlaylists: loadPinnedPlaylists(),
    localOnly: false,
    local: {
      loaded: false,
      loading: false,
      error: null,
      tracks: [],
      roots: [],
      formats: [],
      filter: '',
      sort: 'title',
      playlists: {
        loaded: false,
        loading: false,
        error: null,
        items: [],
        activeId: '',
        targetId: '',
        selectedTrackIds: [],
        editor: null,
        relink: null,
        drag: null,
        busy: false,
      },
    },
    localQueue: [],
    localQueueLabel: '',
    localPlayer: { trackId: '', playing: false, currentMs: 0, durationMs: 0, volume: 80 },
    localArtEdit: null,
    queueOpen: (() => {
      try {
        return readListeningStorage('hera.listening.queueOpen') !== '0';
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

  const localViews = createLocalViews({
    state,
    localTrackById,
    localPlaylistById,
    relinkFocusKey,
    localVisibleTracks,
  });
  const spotifyViews = createSpotifyViews({
    state,
    playerReady,
    orderPlaylistsWithPins,
    isPlaylistPinned,
    localOnlyHtml: localViews.localOnlyHtml,
    localDockHtml: localViews.localDockHtml,
  });
  const {
    mainHtml,
    setupNeededHtml,
    authenticatingHtml,
    notConnectedHtml,
    connectedHtml,
    connectedBarHtml,
    playerAreaHtml,
    playerErrorHtml,
    playerGridHtml,
    queueHtml,
    browseAreaHtml,
    homeHtml,
    searchSectionHtml,
    libraryHtml,
    libraryBodyHtml,
    collectionGridHtml,
    trackListHtml,
    trackRowHtml,
    searchHtml,
    detailBackButton,
    detailHtml,
  } = spotifyViews;
  const {
    localCoverMarkup,
    localArtEditorHtml,
    localRelinkFormHtml,
    localPlaylistCoverMarkup,
    localPlaylistEditorHtml,
    localPlaylistTrackRowHtml,
    localPlaylistDetailHtml,
    localPlaylistsHtml,
    localSelectionBarHtml,
    localTrackRowHtml,
    localSectionHtml,
    localDockHtml,
    localOnlyHtml,
  } = localViews;

  function playerReady() {
    return session.playerStatus === 'ready' && Boolean(session.deviceId);
  }

  function readyDeviceId() {
    if (!playerReady()) {
      throw Object.assign(new Error('Hera player is not ready yet. Wait for it to reconnect, then try again.'), { code: 'player_not_ready' });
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
    container.addEventListener('dragstart', onDragStart, { signal });
    container.addEventListener('dragover', onDragOver, { signal });
    container.addEventListener('drop', onDrop, { signal });
    container.addEventListener('dragend', clearLocalPlaylistDrag, { signal });
    container.addEventListener('dragleave', onDragLeave, { signal });
    document.addEventListener(
      'visibilitychange',
      () => {
        if (!document.hidden && mounted) refreshStatus({ silent: true });
      },
      { signal }
    );
    unsubscribeSession = addSessionListener(onSessionEvent);
    window.addEventListener('hera:spotify-auth-changed', onAuthChanged, { signal });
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
    state.heraQueue = [];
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
    if (state.notice === 'Starting playback in Hera…' && session.playback?.track) {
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
      state.notice = 'Starting playback in Hera…';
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
      state.notice = 'Starting playback in Hera…';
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
        state.notice = 'Starting the Hera player again…';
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
      eyebrow: 'Spotify in Hera',
      title: 'Disconnect Spotify?',
      bodyHtml:
        '<p>This stops the in-Hera player, removes the saved Spotify authorization from Windows Credential Manager (<code>hera:spotify-auth</code>), and clears loaded library data from this page. Your Client ID and other Hera data stay saved. You can also remove Hera\'s access in your Spotify account settings.</p>',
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
    if (section === 'local') ensureLocalMusicLoaded();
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
      localStorage.setItem('hera.listening.queueOpen', state.queueOpen ? '1' : '0');
    } catch {
      /* preference is optional */
    }
    render();
  }

  function heraQueueAdd(track) {
    if (!track?.uri) return;
    state.heraQueue = [...state.heraQueue, { ...track, queueId: newHeraQueueId() }].slice(0, 200);
    saveHeraQueue();
    state.notice = 'Added to the Hera queue.';
    state.queueOpen = true;
    try {
      localStorage.setItem('hera.listening.queueOpen', '1');
    } catch {
      /* preference is optional */
    }
    render();
  }

  function heraQueueIndex(queueId) {
    return state.heraQueue.findIndex((entry) => entry.queueId === queueId);
  }

  function heraQueueClear() {
    if (!state.heraQueue.length) return;
    state.heraQueue = [];
    saveHeraQueue();
    state.notice = 'Cleared the Hera queue.';
    render();
  }

  function heraQueueRemove(queueId) {
    const index = heraQueueIndex(queueId);
    if (index < 0) return;
    state.heraQueue = state.heraQueue.filter((_, entryIndex) => entryIndex !== index);
    saveHeraQueue();
    state.notice = 'Removed from the Hera queue.';
    render();
  }

  function heraQueueMove(queueId, direction) {
    const index = heraQueueIndex(queueId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= state.heraQueue.length) return;
    const next = [...state.heraQueue];
    [next[index], next[target]] = [next[target], next[index]];
    state.heraQueue = next;
    saveHeraQueue();
    render();
  }

  async function playHeraQueueItem(queueId) {
    const index = heraQueueIndex(queueId);
    const item = state.heraQueue[index];
    if (!item || state.busy) return;
    if (state.localPlayer.trackId) stopLocalPlayback({ clear: true });
    state.busy = true;
    state.actionError = null;
    state.notice = '';
    try {
      const deviceId = readyDeviceId();
      await activateSdkElement();
      const remaining = state.heraQueue.filter((_, entryIndex) => entryIndex !== index);
      const sent = [item, ...remaining.slice(0, 99)];
      const uris = sent.map((entry) => entry.uri);
      await sdkApi('play', { deviceId, uris });
      const sentIds = new Set(sent.map((entry) => entry.queueId));
      state.heraQueue = state.heraQueue.filter((entry) => !sentIds.has(entry.queueId));
      saveHeraQueue();
      state.notice = 'Playing from the Hera queue.';
    } catch (error) {
      setActionError(error, 'Spotify could not play from the Hera queue.');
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
    const playlists = state.local.playlists;
    const nextTracks = Array.isArray(data?.tracks) ? data.tracks : [];
    const known = new Set(nextTracks.map((track) => track.id));
    state.local = {
      ...state.local,
      loaded: true,
      loading: false,
      error: null,
      tracks: nextTracks,
      roots: Array.isArray(data?.roots) ? data.roots : [],
      formats: Array.isArray(data?.formats) ? data.formats : state.local.formats,
    };
    if (playlists) {
      playlists.selectedTrackIds = playlists.selectedTrackIds.filter((id) => known.has(id));
      state.local.playlists = playlists;
    }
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

  function localPlaylistById(id) {
    return state.local.playlists.items.find((playlist) => playlist.id === id) || null;
  }

  function replaceLocalPlaylist(playlist) {
    if (!playlist?.id) return;
    const items = state.local.playlists.items;
    const index = items.findIndex((entry) => entry.id === playlist.id);
    if (index === -1) items.push(playlist);
    else items[index] = playlist;
    state.local.playlists.loaded = true;
  }

  function removeLocalPlaylist(playlistId) {
    const playlists = state.local.playlists;
    playlists.items = playlists.items.filter((entry) => entry.id !== playlistId);
    if (playlists.activeId === playlistId) playlists.activeId = '';
    if (playlists.targetId === playlistId) playlists.targetId = '';
    if (playlists.editor?.id === playlistId) playlists.editor = null;
    if (playlists.relink) playlists.relink = null;
  }

  function ensureLocalMusicLoaded() {
    if (!state.local.loaded && !state.local.loading) loadLocalMusic();
    if (!state.local.playlists.loaded && !state.local.playlists.loading) loadLocalPlaylists();
  }

  async function loadLocalPlaylists() {
    const playlists = state.local.playlists;
    if (playlists.loading) return;
    playlists.loading = true;
    playlists.error = null;
    if (!playlists.loaded) render();
    try {
      const data = await localApi('/api/music-playlists');
      if (!mounted) return;
      playlists.items = Array.isArray(data?.playlists) ? data.playlists : [];
      playlists.loaded = true;
      if (playlists.activeId && !playlists.items.some((entry) => entry.id === playlists.activeId)) playlists.activeId = '';
      if (playlists.targetId && !playlists.items.some((entry) => entry.id === playlists.targetId)) playlists.targetId = '';
      if (playlists.editor?.id && !playlists.items.some((entry) => entry.id === playlists.editor.id)) playlists.editor = null;
      if (playlists.relink) {
        const relink = playlists.relink;
        const track = localTrackById(relink.trackId);
        if (track && !track.missing) playlists.relink = null;
        else if (!track && !relink.playlistId) playlists.relink = null;
        else if (relink.playlistId) {
          const owner = localPlaylistById(relink.playlistId);
          if (!owner || !owner.trackIds.includes(relink.trackId)) playlists.relink = null;
        }
      }
      playlists.drag = null;
    } catch (error) {
      if (!mounted) return;
      playlists.error = error?.message || 'Could not load Hera playlists.';
    } finally {
      if (mounted) {
        playlists.loading = false;
        render();
      }
    }
  }

  function localPlaylistCoverUpload(img) {
    const limit = 2 * 1024 * 1024 * 0.78;
    for (const quality of [0.88, 0.8, 0.72, 0.64, 0.56, 0.48, 0.4]) {
      const dataUrl = drawPlaylistCover(img, 512, { zoom: 1, x: 50, y: 50 }).toDataURL('image/jpeg', quality);
      const base64 = dataUrl.split(',')[1] || '';
      if (base64.length <= limit) return dataUrl;
    }
    throw new Error('That cover is too large after resizing. Choose a smaller or simpler image.');
  }

  async function handleLocalPlaylistCoverFile(file) {
    const editor = state.local.playlists.editor;
    if (!editor) return;
    if (!file || !['image/png', 'image/jpeg', 'image/webp'].includes(String(file.type || '').toLowerCase())) {
      editor.error = 'Choose a PNG, JPEG, or WebP image.';
      if (mounted) render();
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      editor.error = 'Choose an image smaller than 12 MB.';
      if (mounted) render();
      return;
    }
    try {
      const sourceDataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Hera could not read that image.'));
        reader.readAsDataURL(file);
      });
      const img = await loadLocalImage(sourceDataUrl);
      if (!img.naturalWidth || !img.naturalHeight) throw new Error('That image has no readable size.');
      const dataUrl = localPlaylistCoverUpload(img);
      if (!mounted || state.local.playlists.editor !== editor) return;
      editor.coverDataUrl = dataUrl;
      editor.coverPreview = dataUrl;
      editor.removeCover = false;
      editor.error = '';
    } catch (error) {
      if (state.local.playlists.editor !== editor) return;
      editor.error = error?.message || 'Hera could not read that image.';
    }
    if (mounted) render();
  }

  function openLocalPlaylistEditor(playlist = null, trigger = null) {
    const playlists = state.local.playlists;
    playlists.editor = {
      id: playlist?.id || '',
      name: playlist?.name || '',
      description: playlist?.description || '',
      coverDataUrl: '',
      coverPreview: playlist?.coverUrl || '',
      hadCover: Boolean(playlist?.coverUrl),
      removeCover: false,
      returnFocus: trigger?.dataset?.focusKey || (playlist?.id ? `lp-edit-${playlist.id}` : 'lp-new'),
      error: '',
      saving: false,
    };
    playlists.relink = null;
    if (mounted) {
      render();
      const nameInput = body?.querySelector('#listening-lp-name');
      if (nameInput instanceof HTMLInputElement) nameInput.focus({ preventScroll: true });
    }
  }

  async function saveLocalPlaylistEditor() {
    const playlists = state.local.playlists;
    const editor = playlists.editor;
    if (!editor || editor.saving) return;
    const name = String(editor.name || '').trim();
    const description = String(editor.description || '').trim();
    if (!name) {
      editor.error = 'Give the playlist a name.';
      if (mounted) render();
      return;
    }
    if (name.length > 100) {
      editor.error = 'Playlist name must be 100 characters or less.';
      if (mounted) render();
      return;
    }
    if (description.length > 500) {
      editor.error = 'Playlist description must be 500 characters or less.';
      if (mounted) render();
      return;
    }
    const isNew = !editor.id;
    editor.saving = true;
    editor.error = '';
    if (mounted) render();
    try {
      let playlist;
      if (editor.id) {
        const data = await localApi(`/api/music-playlists/${editor.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ name, description }),
        });
        playlist = data.playlist;
        replaceLocalPlaylist(playlist);
      } else {
        const data = await localApi('/api/music-playlists', {
          method: 'POST',
          body: JSON.stringify({ name, description }),
        });
        playlist = data.playlist;
        replaceLocalPlaylist(playlist);
        editor.id = playlist.id;
        playlists.activeId = playlist.id;
        playlists.targetId = playlist.id;
      }
      if (editor.coverDataUrl) {
        const coverData = await localApi(`/api/music-playlists/${editor.id}/cover`, {
          method: 'POST',
          body: JSON.stringify({ dataUrl: editor.coverDataUrl }),
        });
        playlist = coverData.playlist;
        replaceLocalPlaylist(playlist);
        editor.coverDataUrl = '';
        editor.coverPreview = playlist.coverUrl || '';
        editor.hadCover = Boolean(playlist.coverUrl);
        editor.removeCover = false;
      } else if (editor.removeCover && editor.hadCover) {
        const coverData = await localApi(`/api/music-playlists/${editor.id}/cover`, { method: 'DELETE' });
        playlist = coverData.playlist;
        replaceLocalPlaylist(playlist);
        editor.hadCover = false;
        editor.removeCover = false;
        editor.coverPreview = '';
      }
      if (!mounted) return;
      playlists.editor = null;
      playlists.activeId = playlist?.id || playlists.activeId;
      playlists.targetId = playlist?.id || playlists.targetId;
      state.notice = isNew ? `Created Hera playlist “${name}”. Local files only.` : `Saved “${name}”.`;
      showToast(state.notice);
      pendingFocusKey = playlist?.id ? `lp-open-${playlist.id}` : 'lp-new';
      render();
    } catch (error) {
      if (!mounted) return;
      editor.saving = false;
      editor.error = error?.message || 'Hera could not save that playlist.';
      render();
    }
  }

  function confirmDeleteLocalPlaylist(playlist) {
    if (!playlist?.id) return;
    openConfirm({
      eyebrow: 'Hera playlist',
      title: `Delete “${playlist.name || 'this playlist'}”?`,
      bodyHtml: `<p>This deletes <strong>${esc(playlist.name || 'the playlist')}</strong> and its cover from Hera. Your local audio files stay unchanged and are never deleted. Spotify playlists are separate.</p>`,
      confirmLabel: 'Delete playlist',
      danger: true,
      onConfirm: async () => {
        try {
          await localApi(`/api/music-playlists/${playlist.id}`, { method: 'DELETE' });
          if (!mounted) return;
          removeLocalPlaylist(playlist.id);
          state.notice = `Deleted “${playlist.name || 'Hera playlist'}”. Local audio files were not changed.`;
          showToast(state.notice);
          render();
        } catch (error) {
          if (mounted) {
            state.local.playlists.error = error?.message || 'Hera could not delete that playlist.';
            render();
          }
          throw new Error(error?.message || 'Hera could not delete that playlist.');
        }
      },
    });
  }

  async function addSelectedToLocalPlaylist(targetId) {
    const playlists = state.local.playlists;
    if (playlists.busy) return;
    const playlist = localPlaylistById(targetId) || localPlaylistById(playlists.targetId) || localPlaylistById(playlists.activeId) || playlists.items[0];
    if (!playlist) {
      playlists.error = 'Create a Hera playlist before adding tracks.';
      render();
      return;
    }
    const selected = playlists.selectedTrackIds.filter((id) => localTrackById(id));
    if (!selected.length) {
      state.notice = 'Select one or more local tracks first.';
      showToast(state.notice);
      render();
      return;
    }
    const existing = new Set(playlist.trackIds || []);
    const addable = [];
    let duplicates = 0;
    let missing = 0;
    for (const id of selected) {
      const track = localTrackById(id);
      if (!track) continue;
      if (existing.has(id)) {
        duplicates += 1;
        continue;
      }
      if (track.missing) {
        missing += 1;
        continue;
      }
      addable.push(id);
    }
    const skipped = [];
    if (duplicates) skipped.push(`${duplicates} already in the playlist`);
    if (missing) skipped.push(`${missing} missing ${missing === 1 ? 'file' : 'files'}`);
    if (!addable.length) {
      state.notice = `Nothing added to “${playlist.name}”${skipped.length ? `: skipped ${skipped.join(' and ')}` : ''}.`;
      showToast(state.notice);
      render();
      return;
    }
    playlists.busy = true;
    playlists.error = null;
    render();
    try {
      const data = await localApi(`/api/music-playlists/${playlist.id}/tracks`, {
        method: 'POST',
        body: JSON.stringify({ trackIds: addable }),
      });
      if (!mounted) return;
      replaceLocalPlaylist(data.playlist);
      const addedSet = new Set(addable);
      playlists.selectedTrackIds = playlists.selectedTrackIds.filter((id) => !addedSet.has(id));
      playlists.targetId = playlist.id;
      playlists.activeId = playlist.id;
      state.notice = `Added ${addable.length} ${addable.length === 1 ? 'track' : 'tracks'} to “${playlist.name}”${skipped.length ? `. Skipped ${skipped.join(' and ')}` : ''}.`;
      showToast(state.notice);
    } catch (error) {
      if (mounted) playlists.error = error?.message || 'Hera could not add those tracks to the playlist.';
    } finally {
      if (mounted) {
        playlists.busy = false;
        render();
      }
    }
  }

  function openLocalPlaylistPicker(track, trigger) {
    if (!track) return;
    if (track.missing) {
      showToast('Relink this missing file before adding it to a playlist.');
      return;
    }
    const items = state.local.playlists.items;
    const hasAvailable = items.some((playlist) => !playlist.trackIds.includes(track.id));
    const listHtml = items.length
      ? `<div class="listening-pick-list" role="list">${items
          .map((playlist) => {
            const already = playlist.trackIds.includes(track.id);
            const count = playlist.trackIds.length;
            return `<button type="button" class="listening-pick-item" role="listitem" data-local-pick-playlist="${esc(playlist.id)}" data-playlist-title="${esc(playlist.name)}" data-focus-key="lp-pick-${esc(playlist.id)}" ${already ? 'disabled' : ''}>
              <span class="listening-pick-copy"><strong>${esc(playlist.name)}</strong><small>${esc(already ? 'Already in this playlist' : `Local only · ${count} ${count === 1 ? 'track' : 'tracks'}`)}</small></span>
              ${icon(already ? 'check' : 'plus', 15)}
            </button>`;
          })
          .join('')}</div>`
      : `<p class="listening-muted">No Hera playlists yet. Close this and choose New playlist to make one.</p>`;
    openBaseModal({
      kind: 'listening-local-add-to-playlist',
      trigger,
      html: `<section class="modal sheet-modal listening-pick-modal" role="dialog" aria-modal="true" aria-labelledby="listening-local-pick-title">
        <header class="sheet-head">
          <div><p class="eyebrow">Add to Hera playlist</p><h2 class="sheet-title" id="listening-local-pick-title">${esc(track.title || 'Local track')}</h2></div>
          <button type="button" class="icon-btn" data-close-modal aria-label="Close">${icon('close', 18)}</button>
        </header>
        <div class="sheet-body">
          <p class="modal-lede">Choose a local Hera playlist. This only adds a reference to your local file; nothing is uploaded or synced to Spotify.</p>
          <p class="form-error spotify-inline-error" data-pick-error role="alert" hidden></p>
          ${listHtml}
        </div>
        <footer class="sheet-foot"><span></span><div class="foot-actions"><button type="button" class="btn btn-outline" data-close-modal>Cancel</button></div></footer>
      </section>`,
      initialFocus: hasAvailable ? '[data-local-pick-playlist]:not([disabled])' : '[data-close-modal]',
      onReady: (layer, modalSignal) => {
        const errorEl = layer.querySelector('[data-pick-error]');
        layer.querySelectorAll('[data-local-pick-playlist]').forEach((button) => {
          button.addEventListener(
            'click',
            async () => {
              if (button.disabled) return;
              const playlistId = button.dataset.localPickPlaylist || '';
              const playlistTitle = button.dataset.playlistTitle || 'the playlist';
              const buttons = [...layer.querySelectorAll('[data-local-pick-playlist]')];
              buttons.forEach((entry) => {
                entry.disabled = true;
              });
              if (errorEl) {
                errorEl.hidden = true;
                errorEl.textContent = '';
              }
              try {
                const data = await localApi(`/api/music-playlists/${playlistId}/tracks`, {
                  method: 'POST',
                  body: JSON.stringify({ trackIds: [track.id] }),
                });
                if (!mounted) return;
                replaceLocalPlaylist(data.playlist);
                state.notice = `Added “${track.title || 'track'}” to “${playlistTitle}”.`;
                showToast(state.notice);
                if (layer.isConnected) closeBaseModal({ restoreFocus: false });
                render();
              } catch (error) {
                if (errorEl) {
                  errorEl.textContent = error?.message || 'Hera could not add that track to the playlist.';
                  errorEl.hidden = false;
                }
                buttons.forEach((entry) => {
                  const playlist = localPlaylistById(entry.dataset.localPickPlaylist || '');
                  entry.disabled = Boolean(playlist?.trackIds.includes(track.id));
                });
              }
            },
            { signal: modalSignal }
          );
        });
      },
    });
  }

  function clearLocalPlaylistDrag() {
    state.local.playlists.drag = null;
    body?.querySelectorAll('.listening-lp-track.is-dragging, .listening-lp-track.is-drop-before, .listening-lp-track.is-drop-after').forEach((row) => {
      row.classList.remove('is-dragging', 'is-drop-before', 'is-drop-after');
    });
  }

  async function saveLocalPlaylistOrder(playlistId, order, movedTrackId) {
    const playlists = state.local.playlists;
    if (playlists.busy) return false;
    const playlist = localPlaylistById(playlistId);
    if (!playlist || !Array.isArray(order)) return false;
    const current = playlist.trackIds || [];
    if (order.length !== current.length || order.every((id, index) => id === current[index])) return false;
    const movedTrack = localTrackById(movedTrackId);
    const title = movedTrack?.title || 'track';
    const position = order.indexOf(movedTrackId) + 1;
    playlists.busy = true;
    playlists.error = null;
    playlists.drag = null;
    render();
    let saved = false;
    try {
      const data = await localApi(`/api/music-playlists/${playlistId}/tracks`, {
        method: 'PATCH',
        body: JSON.stringify({ trackIds: order }),
      });
      if (!mounted) return false;
      replaceLocalPlaylist(data.playlist);
      state.notice = `Moved “${title}” to position ${position} of ${order.length}. Playlist order saved.`;
      saved = true;
    } catch (error) {
      if (mounted) playlists.error = error?.message || 'Hera could not reorder that playlist.';
    } finally {
      if (mounted) {
        playlists.busy = false;
        const livePlaylist = localPlaylistById(playlistId);
        if (movedTrackId && livePlaylist?.trackIds?.includes(movedTrackId)) pendingFocusKey = `lp-row-${movedTrackId}`;
        render();
      }
    }
    return saved;
  }

  async function moveLocalPlaylistTrack(playlistId, trackId, direction) {
    const playlist = localPlaylistById(playlistId);
    if (!playlist) return;
    const order = [...playlist.trackIds];
    const index = order.indexOf(trackId);
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= order.length) return;
    [order[index], order[nextIndex]] = [order[nextIndex], order[index]];
    await saveLocalPlaylistOrder(playlistId, order, trackId);
  }

  function reorderLocalPlaylistIds(order, draggedId, targetId, position) {
    if (!Array.isArray(order) || draggedId === targetId) return [...order];
    const from = order.indexOf(draggedId);
    if (from < 0 || order.indexOf(targetId) < 0) return [...order];
    const next = order.filter((id) => id !== draggedId);
    let targetIndex = next.indexOf(targetId);
    if (targetIndex < 0) return [...order];
    if (position === 'after') targetIndex += 1;
    next.splice(targetIndex, 0, draggedId);
    return next;
  }

  async function removeLocalPlaylistTrack(playlistId, trackId) {
    const playlists = state.local.playlists;
    if (playlists.busy) return;
    const playlist = localPlaylistById(playlistId);
    if (!playlist) return;
    const track = localTrackById(trackId);
    playlists.busy = true;
    playlists.error = null;
    render();
    let removed = false;
    try {
      const data = await localApi(`/api/music-playlists/${playlistId}/tracks/${trackId}`, { method: 'DELETE' });
      if (!mounted) return;
      replaceLocalPlaylist(data.playlist);
      if (playlists.relink?.trackId === trackId && (playlists.relink.playlistId || '') === playlistId) playlists.relink = null;
      state.notice = `Removed “${track?.title || 'track'}” from “${playlist.name}”. The local audio file was not changed.`;
      showToast(state.notice);
      removed = true;
    } catch (error) {
      if (mounted) playlists.error = error?.message || 'Hera could not remove that track from the playlist.';
    } finally {
      if (mounted) {
        playlists.busy = false;
        pendingFocusKey = removed ? `lp-open-${playlistId}` : `lp-row-${trackId}`;
        render();
      }
    }
  }

  function relinkFocusKey(trackId, playlistId, part) {
    return playlistId ? `lp-detail-relink-${part}-${trackId}` : `lp-relink-${part}-${trackId}`;
  }

  function openLocalRelink(trackId, playlistId = '') {
    const track = localTrackById(trackId);
    if (!track && !playlistId) return;
    const current = state.local.playlists.relink;
    const same = current && current.trackId === trackId && (current.playlistId || '') === playlistId;
    state.local.playlists.relink = same ? null : { trackId, playlistId, absent: !track, path: '', error: '', busy: false };
    pendingFocusKey = same ? relinkFocusKey(trackId, playlistId, 'open') : relinkFocusKey(trackId, playlistId, 'path');
    render();
  }

  async function submitLocalRelink(trackId, rawPath, playlistId = '') {
    const playlists = state.local.playlists;
    const relink = playlists.relink;
    if (!relink || relink.trackId !== trackId || relink.busy) return;
    const targetPlaylistId = playlistId || relink.playlistId || '';
    if ((relink.playlistId || '') !== targetPlaylistId) return;
    const value = String(rawPath ?? relink.path ?? '').trim();
    if (!value) {
      relink.error = 'Enter the full path to the moved audio file.';
      pendingFocusKey = relinkFocusKey(relink.trackId, relink.playlistId || '', 'path');
      render();
      return;
    }
    relink.busy = true;
    relink.error = '';
    render();
    try {
      if (targetPlaylistId && relink.absent) {
        const data = await localApi(`/api/music-playlists/${targetPlaylistId}/tracks/${trackId}/relink`, {
          method: 'POST',
          body: JSON.stringify({ path: value }),
        });
        if (!mounted) return;
        if (data.localMusic) applyLocalMusic(data.localMusic);
        if (data.playlist) replaceLocalPlaylist(data.playlist);
        const resolved = data.track || localTrackById(trackId);
        const newId = resolved?.id || trackId;
        let stopped = false;
        if (newId !== trackId) {
          if (state.localPlayer.trackId === trackId) {
            stopLocalPlayback({ clear: true });
            stopped = true;
          } else if (state.localQueue.includes(trackId)) {
            state.localQueue = [...new Set(state.localQueue.map((id) => (id === trackId ? newId : id)))];
          }
        }
        playlists.relink = null;
        pendingFocusKey = `lp-row-${newId}`;
        const playlistName = data.playlist?.name || localPlaylistById(targetPlaylistId)?.name || 'the playlist';
        state.notice = `Relinked “${resolved?.title || 'local track'}” in “${playlistName}”. The audio file was not changed.${stopped ? ' Playback stopped because this entry moved to a different file; play it again when ready.' : ''}`;
        showToast(state.notice);
        render();
      } else {
        const data = await localApi(`/api/local-music/${trackId}/relink`, {
          method: 'POST',
          body: JSON.stringify({ path: value }),
        });
        if (!mounted) return;
        applyLocalMusic(data);
        playlists.relink = null;
        const track = data.track || localTrackById(trackId);
        state.notice = `Relinked “${track?.title || 'local track'}”. Playlists keep the same track entry. The audio file was not changed.`;
        pendingFocusKey = targetPlaylistId ? `lp-row-${trackId}` : `local-row-${trackId}`;
        showToast(state.notice);
        render();
      }
    } catch (error) {
      if (!mounted) return;
      relink.busy = false;
      relink.error = error?.message || 'That file could not be relinked.';
      pendingFocusKey = relinkFocusKey(relink.trackId, relink.playlistId || '', 'path');
      render();
    }
  }

  async function browseLocalRelink(trackId, playlistId = '') {
    if (!isDesktop()) {
      showToast('Enter the full path to the moved audio file.');
      return;
    }
    try {
      const picked = await invokeTauri('pick_project_path', { kind: 'file' });
      if (!picked || !mounted) return;
      const relink = state.local.playlists.relink;
      if (!relink || relink.trackId !== trackId || (relink.playlistId || '') !== playlistId) return;
      relink.path = String(picked);
      await submitLocalRelink(trackId, picked, playlistId);
    } catch (error) {
      const relink = state.local.playlists.relink;
      if (mounted && relink && relink.trackId === trackId && (relink.playlistId || '') === playlistId) {
        relink.error = error?.message || 'The file picker could not open.';
        pendingFocusKey = relinkFocusKey(trackId, playlistId, 'path');
        render();
      }
    }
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
      if (state.localQueue.length) {
        const nextId = nextLocalQueueId(1, { wrap: false, queueOnly: true });
        if (nextId && nextId !== state.localPlayer.trackId) {
          playLocalTrack(nextId, { keepQueue: true, queueLabel: state.localQueueLabel }).catch(() => {});
          return;
        }
      }
      render();
    });
    audio.addEventListener('error', () => {
      if (!mounted || !state.localPlayer.trackId) return;
      state.localPlayer.playing = false;
      state.local.error = { message: 'Hera could not play that local file. Check that it still exists and is a supported format.' };
      render();
    });
    localAudio = audio;
    return audio;
  }

  function stopLocalPlayback({ clear = true, notify = false } = {}) {
    if (clear) {
      state.localQueue = [];
      state.localQueueLabel = '';
    }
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

  async function playLocalTrack(id, options = {}) {
    const track = localTrackById(id);
    if (!track) return;
    if (track.missing) {
      state.local.error = { message: `“${track.title || 'That local track'}” is missing. Relink the file before playing it.` };
      if (mounted) render();
      return;
    }
    const audio = ensureLocalAudio();
    if (Array.isArray(options.queue)) {
      state.localQueue = [...new Set(options.queue)].filter((queueId) => {
        const queued = localTrackById(queueId);
        return queued && !queued.missing;
      });
      state.localQueueLabel = String(options.queueLabel || '');
    } else if (options.keepQueue) {
      if (options.queueLabel) state.localQueueLabel = String(options.queueLabel);
    } else {
      state.localQueue = [];
      state.localQueueLabel = '';
    }
    if (state.localPlayer.trackId === id) {
      if (audio.paused) {
        try {
          await audio.play();
        } catch {
          state.local.error = { message: 'Hera could not play that local file.' };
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
    state.notice = state.localQueueLabel ? `Playing local playlist “${state.localQueueLabel}”.` : 'Playing local file.';
    try {
      await audio.play();
      state.localPlayer.playing = true;
    } catch {
      state.localPlayer.playing = false;
      state.notice = '';
      state.local.error = { message: 'Hera could not play that local file. Check that it still exists and is a supported format.' };
    }
    if (mounted) render();
  }

  function nextLocalQueueId(direction, { wrap = true, queueOnly = false } = {}) {
    let ids = state.localQueue.length ? [...state.localQueue] : queueOnly ? [] : localVisibleTracks().map((track) => track.id);
    if (!ids.length) return '';
    ids = ids.filter((id) => {
      const track = localTrackById(id);
      return track && !track.missing;
    });
    if (!ids.length) return '';
    const current = ids.indexOf(state.localPlayer.trackId);
    if (current < 0) return direction >= 0 ? ids[0] : ids[ids.length - 1];
    if (ids.length === 1) return '';
    for (let step = 1; step <= ids.length; step += 1) {
      const index = current + direction * step;
      if (wrap) {
        const wrapped = ((index % ids.length) + ids.length) % ids.length;
        if (wrapped !== current) return ids[wrapped];
      } else if (index >= 0 && index < ids.length) {
        return ids[index];
      } else {
        return '';
      }
    }
    return '';
  }

  function playAdjacentLocal(direction) {
    const id = nextLocalQueueId(direction, { wrap: true });
    if (!id || id === state.localPlayer.trackId) return;
    playLocalTrack(id, { keepQueue: state.localQueue.length > 0, queueLabel: state.localQueueLabel }).catch(() => {});
  }

  async function playLocalPlaylist(playlistId, startTrackId = '') {
    const playlist = localPlaylistById(playlistId);
    if (!playlist) return;
    const queue = playlist.trackIds.filter((id) => {
      const track = localTrackById(id);
      return track && !track.missing;
    });
    if (!queue.length) {
      state.notice = `No playable tracks in “${playlist.name}”. Relink missing files or add available local tracks first.`;
      if (mounted) render();
      return;
    }
    const targetId = startTrackId && queue.includes(startTrackId) ? startTrackId : queue[0];
    await playLocalTrack(targetId, { queue, queueLabel: playlist.name });
  }

  function loadLocalImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Hera could not read that image.'));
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
    if (!ctx) throw new Error('Hera could not prepare that image.');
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
        reader.onerror = () => reject(new Error('Hera could not read that image.'));
        reader.readAsDataURL(file);
      });
      const probe = await loadLocalImage(sourceDataUrl);
      if (!probe.naturalWidth || !probe.naturalHeight) throw new Error('That image has no readable size.');
      if (!state.localArtEdit || state.localArtEdit.id !== edit.id) return;
      state.localArtEdit.sourceDataUrl = sourceDataUrl;
      state.localArtEdit.error = '';
    } catch (error) {
      if (state.localArtEdit) state.localArtEdit.error = error?.message || 'Hera could not read that image.';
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
      state.notice = 'Artwork saved in Hera. Original audio and tags were not changed.';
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
        ensureLocalMusicLoaded();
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
        await loadLocalPlaylists();
        break;
      case 'lp-refresh':
        await loadLocalPlaylists();
        break;
      case 'local-play': {
        const contextPlaylistId = element.dataset.listeningContextPlaylist || '';
        if (contextPlaylistId) await playLocalPlaylist(contextPlaylistId, element.dataset.localId || '');
        else await playLocalTrack(element.dataset.localId || '');
        break;
      }
      case 'lp-new':
        openLocalPlaylistEditor(null, element);
        break;
      case 'lp-edit': {
        const playlist = localPlaylistById(element.dataset.localId || '');
        if (playlist) openLocalPlaylistEditor(playlist, element);
        break;
      }
      case 'lp-editor-cancel':
        if (state.local.playlists.editor && !state.local.playlists.editor.saving) {
          const returnFocus = state.local.playlists.editor.returnFocus || 'lp-new';
          state.local.playlists.editor = null;
          pendingFocusKey = returnFocus;
          render();
        }
        break;
      case 'lp-cover-remove': {
        const editor = state.local.playlists.editor;
        if (editor && !editor.saving) {
          editor.coverDataUrl = '';
          editor.coverPreview = '';
          editor.removeCover = Boolean(editor.hadCover);
          render();
        }
        break;
      }
      case 'lp-open':
        state.local.playlists.activeId = element.dataset.localId || '';
        state.local.playlists.relink = null;
        state.local.playlists.drag = null;
        render();
        break;
      case 'lp-close': {
        const activeId = state.local.playlists.activeId;
        state.local.playlists.activeId = '';
        state.local.playlists.relink = null;
        state.local.playlists.drag = null;
        if (activeId) pendingFocusKey = `lp-open-${activeId}`;
        render();
        break;
      }
      case 'lp-delete': {
        const playlist = localPlaylistById(element.dataset.localId || '');
        if (playlist) confirmDeleteLocalPlaylist(playlist);
        break;
      }
      case 'lp-play':
        await playLocalPlaylist(element.dataset.localId || '');
        break;
      case 'lp-add-selected':
        await addSelectedToLocalPlaylist(state.local.playlists.targetId);
        break;
      case 'lp-clear-selection':
        state.local.playlists.selectedTrackIds = [];
        render();
        break;
      case 'lp-add-one': {
        const track = localTrackById(element.dataset.localId || '');
        if (track) openLocalPlaylistPicker(track, element);
        break;
      }
      case 'lp-move-up':
        await moveLocalPlaylistTrack(element.dataset.localId || '', element.dataset.trackId || '', -1);
        break;
      case 'lp-move-down':
        await moveLocalPlaylistTrack(element.dataset.localId || '', element.dataset.trackId || '', 1);
        break;
      case 'lp-remove-track':
        await removeLocalPlaylistTrack(element.dataset.localId || '', element.dataset.trackId || '');
        break;
      case 'lp-relink-open':
        openLocalRelink(element.dataset.localId || '', element.dataset.playlistId || '');
        break;
      case 'lp-relink-cancel':
        if (state.local.playlists.relink && !state.local.playlists.relink.busy) {
          const relink = state.local.playlists.relink;
          state.local.playlists.relink = null;
          pendingFocusKey = relinkFocusKey(relink.trackId, relink.playlistId || '', 'open');
          render();
        }
        break;
      case 'lp-relink-browse':
        await browseLocalRelink(element.dataset.localId || '', element.dataset.playlistId || '');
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
        if (track && !track.missing) {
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
      case 'hera-queue-add': {
        let track = null;
        try {
          track = JSON.parse(element.dataset.listeningTrack || 'null');
        } catch {
          track = null;
        }
        if (track?.uri) heraQueueAdd(track);
        break;
      }
      case 'hera-queue-play':
        await playHeraQueueItem(element.dataset.listeningId || '');
        break;
      case 'hera-queue-clear':
        heraQueueClear();
        break;
      case 'hera-queue-remove':
        heraQueueRemove(element.dataset.listeningId || '');
        break;
      case 'hera-queue-up':
        heraQueueMove(element.dataset.listeningId || '', -1);
        break;
      case 'hera-queue-down':
        heraQueueMove(element.dataset.listeningId || '', 1);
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
    if (!ctx) throw new Error('Hera could not prepare that cover image.');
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
                <p class="fine">Spotify needs a square JPEG under 256 KB. Hera converts it.</p>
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
            <p class="fine">Only the playlist owner can change details and cover. Spotify limits name to 100 and description to 300 characters in Hera.</p>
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
                reader.onerror = () => reject(new Error('Hera could not read that image.'));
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
              showError(coverError, error?.message || 'Hera could not read that cover image.');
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
                showError(coverError, error?.message || 'Hera could not prepare that cover image.');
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
      bodyHtml: `<p>Spotify's API cannot permanently delete a playlist from Hera. This removes <strong>${esc(playlist.title || 'the playlist')}</strong> from your Spotify library. Followers keep their copy, and you can restore it later by opening the playlist in Spotify.</p>`,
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
          label: 'Add to Hera queue',
          iconName: 'list',
          disabled: !canQueue,
          run: () =>
            heraQueueAdd({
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

  function playlistDragRowFromTarget(target) {
    const row = target instanceof Element ? target.closest('.listening-lp-track[data-lp-drag-row]') : null;
    return row && container.contains(row) ? row : null;
  }

  function onDragStart(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('button, a, input, textarea, select, label')) {
      event.preventDefault();
      return;
    }
    const row = playlistDragRowFromTarget(target);
    if (!row) return;
    const playlists = state.local.playlists;
    const playlistId = row.dataset.lpPlaylist || '';
    const trackId = row.dataset.lpTrack || '';
    const playlist = localPlaylistById(playlistId);
    if (!playlistId || !trackId || !playlist || !playlist.trackIds.includes(trackId) || playlists.busy) {
      event.preventDefault();
      return;
    }
    playlists.drag = { playlistId, trackId };
    row.classList.add('is-dragging');
    if (event.dataTransfer) {
      try {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', trackId);
      } catch {
        /* Synthetic events can omit a writable DataTransfer. */
      }
      try {
        event.dataTransfer.setDragImage(row, 24, 20);
      } catch {
        /* Optional drag image. */
      }
    }
  }

  function onDragOver(event) {
    const drag = state.local.playlists.drag;
    if (!drag) return;
    const row = playlistDragRowFromTarget(event.target);
    if (!row || row.dataset.lpPlaylist !== drag.playlistId) return;
    event.preventDefault();
    if (row.dataset.lpTrack === drag.trackId) {
      row.classList.remove('is-drop-before', 'is-drop-after');
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
      return;
    }
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    const rect = row.getBoundingClientRect();
    const position = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    row.classList.toggle('is-drop-before', position === 'before');
    row.classList.toggle('is-drop-after', position === 'after');
  }

  function onDragLeave(event) {
    if (!state.local.playlists.drag) return;
    const target = event.target instanceof Element ? event.target : null;
    const row = target?.closest('.listening-lp-track[data-lp-drag-row]');
    if (!row) return;
    const related = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    if (related && row.contains(related)) return;
    row.classList.remove('is-drop-before', 'is-drop-after');
  }

  function onDrop(event) {
    const drag = state.local.playlists.drag;
    if (!drag) return;
    const row = playlistDragRowFromTarget(event.target);
    if (!row || row.dataset.lpPlaylist !== drag.playlistId) {
      clearLocalPlaylistDrag();
      return;
    }
    event.preventDefault();
    const rect = row.getBoundingClientRect();
    const position = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    const targetId = row.dataset.lpTrack || '';
    clearLocalPlaylistDrag();
    if (!targetId || targetId === drag.trackId) return;
    const playlist = localPlaylistById(drag.playlistId);
    if (!playlist) return;
    const next = reorderLocalPlaylistIds(playlist.trackIds, drag.trackId, targetId, position);
    saveLocalPlaylistOrder(drag.playlistId, next, drag.trackId).catch(() => {});
  }

  function onDoubleClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('button, a, input, textarea, select, label, .listening-lp-drag-handle, .listening-local-art-editor, .listening-relink-form')) return;
    const localRow = target.closest('[data-listen-local]');
    if (localRow && container.contains(localRow)) {
      event.preventDefault();
      const trackId = localRow.dataset.listenLocal || '';
      const track = localTrackById(trackId);
      if (!track || track.missing) {
        showToast('Relink this missing file before playing.');
        return;
      }
      const playlistId = localRow.dataset.listenPlaylist || '';
      if (playlistId) playLocalPlaylist(playlistId, trackId).catch(() => {});
      else playLocalTrack(trackId).catch(() => {});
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
    const playlistForm = event.target instanceof Element ? event.target.closest('[data-listening-form="local-playlist-edit"]') : null;
    if (playlistForm) {
      event.preventDefault();
      saveLocalPlaylistEditor().catch(() => {});
      return;
    }
    const relinkForm = event.target instanceof Element ? event.target.closest('[data-listening-form="lp-relink"]') : null;
    if (relinkForm) {
      event.preventDefault();
      const trackId = relinkForm.dataset.localId || '';
      const playlistId = relinkForm.dataset.playlistId || '';
      const input = relinkForm.querySelector('[data-listening-input="lp-relink-path"]');
      submitLocalRelink(trackId, input?.value || '', playlistId).catch(() => {});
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
    } else if (target.matches('[data-listening-input="local-playlist-name"]')) {
      const editor = state.local.playlists.editor;
      if (editor) {
        editor.name = target.value;
        if (editor.error) editor.error = '';
      }
    } else if (target.matches('[data-listening-input="local-playlist-description"]')) {
      const editor = state.local.playlists.editor;
      if (editor) editor.description = target.value;
    } else if (target.matches('[data-listening-input="lp-relink-path"]')) {
      const relink = state.local.playlists.relink;
      if (relink && target.dataset.localId === relink.trackId && (target.dataset.playlistId || '') === (relink.playlistId || '')) {
        relink.path = target.value;
        if (relink.error) {
          relink.error = '';
          const errorEl = target.closest('.listening-relink-form')?.querySelector('[role="alert"]');
          if (errorEl) errorEl.hidden = true;
        }
      }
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
    if (target.matches('[data-listening-check="local-track"]')) {
      if (target instanceof HTMLInputElement) {
        const id = target.dataset.localId || '';
        const selected = new Set(state.local.playlists.selectedTrackIds);
        if (target.checked) selected.add(id);
        else selected.delete(id);
        state.local.playlists.selectedTrackIds = [...selected];
        render();
      }
    } else if (target.matches('[data-listening-check="local-select-all"]')) {
      if (target instanceof HTMLInputElement) {
        const selected = new Set(state.local.playlists.selectedTrackIds);
        for (const track of localVisibleTracks()) {
          if (target.checked) selected.add(track.id);
          else selected.delete(track.id);
        }
        state.local.playlists.selectedTrackIds = [...selected];
        render();
      }
    } else if (target.matches('[data-listening-select="lp-target"]')) {
      state.local.playlists.targetId = target.value || '';
    } else if (target.matches('[data-listening-input="local-playlist-cover"]')) {
      const file = target instanceof HTMLInputElement ? target.files?.[0] : null;
      handleLocalPlaylistCoverFile(file);
    } else if (target.matches('[data-listening-select="local-sort"]')) {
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
    if (pendingFocusKey) {
      const key = pendingFocusKey;
      pendingFocusKey = '';
      const target = [...body.querySelectorAll('[data-focus-key]')].find((entry) => entry.dataset.focusKey === key);
      if (target instanceof HTMLElement && !target.matches(':disabled')) {
        try {
          target.focus({ preventScroll: false });
        } catch {
          /* focus restoration is best-effort */
        }
      }
    }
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


  return { mount, update, destroy };
}
