/* Email setup, provider guides, privacy, and browser-only notice markup. */

import { esc, icon } from '../utils.js';
import {
  DOCS_URL, GOOGLE_AUDIENCE_URL, GOOGLE_CLIENTS_URL, GOOGLE_DATA_URL, GOOGLE_LIBRARY_URL, MICROSOFT_APPS_URL,
} from './constants.js';
import { state } from './state.js';
import { configForProvider, providerInfo } from './model.js';
import { errorBoxMarkup, noticeMarkup, providerBadge } from './ui.js';

export function googleGuideMarkup() {
  return `<details class="email-guide" open>
    <summary>Set up Google Gmail sign-in</summary>
    <ol class="email-guide-steps">
      <li>Open the <a href="${GOOGLE_LIBRARY_URL}" data-email-external>Google Cloud Console API Library</a>, find <strong>Gmail API</strong>, and click <strong>Enable</strong>.</li>
      <li>Open <a href="${GOOGLE_AUDIENCE_URL}" data-email-external>Google Auth Platform → Audience</a> (or the OAuth consent screen). Choose <strong>External</strong> for your own Google account. Keep the app in <strong>Testing</strong> and add your Google account under <strong>Test users</strong>. Testing grants for Gmail scopes expire after 7 days. If Google offers <strong>Personal mode</strong> for a single account, that also works for local use.</li>
      <li>Open <a href="${GOOGLE_DATA_URL}" data-email-external>Google Auth Platform → Data Access</a> and add the scopes <code>https://www.googleapis.com/auth/gmail.readonly</code> and <code>https://www.googleapis.com/auth/gmail.send</code>.</li>
      <li>Open <a href="${GOOGLE_CLIENTS_URL}" data-email-external>Google Auth Platform → Clients</a> → <strong>Create client</strong>. Application type: <strong>Desktop app</strong>. Name it beast, click <strong>Create</strong>, and copy the <strong>Client ID</strong>. No redirect URI needs to be entered: beast opens a temporary <code>http://127.0.0.1:&lt;port&gt;</code> listener. Google also shows a client secret for Desktop app clients; copy it too if Google requires it for token exchange.</li>
      <li>Paste the Client ID under <strong>Google OAuth Client ID</strong> and the Desktop client secret under <strong>Google Desktop client secret</strong> (optional, stored only in Windows Credential Manager), click <strong>Save client IDs</strong>, then choose <strong>Connect Gmail</strong>.</li>
    </ol>
  </details>`;
}

export function microsoftGuideMarkup() {
  return `<details class="email-guide" open>
    <summary>Set up Microsoft Outlook sign-in</summary>
    <ol class="email-guide-steps">
      <li>Open the <a href="${MICROSOFT_APPS_URL}" data-email-external>Microsoft Entra admin center → App registrations</a> and click <strong>New registration</strong>. Name it beast. Choose <strong>Accounts in any organizational directory (Any Microsoft Entra ID tenant - Multitenant) and personal Microsoft accounts</strong>. Click <strong>Register</strong>.</li>
      <li>Open <strong>Authentication</strong> → <strong>Add a platform</strong> → <strong>Mobile and desktop applications</strong>. Add the redirect URI <code>http://localhost</code> (beast uses a random loopback port; Microsoft ignores the port for localhost). Under <strong>Advanced settings</strong>, set <strong>Allow public client flows</strong> to <strong>Yes</strong>. Click <strong>Save</strong>.</li>
      <li>Open <strong>API permissions</strong> → <strong>Add a permission</strong> → <strong>Microsoft Graph</strong> → <strong>Delegated permissions</strong>, and add <code>User.Read</code>, <code>Mail.Read</code>, and <code>Mail.Send</code>. Some work or school tenants need an administrator to approve <code>Mail.Read</code>.</li>
      <li>Copy the <strong>Application (client) ID</strong> from the app's <strong>Overview</strong> page. Do not create or paste a client secret: desktop apps must not use one.</li>
      <li>Paste the Application (client) ID under <strong>Microsoft Client ID</strong> below, click <strong>Save client IDs</strong>, then choose <strong>Connect Outlook</strong>.</li>
    </ol>
  </details>`;
}

export function privacyDetailsMarkup() {
  return `<details class="email-privacy">
    <summary>${icon('shield', 14)} Privacy and how connections work</summary>
    <ul class="email-privacy-list">
      <li><strong>Official sign-in in your browser.</strong> beast uses OAuth 2.0 with PKCE and a temporary loopback listener. It never asks for or sees your mailbox password.</li>
      <li><strong>Read first, send separately.</strong> Connecting requests read access only (<code>gmail.readonly</code> or delegated <code>Mail.Read</code>). Send access (<code>gmail.send</code> or delegated <code>Mail.Send</code>) is requested only when you enable sending in Account settings.</li>
      <li><strong>Tokens stay in Windows Credential Manager.</strong> Remembered connections store tokens there for your Windows user. Session-only connections keep tokens in memory and sign out when beast quits. Tokens never enter the page, library files, backups, or logs.</li>
      <li><strong>Optional Google Desktop client secret.</strong> If you add one, it is stored only in Windows Credential Manager for your Windows user. It never enters <code>email-config.json</code>, the page after saving, library files, backups, or logs.</li>
      <li><strong>Local drafts and optional cache.</strong> Drafts are saved only on this PC, encrypted with Windows DPAPI. Mail caching is off by default; if enabled it is encrypted with Windows DPAPI in <code>data/email-cache/</code>, is excluded from backups, and is removed when you clear the cache or disconnect.</li>
      <li><strong>No beast cloud or AI services.</strong> Provider API calls go directly from this PC to Google or Microsoft. beast sends no message content to a beast-operated server or AI service.</li>
      <li><strong>Remote images are blocked by default.</strong> Click <strong>Load images</strong> on a message to fetch its remote images directly. Links open only through safe web or mail handlers. Attachments are saved only when you ask.</li>
      <li><strong>Public availability.</strong> This source build uses your own public OAuth client IDs. Public distribution still needs provider review, a privacy policy, and for Gmail restricted scopes a security assessment. See <a href="${DOCS_URL}" data-email-external>docs/EMAIL.md</a>.</li>
    </ul>
  </details>`;
}

export function googleBlockedHelpMarkup() {
  return `<div class="email-troubleshoot" data-email-google-help>
    <strong>${icon('help', 14)} Google says “Access blocked” or error 403 access_denied?</strong>
    <p>Your app is in Testing mode and this account is not a Test user. Open <a href="${GOOGLE_AUDIENCE_URL}" data-email-external>Google Auth Platform → Audience</a> in the same project as your Client ID, add the Google account you sign in with under <strong>Test users</strong>, wait a moment, then choose <strong>Connect Gmail</strong> again. Testing-mode refresh tokens expire after 7 days.</p>
  </div>`;
}

export function setupGuideMarkup({ allowConnect = true } = {}) {
  const googleId = configForProvider('google');
  const microsoftId = configForProvider('microsoft');
  const googleSecretSet = Boolean(state.status?.googleClientSecretSet);
  const busy = state.connectBusy;
  const configured = Boolean(googleId || microsoftId);
  const connectDisabled = Boolean(busy);
  const providerButton = (provider, label) => {
    const hasId = Boolean(configForProvider(provider));
    return `<div class="email-connect-provider">
      ${providerBadge(provider)}
      <div class="email-connect-copy">
        <strong>${esc(providerInfo(provider).label)}</strong>
        <span>${esc(providerInfo(provider).service)} · read-only first</span>
      </div>
      <button type="button" class="btn btn-outline btn-small" data-email-action="connect-main" data-provider="${provider}" data-email-provider-connect ${!hasId || connectDisabled ? 'disabled' : ''} title="${hasId ? '' : 'Save this provider’s client ID first'}">Connect ${esc(providerInfo(provider).label)}</button>
    </div>`;
  };
  return `<div class="email-setup">
    <div class="email-setup-intro">
      <p class="eyebrow">Local mail setup <span class="eyebrow-slash">/</span> Bring your own public client ID</p>
      <h2>Connect Gmail or Outlook</h2>
      <p class="email-setup-lede">Beast signs in through your system browser and uses the provider's official API. Add a public OAuth client ID below. For Google Desktop app clients, you can also add the optional client secret; Beast stores it only in Windows Credential Manager. Do not paste passwords or tokens. This build does not connect until you add a client ID and choose Connect.</p>
      ${errorBoxMarkup(state.setupError || '')}
      ${noticeMarkup(state.setupNotice, 'ok')}
    </div>
    <form class="email-setup-form" novalidate>
      <div class="email-setup-fields">
        <label class="field">
          <span class="field-label">Google OAuth Client ID <span class="opt">Public identifier</span></span>
          <input type="text" data-email-config="google" value="${esc(googleId)}" placeholder="…apps.googleusercontent.com" maxlength="500" autocomplete="off" spellcheck="false" />
        </label>
        <label class="field">
          <span class="field-label">Microsoft Client ID <span class="opt">Public identifier</span></span>
          <input type="text" data-email-config="microsoft" value="${esc(microsoftId)}" placeholder="00000000-0000-0000-0000-000000000000" maxlength="500" autocomplete="off" spellcheck="false" />
        </label>
        <label class="field field--wide">
          <span class="field-label">Google Desktop client secret <span class="opt">Optional</span></span>
          <input type="password" data-email-config="google-secret" value="" placeholder="GOCSPX-…" maxlength="512" autocomplete="off" spellcheck="false" />
          <span class="field-help">Some Google Desktop app clients require this during token exchange. It is stored only in Windows Credential Manager, never in <code>email-config.json</code>, logs, or backups. Leave blank to keep the saved secret.</span>
          <span class="email-secret-row">
            <span class="field-status" data-email-google-secret-status>${googleSecretSet ? 'Saved in Windows Credential Manager.' : 'No secret saved.'}</span>
            <button type="button" class="btn btn-outline btn-small" data-email-action="clear-google-secret" ${googleSecretSet ? '' : 'hidden'}>Remove saved secret</button>
          </span>
        </label>
      </div>
      <p class="field-help">Client IDs identify the app, not you. They are saved only in <code>email-config.json</code> in Beast's local data folder. The optional Google client secret is saved only in Windows Credential Manager. Never share passwords or tokens.</p>
      <p class="form-error" data-email-setup-error role="alert" hidden></p>
      <div class="email-setup-form-foot">
        <button type="submit" class="btn btn-accent btn-small" data-email-setup-save>${icon('check', 14)} Save client IDs</button>
        <span class="field-status" data-email-setup-status role="status">${configured ? 'Saved on this PC.' : 'No client ID saved yet.'}</span>
      </div>
    </form>
    ${allowConnect ? `<div class="email-connect-card">
      <div class="email-connect-list">
        ${providerButton('google')}
        ${providerButton('microsoft')}
      </div>
      <label class="email-checkbox"><input type="checkbox" id="email-setup-remember" /><span>Remember this connection on this PC</span></label>
      <p class="field-help">Optional. When off, the connection is session-only: tokens stay in memory and sign out when Beast quits. Remembered connections request offline access and keep tokens in Windows Credential Manager.</p>
      ${busy ? `<div class="email-auth-wait" role="status">
        <span class="email-spinner" aria-hidden="true"></span>
        <div><strong>Finish signing in with ${esc(providerInfo(busy.provider).label)} in your browser.</strong><span>Beast is waiting for the provider callback on this PC.</span></div>
        <button type="button" class="btn btn-outline btn-small" data-email-action="cancel-connect-main" ${busy.cancelling ? 'disabled' : ''}>${busy.cancelling ? 'Cancelling…' : 'Cancel'}</button>
      </div>` : ''}
    </div>` : ''}
    ${googleBlockedHelpMarkup()}
    <div class="email-guides">
      <div class="email-section-label">${icon('help', 14)} Provider setup guides</div>
      ${googleGuideMarkup()}
      ${microsoftGuideMarkup()}
    </div>
    ${privacyDetailsMarkup()}
  </div>`;
}

export function browserNoticeMarkup() {
  return `<div class="email-browser-card">
    <div class="email-browser-icon" aria-hidden="true">${icon('mail', 26)}</div>
    <div>
      <p class="eyebrow">Windows desktop app <span class="eyebrow-slash">/</span> Only on this PC</p>
      <h2>Mailbox connections live in the Windows desktop app.</h2>
      <p>This browser window is the local library server, so it cannot use the desktop email layer. In the Windows desktop app, Email connects to Gmail and Outlook through official OAuth sign-in and keeps tokens in Windows Credential Manager. No account, token, or message has been requested here.</p>
      <ul class="email-browser-points">
        <li>Read permission first. Send permission is requested separately only when you enable sending.</li>
        <li>Tokens never reach the page, library files, backups, or logs. Local drafts and optional cache stay on this PC.</li>
        <li>Remote images are blocked by default. No message content goes to a beast cloud or AI service.</li>
      </ul>
      <div class="email-browser-actions">
        <a class="btn btn-outline btn-small" href="${DOCS_URL}" target="_blank" rel="noopener noreferrer">${icon('external', 14)} Email docs and privacy</a>
      </div>
    </div>
  </div>`;
}
