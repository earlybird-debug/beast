/* Spotify setup, player, queue, browse, library, search, and detail rendering.
   Pure view builders receive live controller state and lookup helpers through ctx. */

import { isDesktop } from '../core.js';
import { esc, icon } from '../utils.js';
import { SPOTIFY_REDIRECT_URI } from '../spotify-sdk-client.js';
import {
  DASHBOARD_URL,
  LIBRARY_TABS,
  MAX_TRACK_MS,
  SPOTIFY_GUIDE_URL,
  actionButton,
  artMarkup,
  artistNames,
  countLabel,
  errorHtml,
  externalButton,
  externalIconButton,
  formatCount,
  formatTime,
  iconButton,
  localOpenButton,
  maskClientId,
  panelMarkup,
  playlistContextPayload,
  repeatLabel,
  setupOpenButton,
  trackContextPayload,
  trackPayload,
} from './helpers.js';
import { session } from './session.js';

export function createSpotifyViews(ctx) {
  const { state, playerReady, orderPlaylistsWithPins, isPlaylistPinned, localOnlyHtml, localDockHtml } = ctx;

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

  return {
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
  };
}
