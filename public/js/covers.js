/* Visual covers for cards, live previews, and the item inspector. */

import { esc, hashIndex, hostOf, localImageSrc, readableInk, typeLabel } from './utils.js';

const PAPER_THEMES = ['sand', 'sage', 'clay', 'mist'];
const DARK_THEMES = ['ink', 'petrol', 'moss', 'rust'];

function themeKey(item) {
  return `${item.id || ''}|${item.url || ''}|${item.title || ''}|${item.note || ''}`;
}

export function normalizeCropValue(crop) {
  if (!crop || typeof crop !== 'object') return null;
  const x = Number(crop.x);
  const y = Number(crop.y);
  const w = Number(crop.w);
  const h = Number(crop.h);
  if (![x, y, w, h].every(Number.isFinite)) return null;
  const width = Math.min(1, Math.max(0.05, w));
  const height = Math.min(1, Math.max(0.05, h));
  return {
    x: Math.min(1 - width, Math.max(0, x)),
    y: Math.min(1 - height, Math.max(0, y)),
    w: width,
    h: height,
  };
}

/** Non-destructive crop applied with CSS only; the original image file is never changed. */
export function coverCropClass(crop) {
  return normalizeCropValue(crop) ? ' is-cropped' : '';
}

export function coverCropStyle(crop) {
  const value = normalizeCropValue(crop);
  if (!value) return '';
  // --crop-view is applied through object-view-box + object-fit: cover so the
  // selected area never stretches when a destination container has another shape.
  const view = `inset(${(value.y * 100).toFixed(4)}% ${((1 - value.x - value.w) * 100).toFixed(4)}% ${((1 - value.y - value.h) * 100).toFixed(4)}% ${(value.x * 100).toFixed(4)}%)`;
  const left = ((-value.x / value.w) * 100).toFixed(4);
  const top = ((-value.y / value.h) * 100).toFixed(4);
  const width = (100 / value.w).toFixed(4);
  const height = (100 / value.h).toFixed(4);
  return ` style="--crop-view:${view};--crop-left:${left}%;--crop-top:${top}%;--crop-w:${width}%;--crop-h:${height}%"`;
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
      `<img class="card-cover-img${coverCropClass(item.coverCrop)}" src="${esc(image)}"${coverCropStyle(item.coverCrop)} alt="" loading="lazy" decoding="async">`,
      '</span>',
    ].join('');
  }

  return `<span class="cover cover--link theme-${darkTheme}${customStyle}" aria-hidden="true">${linkCoverInner(item)}</span>`;
}

/** Large visual for the inspector: image, typographic link cover, or a typeset thought. */
export function inspectorVisualMarkup(item, { background = '', headline = '' } = {}) {
  const type = item.type || 'link';
  const custom = background && /^#[0-9a-fA-F]{6}$/.test(background);
  const customStyle = custom
    ? ` has-custom-bg" style="--cover-bg:${esc(background)};--cover-ink:${esc(readableInk(background))}`
    : '';

  if (type === 'thought') {
    const theme = PAPER_THEMES[hashIndex(themeKey(item), PAPER_THEMES.length)];
    const note = String(item.note || '');
    const hasNote = Boolean(note.trim());
    return [
      `<div class="visual-thought paper-${theme}${customStyle}">`,
      '<span class="thought-quote" aria-hidden="true">“</span>',
      headline,
      '<div class="thought-note-area" id="thought-note-area">',
      `<div class="visual-thought-text${hasNote ? '' : ' is-empty'}" id="thought-note-preview" role="button" tabindex="0" aria-label="Edit note" aria-expanded="false" title="Click to edit note">${esc(hasNote ? note : 'Add a note…')}</div>`,
      '</div>',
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
      `<img class="visual-img${coverCropClass(item.coverCrop)}" src="${esc(image)}"${coverCropStyle(item.coverCrop)} alt="${esc(item.imageAlt || item.title || '')}" decoding="async">`,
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
