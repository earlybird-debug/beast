# Email tab: privacy and data-flow plan

Status: **plan only.** Beast does not connect to a mailbox yet. No email account, token, or message has been requested, stored, or sent by this build. The Email tab in the app shows this plan and a disabled connection state.

## What the Email tab will do

- Connect one or more inboxes through the email provider's official sign-in and API.
- Browse folders and search messages.
- Prepare replies as **drafts**. You review the recipient, subject, and body, then choose **Send**. Beast never sends automatically.
- Keep mailbox data local to this PC. There is no beast-operated cloud server.

## Data flow in plain language

1. **The mailbox stays with the provider.** Google or Microsoft continues to host the mailbox. Beast would ask for messages through that provider's official sign-in flow (OAuth 2.0) and official API: Gmail API or Microsoft Graph.
2. **Sign-in happens in the system browser.** Beast opens the provider's consent screen. The provider shows which permissions are requested. Beast never asks for or sees the mailbox password.
3. **Tokens go to the operating system's secure credential store.** On Windows, the access and refresh tokens go in Windows Credential Manager, protected for the current Windows user, under a beast-specific entry. Tokens are never written to `library.json`, `data/`, project files, backups, logs, or release assets. The browser page never receives a token. The local beast server does not store tokens; provider requests that need a token are made by the desktop helper, or with a short-lived token held only in memory for that request.
4. **Messages are loaded when needed.** Message headers, snippets, and bodies are requested from the provider API on demand. Beast does not download the whole mailbox at connection time. Attachments are loaded only when you open them.
5. **Caching is optional and protected.** By default the cache is off. If you turn it on, cached message data lives in `data/email-cache/`, encrypted with Windows DPAPI for the current Windows user. The Email settings screen will show the cache size and a **Clear cache** button. Disconnecting removes the cache. The cache is not included in beast backups or exports.
6. **No beast cloud server.** Beast has no hosted backend. Provider API calls go directly from this PC to the provider. No mailbox contents, subjects, addresses, or tokens are sent to an earlybird-debug server, analytics service, or sync service.
7. **Cloud AI is off by default.** If you later opt in to use a cloud AI service for summaries, search, or draft text, the selected message content would also go to that AI provider under its own terms. Before each opt-in, Beast will name the provider, show which fields would be sent, and let you cancel. Nothing is sent to an AI provider unless you explicitly turn it on and confirm. Local-only processing will stay an option.
8. **Drafts and sending.** Preparing a draft only edits fields on this PC. Sending calls the provider's send endpoint only after you review the draft and choose **Send**. The send permission is requested separately from read permission and only when you choose to enable replies. Nothing is sent in the background.
9. **Disconnect removes access.** Disconnecting deletes the tokens from Windows Credential Manager, removes the local cache and connection record, and tries to revoke the token with the provider. If revocation cannot be completed, Beast shows the provider's account permissions page so you can revoke access there: Google Account → Security → Third-party connections (or `myaccount.google.com/permissions`), Microsoft Account → Privacy → Services & subscriptions / Apps and services (`account.live.com/consent/Manage`), or your organisation's Entra admin portal.

## Permissions: start with the minimum

| Provider | Read-only starting point | Notes | Separate send permission |
| --- | --- | --- | --- |
| Google Gmail API | `https://www.googleapis.com/auth/gmail.readonly` | **Restricted scope.** Gives read access to messages and settings. It is the narrowest scope that can browse and search full message content. Metadata-only `gmail.metadata` is also restricted and cannot read bodies or search message content the same way, so it is not enough for this feature. | `https://www.googleapis.com/auth/gmail.send` — **sensitive scope.** Request only when the user enables replies. |
| Microsoft Graph | Delegated `Mail.Read` | Reads the signed-in user's mailbox. Delegated `Mail.ReadBasic` is less privileged but excludes message bodies, previews, and attachments, so it only supports a message list, not reading or searching content. | Delegated `Mail.Send` — separate permission, requested only when replies are enabled. |

Rules for the implementation:

- Request read permission first. Do not request send or mailbox-modify permissions during initial connection.
- Never request `https://mail.google.com/` or `gmail.modify`, and never request application (app-only) Graph permissions. Use delegated permissions only.
- Request offline access only if the user wants the connection remembered; the refresh token goes in Windows Credential Manager. Users can disconnect and remove it at any time.
- Show the granted scopes and the connected account in Email settings. Re-consent if the provider requires it.

## Provider requirements for a public app

These must be completed before a public build enables real connections:

### Google

- Create a Google Cloud project, enable the Gmail API, and configure the OAuth consent screen and an OAuth client.
- Verify ownership of the homepage, privacy policy, and redirect domains. Provide an accurate privacy policy and terms, scopes justification, and a demonstration video for verification.
- **Sensitive scope verification** is required for `gmail.send` (when replies are enabled). **Restricted scope verification** is required for `gmail.readonly`.
- Restricted scopes also require compliance with the Google API Services User Data Policy, including Limited Use, and a **Cloud Application Security Assessment (CASA)** security assessment (and possibly periodic reassessment depending on usage). Budget time and cost for this.
- Until verification is complete, the app can only be used by a small set of test users and will show the "unverified app" warning. Plan a test-user mode and a clear unverified state.
- Workspace administrators may block these scopes for their organisation.

References: [Choose Gmail API scopes](https://developers.google.com/workspace/gmail/api/auth/scopes), [Google Workspace user data and developer policy](https://developers.google.com/workspace/gmail/api/policy), [Restricted scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification), [OAuth 2.0 scopes for Google APIs](https://developers.google.com/identity/protocols/oauth2/scopes).

### Microsoft

- Register an application in the Microsoft Entra admin center (app registration), choose supported account types, and add a desktop/loopback or native redirect URI. The desktop shell should use the system browser with PKCE and no client secret.
- Add delegated Microsoft Graph permissions `Mail.Read` first; add `Mail.Send` only as a separate, optional permission request. Application permissions such as `Mail.Read` (all mailboxes) are not allowed.
- **Publisher verification** (verified publisher domain and MPN account) is strongly recommended for a public multi-tenant app; without it, users see an unverified publisher warning. Some tenants block user consent entirely and require an administrator to approve the app or grant consent.
- Microsoft Graph delegated `Mail.Read` and `Mail.Send` do not require admin consent by the permission reference, but tenant consent policies can still require it. The app must handle "admin approval required" cleanly.

References: [Microsoft Graph permissions reference](https://learn.microsoft.com/graph/permissions-reference), [Register an app in Microsoft Entra ID](https://learn.microsoft.com/entra/identity-platform/quickstart-register-app), [Manage app consent policies](https://learn.microsoft.com/entra/identity/enterprise-apps/manage-app-consent-policies).

## What is implemented now

- The **Email** page in beast explains this plan.
- No OAuth client IDs, secrets, tokens, network calls, or mailbox connections are included.
- The future connection flow will be added only after the permission plan, privacy policy, and provider verification path are approved.
