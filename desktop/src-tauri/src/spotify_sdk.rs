/* Spotify in Beast: Rust-owned OAuth (Authorization Code + PKCE) and allowlisted Web API proxy.
   - The Client ID comes from non-secret Beast settings. No Client Secret is used or accepted.
   - The refresh token lives only in Windows Credential Manager under beast:spotify-auth and is never
     returned to the webview or logged. A short-lived access token is kept in memory and handed to the
     page only at runtime for the Web Playback SDK's getOAuthToken callback.
   - Sign-in opens Spotify's official page in the system browser and listens on loopback
     127.0.0.1:43879/callback for the PKCE redirect. The listener answers one matching callback and exits.
   - All Web API calls go through this module's allowlist. The page cannot request arbitrary URLs. */

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, Once};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD}, Engine as _};
use reqwest::redirect::Policy;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::sync::{oneshot, Mutex as AsyncMutex};

pub const AUTH_SECRET_NAME: &str = "spotify-auth";
pub const REDIRECT_URI: &str = "http://127.0.0.1:43879/callback";
const REDIRECT_PORT: u16 = 43879;
const TOKEN_URL: &str = "https://accounts.spotify.com/api/token";
const AUTHORIZE_URL: &str = "https://accounts.spotify.com/authorize";
const SCOPES: [&str; 13] = [
    "streaming",
    "user-read-playback-state",
    "user-modify-playback-state",
    "user-read-email",
    "user-read-private",
    "playlist-read-private",
    "playlist-read-collaborative",
    "user-library-read",
    "user-follow-read",
    "user-library-modify",
    "playlist-modify-public",
    "playlist-modify-private",
    "ugc-image-upload",
];
const CALLBACK_TIMEOUT: Duration = Duration::from_secs(300);
const MAX_COVER_BASE64_BYTES: usize = 256 * 1024;

fn platform_supported() -> bool {
    cfg!(all(target_os = "windows", target_arch = "x86_64"))
}

fn platform_label() -> String {
    format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn scopes_string() -> String {
    SCOPES.join(" ")
}

fn has_required_scopes(scope: &str) -> bool {
    let granted: Vec<&str> = scope.split_whitespace().collect();
    SCOPES.iter().all(|required| granted.contains(required))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SdkError {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after: Option<u64>,
}

impl SdkError {
    fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            retry_after: None,
        }
    }

    fn with_retry(code: &str, message: impl Into<String>, retry_after: Option<u64>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            retry_after,
        }
    }
}

impl std::fmt::Display for SdkError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for SdkError {}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredAuth {
    refresh_token: String,
    client_id: String,
    #[serde(default)]
    scope: String,
}

struct TokenGrant {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: u64,
    scope: String,
}

struct SdkInner {
    has_refresh: Option<bool>,
    access_token: Option<String>,
    access_expires_at_ms: u64,
    auth_phase: String,
    auth_message: String,
    auth_generation: u64,
    cancel_auth: Arc<AtomicBool>,
    client: Option<reqwest::Client>,
}

impl SdkInner {
    fn initial() -> Self {
        Self {
            has_refresh: None,
            access_token: None,
            access_expires_at_ms: 0,
            auth_phase: "idle".to_string(),
            auth_message: String::new(),
            auth_generation: 0,
            cancel_auth: Arc::new(AtomicBool::new(false)),
            client: None,
        }
    }
}

#[derive(Clone)]
pub struct SpotifySdkState {
    inner: Arc<Mutex<SdkInner>>,
    refresh_lock: Arc<AsyncMutex<()>>,
}

impl SpotifySdkState {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(SdkInner::initial())),
            refresh_lock: Arc::new(AsyncMutex::new(())),
        }
    }

    fn lock(&self) -> Result<MutexGuard<'_, SdkInner>, SdkError> {
        self.inner
            .lock()
            .map_err(|_| SdkError::new("state_unavailable", "Spotify session state is unavailable. Try again."))
    }

    fn http_client(&self) -> Result<reqwest::Client, SdkError> {
        let mut inner = self.lock()?;
        if let Some(client) = &inner.client {
            return Ok(client.clone());
        }
        static TLS_INIT: Once = Once::new();
        TLS_INIT.call_once(|| {
            #[allow(deprecated)]
            let _ = rustls::crypto::ring::default_provider().install_default();
        });
        let client = reqwest::Client::builder()
            .user_agent(format!("Beast/{} (Windows; Tauri)", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(25))
            .redirect(Policy::none())
            .build()
            .map_err(|_| SdkError::new("network", "Could not prepare a secure connection to Spotify."))?;
        inner.client = Some(client.clone());
        Ok(client)
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SdkStatus {
    supported: bool,
    platform: String,
    redirect_uri: String,
    authorized: bool,
    auth_phase: String,
    auth_message: String,
    scopes: String,
}

/* ------------------------------------------------------------------ */
/* PKCE, credentials, and token handling                               */
/* ------------------------------------------------------------------ */

fn random_url_token(byte_len: usize) -> Result<String, SdkError> {
    let mut bytes = vec![0u8; byte_len];
    getrandom::fill(&mut bytes).map_err(|_| {
        SdkError::new(
            "random_unavailable",
            "Windows could not generate a secure sign-in value. Try again.",
        )
    })?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn pkce_challenge(verifier: &str) -> String {
    let digest = Sha256::digest(verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

fn generate_pkce() -> Result<(String, String), SdkError> {
    let verifier = random_url_token(64)?;
    let challenge = pkce_challenge(&verifier);
    Ok((verifier, challenge))
}

fn validate_client_id(raw: &str) -> Result<String, SdkError> {
    let value = raw.trim();
    if value.len() == 32 && value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Ok(value.to_ascii_lowercase())
    } else {
        Err(SdkError::new(
            "invalid_client_id",
            "Enter the 32-character Client ID from your Spotify Developer app. Do not enter a Client Secret or password.",
        ))
    }
}

fn validate_spotify_id(raw: &str) -> Result<String, SdkError> {
    let value = raw.trim();
    if value.len() == 22 && value.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
        Ok(value.to_string())
    } else {
        Err(SdkError::new("invalid_id", "That Spotify item ID is not valid."))
    }
}

fn parse_spotify_uri(raw: &str, allowed_kinds: &[&str]) -> Result<String, SdkError> {
    let value = raw.trim();
    let mut parts = value.split(':');
    if parts.next() != Some("spotify") {
        return Err(SdkError::new("invalid_uri", "That Spotify item address is not valid."));
    }
    let kind = parts.next().unwrap_or("");
    if !allowed_kinds.contains(&kind) {
        return Err(SdkError::new("invalid_uri", "That Spotify item type cannot be played here."));
    }
    let id = validate_spotify_id(parts.next().unwrap_or(""))?;
    if parts.next().is_some() {
        return Err(SdkError::new("invalid_uri", "That Spotify item address is not valid."));
    }
    Ok(format!("spotify:{kind}:{id}"))
}

fn validate_playlist_cover(raw: &str) -> Result<String, SdkError> {
    let value = raw.trim();
    if value.is_empty() || value.starts_with("data:") {
        return Err(SdkError::new(
            "invalid_cover",
            "Choose a JPEG cover image first.",
        ));
    }
    if value.len() > MAX_COVER_BASE64_BYTES {
        return Err(SdkError::new(
            "invalid_cover",
            "That cover image is too large. Spotify accepts cover payloads up to 256 KB.",
        ));
    }
    let bytes = STANDARD.decode(value).map_err(|_| {
        SdkError::new("invalid_cover", "That cover image is not valid base64 JPEG data.")
    })?;
    if bytes.len() < 3 || bytes[0] != 0xFF || bytes[1] != 0xD8 || bytes[2] != 0xFF {
        return Err(SdkError::new(
            "invalid_cover",
            "Spotify playlist covers must be JPEG images.",
        ));
    }
    Ok(value.to_string())
}

// Spotify returns HTTP 200 for an empty description but keeps the old text.
// A zero-width space clears it; playlist GETs normalize that marker back to empty.
const CLEARED_PLAYLIST_DESCRIPTION: &str = "\u{200b}";

fn is_zero_width_marker(ch: char) -> bool {
    matches!(ch, '\u{200b}' | '\u{200c}' | '\u{200d}' | '\u{2060}' | '\u{feff}')
}

fn normalize_playlist_description(value: String) -> String {
    if value.chars().all(is_zero_width_marker) {
        String::new()
    } else {
        value
    }
}

fn playlist_update_fields(params: &Value) -> Result<(String, Option<String>), SdkError> {
    let name = param_str(params, "name").unwrap_or("").trim();
    if name.is_empty() || name.chars().count() > 100 {
        return Err(SdkError::new(
            "invalid_params",
            "Playlist name must be 1 to 100 characters.",
        ));
    }
    let description = match params.get("description") {
        Some(Value::String(raw)) => {
            let value = raw.trim();
            if value.chars().count() > 300 {
                return Err(SdkError::new(
                    "invalid_params",
                    "Playlist description must be 300 characters or less.",
                ));
            }
            let value = if value.is_empty() {
                CLEARED_PLAYLIST_DESCRIPTION.to_string()
            } else {
                value.to_string()
            };
            Some(value)
        }
        Some(Value::Null) | None => None,
        _ => {
            return Err(SdkError::new(
                "invalid_params",
                "Playlist description must be text.",
            ))
        }
    };
    Ok((name.to_string(), description))
}

fn validate_device_id(raw: &str) -> Result<String, SdkError> {
    let value = raw.trim();
    if (8..=128).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        Ok(value.to_string())
    } else {
        Err(SdkError::new(
            "device_unavailable",
            "Beast's Spotify player is not ready yet. Wait for it to reconnect, then try again.",
        ))
    }
}

fn read_stored_auth() -> Result<Option<StoredAuth>, SdkError> {
    match crate::extras::secure_get(AUTH_SECRET_NAME) {
        Ok(Some(raw)) => {
            let parsed: StoredAuth = match serde_json::from_str(&raw) {
                Ok(value) => value,
                Err(_) => {
                    let _ = crate::extras::secure_delete(AUTH_SECRET_NAME);
                    return Ok(None);
                }
            };
            if parsed.refresh_token.trim().is_empty()
                || validate_client_id(&parsed.client_id).is_err()
                || !has_required_scopes(&parsed.scope)
            {
                // Do not leave an unusable or under-scoped refresh token behind after
                // treating the stored authorization as disconnected.
                let _ = crate::extras::secure_delete(AUTH_SECRET_NAME);
                return Ok(None);
            }
            Ok(Some(parsed))
        }
        Ok(None) => Ok(None),
        Err(_) => Err(SdkError::new(
            "secure_store",
            "Could not read Spotify authorization from Windows Credential Manager.",
        )),
    }
}

fn build_authorize_url(
    client_id: &str,
    redirect_uri: &str,
    state: &str,
    challenge: &str,
) -> Result<String, SdkError> {
    let mut url = url::Url::parse(AUTHORIZE_URL)
        .map_err(|_| SdkError::new("internal", "Could not prepare Spotify sign-in."))?;
    url.query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", client_id)
        .append_pair("scope", &scopes_string())
        .append_pair("redirect_uri", redirect_uri)
        .append_pair("state", state)
        .append_pair("code_challenge_method", "S256")
        .append_pair("code_challenge", challenge)
        .append_pair("show_dialog", "false");
    Ok(url.to_string())
}

fn merge_refresh_grant(stored: &mut StoredAuth, grant: &TokenGrant) -> bool {
    let mut changed = false;
    if let Some(new_refresh) = grant.refresh_token.as_deref() {
        if !new_refresh.is_empty() && new_refresh != stored.refresh_token {
            stored.refresh_token = new_refresh.to_string();
            changed = true;
        }
    }
    if !grant.scope.is_empty() && grant.scope != stored.scope {
        stored.scope = grant.scope.clone();
        changed = true;
    }
    changed
}

fn persist_refreshed_auth(
    stored: &StoredAuth,
    save: impl FnOnce(&str, &str) -> Result<(), String>,
) -> Result<(), SdkError> {
    let serialized = serde_json::to_string(stored).map_err(|_| {
        SdkError::new(
            "secure_store",
            "Windows Credential Manager could not save the refreshed Spotify authorization.",
        )
    })?;
    save(AUTH_SECRET_NAME, &serialized).map_err(|_| {
        SdkError::new(
            "secure_store",
            "Windows Credential Manager could not save the refreshed Spotify authorization.",
        )
    })
}

fn parse_token_grant(value: &Value) -> Result<TokenGrant, SdkError> {
    let access_token = value
        .get("access_token")
        .and_then(Value::as_str)
        .filter(|token| !token.is_empty())
        .ok_or_else(|| SdkError::new("auth_failed", "Spotify did not return an access token."))?
        .to_string();
    let refresh_token = value
        .get("refresh_token")
        .and_then(Value::as_str)
        .filter(|token| !token.is_empty())
        .map(str::to_string);
    let expires_in = value
        .get("expires_in")
        .and_then(Value::as_u64)
        .unwrap_or(3600)
        .clamp(60, 86_400);
    let scope = value
        .get("scope")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    Ok(TokenGrant {
        access_token,
        refresh_token,
        expires_in,
        scope,
    })
}

fn token_error(
    status: reqwest::StatusCode,
    retry_after: Option<u64>,
    text: &str,
    during_exchange: bool,
) -> SdkError {
    let value: Value = serde_json::from_str(text).unwrap_or(Value::Null);
    let reason = value.get("error").and_then(Value::as_str).unwrap_or("");
    let code = status.as_u16();
    if code == 429 {
        return SdkError::with_retry(
            "rate_limited",
            "Spotify asked Beast to slow down. Wait a moment, then try again.",
            retry_after,
        );
    }
    if status.is_server_error() {
        return SdkError::new(
            "spotify_unavailable",
            "Spotify is having trouble right now. Try again in a moment.",
        );
    }
    if during_exchange {
        if reason == "invalid_grant" || code == 400 || code == 401 {
            return SdkError::new(
                "auth_failed",
                "Spotify rejected the sign-in. The sign-in code may have expired; try connecting again.",
            );
        }
        return SdkError::new("auth_failed", "Spotify could not finish sign-in. Try again.");
    }
    if reason == "invalid_grant" {
        return SdkError::new(
            "auth_revoked",
            "Spotify access expired or was revoked. Connect your Spotify account again in Beast.",
        );
    }
    if reason == "invalid_client" || code == 400 || code == 401 {
        return SdkError::new(
            "auth_failed",
            "Spotify could not refresh the session. Check the Client ID in Setup, then try again.",
        );
    }
    SdkError::new("auth_failed", "Spotify could not refresh the session. Try again.")
}

fn parse_retry_after(response: &reqwest::Response) -> Option<u64> {
    response
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|text| text.trim().parse::<u64>().ok())
        .map(|seconds| seconds.clamp(1, 3600))
}

fn build_status(state: &SpotifySdkState) -> Result<SdkStatus, SdkError> {
    let mut inner = state.lock()?;
    if inner.has_refresh.is_none() {
        inner.has_refresh = Some(read_stored_auth()?.is_some());
    }
    Ok(SdkStatus {
        supported: platform_supported(),
        platform: platform_label(),
        redirect_uri: REDIRECT_URI.to_string(),
        authorized: inner.has_refresh == Some(true),
        auth_phase: inner.auth_phase.clone(),
        auth_message: inner.auth_message.clone(),
        scopes: scopes_string(),
    })
}

fn update_phase(state: &SpotifySdkState, generation: u64, phase: &str, message: &str) {
    if let Ok(mut inner) = state.lock() {
        if inner.auth_generation == generation {
            inner.auth_phase = phase.to_string();
            inner.auth_message = message.to_string();
        }
    }
}

async fn exchange_code(
    state: &SpotifySdkState,
    client_id: &str,
    verifier: &str,
    code: &str,
) -> Result<(TokenGrant, StoredAuth), SdkError> {
    let client = state.http_client()?;
    let body = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("grant_type", "authorization_code")
        .append_pair("code", code)
        .append_pair("redirect_uri", REDIRECT_URI)
        .append_pair("client_id", client_id)
        .append_pair("code_verifier", verifier)
        .finish();
    let response = client
        .post(TOKEN_URL)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .header("Accept", "application/json")
        .body(body)
        .send()
        .await
        .map_err(|_| {
            SdkError::new(
                "network",
                "Could not reach Spotify to finish sign-in. Check your connection and try again.",
            )
        })?;
    let status = response.status();
    let retry_after = parse_retry_after(&response);
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(token_error(status, retry_after, &text, true));
    }
    let parsed: Value = serde_json::from_str(&text).map_err(|_| {
        SdkError::new(
            "auth_failed",
            "Spotify returned an unexpected sign-in response. Try again.",
        )
    })?;
    let grant = parse_token_grant(&parsed)?;
    let refresh_token = grant.refresh_token.clone().ok_or_else(|| {
        SdkError::new(
            "auth_failed",
            "Spotify did not return a refresh token. Remove Beast's app access in Spotify and connect again.",
        )
    })?;
    let stored = StoredAuth {
        refresh_token,
        client_id: client_id.to_string(),
        scope: grant.scope.clone(),
    };
    Ok((grant, stored))
}

async fn acquire_token(state: &SpotifySdkState, force: bool) -> Result<String, SdkError> {
    if !platform_supported() {
        return Err(SdkError::new(
            "unsupported",
            "Spotify in Beast is supported only in the Windows x64 desktop app.",
        ));
    }
    if !force {
        let inner = state.lock()?;
        if let Some(token) = &inner.access_token {
            if inner.access_expires_at_ms > now_ms().saturating_add(60_000) {
                return Ok(token.clone());
            }
        }
    }
    let _guard = state.refresh_lock.lock().await;
    if !force {
        let inner = state.lock()?;
        if let Some(token) = &inner.access_token {
            if inner.access_expires_at_ms > now_ms().saturating_add(60_000) {
                return Ok(token.clone());
            }
        }
    }

    let mut stored = match read_stored_auth()? {
        Some(value) => value,
        None => {
            let mut inner = state.lock()?;
            inner.has_refresh = Some(false);
            inner.access_token = None;
            inner.access_expires_at_ms = 0;
            if inner.auth_phase == "authorized" {
                inner.auth_phase = "idle".to_string();
                inner.auth_message.clear();
            }
            return Err(SdkError::new(
                "auth_required",
                "Connect your Spotify account in Beast to continue.",
            ));
        }
    };

    let client = state.http_client()?;
    let body = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("grant_type", "refresh_token")
        .append_pair("refresh_token", &stored.refresh_token)
        .append_pair("client_id", &stored.client_id)
        .finish();
    let response = client
        .post(TOKEN_URL)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .header("Accept", "application/json")
        .body(body)
        .send()
        .await
        .map_err(|_| {
            SdkError::new(
                "network",
                "Could not reach Spotify. Check your connection and try again.",
            )
        })?;
    let status = response.status();
    let retry_after = parse_retry_after(&response);
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        let error = token_error(status, retry_after, &text, false);
        if error.code == "auth_revoked" {
            let _ = crate::extras::secure_delete(AUTH_SECRET_NAME);
            if let Ok(mut inner) = state.lock() {
                inner.access_token = None;
                inner.access_expires_at_ms = 0;
                inner.has_refresh = Some(false);
                inner.auth_phase = "revoked".to_string();
                inner.auth_message = error.message.clone();
            }
        }
        return Err(error);
    }
    let parsed: Value = serde_json::from_str(&text).map_err(|_| {
        SdkError::new(
            "spotify_response",
            "Spotify returned an unexpected token response. Try again.",
        )
    })?;
    let grant = parse_token_grant(&parsed)?;
    if merge_refresh_grant(&mut stored, &grant) {
        persist_refreshed_auth(&stored, crate::extras::secure_set)?;
    }
    let expires_at_ms = now_ms().saturating_add(grant.expires_in.saturating_mul(1000));
    {
        let mut inner = state.lock()?;
        inner.access_token = Some(grant.access_token.clone());
        inner.access_expires_at_ms = expires_at_ms;
        inner.has_refresh = Some(true);
        if inner.auth_phase == "revoked" || inner.auth_phase == "error" {
            inner.auth_phase = "authorized".to_string();
            inner.auth_message.clear();
        }
    }
    Ok(grant.access_token)
}

/* ------------------------------------------------------------------ */
/* Loopback redirect listener                                          */
/* ------------------------------------------------------------------ */

fn bind_callback_listener() -> Result<TcpListener, SdkError> {
    let addr = SocketAddr::from(([127, 0, 0, 1], REDIRECT_PORT));
    let deadline = Instant::now() + Duration::from_millis(1800);
    loop {
        match TcpListener::bind(addr) {
            Ok(listener) => {
                let _ = listener.set_nonblocking(true);
                return Ok(listener);
            }
            Err(_) if Instant::now() < deadline => thread::sleep(Duration::from_millis(60)),
            Err(_) => {
                return Err(SdkError::new(
                    "port_in_use",
                    "Port 43879 is already in use by another app. Close it, then try connecting again.",
                ))
            }
        }
    }
}

fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in left.iter().zip(right.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

fn callback_page(title: &str, text: &str) -> String {
    format!(
        "<h1>{title}</h1><p>{text}</p><p class=\"fine\">Beast never asks for your Spotify password. You can close this tab.</p>"
    )
}

fn respond(stream: &mut TcpStream, status: u16, title: &str, body_html: &str) {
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

fn wait_for_callback(
    listener: TcpListener,
    expected_state: &str,
    cancel: &Arc<AtomicBool>,
    timeout: Duration,
) -> Result<String, SdkError> {
    let deadline = Instant::now() + timeout;
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(SdkError::new(
                "auth_cancelled",
                "Spotify sign-in was cancelled. No new account was connected.",
            ));
        }
        if Instant::now() >= deadline {
            return Err(SdkError::new(
                "auth_timeout",
                "Spotify sign-in timed out. Try connecting again.",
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
                let (path, query) = match target.split_once('?') {
                    Some((path, query)) => (path, query),
                    None => (target, ""),
                };
                if path != "/callback" {
                    respond(
                        &mut stream,
                        404,
                        "Not found",
                        "<h1>Not found</h1><p>This local page is only used for Beast's Spotify sign-in.</p>",
                    );
                    continue;
                }
                let params: Vec<(String, String)> = url::form_urlencoded::parse(query.as_bytes()).into_owned().collect();
                let get = |key: &str| {
                    params
                        .iter()
                        .find(|(name, _)| name == key)
                        .map(|(_, value)| value.as_str())
                };
                let returned_state = get("state").unwrap_or("");
                if !constant_time_eq(returned_state.as_bytes(), expected_state.as_bytes()) {
                    respond(
                        &mut stream,
                        400,
                        "Invalid sign-in state",
                        &callback_page(
                            "Invalid sign-in state",
                            "This callback did not start in Beast. Return to Beast and try connecting again.",
                        ),
                    );
                    continue;
                }
                if let Some(error) = get("error") {
                    respond(
                        &mut stream,
                        200,
                        "Sign-in cancelled",
                        &callback_page(
                            "Sign-in was cancelled",
                            "Spotify did not approve access. You can close this tab and return to Beast.",
                        ),
                    );
                    return Err(SdkError::new(
                        "auth_denied",
                        if error == "access_denied" {
                            "Spotify sign-in was cancelled or access was denied. No new account was connected."
                        } else {
                            "Spotify did not approve sign-in. Try connecting again."
                        },
                    ));
                }
                let code = match get("code") {
                    Some(code) if !code.is_empty() => code.to_string(),
                    _ => {
                        respond(
                            &mut stream,
                            400,
                            "Missing authorization code",
                            &callback_page(
                                "Missing authorization code",
                                "Spotify did not return a sign-in code. Return to Beast and try again.",
                            ),
                        );
                        return Err(SdkError::new(
                            "auth_failed",
                            "Spotify did not return an authorization code. Try connecting again.",
                        ));
                    }
                };
                respond(
                    &mut stream,
                    200,
                    "Beast connected to Spotify",
                    &callback_page(
                        "Beast is connected to Spotify",
                        "Your account is connected. Return to Beast; the in-app player will start automatically.",
                    ),
                );
                return Ok(code);
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(60));
            }
            Err(_) => thread::sleep(Duration::from_millis(60)),
        }
    }
}

/* ------------------------------------------------------------------ */
/* Tauri commands: auth and session                                    */
/* ------------------------------------------------------------------ */

#[tauri::command]
pub fn spotify_sdk_status(state: tauri::State<'_, SpotifySdkState>) -> Result<SdkStatus, SdkError> {
    build_status(state.inner())
}

#[tauri::command]
pub fn spotify_sdk_begin_auth(
    state: tauri::State<'_, SpotifySdkState>,
    client_id: String,
) -> Result<SdkStatus, SdkError> {
    let state = state.inner().clone();
    if !platform_supported() {
        return Err(SdkError::new(
            "unsupported",
            "Spotify in Beast is supported only in the Windows x64 desktop app.",
        ));
    }
    let client_id = validate_client_id(&client_id)?;
    {
        let inner = state.lock()?;
        inner.cancel_auth.store(true, Ordering::SeqCst);
    }
    let listener = bind_callback_listener()?;
    let state_token = random_url_token(24)?;
    let (verifier, challenge) = generate_pkce()?;
    let auth_url = build_authorize_url(&client_id, REDIRECT_URI, &state_token, &challenge)?;
    let cancel = Arc::new(AtomicBool::new(false));
    let (sender, receiver) = oneshot::channel::<Result<String, SdkError>>();
    let generation = {
        let mut inner = state.lock()?;
        inner.auth_generation = inner.auth_generation.wrapping_add(1);
        inner.cancel_auth = cancel.clone();
        inner.auth_phase = "waiting".to_string();
        inner.auth_message = "Finish signing in with Spotify in your browser.".to_string();
        inner.auth_generation
    };
    let listener_cancel = cancel.clone();
    let expected_state = state_token.clone();
    thread::spawn(move || {
        let result = wait_for_callback(listener, &expected_state, &listener_cancel, CALLBACK_TIMEOUT);
        let _ = sender.send(result);
    });
    if let Err(error) = crate::extras::open_spotify_authorize(&auth_url) {
        cancel.store(true, Ordering::SeqCst);
        update_phase(
            &state,
            generation,
            "error",
            "Could not open your system browser for Spotify sign-in. Check that a default browser is set.",
        );
        return Err(SdkError::new("browser_open", error));
    }
    let task_state = state.clone();
    tauri::async_runtime::spawn(async move {
        let result = match tokio::time::timeout(Duration::from_secs(310), receiver).await {
            Ok(Ok(value)) => value,
            Ok(Err(_)) => Err(SdkError::new(
                "auth_cancelled",
                "Spotify sign-in was cancelled. No new account was connected.",
            )),
            Err(_) => Err(SdkError::new(
                "auth_timeout",
                "Spotify sign-in timed out. Try connecting again.",
            )),
        };
        let code = match result {
            Ok(code) => code,
            Err(error) => {
                let phase = if error.code == "auth_cancelled" {
                    "cancelled"
                } else {
                    "error"
                };
                update_phase(&task_state, generation, phase, &error.message);
                return;
            }
        };
        {
            let mut inner = match task_state.lock() {
                Ok(inner) => inner,
                Err(_) => return,
            };
            if inner.auth_generation != generation || inner.cancel_auth.load(Ordering::SeqCst) {
                return;
            }
            inner.auth_phase = "exchanging".to_string();
            inner.auth_message = "Finishing Spotify sign-in…".to_string();
        }
        match exchange_code(&task_state, &client_id, &verifier, &code).await {
            Ok((grant, stored)) => {
                let still_current = match task_state.lock() {
                    Ok(inner) => {
                        inner.auth_generation == generation
                            && !inner.cancel_auth.load(Ordering::SeqCst)
                    }
                    Err(_) => false,
                };
                if !still_current {
                    return;
                }
                let serialized = match serde_json::to_string(&stored) {
                    Ok(value) => value,
                    Err(_) => {
                        update_phase(
                            &task_state,
                            generation,
                            "error",
                            "Could not save the Spotify authorization.",
                        );
                        return;
                    }
                };
                if crate::extras::secure_set(AUTH_SECRET_NAME, &serialized).is_err() {
                    update_phase(
                        &task_state,
                        generation,
                        "error",
                        "Windows Credential Manager could not save the Spotify authorization.",
                    );
                    return;
                }
                if let Ok(mut inner) = task_state.lock() {
                    if inner.auth_generation != generation {
                        return;
                    }
                    inner.access_token = Some(grant.access_token);
                    inner.access_expires_at_ms =
                        now_ms().saturating_add(grant.expires_in.saturating_mul(1000));
                    inner.has_refresh = Some(true);
                    inner.auth_phase = "authorized".to_string();
                    inner.auth_message =
                        "Spotify is connected. Beast can start its in-app player.".to_string();
                }
            }
            Err(error) => {
                update_phase(&task_state, generation, "error", &error.message);
            }
        }
    });
    build_status(&state)
}

#[tauri::command]
pub fn spotify_sdk_cancel_auth(
    state: tauri::State<'_, SpotifySdkState>,
) -> Result<SdkStatus, SdkError> {
    let state = state.inner().clone();
    {
        let mut inner = state.lock()?;
        let active = inner.auth_phase == "waiting" || inner.auth_phase == "exchanging";
        if active {
            inner.cancel_auth.store(true, Ordering::SeqCst);
            inner.auth_generation = inner.auth_generation.wrapping_add(1);
            inner.auth_phase = "cancelled".to_string();
            inner.auth_message =
                "Spotify sign-in cancelled. No new account was connected.".to_string();
        }
    }
    build_status(&state)
}

#[tauri::command]
pub fn spotify_sdk_disconnect(
    state: tauri::State<'_, SpotifySdkState>,
) -> Result<SdkStatus, SdkError> {
    let state = state.inner().clone();
    crate::extras::secure_delete(AUTH_SECRET_NAME).map_err(|_| {
        SdkError::new(
            "secure_store",
            "Windows Credential Manager could not remove the saved Spotify authorization.",
        )
    })?;
    {
        let mut inner = state.lock()?;
        inner.cancel_auth.store(true, Ordering::SeqCst);
        inner.auth_generation = inner.auth_generation.wrapping_add(1);
        inner.access_token = None;
        inner.access_expires_at_ms = 0;
        inner.has_refresh = Some(false);
        inner.auth_phase = "idle".to_string();
        inner.auth_message = "Spotify authorization removed from Beast.".to_string();
    }
    build_status(&state)
}

#[tauri::command]
pub async fn spotify_sdk_access_token(
    state: tauri::State<'_, SpotifySdkState>,
) -> Result<String, SdkError> {
    let state = state.inner().clone();
    acquire_token(&state, false).await
}

/* ------------------------------------------------------------------ */
/* Web API normalization                                               */
/* ------------------------------------------------------------------ */

fn text_field(value: &Value, key: &str, max_chars: usize) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(|text| text.chars().take(max_chars).collect::<String>().trim().to_string())
        .unwrap_or_default()
}

fn is_spotify_id(value: &str) -> bool {
    value.len() == 22 && value.bytes().all(|byte| byte.is_ascii_alphanumeric())
}

fn id_of(value: &Value) -> Option<String> {
    value
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| is_spotify_id(id))
        .map(str::to_string)
}

fn is_spotify_image_url(raw: &str) -> bool {
    let Ok(parsed) = url::Url::parse(raw) else {
        return false;
    };
    if parsed.scheme() != "https" {
        return false;
    }
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    host == "i.scdn.co"
        || host == "mosaic.scdn.co"
        || host.ends_with(".scdn.co")
        || host.ends_with(".spotifycdn.com")
}

fn pick_image(value: &Value) -> Option<String> {
    let images = value.get("images")?.as_array()?;
    let mut best: Option<(i64, String)> = None;
    for image in images {
        let Some(url) = image.get("url").and_then(Value::as_str) else {
            continue;
        };
        if !is_spotify_image_url(url) {
            continue;
        }
        let width = image.get("width").and_then(Value::as_i64).unwrap_or(0);
        let replace = match &best {
            None => true,
            Some((current, _)) => width > *current,
        };
        if replace {
            best = Some((width, url.to_string()));
        }
    }
    best.map(|(_, url)| url)
}

fn normalize_artist_ref(artist: &Value) -> Option<Value> {
    let id = id_of(artist)?;
    let name = {
        let value = text_field(artist, "name", 200);
        if value.is_empty() {
            "Unknown artist".to_string()
        } else {
            value
        }
    };
    Some(json!({
        "id": id,
        "name": name,
        "url": format!("https://open.spotify.com/artist/{id}")
    }))
}

fn normalize_artists(value: Option<&Value>) -> Vec<Value> {
    value
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .filter_map(normalize_artist_ref)
                .take(12)
                .collect()
        })
        .unwrap_or_default()
}

fn normalize_album_ref(album: &Value) -> Option<Value> {
    if !album.is_object() {
        return None;
    }
    let id = id_of(album)?;
    let title = {
        let value = text_field(album, "name", 300);
        if value.is_empty() {
            "Untitled album".to_string()
        } else {
            value
        }
    };
    let artists = normalize_artists(album.get("artists"));
    let image_url = pick_image(album);
    let release_date = text_field(album, "release_date", 32);
    let total_tracks = album
        .pointer("/tracks/total")
        .and_then(Value::as_u64)
        .or_else(|| album.get("total_tracks").and_then(Value::as_u64))
        .unwrap_or(0);
    Some(json!({
        "id": id,
        "uri": format!("spotify:album:{id}"),
        "title": title,
        "artists": artists,
        "imageUrl": image_url,
        "releaseDate": release_date,
        "totalTracks": total_tracks,
        "url": format!("https://open.spotify.com/album/{id}")
    }))
}

fn normalize_track(track: &Value, fallback_album: Option<&Value>) -> Option<Value> {
    if !track.is_object() || track.get("is_local").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    if track.get("type").and_then(Value::as_str) == Some("episode") {
        return None;
    }
    let id = id_of(track)?;
    let title = text_field(track, "name", 300);
    if title.is_empty() {
        return None;
    }
    let artists = normalize_artists(track.get("artists"));
    let album_source = track.get("album").filter(|value| value.is_object()).or(fallback_album);
    let album = album_source.and_then(normalize_album_ref).unwrap_or(Value::Null);
    let image_url = pick_image(track.get("album").unwrap_or(&Value::Null))
        .or_else(|| {
            album
                .get("imageUrl")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .or_else(|| fallback_album.and_then(pick_image));
    let duration_ms = track
        .get("duration_ms")
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .min(24 * 60 * 60 * 1000);
    Some(json!({
        "id": id,
        "uri": format!("spotify:track:{id}"),
        "title": title,
        "artists": artists,
        "album": album,
        "imageUrl": image_url,
        "durationMs": duration_ms,
        "explicit": track.get("explicit").and_then(Value::as_bool).unwrap_or(false),
        "url": format!("https://open.spotify.com/track/{id}")
    }))
}

fn normalize_playlist(playlist: &Value) -> Option<Value> {
    if !playlist.is_object() {
        return None;
    }
    let id = id_of(playlist)?;
    let title = {
        let value = text_field(playlist, "name", 300);
        if value.is_empty() {
            "Untitled playlist".to_string()
        } else {
            value
        }
    };
    let owner_name = playlist
        .pointer("/owner/display_name")
        .and_then(Value::as_str)
        .map(|name| name.chars().take(80).collect::<String>().trim().to_string())
        .filter(|name| !name.is_empty())
        .or_else(|| {
            playlist
                .pointer("/owner/id")
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
                .map(|id| id.chars().take(80).collect())
        })
        .unwrap_or_default();
    let track_count = playlist
        .pointer("/items/total")
        .and_then(Value::as_u64)
        .or_else(|| playlist.pointer("/tracks/total").and_then(Value::as_u64))
        .or_else(|| playlist.get("total").and_then(Value::as_u64))
        .unwrap_or(0);
    Some(json!({
        "id": id,
        "uri": format!("spotify:playlist:{id}"),
        "title": title,
        "description": normalize_playlist_description(text_field(playlist, "description", 600)),
        "ownerName": owner_name,
        "trackCount": track_count,
        "imageUrl": pick_image(playlist),
        "collaborative": playlist.get("collaborative").and_then(Value::as_bool).unwrap_or(false),
        "url": format!("https://open.spotify.com/playlist/{id}")
    }))
}

fn normalize_artist(artist: &Value) -> Option<Value> {
    if !artist.is_object() {
        return None;
    }
    let id = id_of(artist)?;
    let name = {
        let value = text_field(artist, "name", 200);
        if value.is_empty() {
            "Unknown artist".to_string()
        } else {
            value
        }
    };
    let genres = artist
        .get("genres")
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .filter_map(Value::as_str)
                .map(|genre| genre.chars().take(48).collect::<String>())
                .take(8)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let followers = artist
        .pointer("/followers/total")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    Some(json!({
        "id": id,
        "name": name,
        "uri": format!("spotify:artist:{id}"),
        "imageUrl": pick_image(artist),
        "genres": genres,
        "followers": followers,
        "url": format!("https://open.spotify.com/artist/{id}")
    }))
}

/* ------------------------------------------------------------------ */
/* Web API requests                                                    */
/* ------------------------------------------------------------------ */

#[derive(Clone, Copy)]
enum ApiContext {
    Default,
    Playlist,
    PlaylistWrite,
    PlayerPlay,
    PlayerQueue,
}

fn api_url(path: &str) -> Result<url::Url, SdkError> {
    url::Url::parse(&format!("https://api.spotify.com/v1{path}"))
        .map_err(|_| SdkError::new("internal", "Could not build the Spotify request."))
}

fn map_api_error(
    status: reqwest::StatusCode,
    retry_after: Option<u64>,
    text: &str,
    context: ApiContext,
) -> SdkError {
    let value: Value = serde_json::from_str(text).unwrap_or(Value::Null);
    let message = value
        .pointer("/error/message")
        .and_then(Value::as_str)
        .unwrap_or("");
    let reason = value
        .pointer("/error/reason")
        .and_then(Value::as_str)
        .unwrap_or("");
    let lower = message.to_ascii_lowercase();
    let code = status.as_u16();
    if code == 429 {
        if reason.eq_ignore_ascii_case("QUOTA_EXCEEDED") {
            return SdkError::with_retry(
                "quota_exceeded",
                "Spotify's daily API quota for this app is exhausted. Wait until it resets or try again later.",
                retry_after,
            );
        }
        let wait = retry_after
            .map(|seconds| format!(" (about {seconds} s)"))
            .unwrap_or_default();
        return SdkError::with_retry(
            "rate_limited",
            format!("Spotify asked Beast to slow down. Wait a moment, then try again.{wait}"),
            retry_after,
        );
    }
    if code == 401 {
        return SdkError::new(
            "auth_revoked",
            "Spotify access expired or was revoked. Connect your Spotify account again in Beast.",
        );
    }
    if code == 403 {
        if lower.contains("premium") || reason.eq_ignore_ascii_case("PREMIUM_REQUIRED") {
            return SdkError::new(
                "premium_required",
                "Spotify Premium is required for in-app playback and playback controls.",
            );
        }
        if lower.contains("scope") {
            return SdkError::new(
                "scope_missing",
                "Spotify did not grant every permission Beast needs. Disconnect, connect again, and approve all requested permissions.",
            );
        }
        if matches!(context, ApiContext::Playlist) {
            return SdkError::new(
                "playlist_restricted",
                "Spotify only returns tracks for playlists you own or collaborate on. Open this playlist in Spotify to see its tracks.",
            );
        }
        if matches!(context, ApiContext::PlaylistWrite) {
            return SdkError::new(
                "playlist_write_restricted",
                "Spotify only lets you change playlists you own or collaborate on. Only the owner can edit details and cover.",
            );
        }
        if lower.contains("restriction") {
            return SdkError::new(
                "restriction",
                "Spotify refused that action for this account or item. It may be unavailable in your region or need a different account tier.",
            );
        }
        if matches!(context, ApiContext::PlayerPlay | ApiContext::PlayerQueue)
            || lower.contains("device")
        {
            return SdkError::new(
                "no_active_device",
                "Beast's player is not the active Spotify device yet. Wait for it to be ready, then try again.",
            );
        }
        return SdkError::new("forbidden", "Spotify refused that request for this account.");
    }
    if code == 404 {
        if matches!(context, ApiContext::PlayerPlay | ApiContext::PlayerQueue) {
            return SdkError::new(
                "device_not_found",
                "Spotify could not find Beast's player. Wait for it to reconnect, then try again.",
            );
        }
        return SdkError::new(
            "not_found",
            "Spotify could not find that item. It may be private, unavailable in your region, or removed.",
        );
    }
    if code == 400 {
        return SdkError::new("bad_request", "Spotify rejected that request. Try a different item.");
    }
    if status.is_server_error() {
        return SdkError::new(
            "spotify_unavailable",
            "Spotify is having trouble right now. Try again in a moment.",
        );
    }
    SdkError::new("spotify_error", "Spotify could not complete that request.")
}

async fn api_call(
    state: &SpotifySdkState,
    method: Method,
    url: url::Url,
    body: Option<Value>,
    context: ApiContext,
) -> Result<Value, SdkError> {
    let client = state.http_client()?;
    let bodyless = body.is_none();
    let mut token = acquire_token(state, false).await?;
    for attempt in 0..2 {
        let mut request = client
            .request(method.clone(), url.clone())
            .bearer_auth(&token)
            .header("Accept", "application/json");
        if let Some(payload) = body.as_ref() {
            request = request.json(payload);
        } else if method != Method::GET {
            // Spotify rejects some bodyless PUT/POST commands with HTTP 411 unless a
            // Content-Length header is present (observed with shuffle and repeat).
            request = request.header(reqwest::header::CONTENT_LENGTH, "0");
        }
        let response = request.send().await.map_err(|_| {
            SdkError::new(
                "network",
                "Could not reach Spotify. Check your connection and try again.",
            )
        })?;
        let status = response.status();
        if status.as_u16() == 401 && attempt == 0 {
            token = acquire_token(state, true).await?;
            continue;
        }
        let retry_after = parse_retry_after(&response);
        let text = response.text().await.unwrap_or_default();
        if status.is_success() {
            if text.trim().is_empty() {
                return Ok(json!({ "ok": true }));
            }
            return match serde_json::from_str(&text) {
                Ok(value) => Ok(value),
                // Some bodyless player commands (for example shuffle and repeat) return a
                // plain-text snapshot id with HTTP 200 instead of an empty 204 response.
                Err(_) if method != Method::GET && bodyless => Ok(json!({ "ok": true })),
                Err(_) => Err(SdkError::new(
                    "spotify_response",
                    "Spotify returned a response Beast could not read.",
                )),
            };
        }
        return Err(map_api_error(status, retry_after, &text, context));
    }
    Err(SdkError::new(
        "auth_revoked",
        "Spotify access expired or was revoked. Connect your Spotify account again in Beast.",
    ))
}

async fn api_call_raw(
    state: &SpotifySdkState,
    method: Method,
    url: url::Url,
    body: String,
    content_type: &str,
    context: ApiContext,
) -> Result<Value, SdkError> {
    let client = state.http_client()?;
    let mut token = acquire_token(state, false).await?;
    for attempt in 0..2 {
        let request = client
            .request(method.clone(), url.clone())
            .bearer_auth(&token)
            .header("Accept", "application/json")
            .header(reqwest::header::CONTENT_TYPE, content_type)
            .body(body.clone());
        let response = request.send().await.map_err(|_| {
            SdkError::new(
                "network",
                "Could not reach Spotify. Check your connection and try again.",
            )
        })?;
        let status = response.status();
        if status.as_u16() == 401 && attempt == 0 {
            token = acquire_token(state, true).await?;
            continue;
        }
        let retry_after = parse_retry_after(&response);
        let text = response.text().await.unwrap_or_default();
        if status.is_success() {
            if text.trim().is_empty() {
                return Ok(json!({ "ok": true }));
            }
            return match serde_json::from_str(&text) {
                Ok(value) => Ok(value),
                Err(_) => Ok(json!({ "ok": true })),
            };
        }
        return Err(map_api_error(status, retry_after, &text, context));
    }
    Err(SdkError::new(
        "auth_revoked",
        "Spotify access expired or was revoked. Connect your Spotify account again in Beast.",
    ))
}

fn param_str<'a>(params: &'a Value, key: &str) -> Option<&'a str> {
    params.get(key).and_then(Value::as_str)
}

fn param_u64(params: &Value, key: &str, fallback: u64, min: u64, max: u64) -> u64 {
    params
        .get(key)
        .and_then(Value::as_u64)
        .unwrap_or(fallback)
        .clamp(min, max)
}

async fn api_search(state: &SpotifySdkState, params: &Value) -> Result<Value, SdkError> {
    let query = param_str(params, "q").unwrap_or("").trim();
    if query.is_empty() || query.chars().count() > 160 {
        return Err(SdkError::new(
            "invalid_query",
            "Enter a search from 1 to 160 characters.",
        ));
    }
    let types_raw = param_str(params, "types").unwrap_or("track,album,artist,playlist");
    let mut types: Vec<&str> = Vec::new();
    for part in types_raw.split(',') {
        let kind = part.trim();
        if matches!(kind, "track" | "album" | "artist" | "playlist") && !types.contains(&kind) {
            types.push(kind);
        }
    }
    if types.is_empty() {
        return Err(SdkError::new(
            "invalid_params",
            "Choose at least one search type.",
        ));
    }
    let limit = param_u64(params, "limit", 10, 1, 10);
    let mut url = api_url("/search")?;
    url.query_pairs_mut()
        .append_pair("q", query)
        .append_pair("type", &types.join(","))
        .append_pair("limit", &limit.to_string())
        .append_pair("market", "from_token");
    let data = api_call(state, Method::GET, url, None, ApiContext::Default).await?;
    let tracks = data
        .pointer("/tracks/items")
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .filter_map(|entry| normalize_track(entry, None))
                .take(10)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let albums = data
        .pointer("/albums/items")
        .and_then(Value::as_array)
        .map(|entries| entries.iter().filter_map(normalize_album_ref).take(10).collect::<Vec<_>>())
        .unwrap_or_default();
    let artists = data
        .pointer("/artists/items")
        .and_then(Value::as_array)
        .map(|entries| entries.iter().filter_map(normalize_artist).take(10).collect::<Vec<_>>())
        .unwrap_or_default();
    let playlists = data
        .pointer("/playlists/items")
        .and_then(Value::as_array)
        .map(|entries| entries.iter().filter_map(normalize_playlist).take(10).collect::<Vec<_>>())
        .unwrap_or_default();
    Ok(json!({
        "query": query.chars().take(160).collect::<String>(),
        "tracks": tracks,
        "albums": albums,
        "artists": artists,
        "playlists": playlists
    }))
}

async fn api_library(state: &SpotifySdkState, params: &Value) -> Result<Value, SdkError> {
    let kind = param_str(params, "kind").unwrap_or("");
    if !matches!(kind, "playlists" | "tracks" | "albums" | "artists") {
        return Err(SdkError::new(
            "invalid_params",
            "Choose a library section.",
        ));
    }
    let limit = param_u64(params, "limit", 30, 1, 50);
    let offset = param_u64(params, "offset", 0, 0, 5000);
    let (items, total): (Vec<Value>, u64) = match kind {
        "playlists" => {
            let mut url = api_url("/me/playlists")?;
            url.query_pairs_mut()
                .append_pair("limit", &limit.to_string())
                .append_pair("offset", &offset.to_string());
            let data = api_call(state, Method::GET, url, None, ApiContext::Default).await?;
            let total = data.get("total").and_then(Value::as_u64).unwrap_or(0);
            let items = data
                .get("items")
                .and_then(Value::as_array)
                .map(|entries| entries.iter().filter_map(normalize_playlist).collect())
                .unwrap_or_default();
            (items, total)
        }
        "tracks" => {
            let mut url = api_url("/me/tracks")?;
            url.query_pairs_mut()
                .append_pair("limit", &limit.to_string())
                .append_pair("offset", &offset.to_string());
            let data = api_call(state, Method::GET, url, None, ApiContext::Default).await?;
            let total = data.get("total").and_then(Value::as_u64).unwrap_or(0);
            let items = data
                .get("items")
                .and_then(Value::as_array)
                .map(|entries| {
                    entries
                        .iter()
                        .filter_map(|entry| {
                            normalize_track(entry.get("track").unwrap_or(entry), None)
                        })
                        .collect()
                })
                .unwrap_or_default();
            (items, total)
        }
        "albums" => {
            let mut url = api_url("/me/albums")?;
            url.query_pairs_mut()
                .append_pair("limit", &limit.to_string())
                .append_pair("offset", &offset.to_string());
            let data = api_call(state, Method::GET, url, None, ApiContext::Default).await?;
            let total = data.get("total").and_then(Value::as_u64).unwrap_or(0);
            let items = data
                .get("items")
                .and_then(Value::as_array)
                .map(|entries| {
                    entries
                        .iter()
                        .filter_map(|entry| normalize_album_ref(entry.get("album").unwrap_or(entry)))
                        .collect()
                })
                .unwrap_or_default();
            (items, total)
        }
        _ => {
            let mut url = api_url("/me/following")?;
            url.query_pairs_mut()
                .append_pair("type", "artist")
                .append_pair("limit", &limit.to_string());
            let data = api_call(state, Method::GET, url, None, ApiContext::Default).await?;
            let page = data.get("artists").unwrap_or(&Value::Null);
            let total = page.get("total").and_then(Value::as_u64).unwrap_or(0);
            let items = page
                .get("items")
                .and_then(Value::as_array)
                .map(|entries| entries.iter().filter_map(normalize_artist).collect())
                .unwrap_or_default();
            (items, total)
        }
    };
    let next_offset = if kind != "artists"
        && !items.is_empty()
        && offset.saturating_add(items.len() as u64) < total
    {
        Some(offset.saturating_add(items.len() as u64))
    } else {
        None
    };
    Ok(json!({
        "kind": kind,
        "items": items,
        "total": total,
        "offset": offset,
        "limit": limit,
        "nextOffset": next_offset
    }))
}

async fn api_playlist(state: &SpotifySdkState, params: &Value) -> Result<Value, SdkError> {
    let id = validate_spotify_id(param_str(params, "id").unwrap_or(""))?;
    let offset = param_u64(params, "offset", 0, 0, 5000);
    let meta_url = api_url(&format!("/playlists/{id}"))?;
    let meta = api_call(state, Method::GET, meta_url, None, ApiContext::Playlist).await?;
    let playlist = normalize_playlist(&meta)
        .ok_or_else(|| SdkError::new("spotify_response", "Spotify returned an unexpected playlist."))?;
    let mut url = api_url(&format!("/playlists/{id}/items"))?;
    url.query_pairs_mut()
        .append_pair("limit", "50")
        .append_pair("offset", &offset.to_string())
        .append_pair("market", "from_token");
    let data = api_call(state, Method::GET, url, None, ApiContext::Playlist).await?;
    let raw_items = data
        .get("items")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let tracks = raw_items
        .iter()
        .filter_map(|entry| {
            let item = entry
                .get("item")
                .filter(|value| value.is_object())
                .or_else(|| entry.get("track").filter(|value| value.is_object()))?;
            normalize_track(item, None)
        })
        .collect::<Vec<_>>();
    let total = data
        .get("total")
        .and_then(Value::as_u64)
        .or_else(|| playlist.get("trackCount").and_then(Value::as_u64))
        .unwrap_or(0);
    let next_offset = if !raw_items.is_empty()
        && offset.saturating_add(raw_items.len() as u64) < total
    {
        Some(offset.saturating_add(raw_items.len() as u64))
    } else {
        None
    };
    Ok(json!({
        "playlist": playlist,
        "tracks": tracks,
        "total": total,
        "offset": offset,
        "limit": 50,
        "nextOffset": next_offset
    }))
}

async fn api_album(state: &SpotifySdkState, params: &Value) -> Result<Value, SdkError> {
    let id = validate_spotify_id(param_str(params, "id").unwrap_or(""))?;
    let mut url = api_url(&format!("/albums/{id}"))?;
    url.query_pairs_mut().append_pair("market", "from_token");
    let data = api_call(state, Method::GET, url, None, ApiContext::Default).await?;
    let album = normalize_album_ref(&data)
        .ok_or_else(|| SdkError::new("spotify_response", "Spotify returned an unexpected album."))?;
    let tracks = data
        .pointer("/tracks/items")
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .filter_map(|entry| normalize_track(entry, Some(&data)))
                .take(50)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let total = data
        .pointer("/tracks/total")
        .and_then(Value::as_u64)
        .unwrap_or(tracks.len() as u64);
    Ok(json!({
        "album": album,
        "tracks": tracks,
        "total": total,
        "offset": 0,
        "limit": 50,
        "nextOffset": null
    }))
}

async fn api_artist(state: &SpotifySdkState, params: &Value) -> Result<Value, SdkError> {
    let id = validate_spotify_id(param_str(params, "id").unwrap_or(""))?;
    let url = api_url(&format!("/artists/{id}"))?;
    let data = api_call(state, Method::GET, url, None, ApiContext::Default).await?;
    let artist = normalize_artist(&data)
        .ok_or_else(|| SdkError::new("spotify_response", "Spotify returned an unexpected artist."))?;
    Ok(json!({ "artist": artist }))
}

async fn api_play(state: &SpotifySdkState, params: &Value) -> Result<Value, SdkError> {
    let device_id = validate_device_id(param_str(params, "deviceId").unwrap_or(""))?;
    let context_uri = match param_str(params, "contextUri")
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(raw) => Some(parse_spotify_uri(raw, &["album", "playlist", "artist"])?),
        None => None,
    };
    let offset_uri = match param_str(params, "offsetUri")
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(raw) => Some(parse_spotify_uri(raw, &["track"])?),
        None => None,
    };
    if offset_uri.is_some() && context_uri.is_none() {
        return Err(SdkError::new(
            "invalid_params",
            "Playing from a specific track needs an album or playlist.",
        ));
    }
    let uris: Vec<String> = match params.get("uris") {
        Some(Value::Array(entries)) => {
            if entries.len() > 100 {
                return Err(SdkError::new(
                    "invalid_params",
                    "Beast can start at most 100 tracks at once.",
                ));
            }
            entries
                .iter()
                .filter_map(Value::as_str)
                .map(|raw| parse_spotify_uri(raw, &["track"]))
                .collect::<Result<Vec<_>, _>>()?
        }
        _ => Vec::new(),
    };
    if context_uri.is_some() && !uris.is_empty() {
        return Err(SdkError::new(
            "invalid_params",
            "Choose either one Spotify context or a list of tracks, not both.",
        ));
    }
    let mut body = serde_json::Map::new();
    if let Some(context) = &context_uri {
        body.insert("context_uri".to_string(), json!(context));
        if let Some(offset) = &offset_uri {
            body.insert("offset".to_string(), json!({ "uri": offset }));
        }
    } else if !uris.is_empty() {
        body.insert("uris".to_string(), json!(uris));
    } else {
        return Err(SdkError::new(
            "invalid_params",
            "Choose something to play first.",
        ));
    }
    let mut url = api_url("/me/player/play")?;
    url.query_pairs_mut().append_pair("device_id", &device_id);
    api_call(
        state,
        Method::PUT,
        url,
        Some(Value::Object(body)),
        ApiContext::PlayerPlay,
    )
    .await?;
    Ok(json!({ "ok": true }))
}

async fn api_queue_get(state: &SpotifySdkState, params: &Value) -> Result<Value, SdkError> {
    let mut url = api_url("/me/player/queue")?;
    if let Some(raw) = param_str(params, "deviceId").filter(|value| !value.is_empty()) {
        let device_id = validate_device_id(raw)?;
        url.query_pairs_mut().append_pair("device_id", &device_id);
    }
    let data = api_call(state, Method::GET, url, None, ApiContext::PlayerQueue).await?;
    let currently_playing = data
        .get("currently_playing")
        .and_then(|value| normalize_track(value, None));
    let queue = data
        .get("queue")
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .filter_map(|entry| normalize_track(entry, None))
                .take(25)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    Ok(json!({
        "currentlyPlaying": currently_playing,
        "queue": queue
    }))
}

async fn api_queue_add(state: &SpotifySdkState, params: &Value) -> Result<Value, SdkError> {
    let uri = parse_spotify_uri(param_str(params, "uri").unwrap_or(""), &["track"])?;
    let device_id = validate_device_id(param_str(params, "deviceId").unwrap_or(""))?;
    let mut url = api_url("/me/player/queue")?;
    url.query_pairs_mut()
        .append_pair("uri", &uri)
        .append_pair("device_id", &device_id);
    api_call(state, Method::POST, url, None, ApiContext::PlayerQueue).await?;
    Ok(json!({ "ok": true }))
}

async fn api_shuffle(state: &SpotifySdkState, params: &Value) -> Result<Value, SdkError> {
    let enabled = params
        .get("state")
        .and_then(Value::as_bool)
        .ok_or_else(|| SdkError::new("invalid_params", "Shuffle needs an on or off value."))?;
    let device_id = validate_device_id(param_str(params, "deviceId").unwrap_or(""))?;
    let mut url = api_url("/me/player/shuffle")?;
    url.query_pairs_mut()
        .append_pair("state", if enabled { "true" } else { "false" })
        .append_pair("device_id", &device_id);
    api_call(state, Method::PUT, url, None, ApiContext::PlayerPlay).await?;
    Ok(json!({ "ok": true }))
}

async fn api_repeat(state: &SpotifySdkState, params: &Value) -> Result<Value, SdkError> {
    let mode = param_str(params, "state").unwrap_or("");
    if !matches!(mode, "off" | "context" | "track") {
        return Err(SdkError::new(
            "invalid_params",
            "Repeat must be off, context, or track.",
        ));
    }
    let device_id = validate_device_id(param_str(params, "deviceId").unwrap_or(""))?;
    let mut url = api_url("/me/player/repeat")?;
    url.query_pairs_mut()
        .append_pair("state", mode)
        .append_pair("device_id", &device_id);
    api_call(state, Method::PUT, url, None, ApiContext::PlayerPlay).await?;
    Ok(json!({ "ok": true }))
}

async fn api_track_library_set(
    state: &SpotifySdkState,
    params: &Value,
    save: bool,
) -> Result<Value, SdkError> {
    let uri = parse_spotify_uri(param_str(params, "uri").unwrap_or(""), &["track"])?;
    let mut url = api_url("/me/library")?;
    url.query_pairs_mut().append_pair("uris", &uri);
    api_call(
        state,
        if save { Method::PUT } else { Method::DELETE },
        url,
        None,
        ApiContext::Default,
    )
    .await?;
    Ok(json!({ "ok": true, "uri": uri, "saved": save }))
}

async fn api_playlist_add(state: &SpotifySdkState, params: &Value) -> Result<Value, SdkError> {
    let id = validate_spotify_id(param_str(params, "playlistId").unwrap_or(""))?;
    let uri = parse_spotify_uri(param_str(params, "uri").unwrap_or(""), &["track"])?;
    let url = api_url(&format!("/playlists/{id}/items"))?;
    api_call(
        state,
        Method::POST,
        url,
        Some(json!({ "uris": [uri] })),
        ApiContext::PlaylistWrite,
    )
    .await?;
    Ok(json!({ "ok": true }))
}

async fn api_playlist_remove(state: &SpotifySdkState, params: &Value) -> Result<Value, SdkError> {
    let id = validate_spotify_id(param_str(params, "playlistId").unwrap_or(""))?;
    let uri = parse_spotify_uri(param_str(params, "uri").unwrap_or(""), &["track"])?;
    let url = api_url(&format!("/playlists/{id}/items"))?;
    api_call(
        state,
        Method::DELETE,
        url,
        Some(json!({ "items": [{ "uri": uri }] })),
        ApiContext::PlaylistWrite,
    )
    .await?;
    Ok(json!({ "ok": true }))
}

async fn api_playlist_update(state: &SpotifySdkState, params: &Value) -> Result<Value, SdkError> {
    let id = validate_spotify_id(param_str(params, "playlistId").unwrap_or(""))?;
    let (name, description) = playlist_update_fields(params)?;
    let mut body = json!({ "name": name });
    if let Some(description) = description {
        body["description"] = json!(description);
    }
    let url = api_url(&format!("/playlists/{id}"))?;
    api_call(
        state,
        Method::PUT,
        url,
        Some(body),
        ApiContext::PlaylistWrite,
    )
    .await?;
    Ok(json!({ "ok": true }))
}

async fn api_playlist_cover(state: &SpotifySdkState, params: &Value) -> Result<Value, SdkError> {
    let id = validate_spotify_id(param_str(params, "playlistId").unwrap_or(""))?;
    let image = validate_playlist_cover(param_str(params, "imageBase64").unwrap_or(""))?;
    let url = api_url(&format!("/playlists/{id}/images"))?;
    api_call_raw(
        state,
        Method::PUT,
        url,
        image,
        "image/jpeg",
        ApiContext::PlaylistWrite,
    )
    .await?;
    Ok(json!({ "ok": true }))
}

async fn api_playlist_unfollow(state: &SpotifySdkState, params: &Value) -> Result<Value, SdkError> {
    let id = validate_spotify_id(param_str(params, "playlistId").unwrap_or(""))?;
    let uri = format!("spotify:playlist:{id}");
    let mut url = api_url("/me/library")?;
    url.query_pairs_mut().append_pair("uris", &uri);
    api_call(state, Method::DELETE, url, None, ApiContext::Default).await?;
    Ok(json!({ "ok": true }))
}

async fn handle_api(state: &SpotifySdkState, action: &str, params: Value) -> Result<Value, SdkError> {
    let params = if params.is_object() {
        params
    } else {
        json!({})
    };
    match action {
        "search" => api_search(state, &params).await,
        "library" => api_library(state, &params).await,
        "playlist" => api_playlist(state, &params).await,
        "album" => api_album(state, &params).await,
        "artist" => api_artist(state, &params).await,
        "play" => api_play(state, &params).await,
        "queue_get" => api_queue_get(state, &params).await,
        "queue_add" => api_queue_add(state, &params).await,
        "shuffle" => api_shuffle(state, &params).await,
        "repeat" => api_repeat(state, &params).await,
        "save_track" => api_track_library_set(state, &params, true).await,
        "remove_saved_track" => api_track_library_set(state, &params, false).await,
        "playlist_add" => api_playlist_add(state, &params).await,
        "playlist_remove" => api_playlist_remove(state, &params).await,
        "playlist_update" => api_playlist_update(state, &params).await,
        "playlist_cover" => api_playlist_cover(state, &params).await,
        "playlist_unfollow" => api_playlist_unfollow(state, &params).await,
        _ => Err(SdkError::new(
            "unsupported_action",
            "That Spotify action is not supported.",
        )),
    }
}

#[tauri::command]
pub async fn spotify_sdk_api(
    action: String,
    params: Option<Value>,
    state: tauri::State<'_, SpotifySdkState>,
) -> Result<Value, SdkError> {
    let state = state.inner().clone();
    handle_api(&state, &action, params.unwrap_or(Value::Null)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_matches_rfc7636_example() {
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        assert_eq!(
            pkce_challenge(verifier),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn generated_pkce_values_fit_rfc7636() {
        let (verifier, challenge) = generate_pkce().unwrap();
        assert!((43..=128).contains(&verifier.len()));
        assert!(verifier.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.' || b == b'~'));
        assert_eq!(challenge.len(), 43);
        let state_a = random_url_token(24).unwrap();
        let state_b = random_url_token(24).unwrap();
        assert_ne!(state_a, state_b);
    }

    #[test]
    fn authorize_url_has_pkce_scopes_and_loopback_redirect() {
        let url = build_authorize_url("0123456789abcdef0123456789abcdef", REDIRECT_URI, "state-value", "challenge-value").unwrap();
        let parsed = url::Url::parse(&url).unwrap();
        assert_eq!(parsed.host_str(), Some("accounts.spotify.com"));
        assert_eq!(parsed.path(), "/authorize");
        let pairs: std::collections::HashMap<String, String> = parsed.query_pairs().into_owned().collect();
        assert_eq!(pairs.get("response_type").map(String::as_str), Some("code"));
        assert_eq!(pairs.get("redirect_uri").map(String::as_str), Some(REDIRECT_URI));
        assert_eq!(pairs.get("code_challenge_method").map(String::as_str), Some("S256"));
        assert_eq!(pairs.get("code_challenge").map(String::as_str), Some("challenge-value"));
        assert_eq!(pairs.get("client_id").map(String::as_str), Some("0123456789abcdef0123456789abcdef"));
        let scopes = pairs.get("scope").cloned().unwrap_or_default();
        let granted: Vec<&str> = scopes.split(' ').collect();
        for scope in [
            "streaming",
            "user-read-email",
            "user-read-private",
            "user-read-playback-state",
            "user-modify-playback-state",
        ] {
            assert!(granted.contains(&scope), "missing {scope}");
        }
        for scope in SCOPES {
            assert!(granted.contains(&scope), "missing {scope}");
        }
        assert!(!url.contains("client_secret"));
    }

    #[test]
    fn stored_auth_requires_all_sdk_and_api_scopes() {
        assert!(has_required_scopes(&scopes_string()));
        let old_scopes = "streaming user-read-playback-state user-modify-playback-state playlist-read-private playlist-read-collaborative user-library-read user-follow-read";
        assert!(!has_required_scopes(old_scopes));
        let no_email = scopes_string().replace("user-read-email", "");
        assert!(!has_required_scopes(&no_email));
        for scope in [
            "user-library-modify",
            "playlist-modify-public",
            "playlist-modify-private",
            "ugc-image-upload",
        ] {
            assert!(!has_required_scopes(&scopes_string().replace(scope, "")), "accepted missing {scope}");
        }
        assert!(!has_required_scopes(""));
    }

    #[test]
    fn playlist_writes_validate_details_and_cover() {
        assert_eq!(
            playlist_update_fields(&json!({"name":" Road trip ","description":" Night mix "})).unwrap(),
            ("Road trip".to_string(), Some("Night mix".to_string()))
        );
        assert_eq!(
            playlist_update_fields(&json!({"name":"Road trip"})).unwrap(),
            ("Road trip".to_string(), None)
        );
        assert_eq!(
            playlist_update_fields(&json!({"name":"Road trip","description":"   "})).unwrap(),
            ("Road trip".to_string(), Some(CLEARED_PLAYLIST_DESCRIPTION.to_string()))
        );
        assert_eq!(normalize_playlist_description(CLEARED_PLAYLIST_DESCRIPTION.to_string()), "");
        assert_eq!(normalize_playlist_description(" Night mix ".to_string()), " Night mix ");
        assert!(playlist_update_fields(&json!({"name":"  "})).is_err());
        assert!(playlist_update_fields(&json!({"name":"x".repeat(101)})).is_err());
        assert!(playlist_update_fields(&json!({"name":"ok","description":"x".repeat(301)})).is_err());
        assert!(playlist_update_fields(&json!({"name":"ok","description":5})).is_err());

        let jpeg = STANDARD.encode([0xFFu8, 0xD8, 0xFF, 0xE0, 0x00, 0x10]);
        assert_eq!(validate_playlist_cover(&jpeg).unwrap(), jpeg);
        assert!(validate_playlist_cover("").is_err());
        assert!(validate_playlist_cover("data:image/jpeg;base64,AAAA").is_err());
        assert!(validate_playlist_cover("not base64!").is_err());
        assert!(validate_playlist_cover(&STANDARD.encode([0x89u8, 0x50, 0x4E, 0x47])).is_err());
        assert!(validate_playlist_cover(&"A".repeat(MAX_COVER_BASE64_BYTES + 4)).is_err());
    }

    #[test]
    fn client_id_and_uri_validation_rejects_bad_input() {
        assert_eq!(validate_client_id("  ABCDEF0123456789abcdef0123456789 ").unwrap(), "abcdef0123456789abcdef0123456789");
        assert!(validate_client_id("short").is_err());
        assert!(validate_client_id("zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz").is_err());
        assert!(validate_client_id("0123456789abcdef0123456789abcde-").is_err());
        assert_eq!(parse_spotify_uri("spotify:track:4uLU6hMCjMI75M1A2tKUQC", &["track"]).unwrap(), "spotify:track:4uLU6hMCjMI75M1A2tKUQC");
        assert!(parse_spotify_uri("spotify:track:../../me", &["track"]).is_err());
        assert!(parse_spotify_uri("https://example.com/track", &["track"]).is_err());
        assert!(parse_spotify_uri("spotify:track:4uLU6hMCjMI75M1A2tKUQC:extra", &["track"]).is_err());
        assert!(parse_spotify_uri("spotify:episode:4uLU6hMCjMI75M1A2tKUQC", &["track"]).is_err());
        assert!(validate_spotify_id("4uLU6hMCjMI75M1A2tKUQ").is_err());
        assert_eq!(validate_device_id("abcdef0123456789abcdef0123456789abcdef01").unwrap(), "abcdef0123456789abcdef0123456789abcdef01");
        assert!(validate_device_id("bad device id").is_err());
    }

    #[test]
    fn state_comparison_is_exact() {
        assert!(constant_time_eq(b"abc123", b"abc123"));
        assert!(!constant_time_eq(b"abc123", b"abc124"));
        assert!(!constant_time_eq(b"abc", b"abcd"));
    }

    #[test]
    fn token_grant_and_errors_map_safely() {
        let grant = parse_token_grant(&json!({"access_token":"token-value","refresh_token":"refresh-value","expires_in":3600,"scope":"streaming"})).unwrap();
        assert_eq!(grant.access_token, "token-value");
        assert_eq!(grant.refresh_token.as_deref(), Some("refresh-value"));
        assert_eq!(grant.expires_in, 3600);
        let refresh = parse_token_grant(&json!({"access_token":"new-token","expires_in":3600,"scope":"streaming"})).unwrap();
        assert_eq!(refresh.access_token, "new-token");
        assert!(refresh.refresh_token.is_none());
        let defaulted = parse_token_grant(&json!({"access_token":"new-token"})).unwrap();
        assert_eq!(defaulted.expires_in, 3600);
        assert!(parse_token_grant(&json!({})).is_err());

        let exchange = token_error(reqwest::StatusCode::BAD_REQUEST, None, r#"{"error":"invalid_grant"}"#, true);
        assert_eq!(exchange.code, "auth_failed");
        let refresh = token_error(reqwest::StatusCode::BAD_REQUEST, None, r#"{"error":"invalid_grant"}"#, false);
        assert_eq!(refresh.code, "auth_revoked");
        let bad_client = token_error(reqwest::StatusCode::BAD_REQUEST, None, r#"{"error":"invalid_client"}"#, false);
        assert_eq!(bad_client.code, "auth_failed");
        let other_refresh = token_error(reqwest::StatusCode::UNAUTHORIZED, None, "{}", false);
        assert_eq!(other_refresh.code, "auth_failed");
        let rate = token_error(reqwest::StatusCode::TOO_MANY_REQUESTS, Some(12), "{}", false);
        assert_eq!(rate.code, "rate_limited");
        assert_eq!(rate.retry_after, Some(12));
    }

    #[test]
    fn refresh_grant_merges_rotated_token_and_scope() {
        let mut stored = StoredAuth {
            refresh_token: "old-refresh".to_string(),
            client_id: "0123456789abcdef0123456789abcdef".to_string(),
            scope: "streaming".to_string(),
        };
        let rotated = parse_token_grant(&json!({"access_token":"new-access","refresh_token":"new-refresh","expires_in":3600,"scope":"streaming user-read-email"})).unwrap();
        assert!(merge_refresh_grant(&mut stored, &rotated));
        assert_eq!(stored.refresh_token, "new-refresh");
        assert_eq!(stored.scope, "streaming user-read-email");

        let no_rotation = parse_token_grant(&json!({"access_token":"new-access","expires_in":3600})).unwrap();
        assert!(!merge_refresh_grant(&mut stored, &no_rotation));
        assert_eq!(stored.refresh_token, "new-refresh");
        assert_eq!(stored.scope, "streaming user-read-email");

        let failure = persist_refreshed_auth(&stored, |_, _| Err("disk full".to_string())).unwrap_err();
        assert_eq!(failure.code, "secure_store");
        let saved = persist_refreshed_auth(&stored, |name, value| {
            assert_eq!(name, AUTH_SECRET_NAME);
            assert!(value.contains("new-refresh"));
            Ok(())
        });
        assert!(saved.is_ok());
    }

    #[test]
    fn api_errors_distinguish_rate_quota_premium_and_playlist() {
        let quota = map_api_error(reqwest::StatusCode::TOO_MANY_REQUESTS, Some(30), r#"{"error":{"status":429,"message":"Too many requests","reason":"QUOTA_EXCEEDED"}}"#, ApiContext::Default);
        assert_eq!(quota.code, "quota_exceeded");
        assert_eq!(quota.retry_after, Some(30));
        let rate = map_api_error(reqwest::StatusCode::TOO_MANY_REQUESTS, Some(5), "{}", ApiContext::Default);
        assert_eq!(rate.code, "rate_limited");
        let premium = map_api_error(reqwest::StatusCode::FORBIDDEN, None, r#"{"error":{"status":403,"message":"Player command failed: Premium required","reason":"PREMIUM_REQUIRED"}}"#, ApiContext::PlayerPlay);
        assert_eq!(premium.code, "premium_required");
        let playlist = map_api_error(reqwest::StatusCode::FORBIDDEN, None, r#"{"error":{"status":403,"message":"Forbidden"}}"#, ApiContext::Playlist);
        assert_eq!(playlist.code, "playlist_restricted");
        let playlist_write = map_api_error(reqwest::StatusCode::FORBIDDEN, None, r#"{"error":{"status":403,"message":"Forbidden"}}"#, ApiContext::PlaylistWrite);
        assert_eq!(playlist_write.code, "playlist_write_restricted");
        let scope = map_api_error(reqwest::StatusCode::FORBIDDEN, None, r#"{"error":{"status":403,"message":"Insufficient client scope"}}"#, ApiContext::Playlist);
        assert_eq!(scope.code, "scope_missing");
        let device = map_api_error(reqwest::StatusCode::NOT_FOUND, None, r#"{"error":{"status":404,"message":"Device not found"}}"#, ApiContext::PlayerPlay);
        assert_eq!(device.code, "device_not_found");
        let auth = map_api_error(reqwest::StatusCode::UNAUTHORIZED, None, "{}", ApiContext::Default);
        assert_eq!(auth.code, "auth_revoked");
    }

    #[test]
    fn normalizers_pick_safe_images_and_new_playlist_fields() {
        assert!(is_spotify_image_url("https://i.scdn.co/image/abc"));
        assert!(is_spotify_image_url("https://mosaic.scdn.co/640/abc"));
        assert!(is_spotify_image_url("https://image-cdn-ak.spotifycdn.com/image/abc"));
        assert!(!is_spotify_image_url("http://i.scdn.co/image/abc"));
        assert!(!is_spotify_image_url("https://example.com/image.jpg"));

        let album_json = json!({
            "id":"4aawyAB9vmqN3uQ7FjRGTy",
            "name":"Global Warming",
            "artists":[{"id":"0TnOYISbd1XYRBk9myaseg","name":"Pitbull"}],
            "images":[
                {"url":"https://i.scdn.co/image/small","width":64},
                {"url":"https://i.scdn.co/image/large","width":640},
                {"url":"https://evil.example/large","width":2000}
            ],
            "tracks":{"total":10},
            "release_date":"2012-11-16"
        });
        let album = normalize_album_ref(&album_json).unwrap();
        assert_eq!(album.get("imageUrl").and_then(Value::as_str), Some("https://i.scdn.co/image/large"));
        assert_eq!(album.get("totalTracks").and_then(Value::as_u64), Some(10));

        let track_json = json!({
            "id":"4uLU6hMCjMI75M1A2tKUQC",
            "name":"Never Gonna Give You Up",
            "duration_ms":213573,
            "type":"track",
            "artists":[{"id":"0gxyHStUsqpMadRV0Di1Qt","name":"Rick Astley"}],
            "album": album_json
        });
        let track = normalize_track(&track_json, None).unwrap();
        assert_eq!(track.get("title").and_then(Value::as_str), Some("Never Gonna Give You Up"));
        assert_eq!(track.get("imageUrl").and_then(Value::as_str), Some("https://i.scdn.co/image/large"));
        assert_eq!(track.get("uri").and_then(Value::as_str), Some("spotify:track:4uLU6hMCjMI75M1A2tKUQC"));
        assert!(normalize_track(&json!({"id":"4uLU6hMCjMI75M1A2tKUQC","name":"x","is_local":true}), None).is_none());
        assert!(normalize_track(&json!({"id":"4uLU6hMCjMI75M1A2tKUQC","name":"x","type":"episode"}), None).is_none());

        let playlist_json = json!({
            "id":"37i9dQZF1DXcBWIGoYBM5M",
            "name":"Today's Top Hits",
            "description":"Cover: Artist",
            "owner":{"display_name":"Spotify","id":"spotify"},
            "items":{"total":50},
            "collaborative":true,
            "images":[{"url":"https://mosaic.scdn.co/640/abc","width":640}]
        });
        let playlist = normalize_playlist(&playlist_json).unwrap();
        assert_eq!(playlist.get("trackCount").and_then(Value::as_u64), Some(50));
        assert_eq!(playlist.get("ownerName").and_then(Value::as_str), Some("Spotify"));
        assert_eq!(playlist.get("collaborative").and_then(Value::as_bool), Some(true));
        assert_eq!(playlist.get("imageUrl").and_then(Value::as_str), Some("https://mosaic.scdn.co/640/abc"));

        let artist_json = json!({"id":"0TnOYISbd1XYRBk9myaseg","name":"Pitbull","genres":["dance pop"],"followers":{"total":1234},"images":[]});
        let artist = normalize_artist(&artist_json).unwrap();
        assert_eq!(artist.get("name").and_then(Value::as_str), Some("Pitbull"));
        assert_eq!(artist.get("followers").and_then(Value::as_u64), Some(1234));
    }

    #[test]
    fn callback_page_has_no_external_resources() {
        let page = callback_page("Beast is connected", "Return to Beast.");
        assert!(page.contains("Return to Beast."));
        assert!(!page.contains("<script"));
        assert!(!page.contains("http://"));
        assert!(!page.contains("https://"));
    }
}
