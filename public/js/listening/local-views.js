/* Local music and Beast local-playlist rendering.
   Pure view builders receive live controller state and lookup helpers through ctx. */

import { isDesktop } from '../core.js';
import { esc, icon } from '../utils.js';
import { MAX_TRACK_MS, actionButton, artMarkup, formatTime, iconButton } from './helpers.js';

export function createLocalViews(ctx) {
  const { state, localTrackById, localPlaylistById, relinkFocusKey, localVisibleTracks } = ctx;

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

  function localRelinkFormHtml(track, { playlistId = '', title = '', absent = false } = {}) {
    const relink = state.local.playlists.relink;
    const trackId = track?.id || '';
    if (!trackId || !relink || relink.trackId !== trackId || (relink.playlistId || '') !== playlistId) return '';
    const name = title || track?.title || 'local track';
    const inputId = `listening-relink-path-${esc(playlistId ? `detail-${trackId}` : trackId)}`;
    const helpId = `${inputId}-help`;
    const focusFor = (part) => relinkFocusKey(trackId, playlistId, part);
    const isAbsent = Boolean(absent || !track?.title && !localTrackById(trackId));
    return `<form class="listening-relink-form" data-listening-form="lp-relink" data-local-id="${esc(trackId)}" data-playlist-id="${esc(playlistId)}" role="group" aria-label="Relink ${esc(name)}">
        <label class="listening-relink-label" for="${inputId}">Path to the moved audio file</label>
        <div class="listening-relink-row">
          <input id="${inputId}" type="text" autocomplete="off" spellcheck="false" placeholder="Full path to the moved audio file" value="${esc(relink.path || '')}" data-listening-input="lp-relink-path" data-local-id="${esc(trackId)}" data-playlist-id="${esc(playlistId)}" data-focus-key="${focusFor('path')}" aria-describedby="${helpId}" ${relink.busy ? 'disabled' : ''} />
          ${isDesktop() ? `<button type="button" class="btn btn-outline btn-small" data-listening-action="lp-relink-browse" data-local-id="${esc(trackId)}" data-playlist-id="${esc(playlistId)}" data-focus-key="${focusFor('browse')}" ${relink.busy ? 'disabled' : ''}>${icon('folder', 13)}Browse…</button>` : ''}
          <button type="submit" class="btn btn-accent btn-small" data-focus-key="${focusFor('submit')}" ${relink.busy ? 'disabled' : ''}>${relink.busy ? 'Relinking…' : 'Relink'}</button>
          <button type="button" class="btn btn-quiet btn-small" data-listening-action="lp-relink-cancel" data-local-id="${esc(trackId)}" data-playlist-id="${esc(playlistId)}" data-focus-key="${focusFor('cancel')}" ${relink.busy ? 'disabled' : ''}>Cancel</button>
        </div>
        <p class="fine" id="${helpId}">${isAbsent ? 'Choose the audio file for this playlist entry. Beast adds it to Local files and leaves the file unchanged.' : 'Choose the same audio file at its new location. Playlists keep the same track entry. The audio file is not changed.'}</p>
        ${relink.error ? `<p class="form-error spotify-inline-error" role="alert">${icon('alert', 14)} ${esc(relink.error)}</p>` : ''}
      </form>`;
  }

  function localPlaylistCoverMarkup(playlist, extraClass = '') {
    const cls = `listening-lp-cover${extraClass ? ` ${extraClass}` : ''}`;
    if (playlist.coverUrl) {
      return `<span class="${cls}"><img src="${esc(playlist.coverUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" /></span>`;
    }
    return `<span class="${cls} listening-lp-cover--empty" aria-hidden="true">${icon('list', 20)}</span>`;
  }

  function localPlaylistEditorHtml(editor) {
    if (!editor) return '';
    const preview = editor.coverPreview || '';
    return `<form class="listening-lp-editor" data-listening-form="local-playlist-edit" aria-label="${editor.id ? 'Edit Beast playlist' : 'New Beast playlist'}">
      <div class="listening-lp-editor-head">
        <div><p class="eyebrow">${editor.id ? 'Edit playlist' : 'New playlist'}</p><h4 class="listening-lp-editor-title">${editor.id ? 'Playlist details and cover' : 'Create a Beast playlist'}</h4></div>
        <span class="listening-source-tag">Local only</span>
      </div>
      <div class="listening-lp-editor-grid">
        <div class="listening-lp-cover-editor">
          <div class="listening-lp-cover-preview">${preview ? `<img src="${esc(preview)}" alt="Playlist cover preview" />` : `<span class="listening-lp-cover-empty" aria-hidden="true">${icon('image', 24)}</span>`}</div>
          <label class="btn btn-outline btn-small listening-cover-pick">${icon('upload', 14)}<span>${preview ? 'Change cover' : 'Choose cover'}</span><input type="file" accept="image/png,image/jpeg,image/webp" data-listening-input="local-playlist-cover" data-focus-key="lp-editor-cover" ${editor.saving ? 'disabled' : ''} /></label>
          ${preview ? `<button type="button" class="link-btn" data-listening-action="lp-cover-remove" data-focus-key="lp-cover-remove" ${editor.saving ? 'disabled' : ''}>Remove cover</button>` : ''}
          <span class="fine">PNG, JPEG, or WebP. Saved inside Beast only; your audio files stay untouched.</span>
        </div>
        <div class="listening-lp-editor-fields">
          <label class="field" for="listening-lp-name"><span class="field-label">Name</span><input id="listening-lp-name" type="text" maxlength="100" autocomplete="off" spellcheck="false" value="${esc(editor.name || '')}" data-listening-input="local-playlist-name" data-focus-key="lp-editor-name" ${editor.saving ? 'disabled' : ''} /></label>
          <label class="field" for="listening-lp-description"><span class="field-label">Description <span class="opt">Optional · 500 characters max</span></span><textarea id="listening-lp-description" rows="2" maxlength="500" data-listening-input="local-playlist-description" data-focus-key="lp-editor-desc" ${editor.saving ? 'disabled' : ''}>${esc(editor.description || '')}</textarea></label>
        </div>
      </div>
      ${editor.error ? `<p class="form-error spotify-inline-error" role="alert">${icon('alert', 14)} ${esc(editor.error)}</p>` : ''}
      <div class="listening-lp-editor-actions">
        <button type="submit" class="btn btn-accent btn-small" data-focus-key="lp-editor-save" ${editor.saving ? 'disabled' : ''}>${editor.saving ? 'Saving…' : editor.id ? 'Save changes' : 'Create playlist'}</button>
        <button type="button" class="btn btn-quiet btn-small" data-listening-action="lp-editor-cancel" data-focus-key="lp-editor-cancel" ${editor.saving ? 'disabled' : ''}>Cancel</button>
      </div>
    </form>`;
  }

  function localPlaylistTrackRowHtml(playlist, trackId, index) {
    const track = localTrackById(trackId);
    const missing = !track || track.missing === true;
    const isCurrent = trackId === state.localPlayer.trackId;
    const playing = isCurrent && state.localPlayer.playing;
    const title = track?.title || 'Unavailable local track';
    const subtitle = track ? [track.artist || 'Unknown artist', track.album].filter(Boolean).join(' · ') : 'Not found in your local library';
    const busy = state.local.playlists.busy;
    const playLabel = `${playing ? 'Pause' : 'Play'} ${title}`;
    const relinkOpenKey = relinkFocusKey(trackId, playlist.id, 'open');
    const relinkLabel = track ? `Relink ${title} audio file` : `Relink missing file for ${title}`;
    const relinkForm = localRelinkFormHtml(track || { id: trackId, title }, { playlistId: playlist.id, title, absent: !track });
    return `<li class="listening-track listening-local-track listening-lp-track${isCurrent ? ' is-current' : ''}${missing ? ' is-missing' : ''}" tabindex="-1" data-focus-key="lp-row-${esc(trackId)}" draggable="${busy ? 'false' : 'true'}" data-lp-drag-row data-lp-playlist="${esc(playlist.id)}" data-lp-track="${esc(trackId)}" data-listen-local="${esc(trackId)}" data-listen-playlist="${esc(playlist.id)}"${isCurrent ? ' aria-current="true"' : ''} title="${missing ? 'Missing or unavailable file' : 'Double-click to play'}">
        <span class="listening-lp-drag-handle" role="img" aria-label="Drag handle for ${esc(title)}" title="Drag to reorder">${icon('grip', 14)}</span>
        <span class="listening-track-index" aria-hidden="true">${playing ? icon('volume', 14) : icon('music', 14)}</span>
        ${track ? localCoverMarkup(track) : `<span class="spotify-art listening-lp-art-empty" aria-hidden="true">${icon('music', 18)}</span>`}
        <span class="listening-track-copy">
          <strong>${esc(title)}</strong>
          <small>${esc(subtitle)} <span class="listening-source-tag">Local only</span>${missing ? ' <span class="listening-missing-tag">Missing file</span>' : ''}${isCurrent ? ` <span class="listening-now-tag">${playing ? 'Now playing' : 'Current'}</span>` : ''}</small>
          ${missing ? `<span class="listening-local-missing-note">${track ? 'The file moved or is unavailable. Relink it to play, or remove it from this playlist.' : 'This track is not in your local library. Relink the audio file to restore it, or remove it from this playlist.'}</span>` : ''}
          ${missing ? relinkForm : ''}
        </span>
        <span class="listening-track-actions listening-lp-track-actions">
          ${missing
            ? `<button type="button" class="btn btn-outline btn-small" data-listening-action="lp-relink-open" data-local-id="${esc(trackId)}" data-playlist-id="${esc(playlist.id)}" data-focus-key="${esc(relinkOpenKey)}" aria-label="${esc(relinkLabel)}">${track ? 'Relink' : 'Relink file…'}</button>`
            : `<button type="button" class="listening-icon-btn" data-listening-action="local-play" data-local-id="${esc(trackId)}" data-listening-context-playlist="${esc(playlist.id)}" data-focus-key="lp-play-${esc(trackId)}" aria-label="${esc(playLabel)}" title="${esc(playLabel)}">${icon(playing ? 'pause' : 'play', 15)}</button>`}
          <button type="button" class="listening-icon-btn" data-listening-action="lp-move-up" data-local-id="${esc(playlist.id)}" data-track-id="${esc(trackId)}" data-focus-key="lp-up-${esc(trackId)}" aria-label="Move ${esc(title)} up" title="Move up" ${index <= 0 || busy ? 'disabled' : ''}>${icon('chevronUp', 15)}</button>
          <button type="button" class="listening-icon-btn" data-listening-action="lp-move-down" data-local-id="${esc(playlist.id)}" data-track-id="${esc(trackId)}" data-focus-key="lp-down-${esc(trackId)}" aria-label="Move ${esc(title)} down" title="Move down" ${index >= playlist.trackIds.length - 1 || busy ? 'disabled' : ''}>${icon('chevronDown', 15)}</button>
          <button type="button" class="listening-icon-btn" data-listening-action="lp-remove-track" data-local-id="${esc(playlist.id)}" data-track-id="${esc(trackId)}" data-focus-key="lp-remove-${esc(trackId)}" aria-label="Remove ${esc(title)} from playlist" title="Remove from playlist" ${busy ? 'disabled' : ''}>${icon('close', 15)}</button>
        </span>
      </li>`;
  }

  function localPlaylistDetailHtml(playlist) {
    const availableCount = playlist.trackIds.filter((id) => {
      const track = localTrackById(id);
      return track && !track.missing;
    }).length;
    const count = playlist.trackIds.length;
    const rows = playlist.trackIds.map((trackId, index) => localPlaylistTrackRowHtml(playlist, trackId, index)).join('');
    return `<article class="listening-lp-detail" aria-labelledby="listening-lp-active-title" aria-busy="${state.local.playlists.busy ? 'true' : 'false'}">
      <header class="listening-lp-detail-head">
        ${localPlaylistCoverMarkup(playlist, 'listening-lp-cover--large')}
        <div class="listening-lp-detail-copy">
          <p class="eyebrow">Beast playlist <span class="eyebrow-slash">/</span> <span class="listening-source-tag">Local only</span></p>
          <h4 id="listening-lp-active-title">${esc(playlist.name)}</h4>
          ${playlist.description ? `<p class="listening-lp-detail-desc">${esc(playlist.description)}</p>` : ''}
          <p class="fine listening-lp-detail-meta">${count} ${count === 1 ? 'track' : 'tracks'} · ${availableCount} playable · Only local files from this PC. Spotify playlists stay in Spotify and never receive these tracks.</p>
          <div class="listening-lp-detail-actions">
            <button type="button" class="btn btn-accent btn-small" data-listening-action="lp-play" data-local-id="${esc(playlist.id)}" data-focus-key="lp-play-all" ${availableCount && !state.local.playlists.busy ? '' : 'disabled'}>${icon('play', 14)}Play local playlist</button>
            <button type="button" class="btn btn-outline btn-small" data-listening-action="lp-edit" data-local-id="${esc(playlist.id)}" data-focus-key="lp-active-edit" ${state.local.playlists.busy ? 'disabled' : ''}>${icon('pencil', 14)}Edit details</button>
            <button type="button" class="btn btn-quiet btn-small" data-listening-action="lp-close" data-focus-key="lp-active-close">Close playlist</button>
          </div>
        </div>
      </header>
      ${count > 1 ? `<p class="fine listening-lp-drag-note" id="listening-lp-drag-note">Drag the handle to reorder tracks, or use the Move up and Move down buttons with a keyboard.</p>` : ''}
      ${rows ? `<ol class="listening-track-list listening-lp-tracks" aria-label="Tracks in ${esc(playlist.name)}"${count > 1 ? ` aria-describedby="listening-lp-drag-note"` : ''}>${rows}</ol>` : `<p class="listening-muted listening-lp-empty-note">This playlist is empty. Select local tracks and use Add selected above, or press the + button on a track below.</p>`}
    </article>`;
  }

  function localPlaylistsHtml() {
    const playlists = state.local.playlists;
    const items = playlists.items;
    const active = localPlaylistById(playlists.activeId);
    let listHtml = '';
    if (playlists.loading && !playlists.loaded) {
      listHtml = `<p class="listening-muted loading-line">${icon('refresh', 14)} Loading Beast playlists…</p>`;
    } else if (playlists.error && !items.length) {
      listHtml = `<div class="listening-inline-panel" role="alert">${icon('alert', 16)}<div><strong>Beast playlists did not load.</strong><p>${esc(playlists.error || '')}</p></div><div class="listening-inline-actions"><button type="button" class="btn btn-outline btn-small" data-listening-action="lp-refresh" data-focus-key="lp-retry">Try again</button></div></div>`;
    } else if (!items.length) {
      listHtml = `<div class="listening-lp-empty"><p>No Beast playlists yet. Choose <strong>New playlist</strong> above, then add tracks with the + button or by selecting tracks. <strong>Spotify playlists live in Spotify and are separate.</strong></p></div>`;
    } else {
      listHtml = `<div class="listening-lp-list" role="list" aria-label="Beast local playlists">${items
        .map((playlist) => {
          const isActive = active?.id === playlist.id;
          const count = playlist.trackIds.length;
          const missingCount = playlist.trackIds.filter((id) => {
            const track = localTrackById(id);
            return !track || track.missing;
          }).length;
          return `<div class="listening-lp-card${isActive ? ' is-active' : ''}" role="listitem">
            <button type="button" class="listening-lp-open" data-listening-action="lp-open" data-local-id="${esc(playlist.id)}" data-focus-key="lp-open-${esc(playlist.id)}" aria-pressed="${isActive ? 'true' : 'false'}" aria-label="Open Beast playlist ${esc(playlist.name)}">
              ${localPlaylistCoverMarkup(playlist)}
              <span class="listening-lp-copy">
                <strong>${esc(playlist.name)}</strong>
                <small>${count} ${count === 1 ? 'track' : 'tracks'}${missingCount ? ` · ${missingCount} missing` : ''}</small>
                ${playlist.description ? `<span class="listening-lp-desc">${esc(playlist.description)}</span>` : ''}
                <span class="listening-source-tag">Local only</span>
              </span>
            </button>
            <div class="listening-lp-card-actions">
              <button type="button" class="listening-icon-btn" data-listening-action="lp-edit" data-local-id="${esc(playlist.id)}" data-focus-key="lp-edit-${esc(playlist.id)}" aria-label="Edit playlist ${esc(playlist.name)}" title="Edit playlist">${icon('pencil', 15)}</button>
              <button type="button" class="listening-icon-btn" data-listening-action="lp-delete" data-local-id="${esc(playlist.id)}" data-focus-key="lp-delete-${esc(playlist.id)}" aria-label="Delete playlist ${esc(playlist.name)}" title="Delete playlist">${icon('trash', 15)}</button>
            </div>
          </div>`;
        })
        .join('')}</div>`;
    }
    return `<section class="listening-local-playlists" aria-labelledby="listening-lp-heading">
      <div class="listening-lp-head">
        <div>
          <p class="eyebrow">Beast playlists <span class="eyebrow-slash">/</span> Local only</p>
          <h3 id="listening-lp-heading">Your local playlists</h3>
          <p class="fine listening-lp-limit">Beast local playlists hold only local files from this PC, in your own order. Spotify playlists stay in Spotify and are separate — local tracks are never uploaded or synced to Spotify.</p>
        </div>
        <button type="button" class="btn btn-outline btn-small" data-listening-action="lp-new" data-focus-key="lp-new">${icon('plus', 13)}New playlist</button>
      </div>
      ${playlists.error && items.length ? `<p class="form-error spotify-inline-error" role="alert">${icon('alert', 14)} ${esc(playlists.error)}</p>` : ''}
      ${localPlaylistEditorHtml(playlists.editor)}
      ${listHtml}
      ${active ? localPlaylistDetailHtml(active) : ''}
    </section>`;
  }

  function localSelectionBarHtml() {
    const local = state.local;
    const list = localVisibleTracks();
    if (!local.tracks.length) return '';
    const playlists = local.playlists;
    const selectedTracks = playlists.selectedTrackIds.map((id) => localTrackById(id)).filter(Boolean);
    const selectedSet = new Set(selectedTracks.map((track) => track.id));
    const selectedCount = selectedTracks.length;
    const allVisibleSelected = list.length > 0 && list.every((track) => selectedSet.has(track.id));
    const target = localPlaylistById(playlists.targetId) || localPlaylistById(playlists.activeId) || playlists.items[0] || null;
    const targetId = target?.id || '';
    return `<div class="listening-local-selectbar" role="group" aria-label="Select local tracks and add them to a Beast playlist">
      <label class="listening-check"><input type="checkbox" data-listening-check="local-select-all" data-focus-key="local-select-all" ${allVisibleSelected ? 'checked' : ''} ${list.length ? '' : 'disabled'} /><span>Select all shown</span></label>
      <span class="fine listening-selection-count" data-local-selection-count>${selectedCount} selected</span>
      ${selectedCount ? `<button type="button" class="link-btn" data-listening-action="lp-clear-selection" data-focus-key="lp-clear-selection">Clear selection</button>` : ''}
      <span class="listening-local-addto">
        ${playlists.items.length
          ? `<label class="listening-local-addto-target" for="listening-lp-target"><span class="sr-only">Playlist for selected tracks</span><select id="listening-lp-target" data-listening-select="lp-target" data-focus-key="lp-target">${playlists.items.map((playlist) => `<option value="${esc(playlist.id)}" ${playlist.id === targetId ? 'selected' : ''}>${esc(playlist.name)}</option>`).join('')}</select></label>
            <button type="button" class="btn btn-accent btn-small" data-listening-action="lp-add-selected" data-focus-key="lp-add-selected" ${selectedCount && !playlists.busy ? '' : 'disabled'}>${icon('plus', 13)}Add selected${selectedCount ? ` (${selectedCount})` : ''}</button>`
          : `<span class="fine">Create a Beast playlist below, then add selected local tracks.</span>`}
      </span>
    </div>`;
  }

  function localTrackRowHtml(track, isCurrent) {
    const playing = isCurrent && state.localPlayer.playing;
    const missing = track.missing === true;
    const selected = state.local.playlists.selectedTrackIds.includes(track.id);
    const subtitle = [track.artist || 'Unknown artist', track.album].filter(Boolean).join(' · ');
    const playLabel = missing ? `${track.title || 'Local track'} is missing` : `${playing ? 'Pause' : 'Play'} ${track.title || 'local track'}`;
    return `<li class="listening-track listening-local-track${isCurrent ? ' is-current' : ''}${missing ? ' is-missing' : ''}${selected ? ' is-selected' : ''}" tabindex="-1" data-focus-key="local-row-${esc(track.id)}" data-listen-local="${esc(track.id)}"${isCurrent ? ' aria-current="true"' : ''} title="${missing ? 'Missing file — relink it to play' : 'Double-click to play'}">
        <label class="listening-local-check"><input type="checkbox" data-listening-check="local-track" data-local-id="${esc(track.id)}" data-focus-key="local-select-${esc(track.id)}" aria-label="Select ${esc(track.title || 'local track')} for a Beast playlist" ${selected ? 'checked' : ''} /></label>
        <span class="listening-track-index" aria-hidden="true">${playing ? icon('volume', 14) : icon('music', 14)}</span>
        ${localCoverMarkup(track)}
        <span class="listening-track-copy">
          <strong>${esc(track.title || 'Untitled track')}</strong>
          <small>${esc(subtitle)} <span class="listening-source-tag">Local · ${esc(track.format || 'File')}</span>${missing ? ' <span class="listening-missing-tag">Missing file</span>' : ''}${isCurrent ? ` <span class="listening-now-tag">${playing ? 'Now playing' : 'Current'}</span>` : ''}</small>
          ${missing ? `<span class="listening-local-missing-note">The file moved or is unavailable. Use Relink to point Beast at it again.</span>` : ''}
          ${missing ? localRelinkFormHtml(track) : ''}
        </span>
        <span class="listening-track-actions">
          <button type="button" class="listening-icon-btn" data-listening-action="local-play" data-local-id="${esc(track.id)}" data-focus-key="local-play-${esc(track.id)}" aria-label="${esc(playLabel)}" title="${esc(playLabel)}" ${missing ? 'disabled' : ''}>${icon(playing ? 'pause' : 'play', 15)}</button>
          <button type="button" class="listening-icon-btn" data-listening-action="local-art-edit" data-local-id="${esc(track.id)}" data-focus-key="local-art-${esc(track.id)}" aria-label="Artwork for ${esc(track.title || 'local track')}" title="Artwork" ${missing ? 'disabled' : ''}>${icon('image', 15)}</button>
          <button type="button" class="listening-icon-btn" data-listening-action="lp-add-one" data-local-id="${esc(track.id)}" data-focus-key="local-addto-${esc(track.id)}" aria-label="Add ${esc(track.title || 'local track')} to a Beast playlist" title="Add to Beast playlist" ${missing ? 'disabled' : ''}>${icon('plus', 15)}</button>
          ${missing ? `<button type="button" class="btn btn-outline btn-small" data-listening-action="lp-relink-open" data-local-id="${esc(track.id)}" data-playlist-id="" data-focus-key="lp-relink-open-${esc(track.id)}" aria-label="Relink ${esc(track.title || 'local track')} audio file">Relink</button>` : ''}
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
      ${localSelectionBarHtml()}
      ${localPlaylistsHtml()}
      <details class="listening-local-path">
        <summary>Enter a folder or file path</summary>
        <form class="listening-local-add-form" data-listening-form="local-add">
          <label class="sr-only" for="listening-local-path">Folder or audio file path</label>
          <input id="listening-local-path" type="text" autocomplete="off" spellcheck="false" placeholder="Folder or audio file path" data-focus-key="local-path" />
          <button type="submit" class="btn btn-outline btn-small">Add path</button>
        </form>
      </details>
      <details class="listening-local-help">
        <summary>Local files, artwork, playlists, and formats</summary>
        <p>Supported formats: ${esc(formats)}. Beast plays files through this app's audio engine, reads basic MP3 tags, and saves artwork and cropping inside Beast. It never edits your original audio files or embedded tags.</p>
        <p>Beast local playlists reference local files by a stable ID and only play files on this PC. They are separate from Spotify: local tracks are never added to Spotify playlists or synced to other devices, and Spotify playlists stay in Spotify.</p>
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
        <span class="fine listening-bar-meta">Plays inside Beast · Local-only; Spotify playlists stay separate</span>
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

  return {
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
  };
}
