/* Beast server module: spotify. Split from server.js; behavior preserved. */

import { HttpError } from './core.js';

/* ------------------------------------------------------------------ */
/* Spotify prototype: synthetic demo state + cover proxy              */
/* No Spotify account or audio is involved in demo mode.              */
/* ------------------------------------------------------------------ */

export const SPOTIFY_COVER_TTL = 60 * 60 * 1000;
export const spotifyCoverCache = new Map();
export const SPOTIFY_DEMO_TRACKS = [
  { key: 'demo-slow-architecture', name: 'Slow Architecture', artist: 'Sample Ensemble', album: 'Paper Rooms', durationMs: 214000, tone: 0 },
  { key: 'demo-paper-lanterns', name: 'Paper Lanterns', artist: 'North Window', album: 'Quiet Drafts', durationMs: 187000, tone: 1 },
  { key: 'demo-afterglow', name: 'Afterglow', artist: 'Sample Ensemble', album: 'Paper Rooms', durationMs: 243000, tone: 2 },
  { key: 'demo-night-bus', name: 'Night Bus', artist: 'North Window', album: 'Quiet Drafts', durationMs: 201000, tone: 3 },
];

export function createSpotifyDemoState() {
  const now = Date.now();
  return {
    order: SPOTIFY_DEMO_TRACKS.map((_, index) => index),
    orderPos: 0,
    status: 'paused',
    position: { position_ms: 36000, timestamp_ms: now, speed: 0 },
    volume: 62,
    is_active: true,
    logged_in: true,
    device_name: 'Beast Demo',
    options: { shuffle: false, repeat: 'off' },
  };
}

export let spotifyDemoState = createSpotifyDemoState();

export function spotifyDemoEntity(track) {
  const slug = track.key;
  return {
    uri: `spotify:track:${slug}`,
    entity_type: 'track',
    decorations: {
      identity: { name: track.name },
      parent: {
        entity: {
          uri: `spotify:album:${slug}-album`,
          entity_type: 'album',
          decorations: { identity: { name: track.album } },
        },
      },
      creators: [
        {
          entity: {
            uri: `spotify:artist:${slug}-artist`,
            entity_type: 'artist',
            decorations: { identity: { name: track.artist } },
          },
        },
      ],
      playback: { duration_ms: track.durationMs, content_ratings: [] },
    },
    mock: { tone: track.tone, demo: true },
  };
}

export function spotifyDemoQueueEntry(track) {
  return { uid: `spotify:track:${track.key}`, source: 'context', item: spotifyDemoEntity(track) };
}

export function spotifyDemoCurrent(state) {
  return SPOTIFY_DEMO_TRACKS[state.order[state.orderPos] ?? 0];
}

export function spotifyDemoPositionAt(state, now) {
  const track = spotifyDemoCurrent(state);
  const anchor = state.position;
  const elapsed = anchor.speed === 1 ? Math.max(0, now - Number(anchor.timestamp_ms || now)) : 0;
  return Math.max(0, Math.min(track.durationMs, Number(anchor.position_ms || 0) + elapsed * (anchor.speed || 0)));
}

export function advanceSpotifyDemo(state, now = Date.now()) {
  if (state.status !== 'playing') return;
  let pos = spotifyDemoPositionAt(state, now);
  let track = spotifyDemoCurrent(state);
  let guard = 0;
  while (pos >= track.durationMs && guard < 120) {
    guard += 1;
    if (state.options.repeat === 'track') {
      pos %= track.durationMs;
      break;
    }
    pos -= track.durationMs;
    state.orderPos = (state.orderPos + 1) % state.order.length;
    track = spotifyDemoCurrent(state);
  }
  state.position = { position_ms: Math.round(pos), timestamp_ms: now, speed: 1 };
}

export function spotifyDemoSnapshot(state, now = Date.now()) {
  advanceSpotifyDemo(state, now);
  const track = spotifyDemoCurrent(state);
  const playing = state.status === 'playing';
  const actions = {};
  if (state.is_active) {
    actions[playing ? 'pause' : 'play'] = {};
    actions.skip_next = {};
    actions.skip_prev = {};
    actions.seek = {};
    actions.shuffle = {};
    actions.set_repeat = {};
  } else {
    actions.activate = {};
  }
  const previous = state.order
    .slice(0, state.orderPos)
    .reverse()
    .map((index) => spotifyDemoQueueEntry(SPOTIFY_DEMO_TRACKS[index]));
  const upcoming = state.order
    .slice(state.orderPos + 1)
    .map((index) => spotifyDemoQueueEntry(SPOTIFY_DEMO_TRACKS[index]));
  return {
    status: state.status,
    item: spotifyDemoEntity(track),
    context: {
      uri: 'spotify:playlist:beast-demo-queue',
      entity_type: 'playlist',
      decorations: { identity: { name: 'Beast demo queue' } },
    },
    position: { ...state.position },
    volume: state.volume,
    is_active: state.is_active,
    options: { shuffle: state.options.shuffle, repeat: state.options.repeat, playback_speed: 1, modes: {} },
    available_actions: actions,
    queue: { previous, upcoming },
  };
}

export function spotifyDemoPayload() {
  const now = Date.now();
  const state = spotifyDemoSnapshot(spotifyDemoState, now);
  return {
    ok: true,
    backend: 'mock',
    demo: true,
    updatedAt: new Date(now).toISOString(),
    loggedIn: true,
    deviceName: spotifyDemoState.device_name,
    state,
  };
}

export function applySpotifyDemoCommand(body) {
  const command = typeof body.command === 'string' ? body.command : '';
  const state = spotifyDemoState;
  const now = Date.now();
  advanceSpotifyDemo(state, now);
  const currentPosition = spotifyDemoPositionAt(state, now);
  const track = spotifyDemoCurrent(state);
  const resetPosition = () => {
    state.position = { position_ms: 0, timestamp_ms: Date.now(), speed: state.status === 'playing' ? 1 : 0 };
  };
  const shuffleOrder = (items) => {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  };

  if (command === 'play') {
    if (body.uri !== undefined) throw new HttpError(400, 'Demo mode does not load external Spotify URIs.');
    state.status = 'playing';
    state.position = { position_ms: Math.round(currentPosition), timestamp_ms: now, speed: 1 };
  } else if (command === 'pause') {
    state.status = 'paused';
    state.position = { position_ms: Math.round(currentPosition), timestamp_ms: now, speed: 0 };
  } else if (command === 'skip_next') {
    state.orderPos = (state.orderPos + 1) % state.order.length;
    resetPosition();
  } else if (command === 'skip_prev') {
    if (currentPosition > 3000) {
      resetPosition();
    } else {
      state.orderPos = (state.orderPos - 1 + state.order.length) % state.order.length;
      resetPosition();
    }
  } else if (command === 'seek') {
    const value = Number(body.positionMs);
    if (!Number.isFinite(value) || value < 0 || value > track.durationMs) {
      throw new HttpError(400, 'Choose a position inside the demo track.');
    }
    state.position = {
      position_ms: Math.round(value),
      timestamp_ms: now,
      speed: state.status === 'playing' ? 1 : 0,
    };
  } else if (command === 'set_volume') {
    const value = Number(body.volume);
    if (!Number.isFinite(value) || value < 0 || value > 100) throw new HttpError(400, 'Volume must be from 0 to 100.');
    state.volume = Math.round(value);
  } else if (command === 'set_shuffle') {
    if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'Shuffle must be on or off.');
    if (body.enabled !== state.options.shuffle) {
      const currentIndex = state.order[state.orderPos] ?? 0;
      if (body.enabled) {
        const others = state.order.filter((index) => index !== currentIndex);
        state.order = [currentIndex, ...shuffleOrder(others)];
        state.orderPos = 0;
      } else {
        state.order = SPOTIFY_DEMO_TRACKS.map((_, index) => index);
        state.orderPos = Math.max(0, state.order.indexOf(currentIndex));
      }
      state.options.shuffle = body.enabled;
    }
  } else if (command === 'set_repeat') {
    if (!['off', 'context', 'track'].includes(body.mode)) throw new HttpError(400, 'Repeat must be off, context, or track.');
    state.options.repeat = body.mode;
  } else if (command === 'activate') {
    state.is_active = true;
  } else if (command === 'deactivate') {
    state.is_active = false;
  } else if (command === 'get_state' || command === 'get_queue') {
    /* Query commands simply return the current demo snapshot. */
  } else {
    throw new HttpError(400, 'That demo command is not supported.');
  }
  advanceSpotifyDemo(state, Date.now());
  return spotifyDemoPayload();
}

export function spotifyCoverAllowed(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return host === 'i.scdn.co' || host === 'mosaic.scdn.co' || host.endsWith('.scdn.co') || host.endsWith('.spotifycdn.com');
}

/* ------------------------------------------------------------------ */
