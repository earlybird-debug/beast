use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::sync::oneshot;

use super::model::*;
use super::provider_http::*;

/* ------------------------------------------------------------------ */
/* OAuth PKCE, loopback callback, and tokens                           */
/* ------------------------------------------------------------------ */

pub(super) fn random_url_token(length: usize) -> Result<String, EmailError> {
    Ok(URL_SAFE_NO_PAD.encode(random_bytes(length)?))
}

pub(super) fn pkce_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

pub(super) fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in left.iter().zip(right.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

pub(super) fn scopes_for(provider: &str, send: bool, remember: bool) -> String {
    if provider == "microsoft" {
        let mut parts: Vec<&str> = vec!["User.Read", "Mail.Read"];
        if send {
            parts.push(MS_SCOPE_SEND);
        }
        if remember {
            parts.push("offline_access");
        }
        parts.join(" ")
    } else if send {
        format!("{GOOGLE_SCOPE_READ} {GOOGLE_SCOPE_SEND}")
    } else {
        GOOGLE_SCOPE_READ.to_string()
    }
}

pub(super) fn decode_scope_percent(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        let byte = bytes[index];
        if byte == b'%' && index + 2 < bytes.len() {
            let hex = |value: u8| -> Option<u8> {
                match value {
                    b'0'..=b'9' => Some(value - b'0'),
                    b'a'..=b'f' => Some(value - b'a' + 10),
                    b'A'..=b'F' => Some(value - b'A' + 10),
                    _ => None,
                }
            };
            if let (Some(high), Some(low)) = (hex(bytes[index + 1]), hex(bytes[index + 2])) {
                out.push((high << 4) | low);
                index += 3;
                continue;
            }
        }
        if byte == b'+' {
            out.push(b' ');
        } else {
            out.push(byte);
        }
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub(super) fn scope_has(scope: &str, short_name: &str, full_scope: &str) -> bool {
    let decoded = decode_scope_percent(scope);
    let wanted_full = full_scope.to_ascii_lowercase();
    let wanted_short = short_name.to_ascii_lowercase();
    decoded
        .split(|ch: char| ch.is_whitespace() || ch == ',' || ch == ';')
        .map(|item| item.trim_matches(|ch| ch == '"' || ch == '\''))
        .filter(|item| !item.is_empty())
        .any(|item| {
            let lower = item.to_ascii_lowercase();
            if lower == wanted_full {
                return true;
            }
            let tail = lower.rsplit(['/', ':']).next().unwrap_or(lower.as_str());
            tail == wanted_short
        })
}

pub(super) fn scope_has_read(provider: &str, scope: &str) -> bool {
    if provider == "microsoft" {
        scope_has(scope, "mail.read", "https://graph.microsoft.com/mail.read")
    } else {
        scope_has(scope, "gmail.readonly", "https://www.googleapis.com/auth/gmail.readonly")
    }
}

pub(super) fn scope_has_send(provider: &str, scope: &str) -> bool {
    if provider == "microsoft" {
        scope_has(scope, "mail.send", "https://graph.microsoft.com/mail.send")
    } else {
        scope_has(scope, "gmail.send", "https://www.googleapis.com/auth/gmail.send")
    }
}

pub(super) fn client_id_for(config: &EmailConfig, provider: &str) -> Result<String, EmailError> {
    let value = if provider == "microsoft" {
        clean_microsoft_client_id(config.microsoft_client_id.trim())?
    } else {
        clean_google_client_id(config.google_client_id.trim())?
    };
    if value.is_empty() {
        return Err(EmailError::new(
            "client_not_configured",
            if provider == "microsoft" {
                "Add your Microsoft Entra application (client) ID in Email setup first."
            } else {
                "Add your Google desktop OAuth client ID in Email setup first."
            },
        ));
    }
    Ok(value)
}

pub(super) fn google_client_secret() -> Result<Option<String>, EmailError> {
    match crate::extras::secure_email_google_secret_get() {
        Ok(Some(value)) => {
            let trimmed = value.trim().to_string();
            if trimmed.is_empty() {
                Ok(None)
            } else {
                Ok(Some(trimmed))
            }
        }
        Ok(None) => Ok(None),
        Err(_) => Err(EmailError::new(
            "secure_store",
            "Windows Credential Manager could not read the saved Google client secret. Save it again in Email setup.",
        )),
    }
}

pub(super) fn google_client_secret_present() -> bool {
    matches!(google_client_secret(), Ok(Some(_)))
}

pub(super) fn redirect_uri_for(provider: &str, port: u16) -> String {
    if provider == "microsoft" {
        format!("http://localhost:{port}")
    } else {
        format!("http://127.0.0.1:{port}")
    }
}

pub(super) fn build_authorize_url(
    provider: &str,
    client_id: &str,
    redirect_uri: &str,
    scopes: &str,
    state: &str,
    challenge: &str,
    remember: bool,
) -> Result<String, EmailError> {
    let base = if provider == "microsoft" {
        MS_AUTH_URL
    } else {
        GOOGLE_AUTH_URL
    };
    let mut url = url::Url::parse(base)
        .map_err(|_| EmailError::new("internal", "Could not prepare the sign-in address."))?;
    {
        let mut query = url.query_pairs_mut();
        query
            .append_pair("client_id", client_id)
            .append_pair("response_type", "code")
            .append_pair("redirect_uri", redirect_uri)
            .append_pair("scope", scopes)
            .append_pair("state", state)
            .append_pair("code_challenge", challenge)
            .append_pair("code_challenge_method", "S256");
        if provider == "microsoft" {
            query.append_pair("response_mode", "query");
            query.append_pair("prompt", "select_account");
        } else if remember {
            query.append_pair("access_type", "offline");
            query.append_pair("prompt", "consent");
        } else {
            query.append_pair("prompt", "select_account");
        }
    }
    Ok(url.to_string())
}

pub(super) enum CallbackEvaluation {
    Code(String),
    Denied,
    AuthError,
    InvalidState,
    BadPath,
    BadRequest,
}

pub(super) fn evaluate_callback(target: &str, expected_state: &str) -> CallbackEvaluation {
    let (path, query) = match target.split_once('?') {
        Some((path, query)) => (path, query),
        None => (target, ""),
    };
    if path != "/" && path != "/callback" {
        return CallbackEvaluation::BadPath;
    }
    let params: Vec<(String, String)> = url::form_urlencoded::parse(query.as_bytes())
        .into_owned()
        .collect();
    let get = |key: &str| {
        params
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value.as_str())
    };
    let returned_state = get("state").unwrap_or("");
    if returned_state.is_empty()
        || !constant_time_eq(returned_state.as_bytes(), expected_state.as_bytes())
    {
        return CallbackEvaluation::InvalidState;
    }
    if let Some(error) = get("error") {
        let lowered = error.to_ascii_lowercase();
        if lowered == "access_denied" {
            return CallbackEvaluation::Denied;
        }
        return CallbackEvaluation::AuthError;
    }
    match get("code") {
        Some(code) if !code.is_empty() && code.len() <= 4096 => {
            CallbackEvaluation::Code(code.to_string())
        }
        _ => CallbackEvaluation::BadRequest,
    }
}

pub(super) fn sign_in_denied_error(provider: &str) -> EmailError {
    if provider == "google" {
        EmailError::new(
            "google_access_denied",
            "Google blocked sign-in (403 access_denied). If Google says Beast has not completed verification or is being tested, add the Google account you sign in with under Google Auth Platform → Audience → Test users in the same project as your Client ID, wait a moment, then try connecting again. Testing-mode refresh tokens also expire after 7 days.",
        )
    } else {
        EmailError::new(
            "auth_denied",
            "Sign-in was denied. Your organization may need an administrator to approve Beast, or consent was cancelled. Try again or connect a personal account.",
        )
    }
}

pub(super) fn callback_page(title: &str, text: &str) -> String {
    format!(
        "<h1>{title}</h1><p>{text}</p><p class=\"fine\">Beast never asks for your email password or keeps it in this page. You can close this tab.</p>"
    )
}

pub(super) fn respond(stream: &mut TcpStream, status: u16, title: &str, body_html: &str) {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        405 => "Method Not Allowed",
        _ => "OK",
    };
    let html = format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>{title}</title><style>body{{margin:0;background:#000505;color:#f2ecdf;font:16px/1.65 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh}}main{{max-width:32rem;padding:2rem}}h1{{font-weight:400;font-size:2rem;line-height:1.15;margin:0 0 1rem}}.fine{{color:#8a9998;font-size:13px}}.mark{{display:inline-block;color:#aab7e3;font-size:1.4rem;margin-bottom:1.2rem}}</style></head><body><main><span class=\"mark\">b.</span>{body_html}</main></body></html>"
    );
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
        html.len()
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(html.as_bytes());
    let _ = stream.flush();
}

pub(super) fn wait_for_callback(
    listener: TcpListener,
    expected_state: &str,
    cancel: &Arc<AtomicBool>,
    timeout: Duration,
    provider: &str,
) -> Result<String, EmailError> {
    let provider_label = provider_label(provider);
    let deadline = Instant::now() + timeout;
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(EmailError::new(
                "auth_cancelled",
                "Sign-in was cancelled. No new email account was connected.",
            ));
        }
        if Instant::now() >= deadline {
            return Err(EmailError::new(
                "auth_timeout",
                "Email sign-in timed out. Try connecting again.",
            ));
        }
        match listener.accept() {
            Ok((mut stream, _peer)) => {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
                let mut buffer = [0u8; 8192];
                let read = stream.read(&mut buffer).unwrap_or(0);
                if read == 0 {
                    continue;
                }
                let request = String::from_utf8_lossy(&buffer[..read]);
                let first_line = request.lines().next().unwrap_or("");
                let mut parts = first_line.split_whitespace();
                let method = parts.next().unwrap_or("");
                let target = parts.next().unwrap_or("");
                if method != "GET" {
                    respond(
                        &mut stream,
                        405,
                        "Method not allowed",
                        "<h1>Method not allowed</h1><p>Return to Beast and try connecting again.</p>",
                    );
                    continue;
                }
                match evaluate_callback(target, expected_state) {
                    CallbackEvaluation::Code(code) => {
                        let page = callback_page(
                            &format!("Beast is connected to {provider_label}"),
                            "Your account is connected. Return to Beast to browse your mail.",
                        );
                        respond(&mut stream, 200, "Beast connected", &page);
                        return Ok(code);
                    }
                    CallbackEvaluation::Denied => {
                        let error = sign_in_denied_error(provider);
                        let page = callback_page(
                            "Sign-in was denied",
                            "The provider did not approve access. Return to Beast to see what to check, then try again.",
                        );
                        respond(&mut stream, 200, "Sign-in denied", &page);
                        return Err(error);
                    }
                    CallbackEvaluation::AuthError => {
                        let detail = if provider == "google" {
                            "Google did not complete sign-in. Check that the Gmail API is enabled and that the Client ID is a Desktop app client, then return to Beast and try again."
                        } else {
                            "Microsoft did not complete sign-in. Check that the app registration allows public client flows and that the account is allowed to consent, then return to Beast and try again."
                        };
                        let page = callback_page("Sign-in was not completed", detail);
                        respond(&mut stream, 200, "Sign-in stopped", &page);
                        return Err(EmailError::new("auth_failed", detail));
                    }
                    CallbackEvaluation::InvalidState => {
                        let page = callback_page(
                            "Invalid sign-in response",
                            "This callback did not start in Beast. Return to Beast and try connecting again.",
                        );
                        respond(&mut stream, 400, "Invalid sign-in state", &page);
                    }
                    CallbackEvaluation::BadPath => {
                        respond(
                            &mut stream,
                            404,
                            "Not found",
                            "<h1>Not found</h1><p>This local page is only used for Beast's email sign-in.</p>",
                        );
                    }
                    CallbackEvaluation::BadRequest => {
                        let page = callback_page(
                            "Missing sign-in code",
                            "The provider did not return a sign-in code. Return to Beast and try again.",
                        );
                        respond(&mut stream, 400, "Missing code", &page);
                        return Err(EmailError::new(
                            "auth_failed",
                            "The email provider did not return an authorization code. Try connecting again.",
                        ));
                    }
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(60));
            }
            Err(_) => thread::sleep(Duration::from_millis(60)),
        }
    }
}

pub(super) struct AuthGuard {
    pub(super) busy: Arc<AtomicBool>,
}

impl Drop for AuthGuard {
    fn drop(&mut self) {
        self.busy.store(false, Ordering::SeqCst);
    }
}

pub(super) fn begin_auth(state: &EmailState) -> Result<AuthGuard, EmailError> {
    if state
        .inner
        .auth_busy
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err(EmailError::new(
            "auth_in_progress",
            "Another sign-in is already open. Finish it or cancel it first.",
        ));
    }
    state.inner.cancel_auth.store(false, Ordering::SeqCst);
    Ok(AuthGuard {
        busy: state.inner.auth_busy.clone(),
    })
}

pub(super) struct OAuthOutcome {
    pub(super) email: String,
    pub(super) name: String,
    pub(super) access_token: String,
    pub(super) refresh_token: String,
    pub(super) expires_at_ms: u64,
    pub(super) scope: String,
}


pub(super) fn parse_token_grant(value: &Value) -> Result<(String, Option<String>, u64, String), EmailError> {
    let access = value
        .get("access_token")
        .and_then(Value::as_str)
        .filter(|token| !token.is_empty())
        .ok_or_else(|| {
            EmailError::new(
                "auth_failed",
                "The email provider did not return an access token. Try again.",
            )
        })?
        .to_string();
    let refresh = value
        .get("refresh_token")
        .and_then(Value::as_str)
        .filter(|token| !token.is_empty())
        .map(str::to_string);
    let expires_in = value
        .get("expires_in")
        .and_then(|item| item.as_u64().or_else(|| item.as_str().and_then(|s| s.parse().ok())))
        .unwrap_or(3600)
        .clamp(60, 86_400);
    let scope = value
        .get("scope")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    Ok((access, refresh, expires_in, scope))
}

pub(super) fn token_error(status: reqwest::StatusCode, text: &str, provider: &str, during_exchange: bool) -> EmailError {
    let label = provider_label(provider);
    let value: Value = serde_json::from_str(text).unwrap_or(Value::Null);
    let reason = value.get("error").and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
    let description = value
        .get("error_description")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    let code = status.as_u16();
    if code == 429 {
        return EmailError::new(
            "rate_limited",
            format!("{label} asked Beast to slow down. Wait a moment, then try again."),
        );
    }
    if status.is_server_error() {
        return EmailError::new(
            "provider_unavailable",
            format!("{label} is having trouble right now. Try again in a moment."),
        );
    }
    if description.contains("admin") && (description.contains("consent") || description.contains("approval") || description.contains("aadsts65001")) {
        return EmailError::new(
            "admin_consent",
            format!("Your organization needs an administrator to approve Beast for this {label} account. Ask your administrator, or connect a personal account."),
        );
    }
    if provider == "google"
        && (description.contains("client_secret") || description.contains("client secret"))
    {
        return EmailError::new(
            "invalid_config",
            "Google requires the Desktop app client secret for this client ID. Add or check it under Google Desktop client secret in Email setup, then try again.",
        );
    }
    if provider == "google"
        && (reason == "access_denied"
            || reason == "org_internal"
            || reason == "verification_required"
            || description.contains("verification")
            || description.contains("test user")
            || code == 403)
    {
        return EmailError::new(
            "google_access_denied",
            "Google blocked this sign-in request (403 access_denied). If Google says Beast has not completed verification or is being tested, add the Google account you sign in with under Google Auth Platform → Audience → Test users in the same project as your Client ID, then try again. Also check that the Gmail API is enabled. Testing-mode refresh tokens expire after 7 days.",
        );
    }
    if reason == "invalid_grant" || reason == "access_denied" || reason == "consent_required" || reason == "interaction_required" {
        if during_exchange {
            return EmailError::new(
                "auth_failed",
                format!("{label} rejected the sign-in. The code may have expired or access was denied. Try connecting again."),
            );
        }
        return EmailError::new(
            "session_expired",
            format!("Your {label} session expired or was revoked. Reconnect the account in Email settings."),
        );
    }
    if description.contains("redirect_uri") || reason == "redirect_uri_mismatch" {
        return EmailError::new(
            "invalid_config",
            format!("Check the redirect setting in the provider console for this client ID, then try again."),
        );
    }
    if reason == "invalid_client" || code == 401 || code == 400 {
        if during_exchange {
            let message = if provider == "google" {
                "Google rejected the sign-in request. Check the Google Client ID and Desktop client secret in Email setup, then try again.".to_string()
            } else {
                format!("The provider rejected the sign-in request. Check the client ID in Email setup for {label}, then try again.")
            };
            return EmailError::new("invalid_client", message);
        }
        let message = if provider == "google" {
            "Could not refresh the Gmail session. Check the Google Client ID and Desktop client secret in Email setup, then reconnect the account.".to_string()
        } else {
            format!("Could not refresh the {label} session. Check the client ID in Email setup, then reconnect the account.")
        };
        return EmailError::new("invalid_client", message);
    }
    if code == 403 {
        return EmailError::new(
            "permission_denied",
            format!("{label} did not allow that sign-in or token request. Check the account's consent settings or ask your administrator."),
        );
    }
    if during_exchange {
        EmailError::new("auth_failed", format!("{label} could not finish sign-in. Try again."))
    } else {
        EmailError::new("auth_failed", format!("{label} could not refresh the session. Reconnect the account in Email settings."))
    }
}

pub(super) async fn post_form_token(
    client: &reqwest::Client,
    url: &str,
    form: &str,
    provider: &str,
    during_exchange: bool,
) -> Result<Value, EmailError> {
    let response = client
        .post(url)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .header("Accept", "application/json")
        .body(form.to_string())
        .send()
        .await
        .map_err(|_| {
            EmailError::new(
                "network",
                format!("Could not reach {}. Check your internet connection and try again.", provider_label(provider)),
            )
        })?;
    let status = response.status();
    let network = format!(
        "Could not reach {}. Check your internet connection and try again.",
        provider_label(provider)
    );
    let bytes = read_limited_response(
        response,
        2 * 1024 * 1024,
        "provider_response",
        "The provider returned a response Beast could not read.",
        &network,
    )
    .await?;
    let text = String::from_utf8_lossy(&bytes);
    if !status.is_success() {
        return Err(token_error(status, &text, provider, during_exchange));
    }
    serde_json::from_str(&text)
        .map_err(|_| EmailError::new("provider_response", "The provider returned a response Beast could not read."))
}

pub(super) fn token_exchange_form(
    provider: &str,
    client_id: &str,
    redirect_uri: &str,
    verifier: &str,
    code: &str,
    client_secret: Option<&str>,
) -> String {
    let mut serializer = url::form_urlencoded::Serializer::new(String::new());
    serializer
        .append_pair("grant_type", "authorization_code")
        .append_pair("code", code)
        .append_pair("redirect_uri", redirect_uri)
        .append_pair("client_id", client_id)
        .append_pair("code_verifier", verifier);
    if provider == "google" {
        if let Some(secret) = client_secret.map(str::trim).filter(|value| !value.is_empty()) {
            serializer.append_pair("client_secret", secret);
        }
    }
    serializer.finish()
}

pub(super) fn refresh_token_form(
    provider: &str,
    client_id: &str,
    refresh_token: &str,
    client_secret: Option<&str>,
) -> String {
    let mut serializer = url::form_urlencoded::Serializer::new(String::new());
    serializer
        .append_pair("grant_type", "refresh_token")
        .append_pair("refresh_token", refresh_token)
        .append_pair("client_id", client_id);
    if provider == "google" {
        if let Some(secret) = client_secret.map(str::trim).filter(|value| !value.is_empty()) {
            serializer.append_pair("client_secret", secret);
        }
    }
    serializer.finish()
}

pub(super) async fn exchange_code(
    state: &EmailState,
    provider: &str,
    client_id: &str,
    redirect_uri: &str,
    verifier: &str,
    code: &str,
    client_secret: Option<&str>,
) -> Result<(String, Option<String>, u64, String), EmailError> {
    let client = http_client(state)?;
    let token_url = if provider == "microsoft" { MS_TOKEN_URL } else { GOOGLE_TOKEN_URL };
    let form = token_exchange_form(provider, client_id, redirect_uri, verifier, code, client_secret);
    let value = post_form_token(&client, token_url, &form, provider, true).await?;
    parse_token_grant(&value)
}

async fn read_profile_bytes(response: reqwest::Response, label: &str) -> Result<Vec<u8>, EmailError> {
    let network = format!("Could not reach {label}. Check your internet connection and try again.");
    let too_large = format!("{label} returned an account profile Beast could not read.");
    read_limited_response(response, 2 * 1024 * 1024, "provider_response", &too_large, &network).await
}

pub(super) async fn fetch_profile(
    state: &EmailState,
    provider: &str,
    access_token: &str,
) -> Result<(String, String), EmailError> {
    let client = http_client(state)?;
    let label = provider_label(provider);
    if provider == "microsoft" {
        let url = format!("{MS_GRAPH_API}/me?$select=id,displayName,mail,userPrincipalName");
        let response = client
            .get(&url)
            .bearer_auth(access_token)
            .header("Accept", "application/json")
            .send()
            .await
            .map_err(|_| EmailError::new("network", "Could not reach Outlook. Check your internet connection and try again."))?;
        let status = response.status();
        let bytes = read_profile_bytes(response, label).await?;
        if !status.is_success() {
            if status.as_u16() == 403 || status.as_u16() == 401 {
                return Err(EmailError::new(
                    "permission_denied",
                    "Outlook did not let Beast read the account profile. Check that User.Read and Mail.Read are allowed for this account, then connect again.",
                ));
            }
            return Err(api_error_bytes(provider, status, &bytes, None));
        }
        let value: Value = serde_json::from_slice(&bytes)
            .map_err(|_| EmailError::new("provider_response", "Outlook returned an account profile Beast could not read."))?;
        let email = value
            .get("mail")
            .and_then(Value::as_str)
            .filter(|text| !text.trim().is_empty())
            .or_else(|| value.get("userPrincipalName").and_then(Value::as_str))
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .ok_or_else(|| EmailError::new("profile_failed", "Outlook did not return the account email address."))?;
        let name = value
            .get("displayName")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .unwrap_or_else(|| email.split('@').next().unwrap_or(email))
            .to_string();
        return Ok((email.to_string(), name));
    }

    let response = client
        .get(GOOGLE_USERINFO_URL)
        .bearer_auth(access_token)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|_| EmailError::new("network", "Could not reach Gmail. Check your internet connection and try again."))?;
    let status = response.status();
    let bytes = read_profile_bytes(response, label).await?;
    if status.is_success() {
        if let Ok(value) = serde_json::from_slice::<Value>(&bytes) {
            let email = value
                .get("email")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|text| !text.is_empty());
            if let Some(email) = email {
                let name = value
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|text| !text.is_empty())
                    .unwrap_or_else(|| email.split('@').next().unwrap_or(email))
                    .to_string();
                return Ok((email.to_string(), name));
            }
        }
    } else if status.as_u16() == 401 || status.as_u16() == 403 {
        return Err(EmailError::new(
            "permission_denied",
            "Gmail did not let Beast read the account profile. Check the sign-in permissions, then connect again.",
        ));
    }

    let profile_url = format!("{GOOGLE_GMAIL_API}/profile");
    let response = client
        .get(&profile_url)
        .bearer_auth(access_token)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|_| EmailError::new("network", "Could not reach Gmail. Check your internet connection and try again."))?;
    let status = response.status();
    let bytes = read_profile_bytes(response, label).await?;
    if !status.is_success() {
        if status.as_u16() == 403 || status.as_u16() == 401 {
            return Err(EmailError::new(
                "permission_denied",
                "Gmail did not let Beast read the account profile. Check that Gmail read access was approved, then connect again.",
            ));
        }
        return Err(api_error_bytes(provider, status, &bytes, None));
    }
    let value: Value = serde_json::from_slice(&bytes)
        .map_err(|_| EmailError::new("provider_response", "Gmail returned an account profile Beast could not read."))?;
    let email = value
        .get("emailAddress")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .ok_or_else(|| EmailError::new("profile_failed", "Gmail did not return the account email address."))?;
    let name = email.split('@').next().unwrap_or(email).to_string();
    Ok((email.to_string(), name))
}

pub(super) async fn run_oauth(
    state: &EmailState,
    provider: &str,
    client_id: &str,
    scopes: &str,
    remember: bool,
) -> Result<OAuthOutcome, EmailError> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|_| {
        EmailError::new(
            "port_unavailable",
            "Windows could not open a local sign-in listener. Close other apps and try again.",
        )
    })?;
    let port = listener
        .local_addr()
        .map_err(|_| EmailError::new("internal", "Could not read the local sign-in port."))?
        .port();
    listener
        .set_nonblocking(true)
        .map_err(|_| EmailError::new("internal", "Could not prepare the local sign-in listener."))?;
    let state_token = random_url_token(24)?;
    let verifier = random_url_token(64)?;
    let challenge = pkce_challenge(&verifier);
    let redirect_uri = redirect_uri_for(provider, port);
    let auth_url = build_authorize_url(
        provider,
        client_id,
        &redirect_uri,
        scopes,
        &state_token,
        &challenge,
        remember,
    )?;
    let cancel = state.inner.cancel_auth.clone();
    cancel.store(false, Ordering::SeqCst);
    let expected_state = state_token.clone();
    let cancel_thread = cancel.clone();
    let provider_for_callback = provider.to_string();
    let (sender, receiver) = oneshot::channel::<Result<String, EmailError>>();
    thread::spawn(move || {
        let result = wait_for_callback(listener, &expected_state, &cancel_thread, AUTH_TIMEOUT, &provider_for_callback);
        let _ = sender.send(result);
    });
    crate::extras::open_external_url(&auth_url).map_err(|_| {
        EmailError::new(
            "browser_open",
            "Could not open your system browser for email sign-in. Check that a default browser is set, then try again.",
        )
    })?;
    let code = match tokio::time::timeout(Duration::from_secs(310), receiver).await {
        Ok(Ok(Ok(code))) => code,
        Ok(Ok(Err(error))) => return Err(error),
        Ok(Err(_)) => {
            return Err(EmailError::new(
                "auth_cancelled",
                "Email sign-in was cancelled. No new account was connected.",
            ))
        }
        Err(_) => {
            return Err(EmailError::new(
                "auth_timeout",
                "Email sign-in timed out. Try connecting again.",
            ))
        }
    };
    let client_secret = if provider == "google" {
        google_client_secret()?
    } else {
        None
    };
    let (access, refresh, expires_in, granted_scope) = exchange_code(
        state,
        provider,
        client_id,
        &redirect_uri,
        &verifier,
        &code,
        client_secret.as_deref(),
    )
    .await?;
    let (email, name) = fetch_profile(state, provider, &access).await?;
    Ok(OAuthOutcome {
        email,
        name,
        access_token: access,
        refresh_token: refresh.unwrap_or_default(),
        expires_at_ms: now_ms().saturating_add(expires_in.saturating_mul(1000)),
        scope: if granted_scope.trim().is_empty() {
            scopes.to_string()
        } else {
            granted_scope
        },
    })
}

pub(super) fn tokens_for(state: &EmailState, account: &AccountRecord) -> Result<Option<StoredTokens>, EmailError> {
    if let Some(tokens) = lock_tokens(state)?.get(&account.id).cloned() {
        return Ok(Some(tokens));
    }
    if !account.remembered {
        return Ok(None);
    }
    let raw = crate::extras::secure_email_token_get(&account.id).map_err(|_| {
        EmailError::new(
            "secure_store",
            "Windows Credential Manager could not read the saved email connection.",
        )
    })?;
    let Some(raw) = raw else {
        return Ok(None);
    };
    let Ok(tokens) = serde_json::from_str::<StoredTokens>(&raw) else {
        let _ = crate::extras::secure_email_token_delete(&account.id);
        return Ok(None);
    };
    lock_tokens(state)?.insert(account.id.clone(), tokens.clone());
    Ok(Some(tokens))
}

pub(super) fn store_tokens(
    state: &EmailState,
    account: &AccountRecord,
    tokens: StoredTokens,
) -> Result<(), EmailError> {
    if account.remembered {
        let raw = serde_json::to_string(&tokens)
            .map_err(|_| EmailError::new("secure_store", "Could not prepare the email connection."))?;
        crate::extras::secure_email_token_set(&account.id, &raw).map_err(|_| {
            EmailError::new(
                "secure_store",
                "Windows Credential Manager could not save the email connection.",
            )
        })?;
    }
    lock_tokens(state)?.insert(account.id.clone(), tokens);
    Ok(())
}

pub(super) fn delete_tokens(state: &EmailState, account_id: &str, remembered: bool) -> Result<(), EmailError> {
    lock_tokens(state)?.remove(account_id);
    if remembered {
        crate::extras::secure_email_token_delete(account_id).map_err(|_| {
            EmailError::new(
                "secure_store",
                "Windows Credential Manager could not remove the saved email connection.",
            )
        })?;
    }
    Ok(())
}

pub(super) fn set_needs_reconnect(state: &EmailState, dir: &Path, account_id: &str, value: bool) {
    if let Ok(mut account) = find_account(state, dir, account_id) {
        if account.needs_reconnect != value {
            account.needs_reconnect = value;
            account.updated_at = now_iso();
            let _ = update_account(state, dir, account);
        }
    }
}

pub(super) async fn ensure_access_token(
    state: &EmailState,
    dir: &Path,
    account_id: &str,
    stale_token: Option<&str>,
) -> Result<String, EmailError> {
    let account = find_account(state, dir, account_id)?;
    let label = provider_label(&account.provider);
    let mut tokens = tokens_for(state, &account)?.ok_or_else(|| {
        set_needs_reconnect(state, dir, &account.id, true);
        EmailError::new(
            "session_expired",
            format!("Your {label} session ended. Reconnect the account in Email settings."),
        )
    })?;
    if stale_token.is_none()
        && !tokens.access_token.is_empty()
        && tokens.expires_at_ms > now_ms().saturating_add(60_000)
    {
        return Ok(tokens.access_token);
    }
    let _refresh_guard = state.inner.refresh_lock.lock().await;
    if let Some(latest) = tokens_for(state, &account)? {
        tokens = latest;
    } else {
        set_needs_reconnect(state, dir, &account.id, true);
        return Err(EmailError::new(
            "session_expired",
            format!("Your {label} session ended. Reconnect the account in Email settings."),
        ));
    }
    if let Some(stale) = stale_token {
        if tokens.access_token != stale
            && !tokens.access_token.is_empty()
            && tokens.expires_at_ms > now_ms().saturating_add(60_000)
        {
            return Ok(tokens.access_token);
        }
    } else if !tokens.access_token.is_empty()
        && tokens.expires_at_ms > now_ms().saturating_add(60_000)
    {
        return Ok(tokens.access_token);
    }
    if tokens.refresh_token.is_empty() {
        set_needs_reconnect(state, dir, &account.id, true);
        lock_tokens(state)?.remove(&account.id);
        if account.remembered {
            let _ = crate::extras::secure_email_token_delete(&account.id);
        }
        return Err(EmailError::new(
            "session_expired",
            format!("Your {label} session ended. Reconnect the account in Email settings."),
        ));
    }
    let config = load_config(dir);
    let client_id = client_id_for(&config, &account.provider)?;
    let client_secret = if account.provider == "google" {
        google_client_secret()?
    } else {
        None
    };
    let client = http_client(state)?;
    let token_url = if account.provider == "microsoft" {
        MS_TOKEN_URL
    } else {
        GOOGLE_TOKEN_URL
    };
    let form = refresh_token_form(
        &account.provider,
        &client_id,
        &tokens.refresh_token,
        client_secret.as_deref(),
    );
    let result = post_form_token(&client, token_url, &form, &account.provider, false).await;
    let value = match result {
        Ok(value) => value,
        Err(error) => {
            if error.code == "session_expired" {
                set_needs_reconnect(state, dir, &account.id, true);
                lock_tokens(state)?.remove(&account.id);
                if account.remembered {
                    let _ = crate::extras::secure_email_token_delete(&account.id);
                }
            }
            return Err(error);
        }
    };
    let (access, refresh, expires_in, scope) = parse_token_grant(&value)?;
    let next = StoredTokens {
        access_token: access.clone(),
        refresh_token: refresh
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| tokens.refresh_token.clone()),
        expires_at_ms: now_ms().saturating_add(expires_in.saturating_mul(1000)),
        scope: if scope.trim().is_empty() { tokens.scope } else { scope },
    };
    store_tokens(state, &account, next)?;
    Ok(access)
}
