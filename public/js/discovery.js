/* Discovery: local seed reading, editable topics, strict relevance ranking, sections, feedback, and lazy external loading. */

import { state, api, openBaseModal, closeBaseModal, showToast, collectionById } from './core.js';
import { esc, icon, localImageSrc, safeUrl } from './utils.js';
import { refreshAfterWrite } from './views.js';
import { analyzeSource, featureSummary, isNearDuplicate, loadImage, extractFeatures, visualSimilarity } from './discovery-vision.js';

const FEEDBACK_STORE_KEY = 'hera.discovery.feedback.v1';
const LEGACY_FEEDBACK_STORE_KEY = 'beast.discovery.feedback.v1';
const QUICK_STOP = new Set([
  'the', 'and', 'for', 'with', 'this', 'that', 'from', 'your', 'you', 'are', 'was', 'were', 'untitled',
  'image', 'link', 'thought', 'saved', 'about', 'have', 'has', 'not', 'but', 'its', 'out', 'all', 'can',
  'will', 'just', 'like', 'more', 'very', 'fan', 'art', 'design', 'style', 'illustration', 'character',
]);
const GENERIC_FEEDBACK_TAGS = new Set([
  '1girl', '1boy', '2girls', '2boys', '3girls', '3boys', 'solo', 'multiple_girls', 'multiple_boys',
  'highres', 'absurdres', 'commentary', 'commentary_request', 'artist_name', 'artist_request', 'signature',
  'watermark', 'english_commentary', 'japanese_commentary', 'translated', 'text', 'simple_background',
  'white_background', 'looking_at_viewer', 'smile', 'open_mouth', 'long_hair', 'short_hair', 'blush',
]);

function norm(value) {
  return String(value || '').toLowerCase().replace(/[_\u2013\u2014]/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
}

function tagTokens(tags) {
  return (Array.isArray(tags) ? tags : []).map((tag) => norm(tag)).filter(Boolean);
}

function meaningfulTitleTokens(text) {
  return norm(text)
    .split(' ')
    .filter((word) => word.length >= 4 && !QUICK_STOP.has(word) && !/^\d+$/.test(word));
}

function cacheKey(itemId, topics, source, page) {
  return JSON.stringify([itemId, (topics || []).map((topic) => [topic.label, topic.kind, topic.tag || '']), source || '', page]);
}

/* ------------------------------------------------------------------ */
/* Shelf-scoped feedback store                                         */
/* ------------------------------------------------------------------ */

function feedbackKeyFor(collectionId) {
  return collectionId ? `collection:${collectionId}` : 'unsorted';
}

function loadAllFeedback() {
  try {
    const stored = localStorage.getItem(FEEDBACK_STORE_KEY) ?? localStorage.getItem(LEGACY_FEEDBACK_STORE_KEY);
    const parsed = JSON.parse(stored || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function normalizeFeedback(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    positive: Array.isArray(source.positive)
      ? source.positive
          .filter((entry) => entry && typeof entry === 'object')
          .map((entry) => ({
            id: typeof entry.id === 'string' ? entry.id : '',
            label: typeof entry.label === 'string' ? entry.label.slice(0, 80) : '',
            tags: tagTokens(entry.tags).slice(0, 8),
            at: Number(entry.at) || Date.now(),
          }))
          .slice(-40)
      : [],
    hidden: Array.isArray(source.hidden) ? source.hidden.filter((value) => typeof value === 'string').slice(-200) : [],
    wrong: Array.isArray(source.wrong)
      ? source.wrong
          .filter((entry) => entry && typeof entry === 'object')
          .map((entry) => ({
            id: typeof entry.id === 'string' ? entry.id : '',
            label: typeof entry.label === 'string' ? entry.label.slice(0, 80) : '',
            tags: tagTokens(entry.tags).slice(0, 6),
            at: Number(entry.at) || Date.now(),
          }))
          .slice(-40)
      : [],
  };
}

function loadShelfFeedback(key) {
  const all = loadAllFeedback();
  return normalizeFeedback(all[key]);
}

function persistShelfFeedback(key, feedback) {
  try {
    const all = loadAllFeedback();
    all[key] = feedback;
    localStorage.setItem(FEEDBACK_STORE_KEY, JSON.stringify(all));
  } catch {
    /* feedback still applies for this session if storage is unavailable */
  }
}

function feedbackStateFor(feedback, candidate) {
  const id = candidate.id || '';
  const hidden = feedback.hidden.includes(id);
  const positive = feedback.positive.some((entry) => entry.id === id);
  const wrongMarked = feedback.wrong.some((entry) => entry.id === id);
  return { hidden, positive, wrong: wrongMarked, wrongTags: feedback.wrong.flatMap((entry) => entry.tags) };
}

function cloneFeedback(feedback) {
  return normalizeFeedback(JSON.parse(JSON.stringify(feedback || {})));
}

function hasFeedback(feedback) {
  return Boolean(feedback && (feedback.positive.length || feedback.hidden.length || feedback.wrong.length));
}

function feedbackAdjustment(feedback, candidate) {
  const candidateTags = new Set(tagTokens(candidate.tags));
  const titleText = norm(candidate.title || '');
  let bonus = 0;
  let penalty = 0;
  for (const entry of feedback.positive) {
    const overlap = entry.tags.filter((tag) => candidateTags.has(tag) || (tag.length > 4 && titleText.includes(tag))).length;
    if (overlap) bonus += Math.min(18, overlap * 4);
  }
  /* Wrong topic hides the card it was clicked on (via feedback.hidden) and only mildly
     down-ranks other results that share a few tags; it must never wipe the whole feed. */
  for (const entry of feedback.wrong) {
    if (entry.id === candidate.id) continue;
    const overlap = entry.tags.filter((tag) => candidateTags.has(tag) || (tag.length > 4 && titleText.includes(tag))).length;
    if (overlap) penalty += Math.min(8, overlap * 4);
  }
  const stateInfo = feedbackStateFor(feedback, candidate);
  return {
    hidden: stateInfo.hidden,
    bonus: Math.min(24, bonus),
    penalty: Math.min(16, penalty),
    positive: stateInfo.positive,
    wrong: stateInfo.wrong,
  };
}

function loadImageTimed(src, timeoutMs = 1400) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('Image analysis timed out.'));
    }, timeoutMs);
    loadImage(src).then(
      (image) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(image);
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function usefulCandidateTags(candidate) {
  const tags = Array.isArray(candidate.tags) ? candidate.tags : [];
  const cleaned = tags
    .map((tag) => String(tag || '').trim())
    .filter((tag) => {
      const n = norm(tag);
      return n && n.length >= 3 && !GENERIC_FEEDBACK_TAGS.has(tag.toLowerCase()) && !/^\d+$/.test(n);
    });
  return cleaned.slice(0, 6);
}

/* ------------------------------------------------------------------ */
/* Card and panel markup                                               */
/* ------------------------------------------------------------------ */

function librarySuggestion(item, relevance = null, reason = '') {
  return {
    id: `library:${item.id}`,
    itemId: item.id,
    provider: 'library',
    source: 'Your library',
    title: item.title || 'Untitled',
    note: item.note || '',
    image: item.image || null,
    thumbnail: '',
    imageUrl: '',
    url: item.url || '',
    tags: Array.isArray(item.tags) ? item.tags : [],
    collectionId: item.collectionId || null,
    saved: true,
    relevance,
    reason,
  };
}

function quickLibraryMatches(seed, collectionId) {
  const seedTags = new Set(tagTokens(seed.tags));
  const seedTitle = norm(seed.title || '');
  const seedTokens = new Set(meaningfulTitleTokens(`${seed.title || ''} ${seed.note || ''}`));
  const collectionName = collectionId ? collectionById(collectionId)?.name || '' : '';
  if (collectionName) meaningfulTitleTokens(collectionName).forEach((token) => seedTokens.add(token));
  const rows = [];
  for (const other of state.library.items) {
    if (!other || other.id === seed.id) continue;
    const otherTags = tagTokens(other.tags);
    const otherText = norm(`${other.title || ''} ${other.note || ''}`);
    const sharedTag = otherTags.some((tag) => seedTags.has(tag));
    const tagInTitle = otherTags.some((tag) => tag.length >= 4 && seedTitle.includes(tag));
    const sharedTitle = meaningfulTitleTokens(`${other.title || ''} ${other.note || ''}`).filter((token) => seedTokens.has(token));
    if (!sharedTag && !tagInTitle && sharedTitle.length < 2) continue;
    const score = Math.min(100, (sharedTag || tagInTitle ? 45 : 0) + sharedTitle.length * 16);
    if (score < 30) continue;
    rows.push(librarySuggestion(other, { score, tier: score >= 70 ? 'strong' : 'related' }, 'Matches topics in this seed'));
  }
  return rows.sort((a, b) => (b.relevance?.score || 0) - (a.relevance?.score || 0)).slice(0, 6);
}

function selectedCardMarkup(selected, { canGoBack = false, collectionName = '' } = {}) {
  const isLibrary = selected.provider === 'library' || Boolean(selected.itemId);
  const imageSrc = isLibrary ? localImageSrc(selected.image) : selected.thumbnail;
  const link = safeUrl(selected.url);
  const originalLink = safeUrl(selected.originalUrl || '');
  const tags = (selected.tags || [])
    .slice(0, 8)
    .map((tag) => `<span class="card-tag">${esc(tag)}</span>`)
    .join('');
  const title = selected.title || 'Untitled';
  const source = selected.source || (isLibrary ? 'Your library' : 'Discovery');
  const meta = [source, selected.creator || '', selected.license || ''].filter(Boolean).join(' · ');
  return `<div class="discovery-selected-inner">
    <div class="discovery-selected-top">
      <p class="eyebrow">${isLibrary ? 'Seed item' : 'Previewing result'}</p>
      ${canGoBack ? `<button type="button" class="link-btn link-btn--muted" data-discovery-back>${icon('arrowLeft', 13)} Back</button>` : ''}
    </div>
    <div class="discovery-selected-media${imageSrc ? '' : ' is-empty'}">
      ${imageSrc ? `<img src="${esc(imageSrc)}" alt="${esc(selected.imageAlt || title)}" decoding="async" />` : `<span>${icon('image', 30)}</span>`}
    </div>
    <h3 class="discovery-selected-title">${esc(title)}</h3>
    ${meta ? `<p class="discovery-selected-meta">${esc(meta)}</p>` : ''}
    ${selected.note ? `<p class="discovery-selected-note">${esc(selected.note)}</p>` : ''}
    ${tags ? `<div class="discovery-selected-tags">${tags}</div>` : ''}
    <div class="discovery-selected-actions">
      ${isLibrary && selected.itemId ? `<button type="button" class="btn btn-outline btn-small" data-discovery-open-item>${icon('arrowUpRight', 14)} Open item details</button>` : ''}
      ${originalLink && originalLink !== link ? `<a class="btn btn-quiet btn-small" href="${esc(originalLink)}" target="_blank" rel="noopener noreferrer">Original link ${icon('arrowUpRight', 13)}</a>` : ''}
      ${link ? `<a class="btn btn-quiet btn-small" href="${esc(link)}" target="_blank" rel="noopener noreferrer">${selected.provider === 'safebooru' ? 'Source post' : selected.provider === 'pinterest' ? 'Pinterest pin' : 'Source / original'} ${icon('arrowUpRight', 13)}</a>` : ''}
    </div>
    <p class="discovery-target-note">${collectionName ? `Feedback is remembered for ${esc(collectionName)}.` : 'Feedback is remembered for unsorted items.'}${collectionName ? ' Suggestions can save to that shelf or Inbox.' : ' Save suggestions to the Inbox.'}</p>
  </div>`;
}

function confidenceLabel(value) {
  if (value === 'high') return 'High confidence';
  if (value === 'medium') return 'Medium confidence';
  return 'Low confidence';
}

function seedPanelMarkup(session) {
  const seed = session.seed;
  if (!seed) {
    return `<section class="discovery-seed-panel is-loading" aria-label="Reading seed">
      <p class="eyebrow">How hera reads this seed</p>
      <p class="discovery-local-note">Reading the item’s title, tags, note, source, and local image analysis. Your image stays on this device.</p>
    </section>`;
  }
  const topics = session.topics || [];
  const chips = topics.length
    ? topics
        .map(
          (topic, index) => `<span class="discovery-chip discovery-chip--${esc(topic.kind || 'custom')}${topic.confidence === 'low' ? ' is-low' : ''}">
            <span class="discovery-chip-kind">${esc(topic.kind || 'topic')}${topic.confidence === 'low' ? ' · guess' : ''}</span>
            <span class="discovery-chip-label">${esc(topic.label)}</span>
            <button type="button" class="discovery-chip-remove" data-topic-remove="${index}" aria-label="Remove topic ${esc(topic.label)}">×</button>
          </span>`
        )
        .join('')
    : '<span class="discovery-chip-empty">No topics yet. Add a series, character, or design subject below.</span>';
  const alternatives = Array.isArray(seed.alternatives) ? seed.alternatives : [];
  const uncertainties = Array.isArray(seed.uncertainties) ? seed.uncertainties : [];
  const changed = session.originalSeedTopics && JSON.stringify(session.originalSeedTopics.map((t) => norm(t.label))) !== JSON.stringify(topics.map((t) => norm(t.label)));
  const canUndoFeedback = Boolean(session.feedbackUndo);
  const hasShelfFeedback = hasFeedback(session.feedback);
  const plan = session.plan || seed;
  const activeQuery = session.providerLabel
    ? `${session.providerLabel}${session.queryLabel ? ` · “${session.queryLabel}”` : ''}`
    : plan.sourceLabel || seed.sourceLabel || 'No automatic source';
  const localText = session.localSummary || seed.localAnalysis?.text || '';
  const ocrNote = session.ocrText ? `OCR read: “${session.ocrText}”` : 'OCR not available in this browser; visible text inside the image was not read.';
  return `<section class="discovery-seed-panel" aria-label="How hera reads this seed">
    <div class="discovery-seed-head">
      <div>
        <p class="eyebrow">How hera reads this seed</p>
        <p class="discovery-confidence discovery-confidence--${esc(seed.confidence || 'low')}">${esc(confidenceLabel(seed.confidence))}</p>
      </div>
      <div class="discovery-seed-tools">
        ${changed ? '<button type="button" class="link-btn link-btn--muted" data-topic-reset>Reset topics</button>' : ''}
        ${topics.length ? '<button type="button" class="link-btn link-btn--muted" data-topic-rerun>Search again</button>' : ''}
        ${canUndoFeedback ? '<button type="button" class="link-btn link-btn--muted" data-feedback-undo>Undo feedback</button>' : ''}
        ${hasShelfFeedback ? '<button type="button" class="link-btn link-btn--muted" data-feedback-clear>Clear shelf feedback</button>' : ''}
      </div>
    </div>
    <div class="discovery-chips" role="list" aria-label="Editable seed topics">${chips}</div>
    <form class="discovery-topic-form" id="discovery-topics-form">
      <label class="sr-only" for="discovery-topic-input">Add a topic or search term</label>
      <input id="discovery-topic-input" type="text" maxlength="60" autocomplete="off" placeholder="Add a topic, character, series, or style…" value="${esc(session.topicDraft || '')}" />
      <button type="submit" class="btn btn-outline btn-small">Add &amp; search</button>
    </form>
    ${uncertainties.length ? `<ul class="discovery-notes">${uncertainties.slice(0, 4).map((note) => `<li>${esc(note)}</li>`).join('')}</ul>` : ''}
    ${alternatives.length ? `<div class="discovery-alternatives"><span>Try adding:</span>${alternatives
      .map((alt) => `<button type="button" class="discovery-alt-chip" data-topic-add-alt="${esc(alt.label)}" data-topic-kind="${esc(alt.kind || 'custom')}" data-topic-tag="${esc(alt.tag || '')}">+ ${esc(alt.label)}</button>`)
      .join('')}</div>` : ''}
    <p class="discovery-local-note">${esc(localText)}${localText ? ' ' : ''}${esc(ocrNote)}</p>
    <p class="discovery-source-plan"><b>External source:</b> ${esc(activeQuery)}<br /><b>Privacy:</b> Image analysis runs on this device; your image is never uploaded. Only the search terms are sent to the source.</p>
  </section>`;
}

function tierLabel(tier) {
  if (tier === 'strong') return 'Strong match';
  if (tier === 'related') return 'Related subject';
  return 'Broader inspiration';
}

function sourcePageLabel(suggestion) {
  if (suggestion.provider === 'safebooru') return 'Safebooru post';
  if (suggestion.provider === 'pinterest') return 'Pinterest pin';
  return 'Source page';
}

function externalCardMarkup(suggestion, session) {
  const imageSrc = suggestion.thumbnail;
  const score = suggestion.display?.score ?? suggestion.relevance?.score ?? 0;
  const tier = suggestion.display?.tier || suggestion.relevance?.tier || 'broader';
  const visual = suggestion.display?.visual;
  const feedback = suggestion.display?.feedback || {};
  const meta = [suggestion.creator, suggestion.license].filter(Boolean).join(' · ');
  const links = [];
  if (safeUrl(suggestion.url)) {
    links.push(`<a class="discovery-link" href="${esc(safeUrl(suggestion.url))}" target="_blank" rel="noopener noreferrer">${sourcePageLabel(suggestion)} ${icon('arrowUpRight', 11)}</a>`);
  }
  if (safeUrl(suggestion.originalUrl) && suggestion.originalUrl !== suggestion.url) {
    links.push(`<a class="discovery-link" href="${esc(safeUrl(suggestion.originalUrl))}" target="_blank" rel="noopener noreferrer">Original link ${icon('arrowUpRight', 11)}</a>`);
  }
  return `<article class="discovery-card" data-discovery-id="${esc(suggestion.id)}">
    <button type="button" class="discovery-card-open" data-discovery-branch="${esc(suggestion.id)}" aria-label="Preview ${esc(suggestion.title || 'suggestion')}">
      <span class="discovery-thumb">${imageSrc ? `<img src="${esc(imageSrc)}" alt="${esc(suggestion.title || '')}" loading="lazy" decoding="async" />` : `<span class="discovery-thumb-fallback">${icon('image', 22)}</span>`}</span>
      <span class="discovery-card-copy">
        <span class="discovery-card-source-row">
          <span class="discovery-card-source">${esc(suggestion.source || 'Discovery')}</span>
          <span class="discovery-match discovery-match--${esc(tier)}">${esc(tierLabel(tier))} · ${esc(String(score))}</span>
        </span>
        <span class="discovery-card-title">${esc(suggestion.title || 'Untitled')}</span>
        ${meta ? `<span class="discovery-card-meta">${esc(meta)}</span>` : ''}
        <span class="discovery-reason">${esc(suggestion.reason || '')}${visual != null ? ` · visual similarity ${Math.round(visual * 100)}%` : ''}</span>
      </span>
    </button>
    <div class="discovery-links">${links.join('')}</div>
    <div class="discovery-card-foot">
      <span class="discovery-badge">Unsaved</span>
      ${session.collectionId ? `<button type="button" class="discovery-save" data-discovery-save="shelf">Save to ${esc(session.collectionName || 'shelf')}</button>` : ''}
      <button type="button" class="discovery-save discovery-save--quiet" data-discovery-save="inbox">${session.collectionId ? 'Inbox' : 'Save to Inbox'}</button>
    </div>
    <div class="discovery-feedback" aria-label="Feedback for ${esc(suggestion.title || 'result')}">
      <button type="button" class="discovery-feedback-btn${feedback.positive ? ' is-active' : ''}" data-discovery-feedback="more" data-discovery-id-value="${esc(suggestion.id)}">More like this</button>
      <button type="button" class="discovery-feedback-btn" data-discovery-feedback="hide" data-discovery-id-value="${esc(suggestion.id)}">Not relevant</button>
      <button type="button" class="discovery-feedback-btn" data-discovery-feedback="wrong" data-discovery-id-value="${esc(suggestion.id)}">Wrong topic</button>
    </div>
  </article>`;
}

function libraryCardMarkup(entry) {
  const imageSrc = localImageSrc(entry.image);
  const score = entry.relevance?.score || 0;
  return `<article class="discovery-card is-saved" data-discovery-id="${esc(entry.id)}">
    <button type="button" class="discovery-card-open" data-discovery-branch="${esc(entry.id)}" aria-label="Open seed ${esc(entry.title || 'saved item')}">
      <span class="discovery-thumb">${imageSrc ? `<img src="${esc(imageSrc)}" alt="${esc(entry.title || '')}" loading="lazy" decoding="async" />` : `<span class="discovery-thumb-fallback">${icon('image', 22)}</span>`}</span>
      <span class="discovery-card-copy">
        <span class="discovery-card-source-row">
          <span class="discovery-card-source">From your library</span>
          <span class="discovery-match discovery-match--related">Relevance ${esc(String(score))}</span>
        </span>
        <span class="discovery-card-title">${esc(entry.title || 'Untitled')}</span>
        <span class="discovery-reason">${esc(entry.reason || 'Passed the saved-item relevance bar')}</span>
      </span>
    </button>
    <div class="discovery-card-foot">
      <span class="discovery-badge is-saved">Saved item</span>
      <button type="button" class="discovery-save discovery-save--quiet" data-discovery-open-saved="${esc(entry.itemId || '')}">Open item details</button>
    </div>
  </article>`;
}

function skeletonMarkup() {
  return `<div class="discovery-skeletons" aria-label="Loading external suggestions">${Array.from({ length: 6 }, (_, index) => `<div class="discovery-skeleton" style="--i:${index}"><span></span><i></i><i></i></div>`).join('')}</div>`;
}

function sourceFooterMarkup(session) {
  const plan = session.plan || session.seed || {};
  const pinterestReady = Boolean(plan.options?.pinterest);
  const otherSources = (plan.availableSources || []).filter((entry) => entry.id !== session.provider && entry.id !== (session.forcedSource || ''));
  return `<div class="discovery-source-note">
    <p><b>Sources &amp; limits.</b> Anime/game art comes from Safebooru’s public safe-rated tag search; visual design comes from Openverse CC search${session.unsplash ? ' and Unsplash' : ''}. Every external card shows its source and link. Thumbnails are cached briefly (1 hour) and saved only when you save them.</p>
    <p><b>Pinterest.</b> ${pinterestReady ? 'Token saved. hera uses the official Pinterest API: public Pin search works only when Pinterest grants partner beta access; otherwise hera searches your own Pins. The source line in the seed panel shows which mode was used. Manage the token in Settings → Pinterest.' : 'Not connected. Add a Pinterest access token in Settings → Pinterest (or set PINTEREST_ACCESS_TOKEN on the server) to search Pins with the official API. hera does not scrape Pinterest or use private endpoints.'}</p>
    <div class="discovery-source-actions">
      ${otherSources.map((entry) => `<button type="button" class="btn btn-quiet btn-small" data-discovery-source="${esc(entry.id)}">Try ${esc(entry.label)} instead</button>`).join('')}
      <button type="button" class="btn btn-outline btn-small" data-discovery-pinterest-setup>${pinterestReady ? 'Pinterest settings' : 'Set up Pinterest'}</button>
      ${session.forcedSource ? '<button type="button" class="btn btn-quiet btn-small" data-discovery-source="">Use automatic source</button>' : ''}
      ${session.provider ? `<button type="button" class="btn btn-quiet btn-small" data-discovery-retry>Search again</button>` : ''}
    </div>
  </div>`;
}

function sectionsMarkup(session) {
  const sections = session.sections || { strong: [], related: [], broader: [] };
  const meta = {
    strong: 'Both topic and visual/palette cues line up',
    related: 'Same series, character, or design subject',
    broader: 'Relevant wider subject or style',
  };
  return ['strong', 'related', 'broader']
    .map((tier) => {
      const entries = sections[tier] || [];
      if (!entries.length) return '';
      const title = tier === 'strong' ? 'Strong visual matches' : tier === 'related' ? 'Related subjects' : 'Broader inspiration';
      return `<section class="discovery-section" data-discovery-section="${tier}">
        <div class="discovery-section-head"><h3>${esc(title)}</h3><span>${esc(meta[tier])}</span></div>
        <div class="discovery-masonry">${entries.map((entry) => externalCardMarkup(entry, session)).join('')}</div>
      </section>`;
    })
    .join('');
}

function feedMarkup(session) {
  const savedSection = session.saved?.length
    ? `<section class="discovery-section" data-discovery-section="library">
        <div class="discovery-section-head"><h3>From your library</h3><span>Only saved items that pass the relevance threshold</span></div>
        <div class="discovery-masonry">${session.saved.map(libraryCardMarkup).join('')}</div>
      </section>`
    : '';
  const sections = sectionsMarkup(session);
  const hasExternal = Boolean(sections);
  const warning = session.warning
    ? `<p class="discovery-warning${hasExternal || session.saved?.length ? ' discovery-warning--soft' : ''}">${esc(session.warning)}</p>`
    : '';
  let externalArea = '';
  if (session.loading && !hasExternal) {
    externalArea = `<section class="discovery-section"><div class="discovery-section-head"><h3>Searching external sources</h3><span>Loaded asynchronously · ranking results…</span></div>${skeletonMarkup()}</section>`;
  } else if (hasExternal) {
    externalArea = sections;
  } else if (!session.loading && session.done) {
    const plan = session.plan || session.seed || {};
    const reasons = Array.isArray(plan.reasons) ? plan.reasons : [];
    externalArea = `<section class="discovery-empty" data-discovery-empty>
      <h3>No relevant external results</h3>
      <p>${esc(session.warning || reasons[0] || 'No suitable free source returned results that cleared the relevance bar for these topics.')}</p>
      <p>hera did not fill the grid with unrelated stock images. Edit the topic chips above, add a more specific series/character/design subject, or try another available source.</p>
      <div class="discovery-empty-actions">
        ${(plan.availableSources || []).map((entry) => `<button type="button" class="btn btn-outline btn-small" data-discovery-source="${esc(entry.id)}">Search ${esc(entry.label)}</button>`).join('')}
        ${session.forcedSource ? '<button type="button" class="btn btn-quiet btn-small" data-discovery-source="">Use automatic source</button>' : ''}
        <button type="button" class="btn btn-quiet btn-small" data-discovery-retry>Try again</button>
      </div>
    </section>`;
  } else if (session.interpreting) {
    externalArea = `<section class="discovery-section"><div class="discovery-section-head"><h3>Searching external sources</h3><span>Reading this seed locally…</span></div>${skeletonMarkup()}</section>`;
  }

  const more = hasExternal
    ? `<div class="discovery-more">
        ${session.loading ? `<span class="discovery-end">${session.visualRanking ? 'Re-ranking with local image similarity…' : 'Loading more…'}</span>` : session.done ? '<span class="discovery-end">End of relevant results. Edit the topics to explore another direction.</span>' : '<button type="button" class="btn btn-outline btn-small" id="discovery-more">Load more results</button>'}
      </div>`
    : '';
  return `${seedPanelMarkup(session)}
    ${warning}
    ${savedSection}
    ${externalArea}
    ${more}
    ${sourceFooterMarkup(session)}`;
}

/* ------------------------------------------------------------------ */
/* Discovery modal                                                     */
/* ------------------------------------------------------------------ */

export function openDiscovery(itemId, trigger = null) {
  const item = state.library.items.find((entry) => entry.id === itemId);
  if (!item) {
    showToast('That item is no longer here.');
    return;
  }

  const collection = item.collectionId ? collectionById(item.collectionId) : null;
  const session = {
    original: item,
    itemId: item.id,
    collectionId: collection?.id || null,
    collectionName: collection?.name || '',
    selected: librarySuggestion(item),
    history: [],
    seed: null,
    originalSeedTopics: null,
    topics: [],
    imageFeatures: null,
    localSummary: '',
    ocrText: '',
    plan: null,
    provider: '',
    providerLabel: '',
    queryLabel: '',
    unsplash: false,
    forcedSource: '',
    saved: quickLibraryMatches(item, item.collectionId),
    external: [],
    featureCache: new Map(),
    seenKeys: new Set(),
    sections: { strong: [], related: [], broader: [] },
    feedbackKey: feedbackKeyFor(item.collectionId),
    feedback: loadShelfFeedback(feedbackKeyFor(item.collectionId)),
    feedbackUndo: null,
    page: 1,
    loading: false,
    visualRanking: false,
    interpreting: false,
    done: false,
    warning: '',
    topicDraft: '',
    requestSeq: 0,
  };

  const html = `<section class="modal discovery-modal" role="dialog" aria-modal="true" aria-labelledby="discovery-title">
    <header class="discovery-head">
      <div>
        <p class="eyebrow">Discover <span class="eyebrow-slash">/</span> <span id="discovery-shelf-label">${esc(collection?.name || 'Unsorted item')}</span></p>
        <h2 class="sheet-title" id="discovery-title">Explore related ideas</h2>
      </div>
      <div class="discovery-head-actions">
        <button type="button" class="btn btn-quiet btn-small" data-discovery-open-item>${icon('arrowUpRight', 14)} Open item</button>
        <button type="button" class="icon-btn" data-close-modal aria-label="Close discovery">${icon('close', 18)}</button>
      </div>
    </header>
    <div class="discovery-layout">
      <aside class="discovery-selected" id="discovery-selected" aria-label="Selected item"></aside>
      <div class="discovery-feed" id="discovery-feed" aria-live="polite" tabindex="-1"></div>
    </div>
  </section>`;

  openBaseModal({
    kind: 'discovery',
    html,
    trigger,
    initialFocus: '#discovery-feed',
    onReady: (layer, signal, active) => {
      const selectedEl = layer.querySelector('#discovery-selected');
      const feedEl = layer.querySelector('#discovery-feed');
      const shelfLabel = layer.querySelector('#discovery-shelf-label');
      const isActive = () => state.modal === active;

      const allSuggestions = () => [...session.saved, ...session.external];
      const findSuggestion = (id) => allSuggestions().find((entry) => entry.id === id);

      const renderSelected = () => {
        selectedEl.innerHTML = selectedCardMarkup(session.selected, {
          canGoBack: session.history.length > 0,
          collectionName: session.collectionName,
        });
        shelfLabel.textContent = session.collectionName || 'Unsorted item';
      };

      const renderFeed = () => {
        if (!isActive()) return;
        const scrollTop = feedEl.scrollTop;
        feedEl.innerHTML = feedMarkup(session);
        feedEl.scrollTop = scrollTop;
      };

      const snapshot = () => ({
        selected: session.selected,
        itemId: session.itemId,
        collectionId: session.collectionId,
        collectionName: session.collectionName,
        seed: session.seed,
        originalSeedTopics: session.originalSeedTopics,
        topics: session.topics,
        imageFeatures: session.imageFeatures,
        localSummary: session.localSummary,
        ocrText: session.ocrText,
        plan: session.plan,
        provider: session.provider,
        providerLabel: session.providerLabel,
        queryLabel: session.queryLabel,
        forcedSource: session.forcedSource,
        saved: session.saved,
        external: session.external,
        sections: session.sections,
        feedback: session.feedback,
        feedbackKey: session.feedbackKey,
        page: session.page,
        loading: false,
        visualRanking: false,
        interpreting: false,
        done: session.done,
        warning: session.warning,
        original: session.original,
      });

      const restoreSnapshot = (snap) => {
        session.requestSeq += 1;
        Object.assign(session, snap);
        session.plan = snap.plan;
        session.loading = false;
        session.interpreting = false;
        session.done = snap.done;
        renderSelected();
        renderFeed();
      };

      const setSelected = (suggestion, { pushHistory = true } = {}) => {
        if (pushHistory && session.selected) session.history.push(snapshot());
        session.selected = { ...suggestion, provider: suggestion.provider || 'library' };
        renderSelected();
      };

      const rankExternal = () => {
        const sections = { strong: [], related: [], broader: [] };
        const keptFeatures = [];
        const keptTitles = new Set();
        const seedFeatures = session.imageFeatures;
        const designDomain = (session.plan?.domain || session.seed?.domain) === 'visual-design';
        for (const candidate of session.external) {
          if (candidate.visualPending) continue;
          const adj = feedbackAdjustment(session.feedback, candidate);
          if (adj.hidden) continue;
          const textScore = candidate.relevance?.score || 0;
          const feat = candidate.features || null;
          const visual = seedFeatures && feat ? visualSimilarity(seedFeatures, feat) : null;
          if (designDomain && visual != null && visual < 0.3 && textScore < 56) continue;
          if (!designDomain && visual != null && visual < 0.14 && textScore < 55) continue;
          if (feat) {
            if (keptFeatures.some((other) => isNearDuplicate(feat, other))) continue;
          }
          const titleKey = `${norm(candidate.title || '')}|${norm(candidate.creator || '')}`;
          if (candidate.provider === 'openverse' && titleKey.length > 4 && keptTitles.has(titleKey)) continue;
          if (feat) keptFeatures.push(feat);
          if (candidate.provider === 'openverse') keptTitles.add(titleKey);
          let tier = 'broader';
          if (designDomain) {
            if (textScore >= 54 && (visual == null || visual >= 0.55)) tier = 'strong';
            else if (textScore >= 34) tier = 'related';
          } else if (textScore >= 70 && (visual == null || visual >= 0.55)) tier = 'strong';
          else if (textScore >= 45) tier = 'related';
          const visualPart = visual != null ? visual * 100 * 0.2 : 8;
          const displayScore = Math.max(1, Math.round(textScore * 0.72 + visualPart + adj.bonus - adj.penalty));
          const ranked = {
            ...candidate,
            display: {
              score: displayScore,
              tier,
              visual,
              feedback: {
                positive: adj.positive,
                hidden: false,
                wrong: adj.wrong,
              },
            },
          };
          sections[tier].push(ranked);
        }
        for (const tier of ['strong', 'related', 'broader']) {
          sections[tier].sort(
            (a, b) =>
              b.display.score - a.display.score ||
              (b.relevance?.score || 0) - (a.relevance?.score || 0) ||
              String(a.id).localeCompare(String(b.id))
          );
        }
        session.sections = sections;
      };

      const analyzeCandidateVisuals = async (candidates, seq, onProgress) => {
        if (!session.imageFeatures) return;
        const queue = candidates.filter((candidate) => candidate.features === undefined);
        for (let index = 0; index < queue.length; index += 6) {
          if (seq !== session.requestSeq) return;
          const batch = queue.slice(index, index + 6);
          await Promise.all(
            batch.map(async (candidate) => {
              const cacheKeyValue = candidate.thumbnailUrl || candidate.thumbnail;
              if (session.featureCache.has(cacheKeyValue)) {
                candidate.features = session.featureCache.get(cacheKeyValue);
                delete candidate.visualPending;
                return;
              }
              let features = null;
              try {
                const image = await loadImageTimed(candidate.thumbnail);
                features = extractFeatures(image);
              } catch {
                features = null;
              }
              session.featureCache.set(cacheKeyValue, features);
              candidate.features = features;
              delete candidate.visualPending;
            })
          );
          if (seq !== session.requestSeq) return;
          onProgress?.();
        }
      };

      const runSearch = async ({ reset = false } = {}) => {
        /* A topic/source edit always supersedes an in-flight search; only Load more waits. */
        if (session.loading && !reset) return;
        const seq = ++session.requestSeq;
        if (reset) {
          session.page = 1;
          session.external = [];
          session.seenKeys = new Set();
          session.sections = { strong: [], related: [], broader: [] };
          session.done = false;
          session.warning = '';
          session.visualRanking = false;
        }
        session.loading = true;
        session.interpreting = false;
        renderFeed();
        let data;
        try {
          data = await api('/api/discover/search', {
            method: 'POST',
            acceptFail: true,
            body: {
              itemId: session.itemId,
              topics: session.topics.map((topic) => ({ label: topic.label, kind: topic.kind, tag: topic.tag || '', confidence: topic.confidence, inferred: topic.inferred === true })),
              image: featureSummary(session.imageFeatures),
              ocrText: session.ocrText,
              page: session.page,
              source: session.forcedSource || undefined,
            },
          });
        } catch (error) {
          data = { ok: false, error: error?.message || 'Discovery is unavailable right now.' };
        }
        if (seq !== session.requestSeq || !isActive()) return;
        if (!data || data.ok !== true) {
          session.loading = false;
          session.visualRanking = false;
          session.warning = data?.error || 'External discovery is unavailable right now. Your library and selected item still work.';
          session.done = true;
          renderFeed();
          return;
        }
        session.plan = data.plan || session.plan;
        if (session.page === 1 && Array.isArray(data.plan?.topics) && data.plan.topics.length) {
          /* Show the server-normalized kinds (e.g. a typed series name becomes a franchise chip). */
          session.topics = data.plan.topics.map((topic) => ({
            label: topic.label,
            kind: topic.kind || 'custom',
            tag: topic.tag || '',
            confidence: topic.confidence || 'medium',
            inferred: topic.inferred === true,
          }));
        }
        session.provider = data.provider || '';
        session.providerLabel = data.providerLabel || '';
        session.queryLabel = data.queryLabel || '';
        session.unsplash = String(session.providerLabel).includes('Unsplash');
        session.warning = data.warning || '';
        if (session.page === 1 && Array.isArray(data.saved)) session.saved = data.saved;
        const incoming = Array.isArray(data.results) ? data.results : [];
        const serverDone = data.done === true;
        const fresh = [];
        for (const candidate of incoming) {
          if (session.seenKeys.has(candidate.id)) continue;
          const dupKey = candidate.thumbnailUrl || candidate.imageUrl || candidate.url;
          if (dupKey && session.seenKeys.has(`url:${dupKey}`)) continue;
          session.seenKeys.add(candidate.id);
          if (dupKey) session.seenKeys.add(`url:${dupKey}`);
          session.external.push(candidate);
          fresh.push(candidate);
        }
        if (fresh.length && session.imageFeatures) {
          for (const candidate of fresh) {
            if (candidate.features === undefined) candidate.visualPending = true;
          }
          session.visualRanking = true;
          await analyzeCandidateVisuals(fresh, seq, () => {
            if (seq !== session.requestSeq || !isActive()) return;
            rankExternal();
            renderFeed();
          });
          if (seq !== session.requestSeq || !isActive()) return;
        }
        for (const candidate of fresh) delete candidate.visualPending;
        session.loading = false;
        session.visualRanking = false;
        rankExternal();
        if (!incoming.length || incoming.length < 18 || serverDone) session.done = true;
        session.page += 1;
        renderFeed();
      };

      const interpretAndSearch = async () => {
        const seq = ++session.requestSeq;
        session.interpreting = true;
        session.loading = false;
        session.visualRanking = false;
        session.feedbackUndo = null;
        session.seed = null;
        session.topics = [];
        session.originalSeedTopics = null;
        session.plan = null;
        session.provider = '';
        session.providerLabel = '';
        session.queryLabel = '';
        session.unsplash = false;
        session.warning = '';
        session.done = false;
        session.forcedSource = '';
        session.external = [];
        session.featureCache = new Map();
        session.seenKeys = new Set();
        session.sections = { strong: [], related: [], broader: [] };
        session.feedbackKey = feedbackKeyFor(session.collectionId);
        session.feedback = loadShelfFeedback(session.feedbackKey);
        session.saved = quickLibraryMatches(session.original, session.collectionId);
        renderFeed();

        /* Local image analysis first (never uploads the image). */
        let analysis = { features: null, ocrText: '', ocrAvailable: false };
        if (session.original.image) {
          const src = localImageSrc(session.original.image);
          if (src) analysis = await analyzeSource(src);
        }
        if (seq !== session.requestSeq || !isActive()) return;
        session.imageFeatures = analysis.features;
        session.ocrText = analysis.ocrText || '';
        if (analysis.features) {
          const f = analysis.features;
          session.localSummary = `Local image check: ${f.orientation} ${f.width}×${f.height} · ${f.monochrome ? 'near-monochrome' : f.saturation > 0.45 ? 'vivid colour' : 'balanced colour'} · ${f.contrast > 0.46 ? 'high contrast' : 'soft contrast'}.`;
        } else {
          session.localSummary = session.original.image
            ? 'Local image pixels could not be read; using text and metadata only.'
            : 'No image on this item; using text and metadata only.';
        }

        let data;
        try {
          data = await api('/api/discover/interpret', {
            method: 'POST',
            acceptFail: true,
            body: { itemId: session.itemId, image: featureSummary(session.imageFeatures), ocrText: session.ocrText },
          });
        } catch (error) {
          data = { ok: false, error: error?.message || 'Discovery could not read this seed.' };
        }
        if (seq !== session.requestSeq || !isActive()) return;
        session.interpreting = false;
        if (!data || data.ok !== true) {
          session.warning = data?.error || 'Discovery could not read this seed.';
          session.done = true;
          renderFeed();
          return;
        }
        session.seed = data.seed;
        session.topics = Array.isArray(data.seed.topics) ? data.seed.topics : [];
        session.originalSeedTopics = session.topics.map((topic) => ({ ...topic }));
        session.plan = {
          domain: data.seed.domain,
          source: data.seed.source,
          sourceLabel: data.seed.sourceLabel,
          availableSources: data.seed.availableSources || [],
          queries: data.seed.queries || [],
          openverseQuery: data.seed.openverseQuery || '',
          options: data.seed.options || {},
          reasons: data.seed.reasons || [],
        };
        session.provider = data.seed.source === 'none' ? '' : data.seed.source;
        session.providerLabel = data.seed.sourceLabel || '';
        if (data.collection) {
          session.collectionId = data.collection.id;
          session.collectionName = data.collection.name;
          session.feedbackKey = feedbackKeyFor(session.collectionId);
          session.feedback = loadShelfFeedback(session.feedbackKey);
          session.feedbackUndo = null;
        }
        if (Array.isArray(data.saved)) session.saved = data.saved;
        renderSelected();
        renderFeed();
        await runSearch({ reset: true });
      };

      const applyTopicAndSearch = (nextTopics) => {
        session.topics = nextTopics.slice(0, 10);
        session.forcedSource = '';
        runSearch({ reset: true });
      };

      const showFeedbackUndo = (message, key, previous) => {
        showToast(message, {
          actionLabel: 'Undo',
          onAction: () => {
            const restored = cloneFeedback(previous);
            persistShelfFeedback(key, restored);
            if (key === session.feedbackKey) {
              session.feedback = restored;
              session.feedbackUndo = null;
              if (isActive()) {
                rankExternal();
                renderFeed();
              }
              showToast('Feedback undone.');
            }
          },
        });
      };

      const undoFeedback = () => {
        if (!session.feedbackUndo) return;
        const restored = cloneFeedback(session.feedbackUndo.previous);
        session.feedbackUndo = null;
        session.feedback = restored;
        persistShelfFeedback(session.feedbackKey, restored);
        rankExternal();
        renderFeed();
        showToast('Feedback undone.');
      };

      const clearShelfFeedback = () => {
        if (!hasFeedback(session.feedback)) return;
        const key = session.feedbackKey;
        const previous = cloneFeedback(session.feedback);
        session.feedbackUndo = { previous };
        session.feedback = normalizeFeedback({});
        persistShelfFeedback(key, session.feedback);
        rankExternal();
        renderFeed();
        showFeedbackUndo('Shelf feedback cleared.', key, previous);
      };

      const rememberFeedback = (action, candidate) => {
        const feedback = session.feedback;
        const id = candidate.id;
        const before = cloneFeedback(feedback);
        if (action === 'more') {
          const tags = usefulCandidateTags(candidate);
          feedback.positive = feedback.positive.filter((entry) => entry.id !== id);
          feedback.positive.push({ id, label: candidate.title || '', tags, at: Date.now() });
          feedback.positive = feedback.positive.slice(-40);
        } else if (action === 'hide' || action === 'wrong') {
          if (!feedback.hidden.includes(id)) feedback.hidden.push(id);
          feedback.hidden = feedback.hidden.slice(-200);
          if (action === 'wrong') {
            const tags = usefulCandidateTags(candidate);
            const focused = tags.filter((tag) => {
              const n = norm(tag);
              return session.topics.some((topic) => {
                const label = norm(topic.label);
                return label && (label.includes(n) || n.includes(label));
              });
            });
            const chosen = (focused.length ? focused : tags).slice(0, 4);
            if (chosen.length) {
              feedback.wrong = feedback.wrong.filter((entry) => entry.id !== id);
              feedback.wrong.push({ id, label: candidate.title || '', tags: chosen, at: Date.now() });
              feedback.wrong = feedback.wrong.slice(-40);
            }
          }
        } else {
          return;
        }
        session.feedbackUndo = { previous: before };
        persistShelfFeedback(session.feedbackKey, feedback);
        rankExternal();
        renderFeed();
        const message =
          action === 'more'
            ? `More like this noted${session.collectionName ? ` for ${session.collectionName}` : ''}.`
            : action === 'hide'
              ? 'Not relevant noted. It stays hidden on this shelf.'
              : 'Wrong topic noted. This card is hidden and similar results rank lower on this shelf.';
        showFeedbackUndo(message, session.feedbackKey, before);
      };

      const saveSuggestion = async (suggestion, target, button) => {
        if (button?.disabled) return;
        const collectionId = target === 'shelf' ? session.collectionId : null;
        if (button) {
          button.disabled = true;
          button.textContent = 'Saving…';
        }
        const attribution = [
          suggestion.sourceDetail || suggestion.source || 'Discovery',
          suggestion.creator || '',
          suggestion.license || '',
          suggestion.url ? `Source: ${suggestion.url}` : '',
          suggestion.originalUrl && suggestion.originalUrl !== suggestion.url ? `Original: ${suggestion.originalUrl}` : '',
        ]
          .filter(Boolean)
          .join(' · ');
        try {
          await api('/api/discover/save', {
            method: 'POST',
            body: {
              target,
              collectionId,
              suggestion: {
                title: suggestion.title,
                url: suggestion.url,
                source: suggestion.source,
                note: `${suggestion.description ? `${suggestion.description}\n\n` : ''}${attribution}\nSaved via hera Discovery.`,
                imageUrl: suggestion.imageUrl || suggestion.image,
                thumbnailUrl: suggestion.thumbnailUrl || '',
                tags: suggestion.tags || [],
              },
            },
          });
          suggestion.saved = true;
          await refreshAfterWrite();
          if (isActive()) {
            renderFeed();
            showToast(target === 'shelf' ? `Saved to ${session.collectionName || 'shelf'}.` : 'Saved to Inbox.');
          }
        } catch (error) {
          if (isActive()) {
            if (button) {
              button.disabled = false;
              button.textContent = target === 'shelf' ? `Save to ${session.collectionName || 'shelf'}` : 'Save to Inbox';
            }
            showToast(error?.message || 'That suggestion could not be saved.');
          }
        }
      };

      /* Delegated feed events (feed innerHTML is replaced on each render). */
      feedEl.addEventListener(
        'click',
        (event) => {
          const target = event.target instanceof Element ? event.target : null;
          if (!target) return;
          if (target.closest('[data-feedback-undo]')) {
            undoFeedback();
            return;
          }
          if (target.closest('[data-feedback-clear]')) {
            clearShelfFeedback();
            return;
          }
          const removeChip = target.closest('[data-topic-remove]');
          if (removeChip) {
            const index = Number(removeChip.dataset.topicRemove);
            applyTopicAndSearch(session.topics.filter((_, position) => position !== index));
            return;
          }
          const altChip = target.closest('[data-topic-add-alt]');
          if (altChip) {
            const label = altChip.dataset.topicAddAlt || '';
            if (!label || session.topics.some((topic) => norm(topic.label) === norm(label))) return;
            session.topics = [
              ...session.topics,
              { label, kind: altChip.dataset.topicKind || 'custom', tag: altChip.dataset.topicTag || '', confidence: 'medium', inferred: false },
            ];
            applyTopicAndSearch(session.topics);
            return;
          }
          if (target.closest('[data-topic-reset]') && session.originalSeedTopics) {
            session.topics = session.originalSeedTopics.map((topic) => ({ ...topic }));
            applyTopicAndSearch(session.topics);
            return;
          }
          if (target.closest('[data-topic-rerun]')) {
            runSearch({ reset: true });
            return;
          }
          const sourceButton = target.closest('[data-discovery-source]');
          if (sourceButton) {
            session.forcedSource = sourceButton.dataset.discoverySource || '';
            runSearch({ reset: true });
            return;
          }
          if (target.closest('[data-discovery-retry]')) {
            if (!session.seed) interpretAndSearch();
            else runSearch({ reset: true });
            return;
          }
          if (target.closest('[data-discovery-pinterest-setup]')) {
            closeBaseModal({ restoreFocus: false });
            import('./settings.js').then(({ openSettingsModal }) => openSettingsModal(trigger || null, { section: 'pinterest', discoveryItemId: session.itemId }));
            return;
          }
          if (target.closest('#discovery-more')) {
            runSearch();
            return;
          }
          const saveButton = target.closest('[data-discovery-save]');
          if (saveButton) {
            event.stopPropagation();
            const card = saveButton.closest('[data-discovery-id]');
            const suggestion = findSuggestion(card?.dataset.discoveryId);
            if (suggestion) saveSuggestion(suggestion, saveButton.dataset.discoverySave, saveButton);
            return;
          }
          const feedbackButton = target.closest('[data-discovery-feedback]');
          if (feedbackButton) {
            const suggestion = findSuggestion(feedbackButton.dataset.discoveryIdValue);
            if (suggestion) rememberFeedback(feedbackButton.dataset.discoveryFeedback, suggestion);
            return;
          }
          const openSaved = target.closest('[data-discovery-open-saved]');
          if (openSaved) {
            closeBaseModal({ restoreFocus: false });
            import('./inspector.js').then(({ openInspector }) => openInspector(openSaved.dataset.discoveryOpenSaved, trigger));
            return;
          }
          const branchButton = target.closest('[data-discovery-branch]');
          if (branchButton) {
            const suggestion = findSuggestion(branchButton.dataset.discoveryBranch);
            if (!suggestion) return;
            if (suggestion.provider === 'library') {
              const nextItem = state.library.items.find((entry) => entry.id === suggestion.itemId);
              if (!nextItem) {
                showToast('That saved item is no longer here.');
                return;
              }
              session.history.push(snapshot());
              const nextCollection = nextItem.collectionId ? collectionById(nextItem.collectionId) : null;
              session.original = nextItem;
              session.itemId = nextItem.id;
              session.collectionId = nextCollection?.id || null;
              session.collectionName = nextCollection?.name || '';
              session.selected = librarySuggestion(nextItem);
              renderSelected();
              interpretAndSearch();
            } else {
              setSelected({ ...suggestion, provider: suggestion.provider || 'openverse' });
            }
          }
        },
        { signal }
      );

      feedEl.addEventListener(
        'submit',
        (event) => {
          if (!event.target.matches('#discovery-topics-form')) return;
          event.preventDefault();
          const input = feedEl.querySelector('#discovery-topic-input');
          const raw = String(input?.value || '').trim();
          if (!raw) return;
          const labels = raw.split(/\s*,\s*/).map((part) => part.trim()).filter(Boolean);
          const nextTopics = [...session.topics];
          for (const label of labels) {
            if (!label || nextTopics.some((topic) => norm(topic.label) === norm(label))) continue;
            nextTopics.push({ label: label.slice(0, 60), kind: 'custom', tag: '', confidence: 'medium', inferred: false });
          }
          session.topicDraft = '';
          applyTopicAndSearch(nextTopics);
        },
        { signal }
      );

      feedEl.addEventListener(
        'input',
        (event) => {
          if (event.target?.id === 'discovery-topic-input') session.topicDraft = event.target.value;
        },
        { signal }
      );

      selectedEl.addEventListener(
        'click',
        (event) => {
          const target = event.target instanceof Element ? event.target : null;
          if (!target) return;
          if (target.closest('[data-discovery-back]')) {
            const previous = session.history.pop();
            if (!previous) return;
            restoreSnapshot(previous);
            return;
          }
          if (target.closest('[data-discovery-open-item]')) {
            const selected = session.selected;
            if (!selected.itemId && selected.provider === 'library') return;
            closeBaseModal({ restoreFocus: false });
            import('./inspector.js').then(({ openInspector }) => openInspector(selected.itemId || session.original.id, trigger));
          }
        },
        { signal }
      );

      layer.querySelector('.discovery-head [data-discovery-open-item]')?.addEventListener(
        'click',
        () => {
          closeBaseModal({ restoreFocus: false });
          import('./inspector.js').then(({ openInspector }) => openInspector(session.original.id, trigger));
        },
        { signal }
      );

      renderSelected();
      renderFeed();
      interpretAndSearch();
    },
  });
}
