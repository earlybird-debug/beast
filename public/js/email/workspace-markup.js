/* Email workspace, folder/message list, thread, and reading pane markup. */

import { esc, icon } from '../utils.js';
import {
  countBlockedImages, countInlineImages, formatAddress, formatAddressList, sanitizeEmailHtml,
} from '../email-sanitize.js';
import { state } from './state.js';
import { DOCS_URL } from './constants.js';
import {
  accountById, accountDisplayName, formatBytes, formatFullDate, formatMessageDate, formatRelativeDraftDate, initials,
  isReconnectCode, personName, providerInfo, selectedAccount, selectedFolder, truncate,
} from './model.js';
import { errorBoxMarkup, noticeMarkup, providerBadge, spinnerMarkup } from './ui.js';

export function prepareSanitizedBodies(thread, current) {
  state.sanitized = new Map();
  const all = thread.length ? thread : current ? [current] : [];
  for (const message of all) {
    const rawHtml = String(message.bodyHtml || '').trim();
    let safe = '';
    let blocked = 0;
    let inline = 0;
    if (rawHtml) {
      safe = sanitizeEmailHtml(rawHtml, document);
      const textOnly = safe.replace(/<[^>]*>/g, '').replace(/&nbsp;/gi, ' ').trim();
      if (!textOnly && !/<(?:img|table|hr|br)\b/i.test(safe)) safe = '';
    }
    if (!safe) {
      const plain = String(message.bodyText || '').trim();
      safe = `<pre class="email-plain-body">${esc(plain)}</pre>`;
    }
    blocked = countBlockedImages(safe);
    inline = countInlineImages(safe);
    state.sanitized.set(message.id, { html: safe, blocked, inline });
  }
}

export function bodyMarkupFor(message) {
  const entry = state.sanitized.get(message.id);
  if (entry) return entry;
  const safe = sanitizeEmailHtml(String(message.bodyHtml || ''), document);
  const fallback = safe.trim() ? safe : `<pre class="email-plain-body">${esc(message.bodyText || '')}</pre>`;
  return { html: fallback, blocked: countBlockedImages(fallback), inline: countInlineImages(fallback) };
}

export function attachmentListMarkup(message) {
  if (!Array.isArray(message.attachments) || !message.attachments.length) return '';
  return `<div class="email-attachments">
    <div class="email-attachments-head">${icon('download', 13)} Attachments <span>${message.attachments.length}</span></div>
    <ul class="email-attachment-list">
      ${message.attachments.map((attachment) => `<li class="email-attachment-item">
        <span class="email-attachment-name">${esc(attachment.name)}<span>${esc(attachment.mimeType || 'File')} · ${esc(formatBytes(attachment.size))}${attachment.inline ? ' · Inline' : ''}</span></span>
        <button type="button" class="btn btn-quiet btn-small" data-email-action="save-attachment" data-message-id="${esc(message.id)}" data-attachment-id="${esc(attachment.id)}" data-file-name="${esc(attachment.name)}">${icon('download', 13)} Save</button>
        <span class="email-attachment-status" role="status"></span>
      </li>`).join('')}
    </ul>
  </div>`;
}

export function messageBlockMarkup(message) {
  const safe = bodyMarkupFor(message);
  const remoteLabel = safe.blocked ? `${safe.blocked} remote image${safe.blocked === 1 ? '' : 's'} blocked` : '';
  const inlineLabel = safe.inline ? `${safe.inline} inline image${safe.inline === 1 ? '' : 's'} not loaded` : '';
  const summary = [remoteLabel, inlineLabel].filter(Boolean).join(' · ');
  const imageBar = safe.blocked || safe.inline ? `<div class="email-image-bar" data-email-image-bar>
      ${icon('shield', 14)}
      <span data-email-image-summary>${esc(summary)}</span>
      ${safe.blocked ? `<button type="button" class="btn btn-outline btn-small" data-email-action="load-images" data-message-id="${esc(message.id)}" data-email-load-images>Load images</button>` : ''}
    </div>` : '';
  return `<div class="email-message-block" data-message-block="${esc(message.id)}">
    ${imageBar}
    <div class="email-message-body">${safe.html}</div>
    ${attachmentListMarkup(message)}
  </div>`;
}

export function recipientSummary(message) {
  const to = message.to || [];
  if (!to.length) return '';
  if (to.length === 1) return `to ${personName(to[0])}`;
  return `to ${personName(to[0])} +${to.length - 1}`;
}

export function threadMetaMarkup(message) {
  const from = message.from || { name: '', email: '' };
  const sender = personName(from);
  return `<header class="email-thread-meta">
    <span class="email-avatar" aria-hidden="true">${esc(initials(from.name || from.email))}</span>
    <div class="email-thread-meta-copy">
      <div class="email-thread-sender"><strong>${esc(sender)}</strong>${from.email && from.email !== sender ? `<span>&lt;${esc(from.email)}&gt;</span>` : ''}</div>
      <div class="email-thread-to">${esc(recipientSummary(message))}</div>
    </div>
    <time class="email-thread-date" datetime="${esc(message.date || '')}" title="${esc(formatFullDate(message.date))}">${esc(formatFullDate(message.date))}</time>
  </header>
  <details class="email-recipient-details">
    <summary>Message details</summary>
    <dl>
      <dt>From</dt><dd>${esc(formatAddress(message.from))}</dd>
      <dt>To</dt><dd>${esc(formatAddressList(message.to) || '—')}</dd>
      ${message.cc?.length ? `<dt>Cc</dt><dd>${esc(formatAddressList(message.cc))}</dd>` : ''}
      ${message.bcc?.length ? `<dt>Bcc</dt><dd>${esc(formatAddressList(message.bcc))}</dd>` : ''}
      <dt>Date</dt><dd>${esc(formatFullDate(message.date))}</dd>
    </dl>
  </details>`;
}

export function currentThreadItemMarkup(message) {
  return `<article class="email-thread-item is-current" data-thread-message="${esc(message.id)}">
    ${threadMetaMarkup(message)}
    ${messageBlockMarkup(message)}
  </article>`;
}

export function otherThreadItemMarkup(message) {
  const from = message.from || { name: '', email: '' };
  return `<details class="email-thread-item email-thread-other">
    <summary>
      <span class="email-avatar email-avatar--small" aria-hidden="true">${esc(initials(from.name || from.email))}</span>
      <span class="email-thread-other-copy"><strong>${esc(personName(from))}</strong><span>${esc(truncate(message.subject || message.snippet || 'Message', 70))}</span></span>
      <time datetime="${esc(message.date || '')}">${esc(formatMessageDate(message.date))}</time>
    </summary>
    <div class="email-thread-other-body">
      ${threadMetaMarkup(message)}
      ${messageBlockMarkup(message)}
    </div>
  </details>`;
}

export function readingPaneMarkup() {
  if (!state.selectedMessageId) {
    const account = selectedAccount();
    const needsReconnect = account?.needsReconnect;
    return `<div class="email-reader-empty">
      <span class="email-reader-empty-icon" aria-hidden="true">${icon('mail', 24)}</span>
      <h2>Choose a message</h2>
      <p>Message bodies and attachments load from your provider only when you open them.</p>
      ${needsReconnect ? errorBoxMarkup('Your sign-in expired. Reconnect this account to read mail again.', `<button type="button" class="btn btn-accent btn-small" data-email-action="reconnect" data-account-id="${esc(account.id)}">Reconnect</button>`) : ''}
    </div>`;
  }
  if (state.messageLoading) return spinnerMarkup('Loading message…');
  if (state.messageError) {
    const account = selectedAccount();
    const reconnect = state.messageErrorCode && isReconnectCode(state.messageErrorCode) && account;
    return `<div class="email-reader-error">${errorBoxMarkup(
      state.messageError,
      `<button type="button" class="btn btn-outline btn-small" data-email-action="retry-message">Try again</button>${reconnect ? `<button type="button" class="btn btn-accent btn-small" data-email-action="reconnect" data-account-id="${esc(account.id)}">Reconnect</button>` : ''}`
    )}</div>`;
  }
  const message = state.message;
  if (!message) return `<div class="email-reader-empty"><h2>Choose a message</h2></div>`;
  const account = selectedAccount();
  const thread = Array.isArray(state.thread) && state.thread.length ? state.thread : [message];
  const ordered = [...thread].sort((a, b) => {
    const diff = new Date(a.date).getTime() - new Date(b.date).getTime();
    if (Number.isFinite(diff) && diff !== 0) return diff;
    return String(a.id).localeCompare(String(b.id));
  });
  const currentId = message.id;
  const hasCurrent = ordered.some((item) => item.id === currentId);
  const items = hasCurrent ? ordered : [...ordered, message];
  const threadMarkup = items.length > 1
    ? `<div class="email-thread-label">${icon('layers', 13)} Conversation · ${items.length} messages</div>
       <div class="email-thread">${items.map((item) => item.id === currentId ? currentThreadItemMarkup(item) : otherThreadItemMarkup(item)).join('')}</div>`
    : `<div class="email-thread email-thread--single">${currentThreadItemMarkup(items[0])}</div>`;
  const cacheNotice = state.threadFromCache || state.threadOffline
    ? noticeMarkup(state.threadOffline ? 'Offline — showing this message from the saved local cache.' : 'Showing this message from the saved local cache.', 'offline')
    : '';
  return `<article class="email-reader" aria-labelledby="email-reading-title">
    <header class="email-reader-head">
      <div class="email-reader-title-row">
        <h2 class="email-reader-subject" id="email-reading-title" tabindex="-1">${esc(message.subject || '(No subject)')}</h2>
        <div class="email-reader-actions" role="group" aria-label="Reply actions">
          <button type="button" class="btn btn-outline btn-small" data-email-action="message-action" data-message-action="reply">Reply</button>
          <button type="button" class="btn btn-outline btn-small" data-email-action="message-action" data-message-action="replyAll">Reply all</button>
          <button type="button" class="btn btn-outline btn-small" data-email-action="message-action" data-message-action="forward">Forward</button>
        </div>
      </div>
      ${cacheNotice}
      ${account?.send ? '' : `<p class="email-send-hint">Reply and forward drafts can be saved now. Enable sending in Account settings before you send.</p>`}
    </header>
    ${threadMarkup}
  </article>`;
}

export function folderUnread(folder) {
  if (!folder || folder.unreadCount === null || folder.unreadCount === undefined) return '';
  return folder.unreadCount > 0 ? `<span class="email-folder-count">${folder.unreadCount}</span>` : '';
}

export function workspaceMarkup() {
  const account = selectedAccount();
  const searchMode = Boolean(state.submittedQuery);
  const folder = selectedFolder();
  const foldersLabel = state.foldersLoading && !state.folders.length ? spinnerMarkup('Loading folders…') : '';
  const folderButtons = state.folders.map((entry) => {
    const active = !searchMode && entry.id === state.selectedFolderId;
    return `<button type="button" class="email-folder${active ? ' is-active' : ''}" data-email-action="select-folder" data-folder-id="${esc(entry.id)}" aria-pressed="${active}">
      <span class="email-folder-icon" aria-hidden="true">${icon(entry.type === 'inbox' ? 'inbox' : entry.type === 'sent' ? 'arrowUpRight' : entry.type === 'drafts' ? 'pencil' : entry.type === 'all' ? 'mail' : entry.type === 'trash' ? 'trash' : entry.type === 'spam' ? 'alert' : 'folder', 14)}</span>
      <span class="email-folder-name">${esc(entry.name)}</span>
      ${folderUnread(entry)}
    </button>`;
  }).join('');
  const accountRows = state.status.accounts.map((entry) => {
    const active = entry.id === state.selectedAccountId;
    return `<div class="email-account-row${active ? ' is-active' : ''}" role="listitem">
      <button type="button" class="email-account-btn" data-email-action="select-account" data-account-id="${esc(entry.id)}" aria-pressed="${active}">
        ${providerBadge(entry.provider)}
        <span class="email-account-copy"><strong>${esc(accountDisplayName(entry))}</strong><span>${esc(entry.email || providerInfo(entry.provider).label)}</span></span>
        ${entry.needsReconnect ? '<span class="email-account-warn" title="Sign-in expired">!</span>' : ''}
      </button>
      <button type="button" class="icon-btn email-account-gear" data-email-action="account-settings" data-account-id="${esc(entry.id)}" aria-label="Account settings for ${esc(entry.email || accountDisplayName(entry))}" title="Account settings">${icon('settings', 14)}</button>
    </div>`;
  }).join('');

  const draftsLoadingText = state.draftsLoading && !state.drafts.length ? '<p class="email-side-empty">Loading drafts…</p>' : '';
  const draftsError = state.draftsError ? `<p class="email-side-error" role="alert">${esc(state.draftsError)}</p>` : '';
  const draftsList = state.drafts.length
    ? state.drafts.map((draft) => {
        const owner = accountById(draft.accountId);
        return `<button type="button" class="email-draft-row" data-email-action="open-draft" data-draft-id="${esc(draft.id)}">
          <span class="email-draft-subject">${esc(truncate(draft.subject || '(No subject)', 34))}</span>
          <span class="email-draft-meta">${esc(owner?.email || (draft.accountId ? 'Disconnected account' : 'Local draft'))}${draft.updatedAt ? ` · ${esc(formatRelativeDraftDate(draft.updatedAt))}` : ''}</span>
        </button>`;
      }).join('')
    : (!state.draftsLoading ? '<p class="email-side-empty">No local drafts yet.</p>' : '');

  const listTitle = searchMode ? 'Search all mail' : folder?.name || 'Messages';
  const listCountText = searchMode
    ? `${state.messages.length}${state.nextPageToken ? '+' : ''} result${state.messages.length === 1 ? '' : 's'}`
    : state.total !== null
      ? `${state.total} message${state.total === 1 ? '' : 's'}`
      : `${state.messages.length}${state.nextPageToken ? '+' : ''} message${state.messages.length === 1 ? '' : 's'}`;

  let listContent = '';
  if (state.messagesError) {
    const reconnect = state.messagesErrorCode && isReconnectCode(state.messagesErrorCode) && account;
    listContent = `<div class="email-list-state">${errorBoxMarkup(
      state.messagesError,
      `<button type="button" class="btn btn-outline btn-small" data-email-action="retry-messages">Try again</button>${reconnect ? `<button type="button" class="btn btn-accent btn-small" data-email-action="reconnect" data-account-id="${esc(account?.id || '')}">Reconnect</button>` : ''}`
    )}</div>`;
  } else if (state.messagesLoading && !state.messages.length) {
    listContent = `<div class="email-list-state">${spinnerMarkup(searchMode ? 'Searching mail…' : 'Loading messages…')}
      <div class="email-skeleton-list" aria-hidden="true"><span class="email-skeleton-row"></span><span class="email-skeleton-row"></span><span class="email-skeleton-row"></span><span class="email-skeleton-row"></span></div>
    </div>`;
  } else if (!state.messages.length) {
    listContent = `<div class="email-list-empty">
      <span aria-hidden="true">${icon('mail', 22)}</span>
      <strong>${searchMode ? 'No matching messages' : 'No messages here'}</strong>
      <p>${searchMode ? `No messages matched “${esc(state.submittedQuery)}”. Try fewer or different words.` : 'This folder has no messages yet. Use Refresh to check again.'}</p>
    </div>`;
  } else {
    listContent = `<div class="email-message-list" role="list">
      ${state.messages.map((message) => {
        const from = message.from || { name: '', email: '' };
        const selected = message.id === state.selectedMessageId;
        return `<button type="button" class="email-message-item${message.unread ? ' is-unread' : ''}${selected ? ' is-selected' : ''}" role="listitem" data-email-action="open-message" data-message-id="${esc(message.id)}" aria-pressed="${selected}">
          <span class="email-unread-dot" aria-hidden="true"></span>
          <span class="email-message-main">
            <span class="email-message-top">
              <span class="email-message-from" title="${esc(from.email || '')}">${esc(personName(from))}</span>
              <time class="email-message-date" datetime="${esc(message.date || '')}">${esc(formatMessageDate(message.date))}</time>
            </span>
            <span class="email-message-subject">${esc(message.subject || '(No subject)')}</span>
            <span class="email-message-snippet">${esc(message.snippet || '')}</span>
          </span>
          <span class="email-message-flags" aria-hidden="true">
            ${message.starred ? icon('star', 12) : ''}
            ${message.hasAttachments ? icon('download', 12) : ''}
            ${message.unread ? '<span class="sr-only">Unread</span>' : ''}
          </span>
        </button>`;
      }).join('')}
      ${state.messagesLoadingMore ? spinnerMarkup('Loading more messages…') : ''}
      ${state.nextPageToken ? `<button type="button" class="btn btn-outline btn-small email-load-more" data-email-action="load-more" ${state.messagesLoadingMore ? 'disabled' : ''}>Load more messages</button>` : ''}
    </div>`;
  }

  return `<div class="email-workspace${state.selectedMessageId ? ' has-message' : ''}">
    <aside class="email-sidebar" aria-label="Mailboxes and folders">
      <div class="email-sidebar-head">
        <span class="eyebrow">Mailboxes</span>
        <button type="button" class="icon-btn" data-email-action="add-account" aria-label="Add account" title="Add account">${icon('plus', 15)}</button>
      </div>
      <div class="email-accounts" role="list">${accountRows}</div>
      <div class="email-sidebar-section">
        <div class="email-side-head">
          <span class="eyebrow">Folders</span>
          <button type="button" class="icon-btn" data-email-action="refresh-mail" aria-label="Refresh mail" title="Refresh folders and messages">${icon('refresh', 14)}</button>
        </div>
        ${foldersLabel}
        ${state.foldersError ? `<div class="email-side-error" role="alert">${esc(state.foldersError)} <button type="button" class="link-btn" data-email-action="retry-folders">Try again</button></div>` : ''}
        <div class="email-folders">${folderButtons}</div>
      </div>
      <div class="email-sidebar-section">
        <div class="email-side-head">
          <span class="eyebrow">Local drafts${state.drafts.length ? ` · ${state.drafts.length}` : ''}</span>
        </div>
        ${draftsLoadingText}
        ${draftsError}
        <div class="email-drafts">${draftsList}</div>
      </div>
      <div class="email-sidebar-foot">
        <button type="button" class="btn btn-quiet btn-small" data-email-action="open-setup">${icon('settings', 13)} Connection setup</button>
        <button type="button" class="btn btn-quiet btn-small" data-email-action="account-settings" data-account-id="${esc(account?.id || '')}">${icon('shield', 13)} Account settings</button>
        <details class="email-privacy email-privacy--compact">
          <summary>${icon('shield', 13)} Privacy</summary>
          <p>Tokens stay in Windows Credential Manager. Local drafts and optional cache stay on this PC. Remote images are blocked by default. No message content goes to a beast server or AI service.</p>
          <a href="${DOCS_URL}" data-email-external>Read the Email docs</a>
        </details>
      </div>
    </aside>
    <section class="email-list-pane" aria-label="Messages">
      <div class="email-list-head">
        <div class="email-list-title">
          <strong>${esc(listTitle)}</strong>
          <span class="email-list-count">${esc(listCountText)}</span>
        </div>
        <div class="email-list-actions">
          <button type="button" class="btn btn-quiet btn-small" data-email-action="refresh-mail" title="Refresh">${icon('refresh', 14)}<span class="sr-only">Refresh</span></button>
          <button type="button" class="btn btn-accent btn-small" data-email-action="compose" ${account ? '' : 'disabled'}>${icon('pencil', 14)} Compose</button>
        </div>
      </div>
      <form class="email-search" id="email-search-form" role="search" novalidate>
        ${icon('search', 15)}
        <input id="email-search" type="search" placeholder="Search all mail with Gmail or Outlook search" value="${esc(state.query)}" autocomplete="off" spellcheck="false" aria-label="Search messages" />
        <button type="button" class="email-search-clear" data-email-action="search-clear" aria-label="Clear search" ${state.query ? '' : 'hidden'}>${icon('close', 13)}</button>
      </form>
      ${account?.needsReconnect ? `<div class="email-account-banner" role="status">${icon('alert', 15)}<span>Sign-in expired for ${esc(account.email)}.</span><button type="button" class="btn btn-accent btn-small" data-email-action="reconnect" data-account-id="${esc(account.id)}">Reconnect</button></div>` : ''}
      ${state.offline || state.fromCache ? noticeMarkup(state.offline ? 'Offline — showing saved mail from the local cache. Connect to refresh.' : 'Showing saved mail from the local cache.', 'offline') : ''}
      ${state.notice ? noticeMarkup(state.notice, 'ok') : ''}
      ${listContent}
    </section>
    <section class="email-reading-pane" id="email-reading-pane" aria-label="Message">
      ${readingPaneMarkup()}
    </section>
  </div>`;
}
