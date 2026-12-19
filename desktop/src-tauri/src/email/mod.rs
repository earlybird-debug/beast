/* Email in Beast: Rust-owned OAuth 2.0 (Authorization Code + PKCE) for Gmail and Microsoft Graph.
   - Sign-in opens the system browser and receives the redirect on an ephemeral 127.0.0.1 listener.
   - Tokens live only in Windows Credential Manager (remembered accounts) or Rust memory (this session).
     They are never returned to the webview, written to ordinary data files, logged, or put in errors.
   - Optional Google Desktop client secret is stored only in Windows Credential Manager. It is never
     returned to the webview, written to ordinary data files, logged, or put in errors. Microsoft uses
     public client flows and no client secret. Read access is requested first; send access is a separate
     consent step. Drafts are local only, encrypted with Windows DPAPI. Optional cache is DPAPI-encrypted
     under data/email-cache and excluded from Beast's library/hub/snapshot files.
   - Gmail and Graph API calls go directly from this PC to the provider. Beast has no email cloud server. */

mod model;
mod storage;
mod provider_http;
mod oauth;
mod http;
mod mime;
mod gmail;
mod graph;
mod commands;
mod content;
#[cfg(test)]
mod tests;

pub use model::EmailState;
pub use commands::*;
pub use content::*;
