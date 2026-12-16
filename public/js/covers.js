/* Visual covers for cards, live previews, and the item inspector. */

import { esc, hashIndex, hostOf, localImageSrc, readableInk, typeLabel } from './utils.js';

const PAPER_THEMES = ['sand', 'sage', 'clay', 'mist'];
const DARK_THEMES = ['ink', 'petrol', 'moss', 'rust'];

function themeKey(item) {
  return `${item.id || ''}|${item.url || ''}|${item.title || ''}|${item.note || ''}`;
}

function linkCoverInner(item) {
  const label =
    hostOf(item.url) ||
    (item.type === 'image' ? 'Saved image' : item.source ? item.source : 'Saved link');
  return [
    '<span class="cover-orbit" aria-hidden="true"></span>',
    `<span class="cover-domain">${esc(label)}</span>`,
    '<span class="cover-arrow" aria-hidden="true">↗</span>',
  ].join('');
}

export function coverTone(item) {
  return item.type === 'thought' ? 'light' : 'dark';
}

/** Cover markup for a library card. Uses only phrasing elements so it is valid inside a <button>. */
export function coverMarkup(item, { background = '' } = {}) {
  const type = item.type || 'link';
  const custom = background && /^#[0-9a-fA-F]{6}$/.test(background);
  const customStyle = custom
    ? ` has-custom-bg" style="--cover-bg:${esc(background)};--cover-ink:${esc(readableInk(background))}`
    : '';

  if (type === 'thought') {
    const theme = PAPER_THEMES[hashIndex(themeKey(item), PAPER_THEMES.length)];
    return [
      `<span class="cover cover--thought paper-${theme}${customStyle}" aria-hidden="true">`,
      '<span class="thought-quote">“</span>',
      '<span class="thought-rule"></span>',
      '<span class="thought-rule thought-rule--two"></span>',
      '<span class="thought-dot"></span>',
      '</span>',
    ].join('');
  }

  const darkTheme = DARK_THEMES[hashIndex(themeKey(item), DARK_THEMES.length)];
  const image = localImageSrc(item.image);

  if (image) {
    return [
      '<span class="cover cover--image" aria-hidden="true">',
      `<span class="cover-fallback cover--link theme-${darkTheme}">${linkCoverInner(item)}</span>`,
      `<img class="card-cover-img" src="${esc(image)}" alt="" loading="lazy" decoding="async">`,
      '</span>',
    ].join('');
  }

  return `<span class="cover cover--link theme-${darkTheme}${customStyle}" aria-hidden="true">${linkCoverInner(item)}</span>`;
}

/** Large visual for the inspector: image, typographic link cover, or a typeset thought. */
export function inspectorVisualMarkup(item, { background = '' } = {}) {
  const type = item.type || 'link';
  const custom = background && /^#[0-9a-fA-F]{6}$/.test(background);
  const customStyle = custom
    ? ` has-custom-bg" style="--cover-bg:${esc(background)};--cover-ink:${esc(readableInk(background))}`
    : '';

  if (type === 'thought') {
    const theme = PAPER_THEMES[hashIndex(themeKey(item), PAPER_THEMES.length)];
    const text = String(item.note || item.title || 'A thought').trim();
    return [
      `<div class="visual-thought paper-${theme}${customStyle}">`,
      '<span class="thought-quote" aria-hidden="true">“</span>',
      `<blockquote class="visual-thought-text">${esc(text)}</blockquote>`,
      `<div class="visual-thought-foot"><span class="thought-dot" aria-hidden="true"></span><span>${esc(typeLabel('thought'))}</span></div>`,
      '</div>',
    ].join('');
  }

  const darkTheme = DARK_THEMES[hashIndex(themeKey(item), DARK_THEMES.length)];
  const image = localImageSrc(item.image);

  if (image) {
    return [
      '<div class="cover cover--image cover--inspector" aria-hidden="true">',
      `<div class="cover-fallback cover--link theme-${darkTheme}">${linkCoverInner(item)}</div>`,
      `<img class="visual-img" src="${esc(image)}" alt="${esc(item.imageAlt || item.title || '')}" decoding="async">`,
      '</div>',
    ].join('');
  }

  return `<div class="cover cover--link cover--inspector theme-${darkTheme}${customStyle}" aria-hidden="true">${linkCoverInner(item)}</div>`;
}

/** If an image cannot load, hide it so the designed fallback cover shows through. */
export function hydrateImages(root = document) {
  root.querySelectorAll('img.card-cover-img, img.visual-img, img.shelf-img').forEach((img) => {
    const markBroken = () => {
      const cover = img.closest('.cover--image');
      if (cover) cover.classList.add('is-broken');
      img.style.display = 'none';
    };
    if (img.complete && img.naturalWidth === 0) {
      markBroken();
    } else {
      img.addEventListener('error', markBroken, { once: true });
    }
  });
}
