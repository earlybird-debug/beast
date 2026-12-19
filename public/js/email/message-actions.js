/* Message attachment saving and external link handling. */

import { invokeTauri, showToast } from '../core.js';
import { isSafeLinkUrl } from '../email-sanitize.js';
import { friendlyError, selectedAccount } from './model.js';

export async function saveAttachment(button) {
  const { messageId, attachmentId, fileName } = button.dataset;
  if (!messageId || !attachmentId) return;
  const account = selectedAccount();
  if (!account) return;
  const item = button.closest('.email-attachment-item');
  const statusEl = item?.querySelector('.email-attachment-status');
  const original = button.textContent;
  button.disabled = true;
  button.textContent = 'Saving…';
  if (statusEl) {
    statusEl.textContent = '';
    statusEl.className = 'email-attachment-status';
  }
  try {
    const raw = await invokeTauri('email_save_attachment', {
      accountId: account.id,
      messageId,
      attachmentId,
      suggestedName: fileName || 'attachment',
    });
    if (!raw?.saved) {
      if (statusEl) statusEl.textContent = 'Save cancelled.';
      return;
    }
    const savedName = String(raw.name || fileName || 'attachment');
    const savedPath = String(raw.path || '');
    if (statusEl) {
      statusEl.textContent = savedPath ? `Saved to ${savedPath}` : `Saved ${savedName}.`;
      statusEl.classList.add('is-ok');
    }
    showToast(`Attachment saved: ${savedName}`);
  } catch (error) {
    if (statusEl) {
      statusEl.textContent = friendlyError(error, 'Could not save that attachment.').message;
      statusEl.classList.add('is-warn');
    }
  } finally {
    if (button.isConnected) {
      button.disabled = false;
      button.textContent = original || 'Save';
    }
  }
}

export async function openExternalUrl(url) {
  if (!url || !isSafeLinkUrl(url)) {
    showToast('That link cannot be opened from email.');
    return;
  }
  try {
    await invokeTauri('email_open_external', { url });
  } catch (error) {
    showToast(friendlyError(error, 'Could not open that link.').message, { duration: 6000 });
  }
}
