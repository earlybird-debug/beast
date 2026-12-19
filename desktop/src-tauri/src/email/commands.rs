use std::fs;
use std::path::Path;
use std::sync::atomic::Ordering;

use serde::Serialize;
use serde_json::{json, Value};

use super::model::*;
use super::storage::*;
use super::provider_http::*;
use super::oauth::*;
use super::gmail::*;
use super::graph::*;

/* ------------------------------------------------------------------ */
/* Command helpers and cached API flows                                */
/* ------------------------------------------------------------------ */

pub(super) fn build_status(state: &EmailState, dir: &Path) -> EmailStatus {
    let config = load_config(dir);
    let accounts = all_accounts(state, dir).unwrap_or_default();
    let mut statuses = Vec::new();
    for account in accounts {
        let has_tokens = tokens_for(state, &account).ok().flatten().is_some();
        let cache_bytes = cache_total_bytes(dir, Some(&account.id));
        statuses.push(AccountStatus {
            id: account.id,
            provider: account.provider,
            email: account.email,
            name: account.name,
            remembered: account.remembered,
            read: true,
            send: account.send,
            needs_reconnect: account.needs_reconnect || !has_tokens,
            cache_enabled: account.cache_enabled,
            cache_bytes,
        });
    }
    EmailStatus {
        available: platform_supported(),
        config,
        google_client_secret_set: google_client_secret_present(),
        accounts: statuses,
        drafts_count: load_drafts(dir).len(),
        cache_total_bytes: cache_total_bytes(dir, None),
    }
}

pub(super) fn is_offline_error(error: &EmailError) -> bool {
    matches!(error.code.as_str(), "network" | "provider_unavailable")
}

pub(super) fn provider_for(account: &AccountRecord) -> String {
    account.provider.clone()
}

pub(super) async fn provider_fetch_folders(
    state: &EmailState,
    dir: &Path,
    account: &AccountRecord,
) -> Result<Vec<Folder>, EmailError> {
    if provider_for(account) == "microsoft" {
        graph_fetch_folders(state, dir, account).await
    } else {
        gmail_fetch_folders(state, dir, account).await
    }
}

pub(super) async fn provider_fetch_messages(
    state: &EmailState,
    dir: &Path,
    account: &AccountRecord,
    folder_id: &str,
    query: &str,
    page_token: &str,
    page_size: usize,
) -> Result<CachedMessages, EmailError> {
    if provider_for(account) == "microsoft" {
        graph_fetch_messages(state, dir, account, folder_id, query, page_token, page_size).await
    } else {
        gmail_fetch_messages(state, dir, account, folder_id, query, page_token, page_size).await
    }
}

pub(super) async fn provider_fetch_message(
    state: &EmailState,
    dir: &Path,
    account: &AccountRecord,
    message_id: &str,
) -> Result<CachedMessage, EmailError> {
    if provider_for(account) == "microsoft" {
        graph_fetch_message(state, dir, account, message_id).await
    } else {
        gmail_fetch_message(state, dir, account, message_id).await
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoldersResponse {
    pub(super) ok: bool,
    pub(super) folders: Vec<Folder>,
    pub(super) from_cache: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessagesResponse {
    pub(super) ok: bool,
    pub(super) messages: Vec<EmailSummary>,
    pub(super) next_page_token: String,
    pub(super) total: Option<u64>,
    pub(super) from_cache: bool,
    pub(super) offline: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageResponse {
    pub(super) ok: bool,
    pub(super) message: EmailDetail,
    pub(super) thread: Vec<EmailDetail>,
    pub(super) from_cache: bool,
    pub(super) offline: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisconnectResponse {
    pub(super) ok: bool,
    pub(super) revoked: bool,
    pub(super) message: String,
    pub(super) permissions_url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClearCacheResponse {
    pub(super) ok: bool,
    pub(super) cleared_bytes: u64,
}

#[tauri::command(rename_all = "camelCase")]
pub fn email_status(
    app: tauri::AppHandle,
    state: tauri::State<'_, EmailState>,
) -> Result<EmailStatus, EmailError> {
    let dir = data_dir(&app)?;
    Ok(build_status(state.inner(), &dir))
}

#[tauri::command(rename_all = "camelCase")]
pub fn email_config_set(
    app: tauri::AppHandle,
    state: tauri::State<'_, EmailState>,
    config: EmailConfig,
) -> Result<EmailStatus, EmailError> {
    ensure_platform()?;
    let dir = data_dir(&app)?;
    let cleaned = EmailConfig {
        google_client_id: clean_google_client_id(&config.google_client_id)?,
        microsoft_client_id: clean_microsoft_client_id(&config.microsoft_client_id)?,
    };
    write_json_file(&dir.join(CONFIG_FILE), &cleaned)?;
    Ok(build_status(state.inner(), &dir))
}

#[tauri::command(rename_all = "camelCase")]
pub fn email_google_secret_set(
    app: tauri::AppHandle,
    state: tauri::State<'_, EmailState>,
    secret: String,
) -> Result<EmailStatus, EmailError> {
    ensure_platform()?;
    let dir = data_dir(&app)?;
    let cleaned = clean_google_client_secret(&secret)?;
    if cleaned.is_empty() {
        crate::extras::secure_email_google_secret_delete().map_err(|_| {
            EmailError::new(
                "secure_store",
                "Windows Credential Manager could not remove the saved Google client secret.",
            )
        })?;
    } else {
        crate::extras::secure_email_google_secret_set(&cleaned).map_err(|_| {
            EmailError::new(
                "secure_store",
                "Windows Credential Manager could not save the Google client secret.",
            )
        })?;
    }
    Ok(build_status(state.inner(), &dir))
}

#[tauri::command(rename_all = "camelCase")]
pub async fn email_connect(
    app: tauri::AppHandle,
    state: tauri::State<'_, EmailState>,
    provider: String,
    remember: bool,
) -> Result<EmailStatus, EmailError> {
    ensure_platform()?;
    let provider = normalize_provider(&provider)?;
    let state = state.inner().clone();
    let dir = data_dir(&app)?;
    let config = load_config(&dir);
    let client_id = client_id_for(&config, &provider)?;
    let _guard = begin_auth(&state)?;
    let scopes = scopes_for(&provider, false, remember);
    let outcome = run_oauth(&state, &provider, &client_id, &scopes, remember).await?;
    let granted_scope = if outcome.scope.trim().is_empty() {
        scopes.clone()
    } else {
        outcome.scope.clone()
    };
    if !scope_has_read(&provider, &granted_scope) {
        return Err(EmailError::new(
            "permission_denied",
            format!(
                "{} did not grant permission to read mail. Approve read access and try again.",
                provider_label(&provider)
            ),
        ));
    }
    let existing = all_accounts(&state, &dir)?
        .into_iter()
        .find(|account| account.provider == provider && account.email.eq_ignore_ascii_case(&outcome.email));
    let id = existing
        .as_ref()
        .map(|account| account.id.clone())
        .unwrap_or_else(|| account_id_for(&provider, &outcome.email));
    validate_account_id(&id)?;
    let mut refresh = outcome.refresh_token.clone();
    if remember && refresh.trim().is_empty() {
        if let Some(old) = existing.as_ref() {
            if old.remembered {
                if let Ok(Some(old_tokens)) = tokens_for(&state, old) {
                    refresh = old_tokens.refresh_token;
                }
            }
        }
        if refresh.trim().is_empty() {
            return Err(EmailError::new(
                "auth_failed",
                format!("{} did not return a long-lived connection token. Try connecting again and approve access.", provider_label(&provider)),
            ));
        }
    }
    if let Some(old) = existing.as_ref() {
        if old.remembered && !remember {
            let _ = crate::extras::secure_email_token_delete(&old.id);
        }
    }
    let now = now_iso();
    let created = existing
        .as_ref()
        .map(|account| account.created_at.clone())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| now.clone());
    let email = outcome.email.clone();
    let name = if outcome.name.trim().is_empty() {
        email.split('@').next().unwrap_or(&email).to_string()
    } else {
        outcome.name.clone()
    };
    let account = AccountRecord {
        id: id.clone(),
        provider: provider.clone(),
        email,
        name,
        remembered: remember,
        send: false,
        needs_reconnect: false,
        cache_enabled: remember && existing.as_ref().map(|old| old.cache_enabled).unwrap_or(false),
        scopes: outcome.scope.clone(),
        created_at: created,
        updated_at: now.clone(),
        last_used_at: now,
    };
    let tokens = StoredTokens {
        access_token: outcome.access_token,
        refresh_token: if remember { refresh } else { String::new() },
        expires_at_ms: outcome.expires_at_ms,
        scope: outcome.scope,
    };
    store_tokens(&state, &account, tokens)?;
    update_account(&state, &dir, account)?;
    if !remember && existing.is_some() {
        remove_cache_file(&dir, &id);
    }
    Ok(build_status(&state, &dir))
}

#[tauri::command(rename_all = "camelCase")]
pub fn email_cancel_connect(state: tauri::State<'_, EmailState>) -> Value {
    state.inner().inner.cancel_auth.store(true, Ordering::SeqCst);
    json!({ "ok": true })
}

pub(super) async fn finish_reconnect(
    app: &tauri::AppHandle,
    state: &EmailState,
    account_id: &str,
    enable_send_only: bool,
) -> Result<EmailStatus, EmailError> {
    ensure_platform()?;
    let dir = data_dir(app)?;
    let existing = find_account(state, &dir, account_id)?;
    let provider = existing.provider.clone();
    let config = load_config(&dir);
    let client_id = client_id_for(&config, &provider)?;
    let send_scope = existing.send || enable_send_only;
    let remember = existing.remembered;
    let old_tokens = tokens_for(state, &existing).ok().flatten();
    let _guard = begin_auth(state)?;
    let scopes = scopes_for(&provider, send_scope, remember);
    let outcome = run_oauth(state, &provider, &client_id, &scopes, remember).await?;
    let granted_scope = if outcome.scope.trim().is_empty() {
        scopes.clone()
    } else {
        outcome.scope.clone()
    };
    if !scope_has_read(&provider, &granted_scope) {
        return Err(EmailError::new(
            "permission_denied",
            format!(
                "{} did not grant permission to read mail. Approve read access and try again.",
                provider_label(&provider)
            ),
        ));
    }
    if send_scope && !scope_has_send(&provider, &granted_scope) {
        return Err(EmailError::new(
            "permission_denied",
            format!(
                "{} did not grant permission to send mail. Approve the send permission and try again.",
                provider_label(&provider)
            ),
        ));
    }
    if !outcome.email.trim().eq_ignore_ascii_case(existing.email.trim()) {
        return Err(EmailError::new(
            "account_mismatch",
            "That sign-in used a different mailbox. Sign in with the same email address, or add the other account from Add account.",
        ));
    }
    let mut refresh = outcome.refresh_token.clone();
    if refresh.trim().is_empty() {
        if let Some(old) = old_tokens.as_ref() {
            if !old.refresh_token.is_empty() {
                refresh = old.refresh_token.clone();
            }
        }
    }
    if remember && refresh.trim().is_empty() {
        return Err(EmailError::new(
            "auth_failed",
            format!("{} did not return a long-lived connection token. Try connecting again and approve access.", provider_label(&provider)),
        ));
    }
    let now = now_iso();
    let mut account = existing;
    account.email = outcome.email.clone();
    account.name = if outcome.name.trim().is_empty() {
        outcome.email.split('@').next().unwrap_or(&outcome.email).to_string()
    } else {
        outcome.name.clone()
    };
    account.send = send_scope;
    account.needs_reconnect = false;
    account.scopes = outcome.scope.clone();
    account.updated_at = now.clone();
    account.last_used_at = now;
    let tokens = StoredTokens {
        access_token: outcome.access_token,
        refresh_token: refresh,
        expires_at_ms: outcome.expires_at_ms,
        scope: outcome.scope,
    };
    store_tokens(state, &account, tokens)?;
    update_account(state, &dir, account)?;
    Ok(build_status(state, &dir))
}

#[tauri::command(rename_all = "camelCase")]
pub async fn email_reconnect(
    app: tauri::AppHandle,
    state: tauri::State<'_, EmailState>,
    account_id: String,
) -> Result<EmailStatus, EmailError> {
    let state = state.inner().clone();
    finish_reconnect(&app, &state, &account_id, false).await
}

#[tauri::command(rename_all = "camelCase")]
pub async fn email_enable_send(
    app: tauri::AppHandle,
    state: tauri::State<'_, EmailState>,
    account_id: String,
) -> Result<EmailStatus, EmailError> {
    let state = state.inner().clone();
    finish_reconnect(&app, &state, &account_id, true).await
}

pub(super) async fn gmail_revoke_token(state: &EmailState, token: &str) -> bool {
    let Ok(client) = http_client(state) else {
        return false;
    };
    let form = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("token", token)
        .finish();
    let result = client
        .post(GOOGLE_REVOKE_URL)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(form)
        .send()
        .await;
    match result {
        Ok(response) => response.status().is_success(),
        Err(_) => false,
    }
}

#[tauri::command(rename_all = "camelCase")]
pub async fn email_disconnect(
    app: tauri::AppHandle,
    state: tauri::State<'_, EmailState>,
    account_id: String,
) -> Result<DisconnectResponse, EmailError> {
    ensure_platform()?;
    let state = state.inner().clone();
    let dir = data_dir(&app)?;
    let account = find_account(&state, &dir, &account_id)?;
    let removed_tokens = tokens_for(&state, &account).ok().flatten();
    delete_tokens(&state, &account.id, account.remembered)?;
    remove_account(&state, &dir, &account.id)?;
    remove_cache_file(&dir, &account.id);
    let mut revoked = false;
    if account.provider == "google" {
        if let Some(tokens) = removed_tokens.as_ref() {
            let token_to_revoke = if !tokens.refresh_token.is_empty() {
                tokens.refresh_token.as_str()
            } else {
                tokens.access_token.as_str()
            };
            if !token_to_revoke.is_empty() {
                revoked = gmail_revoke_token(&state, token_to_revoke).await;
            }
        }
    }
    let (permissions_url, message) = if account.provider == "microsoft" {
        (
            MS_PERMISSIONS_URL,
            "Disconnected locally. Tokens, cached mail, and the account record were removed from Beast. To remove Microsoft's app permission too, use the Microsoft account permissions page.".to_string(),
        )
    } else if revoked {
        (
            GOOGLE_PERMISSIONS_URL,
            "Disconnected. Local tokens, cached mail, and the account record were removed, and Google access was revoked.".to_string(),
        )
    } else {
        (
            GOOGLE_PERMISSIONS_URL,
            "Disconnected locally. Tokens, cached mail, and the account record were removed from Beast. Revoke access at Google Account permissions if Google still lists Beast.".to_string(),
        )
    };
    Ok(DisconnectResponse {
        ok: true,
        revoked,
        message,
        permissions_url: permissions_url.to_string(),
    })
}

#[tauri::command(rename_all = "camelCase")]
pub fn email_set_cache(
    app: tauri::AppHandle,
    state: tauri::State<'_, EmailState>,
    account_id: String,
    enabled: bool,
) -> Result<EmailStatus, EmailError> {
    ensure_platform()?;
    let state = state.inner();
    let dir = data_dir(&app)?;
    let mut account = find_account(state, &dir, &account_id)?;
    if enabled && !account.remembered {
        return Err(EmailError::new(
            "cache_remember_required",
            "Turn on Remember this connection and reconnect before caching mail on this PC.",
        ));
    }
    if account.cache_enabled != enabled {
        account.cache_enabled = enabled;
        account.updated_at = now_iso();
        update_account(state, &dir, account)?;
    }
    if !enabled {
        remove_cache_file(&dir, &account_id);
    }
    Ok(build_status(state, &dir))
}

#[tauri::command(rename_all = "camelCase")]
pub fn email_clear_cache(
    app: tauri::AppHandle,
    account_id: Option<String>,
) -> Result<ClearCacheResponse, EmailError> {
    ensure_platform()?;
    let dir = data_dir(&app)?;
    let cleared_bytes = if let Some(account_id) = account_id.filter(|value| !value.trim().is_empty()) {
        validate_account_id(account_id.trim())?;
        remove_cache_file(&dir, account_id.trim())
    } else {
        let cache_dir = dir.join(CACHE_DIR);
        let mut total = 0u64;
        if let Ok(entries) = fs::read_dir(&cache_dir) {
            for entry in entries.filter_map(|item| item.ok()) {
                let path = entry.path();
                if path.is_file() {
                    total += entry.metadata().map(|meta| meta.len()).unwrap_or(0);
                    let _ = fs::remove_file(path);
                }
            }
        }
        total
    };
    Ok(ClearCacheResponse {
        ok: true,
        cleared_bytes,
    })
}

#[tauri::command(rename_all = "camelCase")]
pub async fn email_list_folders(
    app: tauri::AppHandle,
    state: tauri::State<'_, EmailState>,
    account_id: String,
) -> Result<FoldersResponse, EmailError> {
    ensure_platform()?;
    let state = state.inner().clone();
    let dir = data_dir(&app)?;
    let account = find_account(&state, &dir, &account_id)?;
    match provider_fetch_folders(&state, &dir, &account).await {
        Ok(folders) => {
            if account.cache_enabled {
                let mut cache = load_account_cache(&dir, &account.id);
                cache.folders = Some(Cached {
                    saved_at_ms: now_ms(),
                    value: folders.clone(),
                });
                save_account_cache(&dir, &account.id, cache);
            }
            Ok(FoldersResponse {
                ok: true,
                folders,
                from_cache: false,
            })
        }
        Err(error) => {
            if account.cache_enabled && is_offline_error(&error) {
                let cache = load_account_cache(&dir, &account.id);
                if let Some(cached) = cache.folders {
                    return Ok(FoldersResponse {
                        ok: true,
                        folders: cached.value,
                        from_cache: true,
                    });
                }
            }
            Err(error)
        }
    }
}

#[tauri::command(rename_all = "camelCase")]
pub async fn email_list_messages(
    app: tauri::AppHandle,
    state: tauri::State<'_, EmailState>,
    account_id: String,
    folder_id: Option<String>,
    query: Option<String>,
    page_token: Option<String>,
    page_size: Option<u32>,
) -> Result<MessagesResponse, EmailError> {
    ensure_platform()?;
    let state = state.inner().clone();
    let dir = data_dir(&app)?;
    let account = find_account(&state, &dir, &account_id)?;
    let folder_raw = folder_id.unwrap_or_default();
    let folder_clean = folder_raw.trim();
    let folder = if folder_clean.is_empty() || folder_clean == "all" {
        "all".to_string()
    } else {
        validate_identifier(folder_clean, "folder")?
    };
    let query = validate_query(query.as_deref().unwrap_or(""))?;
    let page_token = page_token.unwrap_or_default();
    let page_token = page_token.trim().to_string();
    if page_token.len() > 8192 || page_token.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
        return Err(EmailError::new("invalid_page", "The next page link is not valid. Refresh the folder and try again."));
    }
    let page_size = page_size.unwrap_or(25).clamp(1, 50) as usize;
    let key = cache_key(&[&account.id, &folder, &query, &page_token, &page_size.to_string()]);
    let cached = if account.cache_enabled {
        load_account_cache(&dir, &account.id).messages.get(&key).cloned()
    } else {
        None
    };
    match provider_fetch_messages(&state, &dir, &account, &folder, &query, &page_token, page_size).await {
        Ok(payload) => {
            if account.cache_enabled {
                let mut cache = load_account_cache(&dir, &account.id);
                cache.messages.insert(
                    key,
                    Cached {
                        saved_at_ms: now_ms(),
                        value: payload.clone(),
                    },
                );
                save_account_cache(&dir, &account.id, cache);
            }
            Ok(MessagesResponse {
                ok: true,
                messages: payload.messages,
                next_page_token: payload.next_page_token,
                total: payload.total,
                from_cache: false,
                offline: false,
            })
        }
        Err(error) => {
            if is_offline_error(&error) {
                if let Some(cached) = cached {
                    return Ok(MessagesResponse {
                        ok: true,
                        messages: cached.value.messages,
                        next_page_token: cached.value.next_page_token,
                        total: cached.value.total,
                        from_cache: true,
                        offline: true,
                    });
                }
            }
            Err(error)
        }
    }
}

#[tauri::command(rename_all = "camelCase")]
pub async fn email_get_message(
    app: tauri::AppHandle,
    state: tauri::State<'_, EmailState>,
    account_id: String,
    message_id: String,
) -> Result<MessageResponse, EmailError> {
    ensure_platform()?;
    let state = state.inner().clone();
    let dir = data_dir(&app)?;
    let account = find_account(&state, &dir, &account_id)?;
    let message_id = validate_identifier(&message_id, "message")?;
    let key = cache_key(&[&account.id, &message_id]);
    let cached = if account.cache_enabled {
        load_account_cache(&dir, &account.id).details.get(&key).cloned()
    } else {
        None
    };
    match provider_fetch_message(&state, &dir, &account, &message_id).await {
        Ok(payload) => {
            if account.cache_enabled {
                let mut cache = load_account_cache(&dir, &account.id);
                cache.details.insert(
                    key,
                    Cached {
                        saved_at_ms: now_ms(),
                        value: payload.clone(),
                    },
                );
                save_account_cache(&dir, &account.id, cache);
            }
            Ok(MessageResponse {
                ok: true,
                message: payload.message,
                thread: payload.thread,
                from_cache: false,
                offline: false,
            })
        }
        Err(error) => {
            if is_offline_error(&error) {
                if let Some(cached) = cached {
                    return Ok(MessageResponse {
                        ok: true,
                        message: cached.value.message,
                        thread: cached.value.thread,
                        from_cache: true,
                        offline: true,
                    });
                }
            }
            Err(error)
        }
    }
}
