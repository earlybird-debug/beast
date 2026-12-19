/* Markup for library cards, live preview cards, placeholder panels, and empty states. */

import {
  esc,
  hashIndex,
  hostOf,
  icon,
  localImageSrc,
  pad2,
  safeColor,
  statusLabel,
  typeLabel,
  fileKindLabel,
  formatFileSize,
  readableInk,
} from './utils.js';
import { coverMarkup, coverTone, coverCropClass, coverCropStyle } from './covers.js';
import { collectionById, state } from './core.js';

function fileMeta(item) {
  const file = item?.file && typeof item.file === 'object' ? item.file : null;
  if (!file) return { file: null, name: '', kind: 'FILE', size: '', meta: 'File' };
  const name = String(file.name || '').trim() || String(item.title || '').trim() || 'File';
  const kind = fileKindLabel(file);
  const size = formatFileSize(file.size);
  return { file, name, kind, size, meta: [kind, size].filter(Boolean).join(' · ') };
}

/** Non-image document cover: a paper-like sheet with extension, filename, and size. */
function fileCoverMarkup(item, { background = '' } = {}) {
  const { name, kind, size } = fileMeta(item);
  const darkTheme = DARK_FILE_THEMES[hashIndex(`${item.id || ''}|${name}`, DARK_FILE_THEMES.length)];
  const custom = background && /^#[0-9a-fA-F]{6}$/.test(background);
  const customStyle = custom
    ? ` has-custom-bg" style="--cover-bg:${esc(background)};--cover-ink:${esc(readableInk(background))}`
    : '';
  return `<span class="cover cover--file theme-${darkTheme}${customStyle}" aria-hidden="true">
      <span class="file-cover-sheet">
        <span class="file-cover-fold"></span>
        <span class="file-cover-sheet-icon">${icon('file', 22)}</span>
        <span class="file-cover-ext">${esc(kind)}</span>
        <span class="file-cover-lines"><i></i><i></i><i></i></span>
      </span>
      <span class="file-cover-name">${esc(name)}</span>
      ${size ? `<span class="file-cover-size">${esc(size)}</span>` : ''}
    </span>`;
}

const DARK_FILE_THEMES = ['ink', 'petrol', 'moss', 'rust'];

export function cardInnerMarkup(item, { indexLabel = '01', preview = false } = {}) {
  const collection = collectionById(item.collectionId);
  const coverBackground = item.backgroundColor || collection?.color || state.library.settings?.captureBg || '';
  const isFile = item.type === 'file';
  const file = isFile ? fileMeta(item) : null;
  const revealNote = item.note
    ? item.note
    : preview
      ? 'Your note will show up here.'
      : file
        ? `${file.name}${file.size ? ` · ${file.size}` : ''}`
        : collection
          ? `Filed in ${collection.name}.`
          : 'No note yet.';
  const tags = (item.tags || [])
    .slice(0, 4)
    .map((tag) => `<span class="card-tag">${esc(tag)}</span>`)
    .join('');
  const sourceLabel = (
    item.source ||
    (item.type === 'link' ? hostOf(item.url) : '') ||
    (file ? file.meta : typeLabel(item.type))
  ).trim();
  const status = item.reviewStatus === 'reviewed' ? 'reviewed' : 'inbox';
  const numericIndex = /^\d+$/.test(indexLabel) ? Number(indexLabel) : null;
  const giantLabel = numericIndex ? String(numericIndex) : indexLabel;
  const giantClass = giantLabel.length > 1 ? ' card-index--wide' : '';

  return [
    file ? fileCoverMarkup(item, { background: coverBackground }) : coverMarkup(item, { background: coverBackground }),
    '<span class="card-shade" aria-hidden="true"></span>',
    `<span class="card-meta"><span class="card-meta-left"><span class="card-no">${esc(indexLabel)}</span>${item.pinned ? `<span class="card-pin" title="Pinned">${icon('pin', 11)}<span class="sr-only">Pinned</span></span>` : ''}<span class="meta-dot" aria-hidden="true">·</span><span class="card-source">${esc(sourceLabel)}</span></span><span class="card-status status-${status}">${status === 'inbox' ? '<i aria-hidden="true"></i>' : ''}${statusLabel(status)}</span></span>`,
    `<span class="card-body"><span class="card-title">${esc(item.title || 'Untitled')}</span><span class="card-reveal"><span class="card-reveal-inner"><span class="card-note">${esc(revealNote)}</span>${tags ? `<span class="card-tags">${tags}</span>` : ''}<span class="card-open">Open panel ${icon('arrowUpRight', 12)}</span></span></span></span>`,
    `<span class="card-index${giantClass}" aria-hidden="true">${esc(giantLabel)}</span>`,
  ].join('');
}

/** Drag handle plus keyboard move buttons for capture cards. */
export function cardDragToolsMarkup(item, { manualOrder = false, isFirst = false, isLast = false } = {}) {
  const title = item.title || 'item';
  return `<span class="card-dnd-tools" role="group" aria-label="Move ${esc(title)}">
    ${manualOrder ? `<button type="button" class="card-order-btn" data-card-move="up" data-move-id="${esc(item.id)}" aria-label="Move ${esc(title)} up" title="Move up" ${isFirst ? 'disabled' : ''}>${icon('chevronUp', 14)}</button>` : ''}
    <button type="button" class="card-drag-handle" draggable="true" data-drag-handle="${esc(item.id)}" aria-label="Drag ${esc(title)} to reorder or move" title="Drag to reorder or move">${icon('grip', 14)}</button>
    ${manualOrder ? `<button type="button" class="card-order-btn" data-card-move="down" data-move-id="${esc(item.id)}" aria-label="Move ${esc(title)} down" title="Move down" ${isLast ? 'disabled' : ''}>${icon('chevronDown', 14)}</button>` : ''}
  </span>`;
}

export function cardMarkup(item, index = 0, options = {}) {
  const collection = collectionById(item.collectionId);
  const collectionColor = collection ? safeColor(collection.color, '#8a9998') : '';
  const { manualOrder = false, isFirst = false, isLast = false, ...innerOptions } = options;
  return `<div class="card-item" data-card-wrap="${esc(item.id)}">
    <button class="item-card" type="button" data-item-id="${esc(item.id)}" data-tone="${coverTone(item)}" data-type="${esc(item.type)}" style="--i:${index % 24};--collection-color:${esc(collectionColor || 'transparent')}">${cardInnerMarkup(item, { indexLabel: pad2(index + 1), ...innerOptions })}</button>
    ${cardDragToolsMarkup(item, { manualOrder, isFirst, isLast })}
  </div>`;
}

export function previewCardMarkup(item) {
  const collection = collectionById(item.collectionId);
  const collectionColor = collection ? safeColor(collection.color, '#8a9998') : '';
  return `<article class="item-card preview-card" data-tone="${coverTone(item)}" data-type="${esc(item.type)}" style="--collection-color:${esc(collectionColor || 'transparent')}">${cardInnerMarkup(item, { indexLabel: 'New', preview: true })}</article>`;
}

/** Title shown over a shelf: the custom title, else the assigned collection name, else Shelf NN. */
export function shelfDisplayTitle(entry, slot) {
  const custom = String(entry?.title || '').trim();
  if (custom) return custom;
  const collection = entry?.collectionId ? collectionById(entry.collectionId) : null;
  return collection ? collection.name : `Shelf ${pad2(slot + 1)}`;
}

/** Inner visual for an opening shelf tile or its Settings preview. */
export function shelfArtMarkup(entry, slot, { imageOverride, cropOverride } = {}) {
  const no = pad2(slot + 1);
  const collection = entry?.collectionId ? collectionById(entry.collectionId) : null;
  const image = imageOverride !== undefined ? imageOverride : entry?.image;
  const crop = cropOverride !== undefined ? cropOverride : entry?.coverCrop;
  const title = shelfDisplayTitle(entry, slot);
  const subtitle = String(entry?.subtitle || '').trim();
  const imageSrc = localImageSrc(image);
  return [
    imageSrc
      ? `<img class="shelf-img${coverCropClass(crop)}" src="${esc(imageSrc)}"${coverCropStyle(crop)} alt="" decoding="async">`
      : '',
    '<span class="shelf-shade" aria-hidden="true"></span>',
    `<span class="shelf-tile-top"><span class="shelf-tag">Shelf <span class="shelf-tag-no">${no}</span></span><span class="shelf-collection-tag${collection ? '' : ' is-unassigned'}">${
      collection
        ? `<i style="background:${esc(safeColor(collection.color, '#8a9998'))}"></i><span class="shelf-collection-name">${esc(collection.name)}</span>`
        : '<i class="is-empty"></i><span class="shelf-collection-name">Not assigned</span>'
    }</span></span>`,
    `<span class="shelf-face"><span class="shelf-title">${esc(title)}</span>${
      subtitle ? `<span class="shelf-subtitle">${esc(subtitle)}</span>` : ''
    }${collection ? '' : '<span class="shelf-unassigned-note">No collection yet · open to assign</span>'}</span>`,
    `<kbd class="shelf-shortcut-hint" data-shelf-shortcut="${slot}" aria-hidden="true" hidden></kbd>`,
    `<span class="shelf-open-hint" aria-hidden="true">${icon('arrowRight', 11)}<span>Open shelf</span></span>`,
  ].join('');
}

export function placeholderShelfMarkup(shelf = [], { interactive = false } = {}) {
  const labels = ['Placeholder', 'Neutral panel', 'No image yet', 'Placeholder', 'Neutral panel'];
  const panels = Array.from({ length: 5 }, (_, index) => {
    const no = pad2(index + 1);
    const pattern = index % 4;

    if (interactive) {
      const entry = shelf[index] && typeof shelf[index] === 'object' ? shelf[index] : {};
      const collection = entry.collectionId ? collectionById(entry.collectionId) : null;
      const title = shelfDisplayTitle(entry, index);
      const label = `Open shelf ${no}: ${title}, ${collection ? `opens ${collection.name}` : 'no collection assigned yet'}`;
      return `<div class="placeholder-panel shelf-tile ${entry.image ? 'placeholder-panel--filled' : 'placeholder-panel--slot'}${collection ? '' : ' is-unassigned'}" data-shelf-slot="${index}"${collection ? ` data-drop-collection="${esc(collection.id)}"` : ''} data-pattern="${pattern}" style="--i:${index}">
        <button type="button" class="shelf-panel-hit shelf-tile-hit" data-shelf-open="${index}" aria-label="${esc(label)}">${shelfArtMarkup(entry, index)}</button>
      </div>`;
    }

    return `<div class="placeholder-panel" data-pattern="${pattern}" style="--i:${index}"><span class="placeholder-mark">${esc(labels[index])}</span><span class="placeholder-no">${no}</span></div>`;
  }).join('');
  return `<div class="placeholder-shelf${interactive ? ' placeholder-shelf--slots' : ''}"${interactive ? '' : ' aria-hidden="true"'}>${panels}</div>`;
}

export function emptyStateMarkup({ eyebrow, title, text, actions = '' }) {
  return `<div class="empty-state">
    <p class="eyebrow">${eyebrow}</p>
    <h2 class="empty-title">${title}</h2>
    <p class="empty-text">${text}</p>
    ${actions ? `<div class="empty-actions">${actions}</div>` : ''}
  </div>`;
}
