/* Shared helpers for the browser app. No user data ever goes through innerHTML without esc(). */

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

export function normalizeUserUrl(value) {
  let raw = String(value ?? '').trim();
  if (!raw) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    return url.href;
  } catch {
    return '';
  }
}

export function safeUrl(value) {
  return normalizeUserUrl(value);
}

export function hostOf(value) {
  const normalized = normalizeUserUrl(value);
  if (!normalized) return '';
  try {
    return new URL(normalized).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function prettyUrl(value) {
  const normalized = normalizeUserUrl(value);
  if (!normalized) return '';
  try {
    const url = new URL(normalized);
    const path = `${url.pathname === '/' ? '' : url.pathname}${url.search}`;
    let readable = path;
    try {
      readable = decodeURI(path);
    } catch {
      readable = path;
    }
    return `${url.hostname.replace(/^www\./, '')}${readable}`.replace(/\/$/, '');
  } catch {
    return normalized;
  }
}

export function localImageSrc(value) {
  if (typeof value !== 'string') return '';
  if (/^\/media\/[A-Za-z0-9._-]+$/.test(value)) return value;
  if (/^blob:/.test(value)) return value;
  return '';
}

export function safeColor(value, fallback = '#c98f6f') {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value : fallback;
}

/** Pick warm off-white or near-black text for a hex background using WCAG contrast. */
export function readableInk(value) {
  const hex = safeColor(value, '#1c1c1c').slice(1);
  const relative = (raw) => {
    const channels = [0, 2, 4].map((index) => parseInt(raw.slice(index, index + 2), 16) / 255);
    const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const luminance = relative(hex);
  const contrast = (a, c) => (Math.max(a, c) + 0.05) / (Math.min(a, c) + 0.05);
  const light = relative('f2ecdf');
  const dark = relative('111111');
  return contrast(light, luminance) >= contrast(dark, luminance) ? '#f2ecdf' : '#111111';
}

export function normTag(raw) {
  return String(raw ?? '')
    .replace(/\u0000/g, '')
    .trim()
    .replace(/^#+/, '')
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .slice(0, 40);
}

export function typeLabel(type) {
  if (type === 'thought') return 'Thought';
  if (type === 'image') return 'Image';
  if (type === 'file') return 'File';
  return 'Link';
}

export function fileExtension(name) {
  const match = /\.([A-Za-z0-9]{1,10})$/.exec(String(name ?? '').trim());
  return match ? match[1].toUpperCase() : '';
}

/** Short type label for a stored file: extension first, then MIME subtype. */
export function fileKindLabel(file) {
  const ext = fileExtension(file?.name);
  if (ext) return ext;
  const mime = String(file?.mimeType ?? '').toLowerCase().split(';')[0].trim();
  const subtype = mime.includes('/') ? mime.split('/')[1] : '';
  if (!subtype || subtype === 'octet-stream') return 'FILE';
  return subtype.replace(/[^a-z0-9]/g, '').slice(0, 6).toUpperCase() || 'FILE';
}

export function formatFileSize(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return '';
  if (value < 1024) return `${Math.round(value)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = value;
  let unit = 'B';
  for (const next of units) {
    if (size < 1024) break;
    size /= 1024;
    unit = next;
  }
  const rounded = size >= 10 ? Math.round(size) : Math.round(size * 10) / 10;
  return `${rounded} ${unit}`;
}

export function statusLabel(status) {
  return status === 'reviewed' ? 'Reviewed' : 'Inbox';
}

export function pad2(value) {
  return String(value).padStart(2, '0');
}

export function countLabel(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function formatDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Unknown date';
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

export function dateTimeLocalValue(value) {
  const date = new Date(value);
  const valid = Number.isNaN(date.getTime()) ? new Date() : date;
  const y = valid.getFullYear();
  const m = String(valid.getMonth() + 1).padStart(2, '0');
  const d = String(valid.getDate()).padStart(2, '0');
  const hh = String(valid.getHours()).padStart(2, '0');
  const mm = String(valid.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${d}T${hh}:${mm}`;
}

export function isoFromLocal(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

export function hashIndex(value, modulo) {
  const text = String(value ?? '');
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash) % Math.max(1, modulo);
}

export function debounce(fn, wait = 250) {
  let timer = null;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, wait);
  };
  wrapped.cancel = () => {
    clearTimeout(timer);
    timer = null;
  };
  return wrapped;
}

const ICONS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  home: '<path d="M4 11 12 4l8 7v8h-5v-6H9v6H4z"/>',
  disc: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2"/>',
  mic: '<rect x="9" y="3.5" width="6" height="10" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M9 21h6"/>',
  list: '<path d="M4 7h16M4 12h16M4 17h10"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/>',
  inbox: '<path d="M4 5h16v14H4z"/><path d="M4 13h4l2 3h4l2-3h4"/>',
  library: '<path d="M4 4h6v16H4zM14 4h6v10h-6zM14 18h6"/>',
  collections: '<path d="M4 7h6l2 2h8v10H4z"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  arrowLeft: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  arrowUpRight: '<path d="M7 17 17 7M8 7h9v9"/>',
  settings: '<path d="M4 7h9M18 7h2M4 17h4M13 17h7"/><circle cx="15.5" cy="7" r="2.2"/><circle cx="10.5" cy="17" r="2.2"/>',
  pencil: '<path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3z"/><path d="M13.5 7.5l3 3"/>',
  check: '<path d="m5 12 4.5 4.5L19 7"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l2.8-2.8a4 4 0 0 0-5.7-5.7L11.5 6.8"/><path d="M14 10a4 4 0 0 0-5.7 0l-2.8 2.8a4 4 0 0 0 5.7 5.7l1.3-1.3"/>',
  thought: '<path d="M5 6h14M5 11h10M5 16h7"/><path d="M18.5 14.5 20 16l-1.5 1.5"/>',
  image: '<rect x="3.5" y="5" width="17" height="14" rx="1"/><circle cx="9" cy="10" r="1.5"/><path d="m5 17 4.5-4.5 3.5 3.5 2.5-2.5L18 16"/>',
  file: '<path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4"/>',
  sparkle: '<path d="M12 3l1.6 5.4L19 10l-5.4 1.6L12 17l-1.6-5.4L5 10l5.4-1.6z"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2 6.3M20 5v6h-6"/>',
  download: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
  pin: '<path d="M9 4h6l-1 5 3.5 3v1.5H14V20h-4v-6.5H6.5V12L10 9 9 4z"/>',
  gamepad: '<path d="M7 8h10a4 4 0 0 1 3.8 5.2l-1 3.2a2.2 2.2 0 0 1-3.7 1L14.5 16h-5l-1.6 1.4a2.2 2.2 0 0 1-3.7-1l-1-3.2A4 4 0 0 1 7 8z"/><path d="M8 11v3M6.5 12.5h3M15.5 11.5h.01M17.5 13.5h.01"/>',
  star: '<path d="m12 3 2.7 5.5 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.8 1-6.1-4.4-4.3 6.1-.9L12 3z"/>',
  play: '<path d="M8 5.5v13l10.5-6.5L8 5.5z"/>',
  pause: '<path d="M8.5 5v14M15.5 5v14"/>',
  skipNext: '<path d="M6 5.5v13l9-6.5-9-6.5zM18 5v14"/>',
  skipPrev: '<path d="M18 5.5v13l-9-6.5 9-6.5zM6 5v14"/>',
  shuffle: '<path d="M4 7h3.5c4.5 0 4.5 10 9 10H20M17 4l3 3-3 3M4 17h3.5c1.7 0 2.8-1.4 3.9-3M14 8.3c.9-.8 1.6-1.3 2.5-1.3H20M17 14l3 3-3 3"/>',
  repeat: '<path d="M17 3l3 3-3 3M20 6H7a3 3 0 0 0-3 3v1M7 21l-3-3 3-3M4 18h13a3 3 0 0 0 3-3v-1"/>',
  music: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13M10 11v5M14 11v5"/>',
  alert: '<path d="M12 4 3 20h18L12 4z"/><path d="M12 10v4M12 17h.01"/>',
  folder: '<path d="M3.5 6.5h6l2 2h9v10h-17v-12z"/>',
  upload: '<path d="M12 16V5M7.5 9.5 12 5l4.5 4.5M5 19h14"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.2a2.7 2.7 0 1 1 4.2 2.2c-1 .7-1.7 1.2-1.7 2.4M12 17h.01"/>',
  keyboard: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10h.01M10.5 10h.01M14 10h.01M17 10h.01M7.5 14h9"/>',
  monitor: '<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M8 20h8M12 16v4"/>',
  shield: '<path d="M12 3 5 6v5c0 4.4 2.9 8 7 10 4.1-2 7-5.6 7-10V6l-7-3z"/><path d="m9 12 2.2 2.2L15.5 10"/>',
  paste: '<rect x="6" y="5" width="12" height="15" rx="1.5"/><path d="M9 5V3.5h6V5M9 10h6M9 14h4"/>',
  layers: '<path d="m12 4 8 4-8 4-8-4 8-4zM4 12l8 4 8-4M4 16l8 4 8-4"/>',
  external: '<path d="M14 5h5v5M19 5l-8 8M11 6H6v12h12v-5"/>',
  bell: '<path d="M6 9a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6z"/><path d="M10 19a2 2 0 0 0 4 0"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  timer: '<circle cx="12" cy="13" r="7.5"/><path d="M12 9.5V13l2.5 1.5M9 2.5h6M12 2.5V5M18.5 6.5l1.5-1.5"/>',
  mail: '<rect x="3.5" y="5" width="17" height="14" rx="1.5"/><path d="m4.5 7 7.5 6 7.5-6"/>',
  grid: '<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/>',
  devices: '<rect x="3.5" y="5" width="8" height="7" rx="1"/><path d="M5.5 15h4M7.5 12v3"/><rect x="14" y="8" width="6.5" height="11" rx="1.5"/><path d="M17.2 16.5h.01"/>',
  volume: '<path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16 9.5a3.5 3.5 0 0 1 0 5M18.5 7a7 7 0 0 1 0 10"/>',
  mute: '<path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="m16 9 5 6M21 9l-5 6"/>',
  grip: '<circle cx="9" cy="6" r="1.2"/><circle cx="15" cy="6" r="1.2"/><circle cx="9" cy="12" r="1.2"/><circle cx="15" cy="12" r="1.2"/><circle cx="9" cy="18" r="1.2"/><circle cx="15" cy="18" r="1.2"/>',
  chevronUp: '<path d="m6 14.5 6-6 6 6"/>',
  chevronDown: '<path d="m6 9.5 6 6 6-6"/>',
};

export function icon(name, size = 18, extraClass = '') {
  const body = ICONS[name] || '';
  const cls = extraClass ? ` class="${esc(extraClass)}"` : '';
  return `<svg${cls} width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}
