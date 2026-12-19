use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::Mutex as AsyncMutex;




pub(super) const CONFIG_FILE: &str = "email-config.json";
pub(super) const ACCOUNTS_FILE: &str = "email-accounts.json";
pub(super) const DRAFTS_FILE: &str = "email-drafts.bin";
pub(super) const CACHE_DIR: &str = "email-cache";
pub(super) const AUTH_TIMEOUT: Duration = Duration::from_secs(300);
pub(super) const MAX_ATTACHMENT_BYTES: usize = 25 * 1024 * 1024;
pub(super) const MAX_ATTACHMENT_RESPONSE_BYTES: usize = 38 * 1024 * 1024;
pub(super) const MAX_IMAGE_BYTES: usize = 5 * 1024 * 1024;
pub(super) const MAX_DRAFTS: usize = 200;
pub(super) const MAX_BODY_BYTES: usize = 1_000_000;

pub(super) const GOOGLE_AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
pub(super) const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
pub(super) const GOOGLE_REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";
pub(super) const GOOGLE_USERINFO_URL: &str = "https://openidconnect.googleapis.com/v1/userinfo";
pub(super) const GOOGLE_GMAIL_API: &str = "https://gmail.googleapis.com/gmail/v1/users/me";
pub(super) const GOOGLE_SCOPE_READ: &str = "openid email profile https://www.googleapis.com/auth/gmail.readonly";
pub(super) const GOOGLE_SCOPE_SEND: &str = "https://www.googleapis.com/auth/gmail.send";
pub(super) const GOOGLE_PERMISSIONS_URL: &str = "https://myaccount.google.com/permissions";

pub(super) const MS_AUTH_URL: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
pub(super) const MS_TOKEN_URL: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
pub(super) const MS_GRAPH_API: &str = "https://graph.microsoft.com/v1.0";
pub(super) const MS_SCOPE_SEND: &str = "Mail.Send";
pub(super) const MS_PERMISSIONS_URL: &str = "https://account.live.com/consent/Manage";

pub(super) fn platform_supported() -> bool {
    cfg!(all(target_os = "windows", target_arch = "x86_64"))
}

pub(super) fn ensure_platform() -> Result<(), EmailError> {
    if platform_supported() {
        Ok(())
    } else {
        Err(EmailError::new(
            "unsupported",
            "Email connections are available in the Windows x64 desktop app.",
        ))
    }
}

pub(super) fn provider_label(provider: &str) -> &'static str {
    if provider == "microsoft" {
        "Outlook"
    } else {
        "Gmail"
    }
}

pub(super) fn normalize_provider(raw: &str) -> Result<String, EmailError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "google" => Ok("google".to_string()),
        "microsoft" => Ok("microsoft".to_string()),
        _ => Err(EmailError::new(
            "invalid_provider",
            "Choose Gmail or Microsoft Outlook.",
        )),
    }
}

pub(super) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

pub(super) fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = year - if month <= 2 { 1 } else { 0 };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let month_prime = month + if month > 2 { -3 } else { 9 };
    let day_of_year = (153 * month_prime + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

pub(super) fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let mut year = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    if month <= 2 {
        year += 1;
    }
    (year, month, day)
}

pub(super) fn iso_from_ms(ms: i64) -> String {
    let ms = ms.max(0);
    let days = ms / 86_400_000;
    let rem = ms % 86_400_000;
    let (year, month, day) = civil_from_days(days);
    let hours = rem / 3_600_000;
    let minutes = (rem % 3_600_000) / 60_000;
    let seconds = (rem % 60_000) / 1000;
    let millis = rem % 1000;
    format!(
        "{year:04}-{month:02}-{day:02}T{hours:02}:{minutes:02}:{seconds:02}.{millis:03}Z"
    )
}

pub(super) fn now_iso() -> String {
    iso_from_ms(now_ms() as i64)
}

pub(super) fn parse_rfc2822_to_iso(raw: &str) -> Option<String> {
    let text = raw.trim();
    if text.is_empty() {
        return None;
    }
    let rest = text.split_once(',').map(|(_, right)| right.trim()).unwrap_or(text);
    let parts: Vec<&str> = rest.split_whitespace().collect();
    if parts.len() < 5 {
        return None;
    }
    let day: i64 = parts[0].parse().ok()?;
    let month = match parts[1].to_ascii_lowercase().as_str() {
        "jan" => 1,
        "feb" => 2,
        "mar" => 3,
        "apr" => 4,
        "may" => 5,
        "jun" => 6,
        "jul" => 7,
        "aug" => 8,
        "sep" => 9,
        "oct" => 10,
        "nov" => 11,
        "dec" => 12,
        _ => return None,
    };
    let year_raw: i64 = parts[2].parse().ok()?;
    let year = if year_raw < 50 {
        2000 + year_raw
    } else if year_raw < 100 {
        1900 + year_raw
    } else {
        year_raw
    };
    let time_bits: Vec<&str> = parts[3].split(':').collect();
    if time_bits.len() < 2 {
        return None;
    }
    let hour: i64 = time_bits[0].parse().ok()?;
    let minute: i64 = time_bits[1].parse().ok()?;
    let second: i64 = time_bits.get(2).and_then(|v| v.parse().ok()).unwrap_or(0);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 || second > 60 {
        return None;
    }
    let tz = parts[4];
    let offset_seconds = if tz.eq_ignore_ascii_case("gmt") || tz.eq_ignore_ascii_case("utc") || tz.eq_ignore_ascii_case("ut") {
        0
    } else if tz.len() == 5
        && (tz.starts_with('+') || tz.starts_with('-'))
        && tz.as_bytes()[1..].iter().all(u8::is_ascii_digit)
    {
        let sign = if tz.starts_with('-') { -1 } else { 1 };
        let hours: i64 = tz[1..3].parse().ok()?;
        let minutes: i64 = tz[3..5].parse().ok()?;
        if hours > 23 || minutes > 59 {
            return None;
        }
        sign * (hours * 3600 + minutes * 60)
    } else {
        return None;
    };
    let days = days_from_civil(year, month, day);
    let epoch_seconds = days * 86_400 + hour * 3600 + minute * 60 + second - offset_seconds;
    Some(iso_from_ms(epoch_seconds * 1000))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailError {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after: Option<u64>,
}

impl EmailError {
    pub(super) fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            retry_after: None,
        }
    }

    pub(super) fn with_retry(code: &str, message: impl Into<String>, retry_after: Option<u64>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            retry_after,
        }
    }
}

impl std::fmt::Display for EmailError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for EmailError {}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct EmailConfig {
    pub(super) google_client_id: String,
    pub(super) microsoft_client_id: String,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct StoredTokens {
    pub(super) access_token: String,
    pub(super) refresh_token: String,
    pub(super) expires_at_ms: u64,
    pub(super) scope: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AccountRecord {
    pub(super) id: String,
    pub(super) provider: String,
    pub(super) email: String,
    #[serde(default)]
    pub(super) name: String,
    #[serde(default)]
    pub(super) remembered: bool,
    #[serde(default)]
    pub(super) send: bool,
    #[serde(default)]
    pub(super) needs_reconnect: bool,
    #[serde(default)]
    pub(super) cache_enabled: bool,
    #[serde(default)]
    pub(super) scopes: String,
    #[serde(default)]
    pub(super) created_at: String,
    #[serde(default)]
    pub(super) updated_at: String,
    #[serde(default)]
    pub(super) last_used_at: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountStatus {
    pub(super) id: String,
    pub(super) provider: String,
    pub(super) email: String,
    pub(super) name: String,
    pub(super) remembered: bool,
    pub(super) read: bool,
    pub(super) send: bool,
    pub(super) needs_reconnect: bool,
    pub(super) cache_enabled: bool,
    pub(super) cache_bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailStatus {
    pub(super) available: bool,
    pub(super) config: EmailConfig,
    pub(super) google_client_secret_set: bool,
    pub(super) accounts: Vec<AccountStatus>,
    pub(super) drafts_count: usize,
    pub(super) cache_total_bytes: u64,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
pub(super) struct AccountFile {
    pub(super) version: u32,
    pub(super) accounts: Vec<AccountRecord>,
}

#[derive(Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct EmailAddress {
    #[serde(default)]
    pub(super) name: String,
    #[serde(default)]
    pub(super) email: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Folder {
    pub(super) id: String,
    pub(super) name: String,
    #[serde(rename = "type")]
    pub(super) kind: String,
    #[serde(default)]
    pub(super) unread_count: u64,
    #[serde(default)]
    pub(super) total_count: u64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct EmailSummary {
    pub(super) id: String,
    #[serde(default)]
    pub(super) thread_id: String,
    #[serde(default)]
    pub(super) folder_id: String,
    #[serde(default)]
    pub(super) from: EmailAddress,
    #[serde(default)]
    pub(super) to: Vec<EmailAddress>,
    #[serde(default)]
    pub(super) cc: Vec<EmailAddress>,
    #[serde(default)]
    pub(super) subject: String,
    #[serde(default)]
    pub(super) snippet: String,
    #[serde(default)]
    pub(super) date: String,
    #[serde(default)]
    pub(super) unread: bool,
    #[serde(default)]
    pub(super) starred: bool,
    #[serde(default)]
    pub(super) has_attachments: bool,
    #[serde(default)]
    pub(super) important: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Attachment {
    pub(super) id: String,
    pub(super) name: String,
    #[serde(default)]
    pub(super) mime_type: String,
    #[serde(default)]
    pub(super) size: u64,
    #[serde(default)]
    pub(super) inline: bool,
    #[serde(default)]
    pub(super) content_id: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct EmailDetail {
    pub(super) id: String,
    #[serde(default)]
    pub(super) thread_id: String,
    #[serde(default)]
    pub(super) folder_id: String,
    #[serde(default)]
    pub(super) internet_message_id: String,
    #[serde(default)]
    pub(super) references: Vec<String>,
    #[serde(default)]
    pub(super) subject: String,
    #[serde(default)]
    pub(super) from: EmailAddress,
    #[serde(default)]
    pub(super) to: Vec<EmailAddress>,
    #[serde(default)]
    pub(super) cc: Vec<EmailAddress>,
    #[serde(default)]
    pub(super) bcc: Vec<EmailAddress>,
    #[serde(default)]
    pub(super) date: String,
    #[serde(default)]
    pub(super) unread: bool,
    #[serde(default)]
    pub(super) starred: bool,
    #[serde(default)]
    pub(super) body_html: String,
    #[serde(default)]
    pub(super) body_text: String,
    #[serde(default)]
    pub(super) attachments: Vec<Attachment>,
    #[serde(default)]
    pub(super) provider: String,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct EmailDraft {
    pub(super) id: String,
    pub(super) account_id: String,
    pub(super) kind: String,
    pub(super) to: String,
    pub(super) cc: String,
    pub(super) bcc: String,
    pub(super) subject: String,
    pub(super) body: String,
    pub(super) in_reply_to: String,
    pub(super) references: String,
    pub(super) thread_id: String,
    pub(super) source_message_id: String,
    pub(super) created_at: String,
    pub(super) updated_at: String,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
pub(super) struct DraftFile {
    pub(super) version: u32,
    pub(super) drafts: Vec<EmailDraft>,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Cached<T> {
    pub(super) saved_at_ms: u64,
    pub(super) value: T,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct CachedMessages {
    pub(super) messages: Vec<EmailSummary>,
    pub(super) next_page_token: String,
    pub(super) total: Option<u64>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CachedMessage {
    pub(super) message: EmailDetail,
    pub(super) thread: Vec<EmailDetail>,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub(super) struct AccountCache {
    pub(super) folders: Option<Cached<Vec<Folder>>>,
    pub(super) messages: HashMap<String, Cached<CachedMessages>>,
    pub(super) details: HashMap<String, Cached<CachedMessage>>,
}

pub(super) struct EmailInner {
    pub(super) cancel_auth: Arc<AtomicBool>,
    pub(super) auth_busy: Arc<AtomicBool>,
    pub(super) tokens: Arc<Mutex<HashMap<String, StoredTokens>>>,
    pub(super) session_accounts: Arc<Mutex<Vec<AccountRecord>>>,
    pub(super) client: Arc<Mutex<Option<reqwest::Client>>>,
    pub(super) refresh_lock: Arc<AsyncMutex<()>>,
}

#[derive(Clone)]
pub struct EmailState {
    pub(super) inner: Arc<EmailInner>,
}

impl EmailState {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(EmailInner {
                cancel_auth: Arc::new(AtomicBool::new(false)),
                auth_busy: Arc::new(AtomicBool::new(false)),
                tokens: Arc::new(Mutex::new(HashMap::new())),
                session_accounts: Arc::new(Mutex::new(Vec::new())),
                client: Arc::new(Mutex::new(None)),
                refresh_lock: Arc::new(AsyncMutex::new(())),
            }),
        }
    }
}

impl Default for EmailState {
    fn default() -> Self {
        Self::new()
    }
}

pub(super) fn lock_tokens(state: &EmailState) -> Result<std::sync::MutexGuard<'_, HashMap<String, StoredTokens>>, EmailError> {
    state
        .inner
        .tokens
        .lock()
        .map_err(|_| EmailError::new("internal", "Email session state is unavailable. Try again."))
}

pub(super) fn lock_sessions(state: &EmailState) -> Result<std::sync::MutexGuard<'_, Vec<AccountRecord>>, EmailError> {
    state
        .inner
        .session_accounts
        .lock()
        .map_err(|_| EmailError::new("internal", "Email session state is unavailable. Try again."))
}

pub(super) fn data_dir(app: &tauri::AppHandle) -> Result<PathBuf, EmailError> {
    let dir = crate::data_dir_for(app)
        .ok_or_else(|| EmailError::new("data_dir", "Could not find Beast's data folder."))?;
    fs::create_dir_all(&dir)
        .map_err(|_| EmailError::new("data_dir", "Could not open Beast's data folder."))?;
    Ok(dir)
}

pub(super) fn write_bytes_atomic(path: &Path, bytes: &[u8]) -> Result<(), EmailError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|_| EmailError::new("storage", "Could not create the email data folder."))?;
    }
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("email-data");
    let temp = path.with_file_name(format!(
        "{}.{}.tmp",
        file_name,
        URL_SAFE_NO_PAD.encode(random_bytes(4)?)
    ));
    fs::write(&temp, bytes)
        .map_err(|_| EmailError::new("storage", "Could not save local email data."))?;
    if fs::rename(&temp, path).is_err() {
        let _ = fs::remove_file(path);
        fs::rename(&temp, path)
            .map_err(|_| EmailError::new("storage", "Could not save local email data."))?;
    }
    Ok(())
}

pub(super) fn read_json_file<T: for<'de> Deserialize<'de>>(path: &Path) -> Option<T> {
    let raw = fs::read(path).ok()?;
    serde_json::from_slice(&raw).ok()
}

pub(super) fn write_json_file<T: Serialize>(path: &Path, value: &T) -> Result<(), EmailError> {
    let bytes = serde_json::to_vec_pretty(value)
        .map_err(|_| EmailError::new("storage", "Could not prepare local email data."))?;
    write_bytes_atomic(path, &bytes)
}

pub(super) fn load_config(dir: &Path) -> EmailConfig {
    read_json_file(&dir.join(CONFIG_FILE)).unwrap_or_default()
}

fn is_google_client_id(value: &str) -> bool {
    let Some(prefix) = value.strip_suffix(".apps.googleusercontent.com") else {
        return false;
    };
    let Some((project, suffix)) = prefix.split_once('-') else {
        return false;
    };
    !project.is_empty()
        && project.bytes().all(|byte| byte.is_ascii_digit())
        && !suffix.is_empty()
        && suffix
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn is_microsoft_client_id(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

fn clean_client_id(raw: &str, label: &str, microsoft: bool) -> Result<String, EmailError> {
    let value = raw.trim();
    if value.is_empty() {
        return Ok(String::new());
    }
    let valid_chars = value.len() <= 256
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'));
    let valid_shape = if microsoft {
        is_microsoft_client_id(value)
    } else {
        is_google_client_id(value)
    };
    if !valid_chars || !valid_shape {
        return Err(EmailError::new(
            "invalid_config",
            format!(
                "Check the {label}. Paste only the public application/client ID from the provider console — never a password, token, or client secret."
            ),
        ));
    }
    Ok(value.to_string())
}

pub(super) fn clean_google_client_id(raw: &str) -> Result<String, EmailError> {
    clean_client_id(raw, "Google client ID", false)
}

pub(super) fn clean_microsoft_client_id(raw: &str) -> Result<String, EmailError> {
    clean_client_id(raw, "Microsoft application (client) ID", true)
}

pub(super) fn clean_google_client_secret(raw: &str) -> Result<String, EmailError> {
    let value = raw.trim();
    if value.is_empty() {
        return Ok(String::new());
    }
    if !(8..=512).contains(&value.len()) || !value.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err(EmailError::new(
            "invalid_config",
            "Check the Google Desktop client secret. Paste only the secret from the Google Cloud client page. It is stored only in Windows Credential Manager.",
        ));
    }
    Ok(value.to_string())
}

pub(super) fn load_persisted_accounts(dir: &Path) -> Vec<AccountRecord> {
    let file: AccountFile = read_json_file(&dir.join(ACCOUNTS_FILE)).unwrap_or_default();
    file.accounts
        .into_iter()
        .filter(|account| validate_account_id(&account.id).is_ok() && !account.email.is_empty())
        .collect()
}

pub(super) fn save_persisted_accounts(dir: &Path, accounts: Vec<AccountRecord>) -> Result<(), EmailError> {
    write_json_file(
        &dir.join(ACCOUNTS_FILE),
        &AccountFile {
            version: 1,
            accounts,
        },
    )
}

pub(super) fn validate_account_id(id: &str) -> Result<(), EmailError> {
    if (8..=64).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        Ok(())
    } else {
        Err(EmailError::new(
            "invalid_account",
            "That email account reference is not valid.",
        ))
    }
}

pub(super) fn account_id_for(provider: &str, email: &str) -> String {
    let digest = Sha256::digest(format!("{provider}:{}", email.trim().to_ascii_lowercase()).as_bytes());
    digest.iter().take(12).map(|byte| format!("{byte:02x}")).collect()
}

pub(super) fn all_accounts(state: &EmailState, dir: &Path) -> Result<Vec<AccountRecord>, EmailError> {
    let mut result = load_persisted_accounts(dir);
    let session = lock_sessions(state)?.clone();
    for account in session {
        if !result.iter().any(|entry| entry.id == account.id) {
            result.push(account);
        }
    }
    Ok(result)
}

pub(super) fn find_account(state: &EmailState, dir: &Path, account_id: &str) -> Result<AccountRecord, EmailError> {
    validate_account_id(account_id)?;
    all_accounts(state, dir)?
        .into_iter()
        .find(|account| account.id == account_id)
        .ok_or_else(|| {
            EmailError::new(
                "account_missing",
                "That email account is not connected. Connect it again in Email.",
            )
        })
}

pub(super) fn update_account(state: &EmailState, dir: &Path, account: AccountRecord) -> Result<(), EmailError> {
    validate_account_id(&account.id)?;
    if account.remembered {
        lock_sessions(state)?.retain(|entry| entry.id != account.id);
        let mut persisted = load_persisted_accounts(dir);
        if let Some(position) = persisted.iter().position(|entry| entry.id == account.id) {
            persisted[position] = account;
        } else {
            persisted.push(account);
        }
        save_persisted_accounts(dir, persisted)
    } else {
        let mut persisted = load_persisted_accounts(dir);
        if persisted.iter().any(|entry| entry.id == account.id) {
            persisted.retain(|entry| entry.id != account.id);
            save_persisted_accounts(dir, persisted)?;
        }
        let mut session = lock_sessions(state)?;
        if let Some(position) = session.iter().position(|entry| entry.id == account.id) {
            session[position] = account;
        } else {
            session.push(account);
        }
        Ok(())
    }
}

pub(super) fn remove_account(state: &EmailState, dir: &Path, account_id: &str) -> Result<(), EmailError> {
    lock_sessions(state)?.retain(|entry| entry.id != account_id);
    let mut persisted = load_persisted_accounts(dir);
    if persisted.iter().any(|entry| entry.id == account_id) {
        persisted.retain(|entry| entry.id != account_id);
        save_persisted_accounts(dir, persisted)?;
    }
    Ok(())
}

pub(super) fn cache_file(dir: &Path, account_id: &str) -> PathBuf {
    dir.join(CACHE_DIR).join(format!("{account_id}.bin"))
}

pub(super) fn remove_cache_file(dir: &Path, account_id: &str) -> u64 {
    let path = cache_file(dir, account_id);
    let size = fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
    let _ = fs::remove_file(path);
    size
}

pub(super) fn cache_total_bytes(dir: &Path, only: Option<&str>) -> u64 {
    if let Some(account_id) = only {
        return fs::metadata(cache_file(dir, account_id))
            .map(|meta| meta.len())
            .unwrap_or(0);
    }
    let cache_dir = dir.join(CACHE_DIR);
    let Ok(entries) = fs::read_dir(cache_dir) else {
        return 0;
    };
    entries
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.path().is_file())
        .filter_map(|entry| entry.metadata().ok())
        .map(|meta| meta.len())
        .sum()
}


pub(super) fn random_bytes(length: usize) -> Result<Vec<u8>, EmailError> {
    let mut bytes = vec![0u8; length];
    getrandom::fill(&mut bytes).map_err(|_| {
        EmailError::new(
            "random_unavailable",
            "Windows could not generate a secure sign-in value. Try again.",
        )
    })?;
    Ok(bytes)
}
