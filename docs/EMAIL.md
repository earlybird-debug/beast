# Email in beast

**Status: local/development feature in the Windows desktop app.** Email can connect to Gmail and Microsoft Outlook when you add your own public OAuth client IDs in **Email → Connection setup**. The browser version of beast shows an explanation and connects to nothing. Live Gmail testing on the Windows 0.3.7 build (2026-12-19) verified a fresh Google consent flow with Privacy Policy and Terms of Service links, remembered sign-in, friendly folders and real counts, list, search, attachment markers, Load more, attachment save/cancel with status text and toast, local draft save/delete, enabling send consent, optional DPAPI cache across restart, disconnect/revocation, and a token leakage audit. Earlier 0.3.6 checks verified threads, HTML safety, remote images, token refresh, offline cache, draft reply/forward, and revocation/reconnect. No real email was sent. Outlook sign-in is not yet verified because no Microsoft client ID is configured. Beast has not completed Google or Microsoft provider review, so public builds must not present these connections as approved or generally available until the requirements below are met.

Beast never asks for your mailbox password. Sign-in opens in your system browser. Beast never sends mail automatically. For Google Desktop app clients, you can optionally add the Desktop client secret; Beast stores it only in Windows Credential Manager.

## What Email does

- Connect one or more Gmail and Outlook accounts. A sidebar account switcher shows which mailbox is open.
- Read inboxes and folders, see unread status, sender, subject, date, and previews, and search with the provider's own search syntax (Gmail search or Microsoft Graph `$search`).
- Open messages and conversations inside Beast. Message bodies and attachments load only when you open them.
- Keep local drafts on this PC. Compose, reply, reply all, and forward; edit drafts; review the recipients and full message before pressing **Send email**.
- Save attachments on demand through a Windows save dialog. Attachment contents are not loaded until you press **Save**.
- Block remote images by default. **Load images** fetches remote images only when you ask.
- Turn on an optional local mail cache, clear it, and disconnect an account from Account settings.

## Not included yet

- **No provider-side drafts.** Local drafts are stored only on this PC. Beast does not request `gmail.compose` or `Mail.ReadWrite`.
- **No outgoing attachments.** You can read and save attachments from received mail; compose, reply, and forward send text only.
- **No inline `cid:` image loading.** Inline images in HTML show a placeholder. Remote images blocked by default can be loaded on demand.
- **No calendar, contacts, labels, move/delete/archive, or mark-as-read changes.** Beast requests read access plus optional send access only.
- **No background mail polling or notifications.** Mail loads when you open Email, switch folders or accounts, search, or press Refresh.
- **No AI features.** Message content is never sent to an AI service or a beast-operated server.
- **No shared mailboxes or delegated accounts.** Each connected account is the signed-in user's own mailbox.

## Permissions requested

| Provider | Read access (requested when connecting) | Send access (requested only when you enable sending) |
| --- | --- | --- |
| Google Gmail API | `openid email profile https://www.googleapis.com/auth/gmail.readonly` | `https://www.googleapis.com/auth/gmail.send` |
| Microsoft Graph | `User.Read`, delegated `Mail.Read`, and `offline_access` only if you choose a remembered connection | Delegated `Mail.Send` |

- `gmail.readonly` is a restricted Google scope. A metadata-only scope cannot read message bodies or search message text.
- `gmail.send` lets Beast send a message; it cannot create drafts on Gmail. That is why drafts stay local.
- Microsoft delegated `Mail.Send` can send mail and save a copy to Sent Items without `Mail.ReadWrite`.
- Beast never requests `https://mail.google.com/`, `gmail.modify`, `gmail.compose`, application permissions, or organisation-wide access.
- Read access is requested first. When you press **Enable sending permission** in Account settings, Beast runs the provider sign-in again with the send scope added. Google desktop clients do not support incremental installed-app authorization, so this asks for a fresh consent with both read and send scopes. You can cancel at any time.

## Set up your own public OAuth client ID

These steps use your own developer projects for local use and testing. **Public client model (decided for 0.3.7):** public builds keep bring-your-own public OAuth client IDs and never bundle a Google client secret or any provider secret. Client IDs are public identifiers, not passwords. **Never paste a password, access token, or refresh token into Beast or share one in chat or Git.** Google Desktop app clients can optionally use a client secret for local testing; enter it only in the dedicated **Google Desktop client secret** field, which stores it in Windows Credential Manager. Microsoft uses public client flows and no client secret.

### Google Gmail

1. Open the [Google Cloud Console API Library](https://console.cloud.google.com/apis/library/gmail.googleapis.com), find **Gmail API**, and click **Enable**.
2. Open [Google Auth Platform → Audience](https://console.cloud.google.com/auth/audience) (or the OAuth consent screen). Choose **External** for your own Google account. Keep the app in **Testing** and add your Google account under **Test users**. If Google offers **Personal mode** for a single account, that also works for local use.
3. Open [Google Auth Platform → Data Access](https://console.cloud.google.com/auth/scopes) and add `https://www.googleapis.com/auth/gmail.readonly` and `https://www.googleapis.com/auth/gmail.send`.
4. Open [Google Auth Platform → Clients](https://console.cloud.google.com/auth/clients) → **Create client**. Application type: **Desktop app**. Name it beast, click **Create**, and copy the **Client ID**. You do not need to enter a redirect URI: Beast binds a temporary loopback listener on `http://127.0.0.1:<random port>`. Google also shows a client secret for Desktop app clients; copy it too if Google requires it for token exchange.
5. In Beast, open **Email → Connection setup**. Paste the Client ID under **Google OAuth Client ID** and, if needed, the Desktop client secret under **Google Desktop client secret**. Click **Save client IDs**, then choose **Connect Gmail**. Beast opens your system browser for consent. The secret is stored only in Windows Credential Manager and is cleared from the field after saving.

#### If Google blocks sign-in

If Google shows **Access blocked: beast has not completed the Google verification process** or **Error 403: access_denied** and says the app is being tested:

1. Open [Google Auth Platform → Audience](https://console.cloud.google.com/auth/audience) in the **same Google Cloud project** that owns the Client ID.
2. Under **Test users**, add the Google account you are using to sign in. (The project owner can also use the project account, or Google's Personal mode for a single account.)
3. Wait a moment, then return to Beast and choose **Connect Gmail** again. If Beast was still waiting for the old sign-in, press **Cancel**, then retry.
4. Keep in mind that while an External app is in **Testing**, test-user authorizations and refresh tokens for Gmail scopes expire after **7 days**, so you will need to reconnect after that.

Other checks: make sure **Gmail API** is enabled in that project, the OAuth client type is **Desktop app**, and the Client ID belongs to the same project as the Test users list.

#### If Google says `client_secret is missing`

Some Google Desktop app clients require a client secret during token exchange. If Beast shows that Google rejected the sign-in request or that the client secret is missing:

1. Open [Google Auth Platform → Clients](https://console.cloud.google.com/auth/clients), select the Desktop app client, and copy its client secret. Google shows the full secret only when it is created; if you no longer have it, click **Add secret** on the client page and copy the new secret.
2. In Beast, open **Email → Connection setup**, paste it under **Google Desktop client secret**, and click **Save client IDs**.
3. Choose **Connect Gmail** again. To remove a saved secret, use **Remove saved secret** in the same form.

#### If Google shows permission checkboxes

On some accounts Google shows **Select what beast can access** with separate checkboxes for reading mail and sending mail. Tick the checkbox for each permission Beast needs before you press **Continue**. If the read checkbox is not ticked, Beast reports that Gmail did not grant permission to read mail and asks you to approve read access.

### Microsoft Outlook

1. Open [Microsoft Entra admin center → App registrations](https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade) and click **New registration**. Name it beast. Choose **Accounts in any organizational directory (Any Microsoft Entra ID tenant - Multitenant) and personal Microsoft accounts (e.g. Skype, Xbox, Outlook.com)**. Click **Register**.
2. On **Authentication** → **Add a platform** → **Mobile and desktop applications**, add the redirect URI `http://localhost`. Beast uses a random loopback port; Microsoft ignores the port for localhost. Under **Advanced settings**, set **Allow public client flows** to **Yes** and click **Save**.
3. On **API permissions** → **Add a permission** → **Microsoft Graph** → **Delegated permissions**, add `User.Read`, `Mail.Read`, and `Mail.Send`.
4. Copy the **Application (client) ID** from the app's **Overview** page. Do not create or paste a client secret: public desktop clients must not use one.
5. In Beast, open **Email → Connection setup**. Paste the ID under **Microsoft Client ID**, click **Save client IDs**, then choose **Connect Outlook**.

Some work or school tenants block `Mail.Read` for user consent. In that case the connection fails with an explanation; a tenant administrator must approve it, or use a personal Microsoft account.

## Where data and tokens live

| Data | Where it is stored |
| --- | --- |
| Public OAuth client IDs | `email-config.json` in Beast's local data folder (`%LOCALAPPDATA%\com.beast.desktop\data` on Windows desktop). Never in Git or backups. |
| Optional Google Desktop client secret | **Windows Credential Manager** for your Windows user under a beast-specific entry. Never returned to the page, written to `email-config.json`, `library.json`, `hub.json`, backups, logs, or release assets. |
| Account list and settings | Account metadata (provider, email address, display name, remembered flag, permissions, cache setting) in Beast's local data folder. No tokens or message content. |
| Tokens | **Windows Credential Manager** for your Windows user under beast-specific entries for remembered connections. Session-only connections keep tokens in memory only. Tokens never enter the page, `library.json`, `hub.json`, backups, logs, or release assets. |
| Local drafts | Only on this PC in Beast's local data folder, encrypted with Windows DPAPI for your Windows user. Local drafts are not in normal Beast backups or exports. |
| Optional mail cache | Off by default and available for remembered connections only. When enabled, cached headers/messages live under `email-cache/` in Beast's local data folder, encrypted with Windows DPAPI for your Windows user. Cache data is excluded from Beast backups and exports. |
| Mailbox | Stays with Google or Microsoft. Beast does not download the whole mailbox. |
| Sign-in | System browser. The desktop layer runs a temporary loopback listener, validates the `state` value, uses PKCE `S256`, and exchanges the authorization code directly with the provider. For Google, the optional Desktop client secret is sent only in the token exchange and refresh requests. |

Beast's local Node server serves the page but never receives tokens. In the Windows desktop app, the Rust desktop layer owns OAuth, token refresh, provider HTTP calls, the protected draft store, and the protected cache. No mailbox contents, subjects, addresses, or tokens are sent to any beast-operated server, analytics service, sync service, or AI service.

### Remembered vs session-only connections

- **Remember this connection on this PC** is unchecked by default. Session-only connections do not request offline access; tokens stay in memory and the account disappears when Beast quits. Session-only connections do not keep a local mail cache.
- Remembered connections request offline access and store tokens in Windows Credential Manager. Disconnecting removes them.

## Working with mail

- **Folders and search.** Gmail uses its labels and `q` search. Outlook uses Microsoft Graph mail folders and `$search`. Search in Beast runs across All mail; clear the search to return to the selected folder.
- **Attachments.** Attachment names, types, and sizes load with the message. Press **Save** to fetch that attachment and choose a Windows save location. Beast does not open attachments automatically.
- **HTML safety.** Message HTML is parsed with a conservative allowlist. Scripts, frames, forms, styles, event-handler attributes, and unsafe URLs are removed. Tables and basic formatting are kept. Links open only through safe `http`, `https`, or `mailto` handlers.
- **Remote images.** Images with remote URLs are replaced with placeholders and are never requested by the page. Press **Load images** to fetch up to 20 images at a time through the desktop layer using a plain request with no cookies or provider token. Inline `cid:` images are not loaded.
- **Sending.** Pressing **Review & send…** shows From, To, Cc, Bcc, Subject, and the full message body. Nothing is sent until you press **Send email** in that review view. Replies use `In-Reply-To`, `References`, and the thread ID where the provider supports them.
- **Account settings.** Open the gear beside an account to review permissions, enable sending, turn the local cache on or off (remembered connections only), clear cache, reconnect an expired session, or disconnect.

## Disconnect and revocation

Disconnecting removes Beast's saved tokens from Windows Credential Manager, removes that account's cached mail, and removes the connection record. Beast also tries to revoke the token with the provider. If automatic revocation is not possible, Beast shows a button that opens the provider's permissions page:

- **Google:** [myaccount.google.com/permissions](https://myaccount.google.com/permissions) — Google Account → Security → Third-party connections.
- **Microsoft:** [account.live.com/consent/Manage](https://account.live.com/consent/Manage) — Microsoft Account → Privacy → Apps and services, or your organisation's Entra admin portal.

You can remove Beast's access from those pages at any time, even when Beast is closed. Local drafts stay on this PC until you delete them in the draft composer.

## Provider limits, testing, and public distribution

### Google

- **Testing status:** External apps in Testing can have up to 100 test users. Only listed Test users can sign in; other accounts see **Access blocked** with **Error 403: access_denied**. Test-user authorizations and refresh tokens for Gmail scopes expire after **7 days** while the app is in Testing. Expect to reconnect after that.
- **Personal mode:** Google's Personal mode is limited to the single Google account that created the project; it avoids testing expiry but cannot serve other users.
- **Published but unverified:** apps show an unverified warning and have a lifetime cap on new users.
- **Public distribution:** Gmail's `gmail.readonly` and `gmail.send` are restricted scopes. Before offering normal sign-in to the public, Beast must complete Google **brand verification**, **restricted-scope verification**, and the **annual independent security assessment** that Google requires for restricted scopes. The public [privacy policy](https://beast-privacy-policy-9md25j.freebuff.site/privacy) and [terms of service](https://beast-privacy-policy-9md25j.freebuff.site/terms) are published, and the app stays in **Testing** until verification steps pass. Scope justifications explaining why read and send are needed and how data stays on the user's PC are prepared; the owner must still record demo screenshots or video, provide a reviewer test account through Google's secure form, and complete CASA with an approved assessor before publishing the app. Beast's local-first architecture has no hosted backend, but Google's current rules still require review for a distributed app. Gmail API policy lists email clients as an allowed use case; bulk mail, spam, and one exported-data use are not.
- **Limited Use:** Beast must not sell Gmail data, use it for advertising or credit checks, let people read it except with consent or for security, or use it to train AI models. The in-app Privacy details and public privacy policy state this. The public privacy policy text also includes the Google API Services User Data Policy Limited Use statement and link.

### Microsoft

- **Tenant consent:** some organisations block user consent to `Mail.Read` or use app consent policies. Users may see an admin-approval error; Beast shows the provider error without bypassing it.
- **Publisher verification:** not required to register an app, but recommended for public multi-tenant distribution. Some tenants require verified publishers for new apps. Verification needs a verified Microsoft AI Cloud Partner Program account, an app registered with a work or school account, a verified publisher domain, and admin approval.
- **Public distribution:** complete the app registration's publisher/domain metadata, add the public privacy policy and terms URLs to the registration, and review Microsoft's current Graph data-use, publisher verification, and app-compliance requirements before offering normal sign-in to users. Keep delegated permissions limited to `User.Read`, `Mail.Read`, `Mail.Send`, and `offline_access`; never add application permissions or a client secret. Until provider review is complete, users must create their own OAuth client IDs and the app must say so clearly.

### Public release checklist

1. Public client model (decided for 0.3.7): public builds keep bring-your-own public OAuth client IDs. Never ship a shared Google client secret or any provider secret in the app, repository, logs, or backups; the optional Google Desktop client secret is for local testing only and stays in Windows Credential Manager.
2. Keep the published [privacy policy](https://beast-privacy-policy-9md25j.freebuff.site/privacy) and [terms of service](https://beast-privacy-policy-9md25j.freebuff.site/terms) current. They cover Gmail and Outlook data, local token storage, drafts and cache, retention, deletion, and contact details. The owner or counsel must still review the terms, add governing-law wording if needed, and confirm the contact email is monitored.
3. Complete Google brand verification, restricted-scope verification, and CASA security assessment, and Microsoft publisher/app registration checks. Keep the Google app in Testing until all preceding steps pass; move it out of Testing only after those checks pass.
4. Re-test sign-in, reading, search, attachments, local drafts, token refresh, revocation, disconnect, enabling send, and sending a self-test message on a clean Windows install with real test accounts. Keep mock-only checks clearly labeled as mocks.
5. Keep UI and README copy honest: Email is local/development until the Google and Microsoft provider reviews are complete.

### What was and was not tested

The Email UI and desktop contract are checked locally with syntax/unit checks and mocked desktop responses. Live Gmail checks ran on the installed Windows 0.3.7 build (upgraded from 0.3.6 on the same PC) with a test account on 2026-12-19. Verified on 0.3.7: fresh Google consent showed the Privacy Policy and Terms of Service links with no missing-links warning; remembered OAuth sign-in; friendly folder names and real counts with unknown system labels hidden; Inbox rows and attachment markers; Gmail search and clearing search; Load more (25 to 50 unique rows); message detail and attachment cancel/save, with `Save cancelled.` and `Saved to …` status text plus the `Attachment saved: image.png` toast, saved bytes matching the attachment size; local draft save and delete; enabling send consent without sending; optional DPAPI cache created and persisted across restart; disconnect with token, account, and cache removal plus provider revocation; and a leakage audit with no tokens or secret values in data, release files, or public folders. The signed 0.3.7 updater package was built, installed with a silent upgrade, and reported version 0.3.7 with app data hashes unchanged.

Earlier 0.3.6 checks verified single and threaded message detail, HTML sanitization, inline placeholders, blocked remote images with on-demand loading, attachment exact-byte save, draft reply/reply all/forward and restart persistence, token refresh, offline cache view, revocation detection and reconnect, external-link rejection for `javascript:` and `file:`, and export/backup exclusion. **Not verified live:** real sending (no message was sent), all Outlook flows (no Microsoft client ID is configured), and every older Gmail flow again on 0.3.7; the 0.3.7 pass focused on the changed Gmail list code, consent links, attachment status/toast, drafts, cache, and disconnect. A clean Windows machine test (clean install, uninstall, and retention on another PC) was not available; only a same-PC upgrade from 0.3.6 was tested. The 0.3.7 installer is updater-signed but not Authenticode code-signed, so SmartScreen can still warn. On some reconnects Google shows per-permission checkboxes; the account owner must tick the needed checkboxes before continuing. Outlook sign-in stays blocked until a Microsoft Entra app registration supplies a client ID.

A Gmail desktop client ID can connect in Testing only after the Google account used to sign in is added under **Test users**; otherwise Google shows **Access blocked** (**Error 403: access_denied**). Do not send real email during testing unless you have chosen the message and recipient.

## Official references

- [Google desktop OAuth (loopback + PKCE)](https://developers.google.com/identity/protocols/oauth2/native-app)
- [Gmail API scopes](https://developers.google.com/workspace/gmail/api/auth/scopes)
- [Google restricted-scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)
- [Google app audience and testing limits](https://support.google.com/cloud/answer/15549945)
- [When Google verification is not needed](https://support.google.com/cloud/answer/13464323)
- [Microsoft Entra desktop app registration](https://learn.microsoft.com/en-us/entra/identity-platform/scenario-desktop-app-configuration)
- [Microsoft Graph permissions reference](https://learn.microsoft.com/en-us/graph/permissions-reference)
- [Microsoft Graph sendMail](https://learn.microsoft.com/en-us/graph/api/user-sendmail)
- [Send mail with MIME content in Microsoft Graph](https://learn.microsoft.com/en-us/graph/outlook-send-mime-message)
- [beast Privacy Policy](https://beast-privacy-policy-9md25j.freebuff.site/privacy)
- [beast Terms of Service](https://beast-privacy-policy-9md25j.freebuff.site/terms)
