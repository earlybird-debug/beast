/* Beast server module: hub. Split from server.js; behavior preserved. */
import path from 'node:path';

import { existsSync } from 'node:fs';

import { mkdir, open, readFile, rename, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';

import { DATA_DIR, DEVICE_SCAN_SCRIPT, HUB_FILE, HttpError, LAUNCHER_LINK_SCHEMES, cleanColor, cleanLine, cleanShelfImage, cleanText, isValidId, makeId, normalizeCoverCrop, normalizeUrl, validIsoDate } from './core.js';
import { mutateLauncher, steamAppIdForTarget } from './launcher.js';

/* ------------------------------------------------------------------ */
/* Projects, workflows, device profiles, devices, Steam, playtime      */
/* ------------------------------------------------------------------ */

export let hubQueue = Promise.resolve();
export const PROJECT_KINDS = new Set(['project', 'game']);
export const WORKFLOW_ACTION_TYPES = new Set(['open_app', 'open_folder', 'open_url']);
export const WORKFLOW_APP_EXTENSIONS = new Set(['.exe', '.lnk', '.url', '.appref-ms']);

export function runProcess(file, args, timeout = 9000, maxBuffer = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout, maxBuffer, windowsHide: true }, (error, stdout, stderr) => {
      if (error) reject(error);
      else resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

export function cleanIdList(value, max = 500) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string' || !isValidId(item) || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

export function cleanHubPath(value) {
  return cleanText(value, 1024).replace(/^[\"']+|[\"']+$/g, '').trim();
}

export function normalizeProject(input, existing = null) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const now = new Date().toISOString();
  const name = cleanLine(source.name ?? existing?.name ?? '', 80);
  if (!name) throw new HttpError(400, 'Give this project a name.');
  const kind = PROJECT_KINDS.has(source.kind) ? source.kind : existing?.kind || 'project';
  const sourceLocations = Array.isArray(source.locations) ? source.locations : existing?.locations || [];
  const locations = [];
  for (const raw of sourceLocations) {
    const filePath = cleanHubPath(raw?.path ?? raw);
    if (!filePath) continue;
    const type = raw?.type === 'folder' ? 'folder' : 'file';
    locations.push({
      id: existing?.locations?.find((item) => item.id === raw?.id)?.id || (isValidId(raw?.id) ? raw.id : makeId('loc')),
      name: cleanLine(raw?.name || path.basename(filePath) || filePath, 120),
      path: filePath,
      type,
    });
    if (locations.length >= 50) break;
  }
  const sourceSteps = Array.isArray(source.nextSteps) ? source.nextSteps : existing?.nextSteps || [];
  const nextSteps = [];
  for (const raw of sourceSteps) {
    const text = cleanLine(typeof raw === 'string' ? raw : raw?.text, 200);
    if (!text) continue;
    nextSteps.push({ id: isValidId(raw?.id) ? raw.id : makeId('step'), text, done: Boolean(raw?.done) });
    if (nextSteps.length >= 50) break;
  }
  const sourceActivity = Array.isArray(source.activity) ? source.activity : existing?.activity || [];
  const activity = [];
  for (const raw of sourceActivity) {
    const text = cleanLine(raw?.text, 200);
    if (!text) continue;
    activity.push({ at: validIsoDate(raw?.at, now), text });
    if (activity.length >= 30) break;
  }
  const gameId = typeof (source.gameId ?? existing?.gameId) === 'string' && isValidId(source.gameId ?? existing?.gameId) ? (source.gameId ?? existing?.gameId) : '';
  const workflowId = typeof (source.workflowId ?? existing?.workflowId) === 'string' && isValidId(source.workflowId ?? existing?.workflowId) ? (source.workflowId ?? existing?.workflowId) : '';
  const cover = cleanShelfImage(source.cover ?? existing?.cover ?? null);
  const coverChanged = Boolean(source.cover !== undefined && cover !== (existing?.cover || null));
  const coverCrop = Object.prototype.hasOwnProperty.call(source, 'coverCrop')
    ? normalizeCoverCrop(source.coverCrop)
    : coverChanged
      ? null
      : normalizeCoverCrop(existing?.coverCrop);
  return {
    id: existing?.id || makeId('prj'),
    name,
    description: cleanText(source.description ?? existing?.description ?? '', 2000),
    color: cleanColor(source.color ?? existing?.color, '#7fa392'),
    cover,
    coverCrop,
    kind,
    gameId,
    itemIds: source.itemIds !== undefined || !existing ? cleanIdList(source.itemIds, 500) : existing.itemIds || [],
    collectionIds: source.collectionIds !== undefined || !existing ? cleanIdList(source.collectionIds, 100) : existing.collectionIds || [],
    launcherIds: source.launcherIds !== undefined || !existing ? cleanIdList(source.launcherIds, 100) : existing.launcherIds || [],
    locations: sourceLocations === (existing?.locations || []) ? existing.locations || [] : locations,
    nextSteps: sourceSteps === (existing?.nextSteps || []) ? existing.nextSteps || [] : nextSteps,
    workflowId,
    activity:
      source.activity === undefined && existing?.activity
        ? existing.activity
        : activity.length
          ? activity
          : [{ at: now, text: existing ? 'Workspace updated' : 'Workspace created' }],
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
}

export function normalizeWorkflowAction(raw, existing = null) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const type = WORKFLOW_ACTION_TYPES.has(source.type) ? source.type : '';
  if (!type) throw new HttpError(400, 'Choose a workflow action: open an app or game, open a folder, or open a link.');
  const label = cleanLine(source.label ?? existing?.label ?? '', 100);
  const launcherId = typeof (source.launcherId ?? existing?.launcherId) === 'string' && isValidId(source.launcherId ?? existing?.launcherId) ? (source.launcherId ?? existing?.launcherId) : '';
  let target = cleanHubPath(source.target ?? existing?.target ?? '');
  if (type === 'open_url') {
    target = normalizeUrl(target);
    if (!target) throw new HttpError(400, 'A workflow link must be a valid http or https address.');
  } else if (type === 'open_folder') {
    if (!target || /[\r\n\0]/.test(target)) throw new HttpError(400, 'Choose a folder for this workflow step.');
  } else if (type === 'open_app') {
    if (!target && !launcherId) throw new HttpError(400, 'Choose a game or app for this workflow step.');
    if (!launcherId && target) {
      const isUrl = /^[a-z][a-z0-9+.-]*:/i.test(target) && !/^[a-z]:[\\/]/i.test(target);
      if (isUrl) {
        try {
          const parsed = new URL(target);
          if (!LAUNCHER_LINK_SCHEMES.has(parsed.protocol)) throw new Error('unsupported');
          target = parsed.href;
        } catch {
          throw new HttpError(400, 'Use a supported app shortcut or link. Workflows do not run shell commands.');
        }
      } else {
        const ext = path.extname(target).toLowerCase();
        if (!WORKFLOW_APP_EXTENSIONS.has(ext)) {
          throw new HttpError(400, 'Workflows can open an .exe, .lnk, .url, or .appref-ms, a web link, or a folder. They do not run shell commands.');
        }
      }
    }
  }
  return {
    id: isValidId(source.id) ? source.id : existing?.id || makeId('act'),
    type,
    label,
    target,
    launcherId,
    enabled: source.enabled === undefined ? existing?.enabled !== false : source.enabled !== false,
  };
}

export function normalizeWorkflow(input, existing = null) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const now = new Date().toISOString();
  const name = cleanLine(source.name ?? existing?.name ?? '', 80);
  if (!name) throw new HttpError(400, 'Give this workflow a name.');
  const rawActions = Array.isArray(source.actions) ? source.actions : existing?.actions || [];
  const actions = [];
  for (const raw of rawActions) {
    if (actions.length >= 40) break;
    actions.push(normalizeWorkflowAction(raw));
  }
  return {
    id: existing?.id || makeId('wfl'),
    name,
    description: cleanText(source.description ?? existing?.description ?? '', 800),
    enabled: source.enabled === undefined ? existing?.enabled !== false : source.enabled !== false,
    actions,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
}

export function normalizeDeviceProfile(input, existing = null) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const now = new Date().toISOString();
  const name = cleanLine(source.name ?? existing?.name ?? '', 80);
  if (!name) throw new HttpError(400, 'Give this device profile a name.');
  const rawAudio = Array.isArray(source.audio) ? source.audio : existing?.audio || [];
  const audio = [];
  for (const raw of rawAudio) {
    const endpointId = cleanLine(raw?.endpointId, 500);
    if (!endpointId) continue;
    const volume = Number(raw?.volume);
    audio.push({
      endpointId,
      name: cleanLine(raw?.name ?? '', 200),
      direction: raw?.direction === 'capture' ? 'capture' : 'render',
      volume: Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 0.5,
      muted: Boolean(raw?.muted),
    });
    if (audio.length >= 40) break;
  }
  return {
    id: existing?.id || makeId('dpr'),
    name,
    audio,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
}

export async function readHubStore() {
  let parsed = null;
  try {
    parsed = JSON.parse(await readFile(HUB_FILE, 'utf8'));
  } catch {
    parsed = null;
  }
  const projects = [];
  for (const raw of Array.isArray(parsed?.projects) ? parsed.projects : []) {
    try {
      projects.push(normalizeProject(raw, raw));
    } catch {
      /* skip a damaged project */
    }
  }
  const workflows = [];
  for (const raw of Array.isArray(parsed?.workflows) ? parsed.workflows : []) {
    try {
      workflows.push(normalizeWorkflow(raw, raw));
    } catch {
      /* skip a damaged workflow */
    }
  }
  const deviceProfiles = [];
  for (const raw of Array.isArray(parsed?.deviceProfiles) ? parsed.deviceProfiles : []) {
    try {
      deviceProfiles.push(normalizeDeviceProfile(raw, raw));
    } catch {
      /* skip a damaged device profile */
    }
  }
  return { version: 1, projects, workflows, deviceProfiles };
}

export async function writeHubStore(store) {
  await mkdir(DATA_DIR, { recursive: true });
  const temp = `${HUB_FILE}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(
    temp,
    `${JSON.stringify({ version: 1, projects: store.projects, workflows: store.workflows, deviceProfiles: store.deviceProfiles }, null, 2)}\n`,
    'utf8'
  );
  await rename(temp, HUB_FILE);
}

export function mutateHub(mutator) {
  const run = hubQueue.then(async () => {
    const store = await readHubStore();
    const result = await mutator(store);
    await writeHubStore(store);
    return result;
  });
  hubQueue = run.catch(() => {});
  return run;
}

export let deviceScanCache = { at: 0, data: null };
export async function scanPeripheralDevices({ force = false } = {}) {
  if (process.platform !== 'win32') {
    return { supported: false, devices: [], message: 'Device scanning is available on Windows.' };
  }
  if (!force && deviceScanCache.data && Date.now() - deviceScanCache.at < 10000) return deviceScanCache.data;
  if (!existsSync(DEVICE_SCAN_SCRIPT)) {
    return { supported: true, devices: [], error: 'The device scan helper is missing.' };
  }
  try {
    const { stdout } = await runProcess(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', DEVICE_SCAN_SCRIPT],
      12000
    );
    let parsed = [];
    try {
      parsed = JSON.parse(stdout.trim() || '[]');
    } catch {
      parsed = [];
    }
    const list = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
    const devices = list.slice(0, 80).map((item, index) => ({
      id: `dev-${index + 1}`,
      name: cleanLine(item?.name, 160),
      manufacturer: cleanLine(item?.manufacturer, 120),
      deviceClass: cleanLine(item?.deviceClass, 40),
      connection: cleanLine(item?.connection || 'Unknown', 40),
      vendorId: /^[0-9a-f]{4}$/i.test(String(item?.vendorId || '')) ? String(item.vendorId).toLowerCase() : '',
      productId: /^[0-9a-f]{4}$/i.test(String(item?.productId || '')) ? String(item.productId).toLowerCase() : '',
      status: cleanLine(item?.status || 'Present', 40),
    })).filter((item) => item.name);
    const data = { supported: true, devices, scannedAt: new Date().toISOString() };
    deviceScanCache = { at: Date.now(), data };
    return data;
  } catch (error) {
    return { supported: true, devices: [], error: 'Windows did not return the connected device list. Try again.' };
  }
}

export async function fetchSteamJson(pathAndQuery) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);
  try {
    const response = await fetch(`https://api.steampowered.com${pathAndQuery}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json', 'User-Agent': 'beast-local' },
    });
    if (!response.ok) {
      const error = new Error(`steam_http_${response.status}`);
      error.steamStatus = response.status;
      throw error;
    }
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchSteamStats({ apiKey, steamId }) {
  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  const id = typeof steamId === 'string' ? steamId.trim() : '';
  if (!/^\d{17}$/.test(id)) throw new HttpError(400, 'Enter your 17-digit SteamID64.');
  if (key.length < 10 || key.length > 200 || /[\s&?]/.test(key)) {
    throw new HttpError(400, 'Enter a valid Steam Web API key.');
  }
  let ownedJson;
  try {
    ownedJson = await fetchSteamJson(
      `/IPlayerService/GetOwnedGames/v1/?key=${encodeURIComponent(key)}&steamid=${id}&include_appinfo=0&include_played_free_games=1`
    );
  } catch (error) {
    const status = error?.steamStatus;
    if (status === 401 || status === 403) {
      throw new HttpError(502, 'Steam rejected that Web API key or the profile is private. Check the key and SteamID64, then try again.');
    }
    throw new HttpError(502, 'Steam did not answer. Check your internet connection and try again.');
  }
  const rawGames = Array.isArray(ownedJson?.response?.games) ? ownedJson.response.games : [];
  const ownedGames = rawGames
    .map((game) => ({
      appid: String(game?.appid || ''),
      playtimeForever: Math.max(0, Number(game?.playtime_forever) || 0),
      playtimeTwoWeeks: Math.max(0, Number(game?.playtime_2weeks) || 0),
      lastPlayed: Math.max(0, Number(game?.rtime_last_played) || 0),
    }))
    .filter((game) => /^\d+$/.test(game.appid))
    .slice(0, 5000);
  const friends = { available: false, reason: '', onlineCount: 0, online: [], playingByAppId: {} };
  try {
    const friendJson = await fetchSteamJson(
      `/ISteamUser/GetFriendList/v1/?key=${encodeURIComponent(key)}&steamid=${id}&relationship=friend`
    );
    const ids = (Array.isArray(friendJson?.friendslist?.friends) ? friendJson.friendslist.friends : [])
      .map((friend) => String(friend?.steamid || ''))
      .filter((steamid) => /^\d{17}$/.test(steamid))
      .slice(0, 100);
    if (ids.length) {
      const summaries = await fetchSteamJson(
        `/ISteamUser/GetPlayerSummaries/v2/?key=${encodeURIComponent(key)}&steamids=${ids.join(',')}`
      );
      const players = Array.isArray(summaries?.response?.players) ? summaries.response.players : [];
      const online = [];
      const playingByAppId = {};
      for (const player of players) {
        const state = Number(player?.personastate) || 0;
        if (state <= 0) continue;
        const gameAppId = player?.gameid ? String(player.gameid) : '';
        online.push({
          name: cleanLine(player?.personaname, 60) || 'Steam friend',
          state,
          gameAppId: /^\d+$/.test(gameAppId) ? gameAppId : '',
          gameName: cleanLine(player?.gameextrainfo, 80),
        });
        if (/^\d+$/.test(gameAppId)) playingByAppId[gameAppId] = (playingByAppId[gameAppId] || 0) + 1;
      }
      online.sort((a, b) => Number(Boolean(b.gameAppId)) - Number(Boolean(a.gameAppId)) || a.name.localeCompare(b.name));
      friends.available = true;
      friends.onlineCount = online.length;
      friends.online = online.slice(0, 24);
      friends.playingByAppId = playingByAppId;
    } else {
      friends.available = true;
      friends.reason = 'No friends were returned by Steam.';
    }
  } catch (error) {
    friends.reason =
      error?.steamStatus === 401 || error?.steamStatus === 403
        ? 'Steam did not provide friends. Your Steam profile or friend list may be private.'
        : 'Steam did not answer the friends request. Friend activity is unavailable right now.';
  }
  return { ok: true, steamId: id, ownedGames, friends, fetchedAt: new Date().toISOString() };
}

/* Beast-tracked playtime: estimate time while a process launched through beast runs. */
export const playSessions = new Map();
export let playInterval = null;
export let playPolling = false;

export function normalizeProcessPath(value) {
  return String(value || '').replace(/\//g, '\\').replace(/\\+/g, '\\').replace(/\\+$/, '').toLowerCase();
}

export async function resolvePlayMatch(entry) {
  const target = String(entry.target || '');
  if (entry.kind === 'link') {
    const appId = steamAppIdForTarget(target);
    if (!appId || process.platform !== 'win32') return null;
    return resolveSteamGameDir(appId);
  }
  const ext = path.extname(target).toLowerCase();
  if (ext === '.exe') return { type: 'exe', name: path.basename(target).toLowerCase() };
  if (ext === '.lnk' && process.platform === 'win32') {
    try {
      const script = `$w = New-Object -ComObject WScript.Shell; $s = $w.CreateShortcut('${target.replace(/'/g, "''")}'); [Console]::Out.Write($s.TargetPath)`;
      const { stdout } = await runProcess('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], 4000);
      const resolved = stdout.trim();
      if (resolved.toLowerCase().endsWith('.exe')) return { type: 'exe', name: path.basename(resolved).toLowerCase() };
    } catch {
      return null;
    }
  }
  return null;
}

export async function resolveSteamGameDir(appId) {
  const roots = new Set();
  for (const key of ['HKCU\\Software\\Valve\\Steam', 'HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'HKLM\\SOFTWARE\\Valve\\Steam']) {
    try {
      const { stdout } = await runProcess('reg.exe', ['query', key, '/v', 'SteamPath'], 3000);
      const match = /SteamPath\s+REG_SZ\s+(.+)/i.exec(stdout);
      if (match) {
        const root = match[1].trim().replace(/^"|"$/g, '');
        if (root) roots.add(root);
      }
    } catch {
      /* keep looking */
    }
  }
  for (const env of ['ProgramFiles(x86)', 'ProgramFiles']) {
    if (process.env[env]) roots.add(path.join(process.env[env], 'Steam'));
  }
  const libraries = new Set();
  for (const root of roots) {
    libraries.add(root);
    for (const rel of ['steamapps/libraryfolders.vdf', 'config/libraryfolders.vdf', 'libraryfolders.vdf']) {
      try {
        const raw = await readFile(path.join(root, rel), 'utf8');
        for (const match of raw.matchAll(/"path"\s+"([^"]+)"/g)) {
          if (match[1]) libraries.add(match[1].replace(/\\\\/g, '\\'));
        }
      } catch {
        /* no library file at this location */
      }
    }
  }
  for (const lib of libraries) {
    try {
      const raw = await readFile(path.join(lib, 'steamapps', `appmanifest_${appId}.acf`), 'utf8');
      const match = /"installdir"\s+"([^"]+)"/i.exec(raw);
      if (match?.[1]) {
        const dir = path.join(lib, 'steamapps', 'common', match[1]);
        if (existsSync(dir)) return { type: 'dir', dir: normalizeProcessPath(dir) };
      }
    } catch {
      /* try the next library */
    }
  }
  return null;
}

export async function processSnapshot() {
  if (process.platform !== 'win32') return [];
  const script =
    "Get-Process | ForEach-Object { $p = $null; try { $p = $_.Path } catch {}; [pscustomobject]@{ n = $_.ProcessName; p = $p } } | ConvertTo-Json -Compress";
  try {
    const { stdout } = await runProcess('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], 7000);
    const parsed = JSON.parse(stdout.trim() || '[]');
    const list = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
    return list
      .filter((proc) => proc?.n)
      .map((proc) => ({ name: String(proc.n).toLowerCase(), path: normalizeProcessPath(proc.p || '') }));
  } catch {
    return [];
  }
}

export function processMatchesSession(snapshot, match) {
  if (!match) return false;
  if (match.type === 'exe') {
    const wanted = match.name.replace(/\.exe$/i, '');
    return snapshot.some((proc) => proc.name === wanted);
  }
  if (match.type === 'dir') {
    const prefix = `${match.dir}\\`;
    return snapshot.some((proc) => proc.path && proc.path.startsWith(prefix));
  }
  return false;
}

export async function finishPlaySession(session, now) {
  playSessions.delete(session.entryId);
  const duration = Math.max(0, session.lastSeenAt - session.firstSeenAt);
  if (duration < 1500) return;
  try {
    await mutateLauncher((store) => {
      const entry = store.entries.find((item) => item.id === session.entryId);
      if (!entry) return;
      entry.playtimeMs = Math.max(0, Math.round(Number(entry.playtimeMs) || 0) + duration);
      entry.lastPlayedAt = new Date(session.lastSeenAt).toISOString();
      entry.updatedAt = new Date(now).toISOString();
    });
  } catch {
    /* playtime estimate is best-effort */
  }
}

export async function pollPlaySessions() {
  if (playPolling || !playSessions.size) return;
  playPolling = true;
  try {
    const pending = Array.from(playSessions.values()).filter((session) => session.match);
    if (!pending.length) return;
    const snapshot = await processSnapshot();
    const now = Date.now();
    for (const session of pending) {
      if (!playSessions.has(session.entryId)) continue;
      const running = processMatchesSession(snapshot, session.match);
      if (running) {
        if (!session.firstSeenAt) session.firstSeenAt = now;
        session.lastSeenAt = now;
        session.misses = 0;
      } else if (session.firstSeenAt) {
        session.misses += 1;
        if (session.misses >= 2) await finishPlaySession(session, now);
      } else if (now - session.startedAt > 120000) {
        playSessions.delete(session.entryId);
      }
    }
  } finally {
    playPolling = false;
    if (!playSessions.size && playInterval) {
      clearInterval(playInterval);
      playInterval = null;
    }
  }
}

export function startPlaySession(entry) {
  if (!entry?.id || playSessions.has(entry.id)) return;
  const session = {
    entryId: entry.id,
    startedAt: Date.now(),
    match: null,
    firstSeenAt: 0,
    lastSeenAt: 0,
    misses: 0,
  };
  resolvePlayMatch(entry)
    .then((match) => {
      if (!match || !playSessions.has(entry.id)) {
        if (playSessions.has(entry.id)) playSessions.delete(entry.id);
        return;
      }
      session.match = match;
      if (!playInterval) {
        playInterval = setInterval(() => {
          pollPlaySessions().catch(() => {});
        }, 6000);
        playInterval.unref?.();
      }
      setTimeout(() => {
        pollPlaySessions().catch(() => {});
      }, 1500).unref?.();
    })
    .catch(() => {
      playSessions.delete(entry.id);
    });
  playSessions.set(entry.id, session);
}
