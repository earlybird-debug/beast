/* Email tab: plan-only page. No account connection, token, or mailbox access is implemented. */

import { icon } from './utils.js';

export function emailMarkup() {
  return `<section class="scene email-scene">
    <header class="scene-head">
      <h1 class="scene-label"><span class="scene-word">Email</span><span class="scene-count">Plan only · not connected</span></h1>
      <span class="scene-rule" aria-hidden="true"></span>
    </header>
    <p class="email-lede">A local-first inbox view is planned. No mailbox connection is enabled in this build, so no account, token, or message has been requested.</p>
    <div class="email-status-card" role="status">
      <span class="email-status-icon" aria-hidden="true">${icon('mail', 22)}</span>
      <div>
        <h2>Not connected yet.</h2>
        <p>Beast will use the email provider's official sign-in and API. It will never ask for your mailbox password. Read permission comes first; send permission is separate and only requested when you choose to enable replies.</p>
      </div>
      <button type="button" class="btn btn-outline btn-small" disabled title="Mailbox connection is not enabled in this build">Connect inbox (not yet enabled)</button>
    </div>

    <div class="email-plan-grid">
      <section class="email-plan-card">
        <p class="eyebrow">01 <span class="eyebrow-slash">/</span> Where data goes</p>
        <h2>Your mailbox stays with your provider.</h2>
        <ul class="email-points">
          <li><strong>Sign-in:</strong> your system browser opens Google or Microsoft. Beast never sees your password.</li>
          <li><strong>Messages:</strong> requested directly from the provider's official API when you browse or search. There is no beast cloud server.</li>
          <li><strong>Tokens:</strong> kept in the operating system's secure credential store (Windows Credential Manager), never in project files, ordinary app data, backups, or logs.</li>
          <li><strong>Optional cache:</strong> off by default. If enabled, cached messages live in <code>data/email-cache/</code>, encrypted for your Windows user, with a clear button and removal on disconnect.</li>
          <li><strong>Cloud AI:</strong> off by default. Summaries, search, or drafting through a cloud AI provider would send selected message content to that provider only after you explicitly opt in and see what will be shared.</li>
        </ul>
      </section>

      <section class="email-plan-card">
        <p class="eyebrow">02 <span class="eyebrow-slash">/</span> Permissions</p>
        <h2>Start with read. Ask for send separately.</h2>
        <div class="email-permission-table" role="table" aria-label="Planned email permissions">
          <div class="email-permission-row email-permission-head" role="row">
            <span role="columnheader">Provider</span><span role="columnheader">Read first</span><span role="columnheader">Send later</span>
          </div>
          <div class="email-permission-row" role="row">
            <span role="cell"><strong>Google Gmail API</strong></span>
            <span role="cell"><code>gmail.readonly</code> <em>restricted</em></span>
            <span role="cell"><code>gmail.send</code> <em>sensitive</em></span>
          </div>
          <div class="email-permission-row" role="row">
            <span role="cell"><strong>Microsoft Graph</strong></span>
            <span role="cell">Delegated <code>Mail.Read</code></span>
            <span role="cell">Delegated <code>Mail.Send</code></span>
          </div>
        </div>
        <p class="email-small">Beast will not request mailbox-wide modify or app-only permissions. Replies stay as drafts until you review them and choose <strong>Send</strong>. Beast never sends automatically.</p>
      </section>

      <section class="email-plan-card">
        <p class="eyebrow">03 <span class="eyebrow-slash">/</span> Public app requirements</p>
        <h2>Provider review comes before connections.</h2>
        <ul class="email-points">
          <li><strong>Google:</strong> OAuth consent screen, verified domains and privacy policy, sensitive-scope review for sending, restricted-scope review for reading, and a CASA security assessment. Until then, only test users can connect and Google shows an unverified-app warning.</li>
          <li><strong>Microsoft:</strong> an Entra app registration, delegated Graph permissions, and a desktop loopback redirect with PKCE. Publisher verification is recommended for a public app; some organisations require administrator consent before a user can connect.</li>
          <li><strong>Disconnect:</strong> removes tokens and local cache, attempts provider revocation, and shows the provider's permissions page if you need to revoke access yourself.</li>
        </ul>
      </section>

      <section class="email-plan-card email-plan-card--quiet">
        <p class="eyebrow">04 <span class="eyebrow-slash">/</span> Status</p>
        <h2>Nothing is connected in this build.</h2>
        <p class="email-small">This page is the plan. Mailbox browsing, search, drafts, caching, and AI opt-in will only be added after this data flow and permission path are clear. The full written plan is in <code>docs/EMAIL.md</code> in the project.</p>
      </section>
    </div>
  </section>`;
}
