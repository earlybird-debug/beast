# Email tab: privacy and data-flow plan

**Status: plan only — not available yet.** beast does not connect to a mailbox. No email account, token, or message is requested, stored, or sent by this build. The Email page in the app explains this plan, shows a disabled connection state, and keeps **Connect** unavailable.

## What the Email tab is planned to do

- Connect one or more inboxes through the email provider's official sign-in and API.
- Browse folders and search messages.
- Prepare replies as **drafts**. You review the recipient, subject, and body, then choose **Send**. beast never sends automatically.
- Keep mailbox data local to this PC. There is no beast-operated cloud server.

## What data would be accessed

- **Only when you connect:** your email address, display name, and the folders, message headers, snippets, bodies, and attachments you open or search.
- **Only when you enable replies:** permission to send mail. Sending happens only after you review a draft and press **Send**.
- beast will not request mailbox deletion, permanent delete, label management, or full-account access as part of the starting plan.

## Where data and tokens are stored

- **The mailbox stays with your provider.** Google or Microsoft continues to host the mailbox. beast asks for messages through that provider's official sign-in flow (OAuth 2.0) and official API: Gmail API or Microsoft Graph.
- **Sign-in happens in your system browser.** The provider shows which permissions are requested. beast never asks for or sees your mailbox password.
- **Tokens go to Windows Credential Manager.** Access and refresh tokens are protected for your Windows user under a beast-specific entry. Tokens are never written to `library.json`, `hub.json`, backups, project files, logs, or release assets. The browser page never receives a token. The local beast server does not store tokens; requests that need a token are made by the desktop helper, or with a short-lived token held only in memory for that request.
- **Messages are loaded when needed.** Headers, snippets, and bodies are requested from the provider API on demand. beast does not download the whole mailbox when you connect. Attachments are loaded only when you open them.
- **Caching is optional and protected.** Caching will be off by default. If you turn it on, cached message data lives in `data/email-cache/`, encrypted with Windows DPAPI for your Windows user. Email settings will show the cache size and a **Clear cache** button. Disconnecting removes the cache. The cache is not included in beast backups or exports.
- **No beast cloud server.** beast has no hosted backend. Provider API calls go directly from this PC to the provider. No mailbox contents, subjects, addresses, or tokens are sent to an earlybird-debug server, analytics service, or sync service.

## What gets sent to providers and other services

- **To your email provider:** sign-in requests, token refresh requests, and the API calls needed to list, search, read, or send the messages you ask for.
- **To a cloud AI service:** nothing by default. If you later opt in to cloud AI for summaries, search, or draft text, the selected message content would also go to that AI provider under its own terms. Before each opt-in, beast will name the provider, show which fields would be sent, and let you cancel. Nothing is sent to an AI provider unless you explicitly turn it on and confirm. Local-only processing will stay an option.
- **Drafts and sending:** preparing a draft only edits fields on this PC. Sending calls the provider's send endpoint only after you review the draft and choose **Send**. Nothing is sent in the background.

## Permissions requested

| Provider | Starting read-only access | Notes | Separate send permission |
| --- | --- | --- | --- |
| Google Gmail API | `https://www.googleapis.com/auth/gmail.readonly` | Lets beast browse and search message content. A metadata-only scope cannot read bodies or search message text, so it is not enough for this feature. | `https://www.googleapis.com/auth/gmail.send` — requested only when you turn on replies. |
| Microsoft Graph | Delegated `Mail.Read` | Reads your signed-in mailbox. Delegated `Mail.ReadBasic` excludes message bodies, previews, and attachments, so it cannot support reading or searching content. | Delegated `Mail.Send` — requested only when you turn on replies. |

How permissions will be handled:

- Read permission is requested first. Send or mailbox-modify permissions are not requested during initial connection.
- beast will never request full mailbox control (`https://mail.google.com/` or `gmail.modify`) or organisation-wide application permissions. Only delegated, signed-in-user permissions are planned.
- Offline access is requested only if you choose a remembered connection; the refresh token goes in Windows Credential Manager. You can disconnect and remove it at any time.
- Email settings will show the granted permissions and the connected account. Your provider may ask you to sign in again if access expires or permissions change.
- Some work or school organisations block these permissions. In that case, connection will fail with an explanation instead of bypassing the block.

## Disconnect and revoking access

Disconnecting will delete the tokens from Windows Credential Manager, remove the local cache and connection record, and try to revoke the token with the provider. If revocation cannot be completed, beast will open the provider's account permissions page so you can remove access yourself:

- **Google:** Google Account → Security → Third-party connections (`myaccount.google.com/permissions`).
- **Microsoft:** Microsoft Account → Privacy → Services & subscriptions / Apps and services (`account.live.com/consent/Manage`), or your organisation's Entra admin portal.

You can also remove beast's access at any time from those provider pages even while the app is closed.

## Why Email is not available yet

Before a public build can enable real connections, beast must complete the providers' required app review and security checks, publish its privacy policy, and finish the sign-in and token-handling code. Those reviews can take time and, for Google's restricted mail access, include a security assessment. Until they are complete:

- **Connect** stays disabled.
- No mailbox, calendar, or contact data is accessed.
- No sign-in window or provider request is made.
- No account or developer setup is needed from you.

Users will never need to create developer projects, supply client secrets, or paste API keys to use Email. When the feature becomes available, connecting will use the provider's normal sign-in page.

## What is implemented now

- The **Email** page in beast explains this plan and keeps connection disabled.
- No OAuth client IDs, secrets, tokens, network calls, or mailbox connections are included in the app or its repository.
- The connection flow will be added only after provider approval, the privacy policy, and the security checks are complete.
