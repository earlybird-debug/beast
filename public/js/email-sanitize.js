/* Pure Email helpers and conservative HTML sanitization.
   No DOM access at import time. email.js passes the browser document when rendering. */

const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

const DROP_WITH_CONTENT = new Set([
  'script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'param',
  'form', 'input', 'button', 'select', 'option', 'optgroup', 'textarea', 'label',
  'meta', 'link', 'base', 'title', 'head', 'svg', 'math', 'noscript', 'template',
  'audio', 'video', 'source', 'track', 'canvas', 'dialog', 'portal',
]);

const ALLOWED_TAGS = new Set([
  'a', 'b', 'blockquote', 'br', 'caption', 'center', 'code', 'col', 'colgroup', 'dd', 'div',
  'dl', 'dt', 'em', 'font', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'li',
  'ol', 'p', 'pre', 's', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'table',
  'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul', 'wbr',
]);

const GENERIC_ATTRS = new Set([
  'title', 'dir', 'lang', 'width', 'height', 'align', 'valign', 'colspan', 'rowspan',
  'bgcolor', 'border', 'cellpadding', 'cellspacing', 'color', 'face', 'size',
]);

const ALIGN_VALUES = new Set(['left', 'right', 'center', 'justify', 'top', 'middle', 'bottom', 'baseline']);
const DIR_VALUES = new Set(['ltr', 'rtl', 'auto']);
const LENGTH_RE = /^\d{1,4}(?:%|px)?$/i;
const SPAN_RE = /^\d{1,3}$/;
const COLOR_RE = /^(?:#[0-9a-f]{3,8}|[a-z]{2,20})$/i;
const FONT_FACE_RE = /^[A-Za-z0-9 ,.'-]{1,80}$/;
const LANG_RE = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/;
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,[a-z0-9+/=\s]+$/i;
const MAX_DATA_IMAGE_CHARS = 7 * 1024 * 1024;

export function escapeHtml(value) {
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

function decodeEntities(text) {
  return String(text ?? '').replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]+);/gi, (match, name) => {
    if (name[0] === '#') {
      const hex = name[1]?.toLowerCase() === 'x';
      const code = Number.parseInt(hex ? name.slice(2) : name.slice(1), hex ? 16 : 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return match;
    }
    const named = {
      amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—',
      hellip: '…', copy: '©', reg: '®', trade: '™',
    };
    return named[name.toLowerCase()] ?? match;
  });
}

/** Strip tags and scripts for plain-text previews and quoted replies. */
export function htmlToText(html) {
  let text = String(html ?? '');
  if (!text) return '';
  text = text.replace(/<(script|style|head|title|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
  text = text.replace(/<!--[\s\S]*?-->/g, '');
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote|pre)\s*>/gi, '\n');
  text = text.replace(/<[^>]*>/g, ' ');
  text = decodeEntities(text);
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Only http(s) and mailto links can be opened from an email. */
export function isSafeLinkUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw || CONTROL_RE.test(raw) || raw.length > 2048) return false;
  try {
    const parsed = new URL(raw);
    return ['http:', 'https:', 'mailto:'].includes(parsed.protocol);
  } catch {
    return false;
  }
}

/** Remote image URLs allowed to be fetched on demand. */
export function isRemoteImageUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw || CONTROL_RE.test(raw) || raw.length > 2048) return false;
  try {
    const parsed = new URL(raw);
    return ['http:', 'https:'].includes(parsed.protocol);
  } catch {
    return false;
  }
}

export function isSafeImageDataUrl(value) {
  const raw = String(value ?? '');
  if (!raw || raw.length > MAX_DATA_IMAGE_CHARS) return false;
  return SAFE_DATA_IMAGE_RE.test(raw);
}

function safeGenericAttributeValue(name, value) {
  const raw = String(value ?? '').trim();
  if (!raw || CONTROL_RE.test(raw) || raw.length > 256) return false;
  if (name === 'width' || name === 'height') return LENGTH_RE.test(raw);
  if (name === 'colspan' || name === 'rowspan') return SPAN_RE.test(raw);
  if (name === 'align' || name === 'valign') return ALIGN_VALUES.has(raw.toLowerCase());
  if (name === 'dir') return DIR_VALUES.has(raw.toLowerCase());
  if (name === 'lang') return LANG_RE.test(raw);
  if (name === 'bgcolor' || name === 'color') return COLOR_RE.test(raw);
  if (name === 'face') return FONT_FACE_RE.test(raw);
  if (name === 'size' || name === 'border' || name === 'cellpadding' || name === 'cellspacing') {
    return /^\d{1,4}$/.test(raw);
  }
  if (name === 'title') return raw.length <= 256;
  return false;
}

function scrubAttributes(el, tag) {
  if (tag === 'a') {
    const href = el.getAttribute('href');
    const title = el.getAttribute('title');
    for (const attr of Array.from(el.attributes)) el.removeAttribute(attr.name);
    if (title && safeGenericAttributeValue('title', title)) el.setAttribute('title', title.trim());
    if (href && isSafeLinkUrl(href)) {
      el.setAttribute('href', href.trim());
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener noreferrer');
      el.setAttribute('data-email-link', '1');
    }
    return;
  }

  if (tag === 'img') {
    const alt = el.getAttribute('alt');
    const title = el.getAttribute('title');
    const width = el.getAttribute('width');
    const height = el.getAttribute('height');
    const align = el.getAttribute('align');
    const border = el.getAttribute('border');
    const rawSrc = String(el.getAttribute('src') || el.getAttribute('data-src') || '').trim();
    for (const attr of Array.from(el.attributes)) el.removeAttribute(attr.name);
    if (alt !== null) el.setAttribute('alt', String(alt).slice(0, 300));
    if (title && safeGenericAttributeValue('title', title)) el.setAttribute('title', title.trim());
    for (const [name, value] of [['width', width], ['height', height], ['align', align], ['border', border]]) {
      if (value && safeGenericAttributeValue(name, value)) el.setAttribute(name, value.trim());
    }

    if (rawSrc && isRemoteImageUrl(rawSrc)) {
      el.removeAttribute('src');
      el.setAttribute('data-email-blocked-src', rawSrc);
      el.setAttribute('class', 'email-img-blocked');
    } else if (rawSrc && isSafeImageDataUrl(rawSrc)) {
      el.setAttribute('src', rawSrc);
      el.setAttribute('data-email-inline-image', '1');
    } else if (/^cid:/i.test(rawSrc)) {
      el.removeAttribute('src');
      el.setAttribute('data-email-cid-src', rawSrc.slice(0, 512));
      el.setAttribute('class', 'email-img-blocked');
    } else {
      el.removeAttribute('src');
      if (rawSrc) el.setAttribute('class', 'email-img-blocked');
    }
    return;
  }

  for (const attr of Array.from(el.attributes)) {
    const name = attr.name.toLowerCase();
    if (!GENERIC_ATTRS.has(name) || !safeGenericAttributeValue(name, attr.value)) {
      el.removeAttribute(attr.name);
    } else if (attr.name !== name) {
      const value = attr.value;
      el.removeAttribute(attr.name);
      el.setAttribute(name, value);
    }
  }
}

function cleanTree(parent, doc) {
  for (const node of Array.from(parent.childNodes)) {
    if (node.nodeType === 3) continue;
    if (node.nodeType !== 1) {
      node.remove();
      continue;
    }
    const tag = String(node.localName || node.nodeName || '').toLowerCase();
    if (DROP_WITH_CONTENT.has(tag)) {
      node.remove();
      continue;
    }
    cleanTree(node, doc);
    if (!ALLOWED_TAGS.has(tag)) {
      while (node.firstChild) parent.insertBefore(node.firstChild, node);
      node.remove();
      continue;
    }
    scrubAttributes(node, tag);
  }
}

/**
 * Sanitize message HTML with a conservative allowlist.
 * Scripts, frames, forms, styles, event handlers and unsafe URLs are removed.
 * Remote images keep a data-email-blocked-src attribute and never load until the user asks.
 */
export function sanitizeEmailHtml(html, doc = globalThis.document) {
  const source = String(html ?? '');
  if (!source.trim()) return '';
  const Parser = doc?.defaultView?.DOMParser || (typeof globalThis.DOMParser === 'function' ? globalThis.DOMParser : null);
  if (!Parser) return escapeHtml(htmlToText(source));
  try {
    const parsed = new Parser().parseFromString(source, 'text/html');
    const body = parsed?.body;
    if (!body) return escapeHtml(htmlToText(source));
    cleanTree(body, parsed);
    return body.innerHTML;
  } catch {
    return escapeHtml(htmlToText(source));
  }
}

function countImageMarkers(sanitizedHtml, marker) {
  const html = String(sanitizedHtml ?? '');
  if (!html) return 0;
  const Parser = globalThis.DOMParser;
  if (typeof Parser === 'function') {
    try {
      const doc = new Parser().parseFromString(html, 'text/html');
      if (doc?.body) {
        let count = 0;
        for (const img of doc.body.querySelectorAll('img')) {
          if (img.hasAttribute(marker)) count += 1;
        }
        return count;
      }
    } catch {
      /* fall back to scanning img tags */
    }
  }
  const imgTagRe = /<img\b[^>]*>/gi;
  const attrRe = new RegExp(`\\b${marker}\\s*=`, 'i');
  let count = 0;
  let match;
  while ((match = imgTagRe.exec(html))) {
    const tag = match[0].replace(/"[^"]*"|'[^']*'/g, '""');
    if (attrRe.test(tag)) count += 1;
  }
  return count;
}

export function countBlockedImages(sanitizedHtml) {
  return countImageMarkers(sanitizedHtml, 'data-email-blocked-src');
}

export function countInlineImages(sanitizedHtml) {
  return countImageMarkers(sanitizedHtml, 'data-email-cid-src');
}

function splitAddressInput(raw) {
  const text = String(raw ?? '');
  const parts = [];
  let current = '';
  let quoted = false;
  let angle = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"' && (index === 0 || text[index - 1] !== '\\')) {
      quoted = !quoted;
      current += char;
      continue;
    }
    if (!quoted && char === '<') angle += 1;
    if (!quoted && char === '>' && angle > 0) angle -= 1;
    if (!quoted && angle === 0 && (char === ',' || char === ';')) {
      if (current.trim()) parts.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

export function parseAddressEntry(raw) {
  let entry = String(raw ?? '').trim();
  if (!entry || CONTROL_RE.test(entry) || entry.length > 400) return null;
  let name = '';
  let email = entry;
  const angleMatch = entry.match(/^(.*?)<([^<>]+)>\s*$/);
  if (angleMatch) {
    name = angleMatch[1].trim();
    email = angleMatch[2].trim();
    if (name.length >= 2 && name.startsWith('"') && name.endsWith('"')) {
      name = name.slice(1, -1).replace(/\\(["\\])/g, '$1');
    }
    if (name.length > 120 || CONTROL_RE.test(name)) return null;
  } else if ((entry.startsWith('"') && entry.endsWith('"') && entry.indexOf('@') === -1)) {
    return null;
  }
  email = email.trim();
  if (!EMAIL_RE.test(email)) return null;
  const [local] = email.split('@');
  if (email.length > 254 || local.length > 64) return null;
  return { name: name.trim(), email };
}

/** Parse comma/semicolon-separated recipients into valid, unique entries. */
export function parseAddressList(raw) {
  const seen = new Set();
  const result = [];
  for (const part of splitAddressInput(raw)) {
    const parsed = parseAddressEntry(part);
    if (!parsed) continue;
    const key = parsed.email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(parsed);
  }
  return result;
}

export function invalidAddressParts(raw) {
  return splitAddressInput(raw).filter((part) => !parseAddressEntry(part));
}

export function formatAddress(address) {
  if (!address) return '';
  const email = String(address.email || '').trim();
  const name = String(address.name || '').trim();
  if (!email) return '';
  if (!name) return email;
  const safeName = /[",;<>\\]/.test(name) ? `"${name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : name;
  return `${safeName} <${email}>`;
}

export function formatAddressList(list) {
  if (typeof list === 'string') return formatAddressList(parseAddressList(list));
  if (!Array.isArray(list)) return '';
  return list.map(formatAddress).filter(Boolean).join(', ');
}

export function normalizeReplySubject(subject, prefix = 'Re:') {
  const cleaned = String(subject ?? '').replace(/[\r\n]+/g, ' ').trim();
  const cleanPrefix = String(prefix || 'Re:').trim();
  if (!cleaned) return cleanPrefix;
  const escaped = cleanPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`^${escaped}`, 'i').test(cleaned)) return cleaned;
  return `${cleanPrefix} ${cleaned}`;
}

/** Build editable local-draft fields for Reply, Reply all, or Forward. */
export function buildMessageDraft(kind, message, accountEmail = '') {
  const msg = message && typeof message === 'object' ? message : {};
  const own = String(accountEmail || '').trim().toLowerCase();
  const from = msg.from?.email ? { name: String(msg.from.name || ''), email: String(msg.from.email) } : null;
  const to = Array.isArray(msg.to) ? msg.to.filter((entry) => entry?.email) : [];
  const cc = Array.isArray(msg.cc) ? msg.cc.filter((entry) => entry?.email) : [];
  const dedupe = (list) => {
    const seen = new Set();
    const out = [];
    for (const address of list) {
      if (!address?.email) continue;
      const key = String(address.email).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ name: String(address.name || ''), email: String(address.email) });
    }
    return out;
  };
  const notOwn = (list) => list.filter((entry) => String(entry.email).toLowerCase() !== own);

  const normalizedKind = ['reply', 'replyAll', 'forward'].includes(kind) ? kind : 'forward';
  let toList = [];
  let ccList = [];
  if (normalizedKind === 'reply') {
    toList = from ? notOwn([from]) : [];
  } else if (normalizedKind === 'replyAll') {
    toList = dedupe(notOwn([...(from ? [from] : []), ...to]));
    const toKeys = new Set(toList.map((entry) => entry.email.toLowerCase()));
    ccList = dedupe(notOwn(cc).filter((entry) => !toKeys.has(entry.email.toLowerCase())));
  }

  const originalText = String(msg.bodyText || '').trim() || htmlToText(msg.bodyHtml || '');
  const headerLines = [
    `From: ${from ? formatAddress(from) : ''}`,
    `Date: ${String(msg.date || '')}`,
    `Subject: ${String(msg.subject || '')}`,
    `To: ${formatAddressList(to)}`,
  ];
  const label = normalizedKind === 'forward' ? 'Forwarded message' : 'Original message';
  const quoted = originalText ? `\n\n--- ${label} ---\n${headerLines.join('\n')}\n\n${originalText}` : '';
  const isThreaded = normalizedKind !== 'forward';
  const internetId = String(msg.internetMessageId || '').trim();
  const rawRefs = Array.isArray(msg.references)
    ? msg.references.map(String)
    : String(msg.references || '').split(/\s+/);
  const refs = rawRefs.map((item) => item.trim()).filter(Boolean);
  if (isThreaded && internetId && !refs.includes(internetId)) refs.push(internetId);

  return {
    kind: normalizedKind,
    to: formatAddressList(toList),
    cc: formatAddressList(ccList),
    bcc: '',
    subject: normalizeReplySubject(msg.subject, normalizedKind === 'forward' ? 'Fwd:' : 'Re:'),
    body: quoted,
    inReplyTo: isThreaded ? internetId : '',
    references: isThreaded ? refs.join(' ') : '',
    threadId: isThreaded ? String(msg.threadId || '') : '',
    sourceMessageId: isThreaded ? String(msg.id || '') : '',
  };
}
