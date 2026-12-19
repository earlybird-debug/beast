/* Beast server module: discovery. Split from server.js; behavior preserved. */

import { readFileSync } from 'node:fs';

import { PINTEREST_COUNTRY_CODES } from '../public/js/pinterest-meta.js';
import { normalizeTopics, scoreBooruPost, scoreOpenverseRow, scorePinterestPin, decodeHtml } from '../discovery.js';

import { PINTEREST_CONFIG_FILE, cleanLine, cleanText } from './core.js';
import { cleanRemoteImageUrl } from './previews.js';

/* ------------------------------------------------------------------ */
/* Discovery: seed interpretation, legal sources, strict relevance         */
/* ------------------------------------------------------------------ */

export const DISCOVERY_TTL = 10 * 60 * 1000;
export const THUMB_TTL = 60 * 60 * 1000;
export const discoveryCache = new Map();
export const thumbCache = new Map();

export function cachedValue(map, key, ttl) {
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at > ttl) {
    map.delete(key);
    return null;
  }
  return entry.value;
}

export function setCachedValue(map, key, value, max = 120) {
  if (map.size >= max) map.delete(map.keys().next().value);
  map.set(key, { value, at: Date.now() });
}

export function thumbnailProxy(url) {
  return `/api/discover/thumb?url=${encodeURIComponent(url)}`;
}

/* ------------------------------------------------------------------ */

export const DISCOVERY_PAGE_LIMIT = 18;

export function sanitizeImageFeatures(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const number = (value, min, max) => {
    const num = Number(value);
    return Number.isFinite(num) ? Math.round(Math.min(max, Math.max(min, num)) * 1000) / 1000 : null;
  };
  const width = number(raw.width, 1, 30000);
  const height = number(raw.height, 1, 30000);
  const orientation = ['portrait', 'landscape', 'square'].includes(raw.orientation) ? raw.orientation : '';
  return {
    width,
    height,
    aspect: width && height ? Math.round((width / height) * 1000) / 1000 : null,
    orientation,
    saturation: number(raw.saturation, 0, 1),
    brightness: number(raw.brightness, 0, 1),
    contrast: number(raw.contrast, 0, 1),
    monochrome: raw.monochrome === true,
  };
}

export function cleanDiscoveryOcr(value) {
  return cleanLine(String(value || '').replace(/\s+/g, ' '), 500);
}

export const PINTEREST_API = 'https://api.pinterest.com/v5';

export function loadPinterestStored() {
  try {
    const raw = JSON.parse(readFileSync(PINTEREST_CONFIG_FILE, 'utf8'));
    const token = typeof raw?.token === 'string' ? raw.token.trim() : '';
    const country = typeof raw?.country === 'string' ? raw.country.trim().toUpperCase() : '';
    return { token, country: PINTEREST_COUNTRY_CODES.has(country) ? country : '' };
  } catch {
    return { token: '', country: '' };
  }
}

export const pinterestState = { stored: loadPinterestStored(), verifiedToken: '' };

export function pinterestConfig() {
  const envToken = String(process.env.PINTEREST_ACCESS_TOKEN || '').trim();
  const token = envToken || pinterestState.stored.token;
  /* The environment token is managed by environment variables; a saved token uses its own country. */
  const envCountry = String(process.env.PINTEREST_COUNTRY_CODE || '').trim().toUpperCase();
  const requestedCountry = envToken ? envCountry || 'US' : pinterestState.stored.country || 'US';
  return {
    token,
    configured: Boolean(token),
    source: envToken ? 'env' : pinterestState.stored.token ? 'settings' : 'none',
    country: PINTEREST_COUNTRY_CODES.has(requestedCountry) ? requestedCountry : 'US',
  };
}

export function pinterestStatus() {
  const config = pinterestConfig();
  return {
    configured: config.configured,
    verified: Boolean(config.token && pinterestState.verifiedToken === config.token),
    source: config.source,
    country: config.country,
    storedToken: Boolean(pinterestState.stored.token),
  };
}

export function discoveryEnv() {
  const pinterest = pinterestConfig();
  return {
    UNSPLASH_ACCESS_KEY: String(process.env.UNSPLASH_ACCESS_KEY || '').trim(),
    PINTEREST_ACCESS_TOKEN: pinterest.token,
    PINTEREST_COUNTRY_CODE: pinterest.country,
  };
}

export function planSummary(plan) {
  return {
    domain: plan.domain,
    source: plan.source,
    sourceLabel: plan.sourceLabel,
    availableSources: plan.availableSources,
    queries: plan.queries.map((query) => ({ tags: query.tags, label: query.label, kind: query.kind })),
    openverseQuery: plan.openverseQuery,
    options: plan.options || {},
    reasons: plan.reasons,
    topics: plan.topics.map((topic) => ({ label: topic.label, kind: topic.kind, tag: topic.tag || '', confidence: topic.confidence, inferred: topic.inferred === true })),
  };
}

export async function fetchSafebooruPosts(queryTags, page) {
  const endpoint = `https://safebooru.org/index.php?page=dapi&s=post&q=index&json=1&limit=50&pid=${Math.max(0, page - 1)}&tags=${encodeURIComponent(queryTags)}`;
  const result = await fetchPublic(endpoint, {
    timeoutMs: 9000,
    maxBytes: 4 * 1024 * 1024,
    accept: 'application/json',
    headers: { referer: 'https://safebooru.org/', origin: 'https://safebooru.org' },
  });
  let data;
  try {
    data = JSON.parse(result.buffer.toString('utf8'));
  } catch {
    throw new Error('Safebooru returned an unreadable response.');
  }
  if (!Array.isArray(data)) return [];
  return data
    .filter((post) => post && Number.isFinite(Number(post.id)))
    .filter((post) => ['safe', 'general'].includes(String(post.rating || '').toLowerCase()))
    .map((post) => {
      const tags = decodeHtml(String(post.tags || '')).split(/\s+/).filter(Boolean);
      const thumbnail = cleanRemoteImageUrl(post.preview_url || post.sample_url || post.file_url || '');
      const full = cleanRemoteImageUrl(post.sample_url || post.file_url || post.preview_url || '');
      const sourceUrl = cleanRemoteImageUrl(decodeHtml(post.source || ''));
      const id = String(post.id);
      return {
        id: `safebooru:${id}`,
        provider: 'safebooru',
        postId: id,
        source: 'Safebooru',
        sourceDetail: `Safebooru post #${id}${post.owner ? ` · uploaded by ${cleanLine(post.owner, 60)}` : ''}`,
        title: '',
        description: '',
        thumbnail: thumbnail ? thumbnailProxy(thumbnail) : '',
        thumbnailUrl: thumbnail,
        imageUrl: full,
        url: `https://safebooru.org/index.php?page=post&s=view&id=${encodeURIComponent(id)}`,
        originalUrl: sourceUrl && sourceUrl !== full ? sourceUrl : '',
        creator: post.owner ? `Uploaded by ${cleanLine(post.owner, 60)}` : '',
        license: 'Fan art · artist keeps all rights',
        width: Number(post.width) || 0,
        height: Number(post.height) || 0,
        tags,
        saved: false,
      };
    })
    .filter((post) => post.thumbnailUrl && post.imageUrl);
}

export async function searchOpenverseImages(plan, page) {
  if (!plan.openverseQuery) return [];
  const endpoint = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(
    plan.openverseQuery
  )}&page=${page}&page_size=20&license_type=all-cc&mature=false`;
  const result = await fetchPublic(endpoint, {
    timeoutMs: 8000,
    maxBytes: 3 * 1024 * 1024,
    accept: 'application/json',
  });
  let data;
  try {
    data = JSON.parse(result.buffer.toString('utf8'));
  } catch {
    throw new Error('Openverse returned an unreadable response.');
  }
  const rows = Array.isArray(data?.results) ? data.results : [];
  return rows
    .filter((row) => row && cleanRemoteImageUrl(row.thumbnail) && cleanRemoteImageUrl(row.url || row.thumbnail))
    .map((row) => {
      const relevance = scoreOpenverseRow(row, plan);
      if (relevance.tier === 'drop') return null;
      const thumbnail = cleanRemoteImageUrl(row.thumbnail);
      const full = cleanRemoteImageUrl(row.url || row.thumbnail);
      const landing = cleanRemoteImageUrl(row.foreign_landing_url || row.detail_url || '');
      const tagNames = (Array.isArray(row.tags) ? row.tags : [])
        .map((tag) => cleanLine(typeof tag === 'string' ? tag : tag?.name || '', 40))
        .filter(Boolean);
      const title = cleanLine(decodeHtml(row.title || ''), 160) || tagNames.slice(0, 3).join(', ') || 'Openverse image';
      return {
        id: `openverse:${row.id}`,
        provider: 'openverse',
        title,
        description: tagNames.slice(0, 8).join(', '),
        thumbnail: thumbnailProxy(thumbnail),
        thumbnailUrl: thumbnail,
        imageUrl: full,
        url: landing || full,
        originalUrl: landing || '',
        source: `Openverse${row.source ? ` · ${cleanLine(row.source, 60)}` : ''}`,
        sourceDetail: `Openverse${row.source ? ` · ${cleanLine(row.source, 60)}` : ''}`,
        creator: cleanLine(row.creator || '', 80),
        license: cleanLine([row.license, row.license_version, row.license === 'cc0' || row.license === 'pdm' ? '' : 'CC'].filter(Boolean).join(' '), 60),
        licenseUrl: cleanRemoteImageUrl(row.license_url || ''),
        width: Number(row.width) || 0,
        height: Number(row.height) || 0,
        tags: tagNames,
        saved: false,
        relevance,
        reason: relevance.matched.length ? `Matches ${relevance.matched.join(', ')}` : 'Related topic',
      };
    })
    .filter(Boolean);
}

export async function searchUnsplashImages(plan, page) {
  const key = discoveryEnv().UNSPLASH_ACCESS_KEY;
  if (!key || plan.domain !== 'visual-design' || !plan.openverseQuery) return [];
  const endpoint = `https://api.unsplash.com/search/photos?query=${encodeURIComponent(
    plan.openverseQuery
  )}&per_page=20&page=${page}&content_filter=high`;
  const result = await fetchPublic(endpoint, {
    timeoutMs: 8000,
    maxBytes: 3 * 1024 * 1024,
    accept: 'application/json',
    headers: { authorization: `Client-ID ${key}` },
  });
  let data;
  try {
    data = JSON.parse(result.buffer.toString('utf8'));
  } catch {
    throw new Error('Unsplash returned an unreadable response.');
  }
  const rows = Array.isArray(data?.results) ? data.results : [];
  return rows
    .filter((row) => row?.urls?.small && row?.urls?.regular)
    .map((row) => {
      const title = cleanLine(row.alt_description || row.description || '', 160) || 'Unsplash photo';
      const tags = Array.isArray(row.tags) ? row.tags.map((tag) => tag.title || tag).filter(Boolean) : [];
      const relevance = scoreOpenverseRow({ title, tags }, plan);
      if (relevance.tier === 'drop') return null;
      const small = cleanRemoteImageUrl(row.urls.small);
      const regular = cleanRemoteImageUrl(row.urls.regular);
      const landing = cleanRemoteImageUrl(row.links?.html || '');
      return {
        id: `unsplash:${row.id}`,
        provider: 'unsplash',
        title,
        description: tags.slice(0, 8).join(', '),
        thumbnail: thumbnailProxy(small),
        thumbnailUrl: small,
        imageUrl: regular,
        url: landing,
        originalUrl: landing,
        source: `Unsplash · ${cleanLine(row.user?.name || 'Unsplash', 60)}`,
        sourceDetail: 'Unsplash',
        creator: cleanLine(row.user?.name || '', 80),
        license: 'Unsplash License',
        width: Number(row.width) || 0,
        height: Number(row.height) || 0,
        tags,
        saved: false,
        relevance,
        reason: relevance.matched.length ? `Matches ${relevance.matched.join(', ')}` : 'Related topic',
      };
    })
    .filter(Boolean);
}

export function pinterestApiErrorInfo(error) {
  let code = '';
  let detail = '';
  try {
    const data = JSON.parse(error?.responseText || '{}');
    const message = data.message || data.error?.message || data.error || data.code || '';
    const extra = data.detail || data.error_description || data.error?.detail || '';
    code = cleanLine(typeof message === 'string' ? message : '', 100);
    detail = cleanLine(typeof extra === 'string' ? extra : '', 220);
  } catch {
    /* Non-JSON error body; the HTTP status still explains the failure. */
  }
  return { code, detail };
}

export function pinterestErrorMessage(error) {
  const status = Number(error?.status) || 0;
  const info = pinterestApiErrorInfo(error);
  if (status === 401) {
    return 'Pinterest rejected the access token (401). Check the saved Pinterest token or PINTEREST_ACCESS_TOKEN and that it has pins:read and boards:read scopes.';
  }
  if (status === 429) {
    return 'Pinterest rate limit reached (429). Wait a few minutes and try again.';
  }
  if (/PINNER_DATA_ACCESS_DENIED/i.test(`${info.code} ${info.detail}`)) {
    return 'Pinterest denied Pinner data access (PINNER_DATA_ACCESS_DENIED). A business account or Pinterest approval is needed for this app.';
  }
  if (status === 403) {
    return `Pinterest refused this request (403${info.code ? `: ${info.code}` : ''}). Public Pin search needs approved partner beta access; your own Pins need a token with pins:read and boards:read scopes.`;
  }
  if (status) {
    return `Pinterest answered with status ${status}${info.code ? ` (${info.code})` : ''}${info.detail ? `: ${info.detail}` : ''}.`;
  }
  return 'Pinterest could not be reached right now.';
}

export async function fetchPinterestJson(pathAndQuery, token) {
  const endpoint = `${PINTEREST_API}${pathAndQuery}`;
  const result = await fetchPublic(endpoint, {
    timeoutMs: 9000,
    maxBytes: 4 * 1024 * 1024,
    accept: 'application/json',
    headers: { authorization: `Bearer ${token}` },
  });
  let data;
  try {
    data = JSON.parse(result.buffer.toString('utf8') || '{}');
  } catch {
    throw new Error('Pinterest returned an unreadable response.');
  }
  if (!data || typeof data !== 'object') throw new Error('Pinterest returned an unreadable response.');
  return data;
}

export function pinterestImages(pin) {
  const media = pin?.media && typeof pin.media === 'object' ? pin.media : {};
  const items = Array.isArray(media.items) ? media.items : [];
  const images =
    media.images && typeof media.images === 'object'
      ? media.images
      : items.find((item) => item && item.images && typeof item.images === 'object')?.images || {};
  const pick = (...keys) => {
    for (const key of keys) {
      const image = images[key];
      const url = cleanRemoteImageUrl(image?.url || image || '');
      if (url) return { url, width: Number(image?.width) || 0, height: Number(image?.height) || 0 };
    }
    return null;
  };
  const thumb = pick('400x300', '600x', '150x150', '1200x');
  const full = pick('1200x', '600x', '400x300', '150x150') || thumb;
  return { thumb, full };
}

export function pinterestPinToCandidate(pin, plan, mode) {
  const id = cleanLine(String(pin?.id || ''), 40);
  if (!/^\d+$/.test(id)) return null;
  const relevance = scorePinterestPin(pin, plan);
  if (relevance.tier === 'drop') return null;
  const { thumb, full } = pinterestImages(pin);
  if (!thumb || !full) return null;
  const title = cleanLine(decodeHtml(pin.title || pin.alt_text || ''), 120) || `Pinterest pin #${id}`;
  const description = cleanText(decodeHtml(pin.description || pin.alt_text || ''), 320);
  const pinPage = `https://www.pinterest.com/pin/${id}/`;
  const externalLink = cleanRemoteImageUrl(pin.link || '');
  const creator = pin.board_owner?.username ? `@${cleanLine(pin.board_owner.username, 50)}` : '';
  const tags = relevance.matched.slice(0, 6);
  return {
    id: `pinterest:${id}`,
    provider: 'pinterest',
    postId: id,
    title,
    description,
    thumbnail: thumbnailProxy(thumb.url),
    thumbnailUrl: thumb.url,
    imageUrl: full.url,
    url: pinPage,
    originalUrl: externalLink && externalLink !== pinPage ? externalLink : '',
    source: 'Pinterest',
    sourceDetail: mode === 'partner' ? 'Pinterest · public Pin search (partner API)' : 'Pinterest · your Pins',
    creator,
    license: 'Pinterest Pin · creator keeps all rights',
    width: full.width || thumb.width || 0,
    height: full.height || thumb.height || 0,
    tags,
    saved: false,
    relevance,
    reason: relevance.matched.length ? `Matched ${relevance.matched.join(', ')}` : 'Related Pinterest Pin',
  };
}

export async function searchPinterestPins(plan, page, env) {
  const query = plan.openverseQuery || '';
  const token = env.PINTEREST_ACCESS_TOKEN;
  if (!token) {
    throw new Error('Pinterest is not connected. Add a token in Settings → Pinterest or set PINTEREST_ACCESS_TOKEN on the beast server, then try again.');
  }
  if (!query) {
    throw new Error('Add a series, character, or specific topic chip before searching Pinterest.');
  }
  if (page > 1) return { results: [], mode: '', query, hadItems: 0, partnerError: null };

  let mode = 'partner';
  let data;
  let partnerError = null;
  try {
    const endpoint = `/search/partner/pins?term=${encodeURIComponent(query)}&country_code=${encodeURIComponent(
      env.PINTEREST_COUNTRY_CODE || 'US'
    )}&limit=18`;
    data = await fetchPinterestJson(endpoint, token);
  } catch (error) {
    const status = Number(error?.status) || 0;
    if (status === 401 || !(status === 403 || status === 404)) {
      throw new Error(pinterestErrorMessage(error));
    }
    partnerError = error;
    mode = 'own';
    try {
      data = await fetchPinterestJson(`/search/pins?query=${encodeURIComponent(query)}`, token);
    } catch (ownError) {
      const partnerReason =
        Number(partnerError?.status) === 403
          ? 'Pinterest public Pin search is closed or not enabled for this app'
          : 'Pinterest public Pin search is not available';
      throw new Error(`${partnerReason}. Searching your own Pins also failed: ${pinterestErrorMessage(ownError)}`);
    }
  }
  const items = Array.isArray(data?.items) ? data.items : [];
  const results = items.map((pin) => pinterestPinToCandidate(pin, plan, mode)).filter(Boolean);
  return { results, mode, query, hadItems: items.length, partnerError };
}

export function dedupeDiscoveryRows(rows) {
  const seen = new Set();
  const result = [];
  for (const row of rows) {
    if (!row) continue;
    const keys = [row.id, row.thumbnailUrl, row.imageUrl, row.url].filter(Boolean);
    if (keys.some((key) => seen.has(key))) continue;
    keys.forEach((key) => seen.add(key));
    result.push(row);
  }
  return result;
}

export function finalizeBooruRows(rows, plan) {
  const results = [];
  for (const row of rows) {
    const relevance = scoreBooruPost({ tags: row.tags, rating: 'safe' }, plan);
    if (relevance.tier === 'drop' || relevance.score < 28) continue;
    const humanTags = row.tags.map((tag) => tag.replace(/_/g, ' '));
    const matchedLabels = relevance.matched.length ? relevance.matched : humanTags.slice(0, 2);
    const titleCore = matchedLabels.slice(0, 2).join(' · ');
    results.push({
      ...row,
      title: `${titleCore || 'Fan art'}${row.postId ? ` #${row.postId}` : ''}`,
      description: humanTags.slice(0, 10).join(', '),
      relevance,
      reason: relevance.matched.length ? `Matched ${relevance.matched.join(', ')}` : 'Related fan art',
    });
  }
  return dedupeDiscoveryRows(results).sort((a, b) => b.relevance.score - a.relevance.score || Number(b.postId) - Number(a.postId));
}

export async function runDiscoverySearch({ plan, page, forcedSource = '' }) {
  const safePage = Math.min(20, Math.max(1, Math.round(Number(page) || 1)));
  let source = ['safebooru', 'openverse', 'pinterest'].includes(forcedSource) ? forcedSource : plan.source;
  if (source === 'safebooru' && !plan.queries.length) source = 'none';
  if (source === 'openverse' && !plan.openverseQuery) source = 'none';
  if (forcedSource === 'pinterest' && !discoveryEnv().PINTEREST_ACCESS_TOKEN) {
    return {
      provider: 'pinterest',
      providerLabel: 'Pinterest (not connected)',
      queryLabel: '',
      results: [],
      cached: false,
      warning:
        'Pinterest is not connected. Add a token in Settings → Pinterest or set PINTEREST_ACCESS_TOKEN on the beast server, then try again. beast does not scrape Pinterest.',
    };
  }
  if (source === 'pinterest' && !plan.openverseQuery) source = 'none';
  if (source === 'none') {
    return {
      provider: 'none',
      providerLabel: plan.sourceLabel || 'No suitable automatic source',
      queryLabel: '',
      results: [],
      cached: false,
      warning: plan.reasons[0] || 'No suitable free source was matched to these topics.',
    };
  }
  const queryKey = JSON.stringify([
    source,
    safePage,
    plan.queries.map((query) => query.tags),
    plan.openverseQuery,
    plan.topics.map((topic) => `${topic.kind}:${topic.label}`),
    plan.domain,
  ]);
  const cached = cachedValue(discoveryCache, `v2|${queryKey}`, DISCOVERY_TTL);
  if (cached) return { ...cached, cached: true };

  const warnings = [];
  let results = [];
  let provider = source;
  let providerLabel =
    source === 'safebooru'
      ? 'Safebooru'
      : source === 'pinterest'
        ? 'Pinterest'
        : discoveryEnv().UNSPLASH_ACCESS_KEY
          ? 'Openverse + Unsplash'
          : 'Openverse';
  let queryLabel = '';

  if (source === 'safebooru') {
    const attempts = safePage === 1 ? plan.queries : plan.queries.slice(0, 1);
    for (const query of attempts) {
      queryLabel = query.label || query.tags;
      try {
        const posts = await fetchSafebooruPosts(query.tags, safePage);
        const scored = finalizeBooruRows(posts, plan);
        results = dedupeDiscoveryRows([...results, ...scored]);
        if (results.length >= 10) break;
      } catch (error) {
        warnings.push(error?.message || 'Safebooru is unavailable.');
      }
    }
    if (!results.length && !warnings.length) {
      warnings.push(
        `Safebooru had no safe posts that matched “${queryLabel || plan.topics.map((topic) => topic.label).join(', ')}” strongly enough. Remove a chip or try a different character or series.`
      );
    }
  } else if (source === 'openverse') {
    queryLabel = plan.openverseQuery;
    try {
      results = await searchOpenverseImages(plan, safePage);
    } catch (error) {
      warnings.push(error?.message || 'Openverse is unavailable.');
    }
    if (discoveryEnv().UNSPLASH_ACCESS_KEY) {
      try {
        const stock = await searchUnsplashImages(plan, safePage);
        results = dedupeDiscoveryRows([...results, ...stock]);
      } catch (error) {
        warnings.push(error?.message || 'Unsplash is unavailable.');
      }
    }
    if (!results.length && !warnings.length) {
      warnings.push(
        `Openverse returned no CC images that matched “${plan.openverseQuery}” beyond generic keywords. beast dropped unrelated results instead of filling the grid. Try broader or edited topics.`
      );
    }
  } else if (source === 'pinterest') {
    queryLabel = plan.openverseQuery || '';
    try {
      const pin = await searchPinterestPins(plan, safePage, discoveryEnv());
      results = pin.results;
      if (pin.mode === 'own') {
        providerLabel = 'Pinterest (your Pins)';
        if (pin.partnerError) {
          warnings.push('Pinterest public Pin search is not enabled for this token, so beast searched your own Pins instead.');
        }
      } else if (pin.mode === 'partner') {
        providerLabel = 'Pinterest (partner search)';
      }
      if (!results.length && !warnings.length) {
        warnings.push(
          pin.mode === 'own'
            ? `Pinterest searched your own Pins for “${queryLabel}” but found no Pins that matched these topics strongly enough. Public Pin search needs approved partner beta access; add matching Pins on Pinterest or ask Pinterest for access.`
            : `Pinterest returned no Pins that matched “${queryLabel}” strongly enough. Edit the topics and try again.`
        );
      }
    } catch (error) {
      warnings.push(error?.message || 'Pinterest is unavailable right now.');
    }
  }

  results = dedupeDiscoveryRows(results).slice(0, DISCOVERY_PAGE_LIMIT);
  const payload = {
    provider,
    providerLabel,
    queryLabel,
    results,
    warning: warnings[0] || '',
    ...(source === 'pinterest' ? { done: true } : {}),
  };
  if (results.length) setCachedValue(discoveryCache, `v2|${queryKey}`, payload, 80);
  return { ...payload, cached: false };
}

export function collectionForItem(item, store) {
  return item?.collectionId
    ? (store.collections || []).find((entry) => entry.id === item.collectionId) || null
    : null;
}

export function parseDiscoveryTopics(value) {
  if (Array.isArray(value)) return normalizeTopics(value);
  if (typeof value !== 'string' || !value.trim()) return [];
  const text = value.trim();
  if (text.startsWith('[')) {
    try {
      return normalizeTopics(JSON.parse(text));
    } catch {
      /* fall through to separator parsing */
    }
  }
  return normalizeTopics(text.split(/\s*[|,]\s*/).map((label) => ({ label, kind: 'custom' })));
}
