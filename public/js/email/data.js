/* Email mailbox loading, navigation, search, and message opening. */

import { invokeTauri } from '../core.js';
import { state, alive } from './state.js';
import {
  applyStatus, accountById, friendlyError, isReconnectCode, markAccountNeedsReconnect, normalizeDetail, normalizeDraft,
  normalizeFolders, normalizeSummary, selectedAccount,
} from './model.js';
import { prepareSanitizedBodies } from './workspace-markup.js';
import { render } from './view.js';
import { EMAIL_PAGE_SIZE } from './constants.js';

export async function fetchStatusOnly() {
  const raw = await invokeTauri('email_status');
  return applyStatus(raw);
}

export async function refreshDrafts({ renderAfter = false } = {}) {
  if (!alive()) return;
  state.draftsLoading = true;
  state.draftsError = '';
  if (renderAfter) render();
  try {
    const raw = await invokeTauri('email_drafts_list');
    if (!alive()) return;
    const drafts = (Array.isArray(raw?.drafts) ? raw.drafts : []).map(normalizeDraft).filter((draft) => draft.id);
    drafts.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    state.drafts = drafts;
    state.draftsError = '';
  } catch (error) {
    if (!alive()) return;
    state.draftsError = friendlyError(error, 'Could not load local drafts.').message;
  } finally {
    state.draftsLoading = false;
  }
  if (renderAfter) render();
}

export async function loadFolders() {
  if (!alive()) return;
  const account = selectedAccount();
  if (!account) {
    state.folders = [];
    state.foldersError = '';
    render();
    return;
  }
  const seq = ++state.folderSeq;
  state.foldersLoading = true;
  state.foldersError = '';
  render();
  try {
    const raw = await invokeTauri('email_list_folders', { accountId: account.id });
    if (!alive() || seq !== state.folderSeq || state.selectedAccountId !== account.id) return;
    const folders = normalizeFolders(raw?.folders);
    state.folders = folders;
    state.foldersAccountId = account.id;
    const ids = new Set(folders.map((folder) => folder.id));
    if (!state.selectedFolderId || !ids.has(state.selectedFolderId)) {
      state.selectedFolderId = folders.find((folder) => folder.type === 'inbox')?.id || folders[0]?.id || 'all';
    }
    state.foldersLoading = false;
    render();
    await loadMessages({ append: false });
  } catch (error) {
    if (!alive() || seq !== state.folderSeq || state.selectedAccountId !== account.id) return;
    state.foldersLoading = false;
    const info = friendlyError(error, 'Could not load folders.');
    state.foldersError = info.message;
    if (isReconnectCode(info.code)) {
      markAccountNeedsReconnect(account.id);
      state.messagesError = '';
    }
    state.messages = [];
    state.nextPageToken = '';
    state.messagesLoading = false;
    render();
  }
}

export async function loadMessages({ append = false } = {}) {
  if (!alive()) return;
  const account = selectedAccount();
  if (!account) return;
  if (append && (state.messagesLoading || state.messagesLoadingMore || !state.nextPageToken)) return;
  const seq = ++state.listSeq;
  const accountId = account.id;
  state.messagesLoading = !append;
  state.messagesLoadingMore = append;
  state.messagesError = '';
  state.messagesErrorCode = '';
  state.notice = '';
  if (!append) {
    state.messages = [];
    state.nextPageToken = '';
    state.total = null;
    state.offline = false;
    state.fromCache = false;
  }
  render();
  const effectiveFolder = state.submittedQuery ? 'all' : state.selectedFolderId || 'all';
  try {
    const raw = await invokeTauri('email_list_messages', {
      accountId,
      folderId: effectiveFolder,
      query: state.submittedQuery,
      pageToken: append ? state.nextPageToken : '',
      pageSize: EMAIL_PAGE_SIZE,
    });
    if (!alive() || seq !== state.listSeq || state.selectedAccountId !== accountId) return;
    const messages = (Array.isArray(raw?.messages) ? raw.messages : []).map(normalizeSummary).filter((message) => message.id);
    state.messages = append ? [...state.messages, ...messages] : messages;
    state.nextPageToken = String(raw?.nextPageToken || '');
    state.total = raw?.total !== null && raw?.total !== undefined && Number.isFinite(Number(raw.total)) ? Number(raw.total) : null;
    state.fromCache = Boolean(raw?.fromCache);
    state.offline = Boolean(raw?.offline);
    state.messagesError = '';
    state.messagesErrorCode = '';
  } catch (error) {
    if (!alive() || seq !== state.listSeq || state.selectedAccountId !== accountId) return;
    const info = friendlyError(error, 'Could not load messages.');
    state.messagesError = info.message;
    state.messagesErrorCode = info.code || '';
    if (isReconnectCode(info.code)) markAccountNeedsReconnect(accountId);
    if (append) {
      state.messagesLoadingMore = false;
    }
  } finally {
    if (alive() && seq === state.listSeq) {
      state.messagesLoading = false;
      state.messagesLoadingMore = false;
    }
  }
  if (alive() && seq === state.listSeq) render();
}

export async function loadInitial() {
  if (!alive()) return;
  state.loading = true;
  state.loadingError = '';
  state.setupError = '';
  state.setupNotice = '';
  render();
  try {
    const status = await fetchStatusOnly();
    if (!alive()) return;
    state.loading = false;
    if (!status) return;
    if (!state.status.accounts.length) {
      render();
      await refreshDrafts({ renderAfter: false });
      return;
    }
    render();
    await refreshDrafts({ renderAfter: false });
    render();
    await loadFolders();
  } catch (error) {
    if (!alive()) return;
    state.loading = false;
    const info = friendlyError(error, 'Could not load Email. Try again.');
    state.loadingError = info.message;
    render();
  }
}

export async function reloadAfterDisconnect(removedId) {
  await fetchStatusOnly();
  if (!alive()) return;
  if (!state.status.accounts.some((account) => account.id === state.selectedAccountId)) {
    state.selectedAccountId = state.status.accounts[0]?.id || '';
    state.folderSeq += 1;
    state.listSeq += 1;
    state.messageSeq += 1;
    state.foldersLoading = false;
    state.messagesLoading = false;
    state.messagesLoadingMore = false;
    state.messageLoading = false;
    state.folders = [];
    state.selectedFolderId = '';
    state.messages = [];
    state.selectedMessageId = '';
    state.message = null;
    state.thread = [];
    state.sanitized = new Map();
    state.loadedImages = new Map();
    state.submittedQuery = '';
    state.query = '';
  }
  await refreshDrafts({ renderAfter: false });
  if (state.selectedAccountId) {
    if (state.selectedAccountId === removedId) state.selectedAccountId = state.status.accounts[0]?.id || '';
    await loadFolders();
  } else {
    render();
  }
}

export async function selectAccount(accountId) {
  if (!alive()) return;
  if (!accountById(accountId)) return;
  if (state.selectedAccountId === accountId && state.foldersAccountId === accountId && state.folders.length) {
    return;
  }
  state.selectedAccountId = accountId;
  state.folderSeq += 1;
  state.listSeq += 1;
  state.messageSeq += 1;
  state.foldersLoading = false;
  state.messagesLoading = false;
  state.messagesLoadingMore = false;
  state.messageLoading = false;
  state.folders = [];
  state.foldersError = '';
  state.foldersAccountId = '';
  state.selectedFolderId = '';
  state.messages = [];
  state.messagesError = '';
  state.messagesErrorCode = '';
  state.selectedMessageId = '';
  state.message = null;
  state.thread = [];
  state.sanitized = new Map();
  state.loadedImages = new Map();
  state.query = '';
  state.submittedQuery = '';
  state.nextPageToken = '';
  state.total = null;
  state.notice = '';
  render();
  await refreshDrafts({ renderAfter: false });
  render();
  await loadFolders();
}

export async function selectFolder(folderId) {
  if (!alive() || !folderId) return;
  state.selectedFolderId = folderId;
  state.submittedQuery = '';
  state.query = '';
  state.selectedMessageId = '';
  state.message = null;
  state.thread = [];
  state.sanitized = new Map();
  state.loadedImages = new Map();
  state.notice = '';
  render();
  await loadMessages({ append: false });
}

export async function submitSearch() {
  if (!alive()) return;
  const query = state.query.trim();
  state.submittedQuery = query;
  state.selectedMessageId = '';
  state.message = null;
  state.thread = [];
  state.sanitized = new Map();
  state.loadedImages = new Map();
  state.notice = '';
  render();
  await loadMessages({ append: false });
  const input = state.root?.querySelector('#email-search');
  input?.focus({ preventScroll: true });
}

export async function clearSearch() {
  if (!alive()) return;
  state.query = '';
  state.submittedQuery = '';
  const input = state.root?.querySelector('#email-search');
  if (input) input.value = '';
  render();
  await loadMessages({ append: false });
  state.root?.querySelector('#email-search')?.focus({ preventScroll: true });
}

export async function refreshMail() {
  if (!alive()) return;
  state.notice = '';
  await Promise.all([refreshDrafts({ renderAfter: false }), loadFolders()]);
  if (!alive()) return;
  state.notice = 'Mailbox refreshed.';
  render();
}

export async function openMessage(messageId) {
  if (!alive() || !messageId) return;
  const account = selectedAccount();
  if (!account) return;
  if (state.messageLoading && state.selectedMessageId === messageId) return;
  const seq = ++state.messageSeq;
  state.selectedMessageId = messageId;
  state.messageLoading = true;
  state.messageError = '';
  state.messageErrorCode = '';
  state.message = null;
  state.thread = [];
  state.threadFromCache = false;
  state.threadOffline = false;
  state.sanitized = new Map();
  state.loadedImages = new Map();
  state.resetReadingScroll = true;
  render();
  try {
    const raw = await invokeTauri('email_get_message', { accountId: account.id, messageId });
    if (
      !alive() ||
      seq !== state.messageSeq ||
      state.selectedAccountId !== account.id ||
      state.selectedMessageId !== messageId
    ) {
      return;
    }
    const message = normalizeDetail(raw?.message);
    if (!message.id) throw { code: 'message_empty', message: 'Your email provider returned an empty message. Try again.' };
    const threadRaw = Array.isArray(raw?.thread) ? raw.thread : [];
    const thread = threadRaw.map(normalizeDetail).filter((entry) => entry.id);
    if (!thread.some((entry) => entry.id === message.id)) thread.push(message);
    prepareSanitizedBodies(thread, message);
    state.message = message;
    state.thread = thread;
    state.threadFromCache = Boolean(raw?.fromCache);
    state.threadOffline = Boolean(raw?.offline);
    state.messageLoading = false;
    state.messageError = '';
    state.focusReading = true;
    state.resetReadingScroll = true;
    render();
  } catch (error) {
    if (!alive() || seq !== state.messageSeq || state.selectedAccountId !== account.id || state.selectedMessageId !== messageId) return;
    const info = friendlyError(error, 'Could not load this message.');
    state.messageLoading = false;
    state.messageError = info.message;
    state.messageErrorCode = info.code || '';
    if (isReconnectCode(info.code)) markAccountNeedsReconnect(account.id);
    render();
  }
}
