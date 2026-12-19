/* Email data normalizers, status helpers, formatting, and error mapping. */

import { state } from './state.js';
import { DRAFT_KINDS, PROVIDERS } from './constants.js';

export function providerInfo(provider) {
  return PROVIDERS[provider] || PROVIDERS.google;
}

export function normalizeAddress(raw) {
  if (!raw) return { name: '', email: '' };
  if (typeof raw === 'string') return { name: '', email: raw.trim() };
  return {
    name: typeof raw.name === 'string' ? raw.name.trim() : '',
    email: typeof raw.email === 'string' ? raw.email.trim() : '',
  };
}

export function normalizeAddressList(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map(normalizeAddress).filter((entry) => entry.email);
}

export function normalizeSummary(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    id: String(source.id || ''),
    threadId: String(source.threadId || ''),
    folderId: String(source.folderId || ''),
    from: normalizeAddress(source.from),
    to: normalizeAddressList(source.to),
    cc: normalizeAddressList(source.cc),
    subject: String(source.subject || ''),
    snippet: String(source.snippet || ''),
    date: String(source.date || ''),
    unread: Boolean(source.unread),
    starred: Boolean(source.starred),
    hasAttachments: Boolean(source.hasAttachments),
    important: Boolean(source.important),
  };
}

export function normalizeAttachment(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    id: String(source.id || ''),
    name: String(source.name || 'attachment'),
    mimeType: String(source.mimeType || 'application/octet-stream'),
    size: Math.max(0, Number(source.size) || 0),
    inline: Boolean(source.inline),
    contentId: String(source.contentId || ''),
  };
}

export function normalizeDetail(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const references = Array.isArray(source.references)
    ? source.references.map(String).filter(Boolean)
    : typeof source.references === 'string'
      ? source.references.split(/\s+/).filter(Boolean)
      : [];
  return {
    ...normalizeSummary(source),
    internetMessageId: String(source.internetMessageId || ''),
    references,
    bcc: normalizeAddressList(source.bcc),
    bodyHtml: String(source.bodyHtml || ''),
    bodyText: String(source.bodyText || ''),
    attachments: (Array.isArray(source.attachments) ? source.attachments : []).map(normalizeAttachment).filter((item) => item.id),
    provider: source.provider === 'microsoft' ? 'microsoft' : 'google',
  };
}

export function normalizeDraft(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    id: String(source.id || ''),
    accountId: String(source.accountId || ''),
    kind: DRAFT_KINDS.has(source.kind) ? source.kind : 'new',
    to: String(source.to || ''),
    cc: String(source.cc || ''),
    bcc: String(source.bcc || ''),
    subject: String(source.subject || ''),
    body: String(source.body || ''),
    inReplyTo: String(source.inReplyTo || ''),
    references: String(source.references || ''),
    threadId: String(source.threadId || ''),
    sourceMessageId: String(source.sourceMessageId || ''),
    createdAt: String(source.createdAt || ''),
    updatedAt: String(source.updatedAt || ''),
  };
}

export function normalizeAccount(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const provider = source.provider === 'microsoft' ? 'microsoft' : 'google';
  return {
    id: String(source.id || ''),
    provider,
    email: String(source.email || ''),
    name: String(source.name || ''),
    remembered: Boolean(source.remembered),
    read: source.read !== false,
    send: Boolean(source.send),
    needsReconnect: Boolean(source.needsReconnect),
    cacheEnabled: Boolean(source.cacheEnabled),
    cacheBytes: Number.isFinite(Number(source.cacheBytes)) ? Math.max(0, Number(source.cacheBytes)) : null,
  };
}

export function normalizeStatus(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const config = source.config && typeof source.config === 'object' ? source.config : {};
  return {
    available: source.available !== false,
    config: {
      googleClientId: String(config.googleClientId || '').trim(),
      microsoftClientId: String(config.microsoftClientId || '').trim(),
    },
    googleClientSecretSet: Boolean(source.googleClientSecretSet),
    accounts: (Array.isArray(source.accounts) ? source.accounts : []).map(normalizeAccount).filter((account) => account.id),
    draftsCount: Math.max(0, Number(source.draftsCount) || 0),
    cacheTotalBytes: Math.max(0, Number(source.cacheTotalBytes) || 0),
  };
}

export function normalizeFolder(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    id: String(source.id || ''),
    name: String(source.name || 'Folder'),
    type: String(source.type || 'custom'),
    unreadCount: Number.isFinite(Number(source.unreadCount)) ? Math.max(0, Number(source.unreadCount)) : null,
    totalCount: Number.isFinite(Number(source.totalCount)) ? Math.max(0, Number(source.totalCount)) : null,
  };
}

export function normalizeFolders(rawList) {
  const folders = [];
  const seen = new Set();
  for (const raw of Array.isArray(rawList) ? rawList : []) {
    const folder = normalizeFolder(raw);
    if (!folder.id || seen.has(folder.id)) continue;
    seen.add(folder.id);
    folders.push(folder);
  }
  if (!seen.has('all')) folders.unshift({ id: 'all', name: 'All mail', type: 'all', unreadCount: null, totalCount: null });
  return folders;
}

export function applyStatus(raw) {
  state.status = normalizeStatus(raw);
  const ids = state.status.accounts.map((account) => account.id);
  if (!ids.includes(state.selectedAccountId)) state.selectedAccountId = ids[0] || '';
  return state.status;
}

export function accountById(id) {
  return state.status?.accounts.find((account) => account.id === id) || null;
}

export function selectedAccount() {
  return accountById(state.selectedAccountId);
}

export function selectedFolder() {
  return state.folders.find((folder) => folder.id === state.selectedFolderId) || null;
}

export function providerConfig(status = state.status) {
  return status?.config || { googleClientId: '', microsoftClientId: '' };
}

export function configForProvider(provider, status = state.status) {
  const info = providerInfo(provider);
  return String(providerConfig(status)[info.configKey] || '').trim();
}

export function personName(address) {
  const entry = normalizeAddress(address);
  return entry.name || entry.email || 'Unknown sender';
}

export function initials(value) {
  const raw = String(value || '').trim();
  if (!raw) return '?';
  const words = raw.split(/[\s@._-]+/).filter(Boolean);
  if (!words.length) return raw.slice(0, 1).toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

export function formatBytes(value) {
  const bytes = Math.max(0, Number(value) || 0);
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB'];
  let size = bytes / 1024;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  return `${size >= 10 ? Math.round(size) : size.toFixed(1)} ${units[index]}`;
}

export function formatMessageDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  if (sameDay) return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(date);
  if (date.getFullYear() === now.getFullYear()) {
    return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(date);
  }
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
}

export function formatFullDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value || '');
  return new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatRelativeDraftDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return formatMessageDate(value);
}

export function accountDisplayName(account) {
  if (!account) return '';
  return account.name || account.email || providerInfo(account.provider).label;
}

export function truncate(value, max = 80) {
  const text = String(value || '');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function normalizeError(error) {
  if (!error) return { code: '', message: 'Something went wrong.' };
  if (typeof error === 'string') {
    const trimmed = error.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object') return normalizeError(parsed);
      } catch {
        /* keep the text */
      }
    }
    return { code: '', message: trimmed || 'Something went wrong.' };
  }
  if (error instanceof Error) return { code: String(error.code || ''), message: error.message || 'Something went wrong.' };
  if (typeof error === 'object') {
    const code = String(error.code || error.errorCode || error.error || '');
    const message = String(error.message || error.error_description || error.detail || 'Something went wrong.');
    return { code, message };
  }
  return { code: '', message: String(error) };
}

export function friendlyError(error, fallback = 'Something went wrong. Try again.') {
  const base = normalizeError(error);
  const code = String(base.code || '').toLowerCase();
  const rawMessage = base.message && base.message !== 'Something went wrong.' ? base.message : '';
  if (/cancel/.test(code) || /cancel/i.test(rawMessage) && /sign-in|sign in|auth/i.test(rawMessage)) {
    return { code: 'auth_cancelled', message: 'Sign-in cancelled. No account was connected.' };
  }
  if (/(google_access_denied|access blocked|not completed.*verification|being tested)/.test(`${code} ${rawMessage}`.toLowerCase())) {
    return {
      code: 'google_access_denied',
      message: rawMessage || 'Google blocked sign-in (403 access_denied). Add the Google account you sign in with under Google Auth Platform → Audience → Test users in the same project as your Client ID, then try again.',
    };
  }
  if (/(session_expired|auth_revoked|invalid_grant|needs_reconnect|reauth|token_expired|login_required)/.test(code)) {
    return { code: 'session_expired', message: rawMessage || 'Your sign-in expired. Reconnect this account to continue.', reconnect: true };
  }
  if (/(admin_consent|adminconsent|consent_required|interaction_required|aadsts65001|approval)/.test(code)) {
    return { code: 'admin_consent', message: rawMessage || 'Your organisation needs an administrator to approve this connection. Try a personal account or ask your admin.' };
  }
  if (/(permission|forbidden|access_denied|insufficient|scope|authorization_request_denied)/.test(code)) {
    return { code: 'permission_denied', message: rawMessage || 'Beast does not have the permission needed for that action. Reconnect or enable sending in Account settings.', reconnect: true };
  }
  if (/(network|offline|timeout|dns|connect_error|unreachable)/.test(code)) {
    return { code: 'network', message: rawMessage || 'Cannot reach your email provider. Check your internet connection and try again.' };
  }
  if (/(rate|quota|throttl|too_many)/.test(code)) {
    return { code: 'rate_limited', message: rawMessage || 'Your email provider is rate limiting requests. Try again in a moment.' };
  }
  if (/(send_not_enabled|send_disabled|insufficient_send)/.test(code)) {
    return { code: 'send_not_enabled', message: rawMessage || 'Sending permission is off for this account. Enable sending in Account settings.' };
  }
  if (/(secure_store|credential|dpapi)/.test(code)) {
    return { code, message: rawMessage || 'Windows could not access the protected credential store. Try again.' };
  }
  if (/(invalid_config|config|client_id)/.test(code)) {
    return { code, message: rawMessage || 'The client ID for this provider is missing or not valid.' };
  }
  return { code: base.code || '', message: rawMessage || fallback };
}

export function isReconnectCode(code) {
  return /(session_expired|auth_revoked|invalid_grant|needs_reconnect|permission_denied|admin_consent)/.test(String(code || '').toLowerCase());
}

export function markAccountNeedsReconnect(accountId) {
  const account = accountById(accountId);
  if (account) account.needsReconnect = true;
}

export function draftKindLabel(kind) {
  if (kind === 'reply') return 'Reply draft';
  if (kind === 'replyAll') return 'Reply-all draft';
  if (kind === 'forward') return 'Forward draft';
  return 'New message';
}
