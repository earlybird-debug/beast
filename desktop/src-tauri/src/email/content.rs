use std::fs;
use std::net::{IpAddr, SocketAddr, ToSocketAddrs};
use std::time::Duration;

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine as _;
use reqwest::redirect::Policy;
use serde::Serialize;
use serde_json::{json, Value};

use super::model::*;
use super::storage::*;
use super::provider_http::*;
use super::mime::*;
use super::gmail::*;
use super::graph::*;

/* ------------------------------------------------------------------ */
/* Attachments, remote images, drafts, and sending                     */
/* ------------------------------------------------------------------ */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentSaveResponse {
    pub(super) ok: bool,
    pub(super) saved: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) path: Option<String>,
    pub(super) name: String,
    pub(super) size: u64,
}

pub(super) fn sanitize_attachment_name(raw: &str) -> String {
    let base = raw.rsplit(|ch| ch == '/' || ch == '\\').next().unwrap_or("attachment");
    let cleaned: String = base
        .chars()
        .filter(|ch| !ch.is_control() && !matches!(ch, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').trim();
    let limited: String = trimmed.chars().take(120).collect();
    if limited.is_empty() {
        "attachment".to_string()
    } else {
        limited
    }
}

#[tauri::command(rename_all = "camelCase")]
pub async fn email_save_attachment(
    app: tauri::AppHandle,
    state: tauri::State<'_, EmailState>,
    account_id: String,
    message_id: String,
    attachment_id: String,
    suggested_name: Option<String>,
) -> Result<AttachmentSaveResponse, EmailError> {
    ensure_platform()?;
    let state = state.inner().clone();
    let dir = data_dir(&app)?;
    let account = find_account(&state, &dir, &account_id)?;
    let message_id = validate_identifier(&message_id, "message")?;
    let attachment_id = validate_identifier(&attachment_id, "attachment")?;
    let name = sanitize_attachment_name(suggested_name.as_deref().unwrap_or("attachment"));
    let picked = rfd::AsyncFileDialog::new()
        .set_title("Save email attachment")
        .set_file_name(&name)
        .save_file()
        .await;
    let Some(handle) = picked else {
        return Ok(AttachmentSaveResponse {
            ok: true,
            saved: false,
            path: None,
            name,
            size: 0,
        });
    };
    let bytes = if account.provider == "microsoft" {
        graph_attachment_bytes(&state, &dir, &account, &message_id, &attachment_id).await?
    } else {
        gmail_attachment_bytes(&state, &dir, &account, &message_id, &attachment_id).await?
    };
    let path = handle.path().to_path_buf();
    fs::write(&path, &bytes).map_err(|_| {
        EmailError::new(
            "save_failed",
            "Could not save that attachment to the chosen folder. Choose another folder and try again.",
        )
    })?;
    Ok(AttachmentSaveResponse {
        ok: true,
        saved: true,
        path: Some(path.to_string_lossy().to_string()),
        name,
        size: bytes.len() as u64,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageResponse {
    pub(super) ok: bool,
    pub(super) data_url: String,
    pub(super) content_type: String,
}

pub(super) fn validate_public_http_url(raw: &str) -> Result<url::Url, EmailError> {
    let value = raw.trim();
    if value.is_empty()
        || value.len() > 4096
        || value.chars().any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return Err(EmailError::new("invalid_url", "That image address is not valid."));
    }
    let url = url::Url::parse(value)
        .map_err(|_| EmailError::new("invalid_url", "That image address is not valid."))?;
    if !matches!(url.scheme(), "https" | "http")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(EmailError::new(
            "invalid_url",
            "Beast only loads images from public web addresses.",
        ));
    }
    Ok(url)
}

pub(super) fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let octets = v4.octets();
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.is_unspecified()
                || v4.is_documentation()
                || octets[0] == 0
                || (octets[0] == 100 && (64..128).contains(&octets[1])))
        }
        IpAddr::V6(v6) => {
            let public = !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || v6.is_unique_local()
                || v6.is_unicast_link_local());
            if !public {
                return false;
            }
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_public_ip(IpAddr::V4(mapped));
            }
            true
        }
    }
}

/// Validate the URL host and return the resolved public addresses for DNS pinning.
pub(super) fn ensure_public_host(url: &url::Url) -> Result<Option<(String, Vec<SocketAddr>)>, EmailError> {
    let blocked = || EmailError::new("blocked_url", "Beast only loads images from public web addresses.");
    match url.host() {
        Some(url::Host::Ipv4(ip)) => {
            if is_public_ip(IpAddr::V4(ip)) {
                Ok(None)
            } else {
                Err(blocked())
            }
        }
        Some(url::Host::Ipv6(ip)) => {
            if is_public_ip(IpAddr::V6(ip)) {
                Ok(None)
            } else {
                Err(blocked())
            }
        }
        Some(url::Host::Domain(name)) => {
            let lower = name.trim_end_matches('.').to_ascii_lowercase();
            if lower.is_empty()
                || lower == "localhost"
                || lower.ends_with(".localhost")
                || lower.ends_with(".local")
                || lower.ends_with(".internal")
                || lower.ends_with(".home.arpa")
            {
                return Err(blocked());
            }
            let port = url.port_or_known_default().unwrap_or(443);
            let addresses: Vec<SocketAddr> = (name, port)
                .to_socket_addrs()
                .map_err(|_| {
                    EmailError::new("network", "That image address could not be loaded. Check the address or your connection.")
                })?
                .collect();
            if addresses.is_empty() || addresses.iter().any(|address| !is_public_ip(address.ip())) {
                return Err(blocked());
            }
            Ok(Some((name.to_string(), addresses)))
        }
        None => Err(blocked()),
    }
}

#[tauri::command(rename_all = "camelCase")]
pub async fn email_fetch_image(
    _state: tauri::State<'_, EmailState>,
    url: String,
) -> Result<ImageResponse, EmailError> {
    ensure_platform()?;
    init_tls();
    let mut current = validate_public_http_url(&url)?;
    for _ in 0..=3 {
        let pinned = ensure_public_host(&current)?;
        let mut builder = reqwest::Client::builder()
            .user_agent(format!("Beast/{} (Windows; Tauri)", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(25))
            .redirect(Policy::none())
            .no_proxy();
        // Pin the validated public IPs so a second DNS lookup cannot reach a private address.
        if let Some((host, addresses)) = &pinned {
            builder = builder.resolve_to_addrs(host.as_str(), addresses.as_slice());
        }
        let client = builder
            .build()
            .map_err(|_| EmailError::new("network", "Could not prepare a secure connection for that image."))?;
        let response = client
            .get(current.clone())
            .header("Accept", "image/avif,image/webp,image/png,image/jpeg,image/gif,image/bmp")
            .send()
            .await
            .map_err(|_| EmailError::new("network", "That image could not be loaded. Check your connection and try again."))?;
        let status = response.status();
        if status.is_redirection() {
            let Some(location) = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|value| value.to_str().ok())
            else {
                return Err(EmailError::new("image_failed", "That image link redirected without a destination."));
            };
            let next = current
                .join(location)
                .map_err(|_| EmailError::new("invalid_url", "That image address is not valid."))?;
            current = validate_public_http_url(next.as_str())?;
            continue;
        }
        if !status.is_success() {
            return Err(EmailError::new(
                "image_failed",
                "That image could not be loaded. The sender's server did not return it.",
            ));
        }
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if !matches!(
            content_type.as_str(),
            "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/avif" | "image/bmp"
        ) {
            return Err(EmailError::new(
                "image_type",
                "That address did not return a supported image. Remote images must be PNG, JPEG, GIF, WebP, AVIF, or BMP.",
            ));
        }
        let bytes = read_limited_response(
            response,
            MAX_IMAGE_BYTES,
            "image_too_large",
            "That remote image is larger than 5 MB and was not loaded.",
            "That image could not be loaded. Check your connection and try again.",
        )
        .await?;
        return Ok(ImageResponse {
            ok: true,
            data_url: format!("data:{content_type};base64,{}", STANDARD.encode(&bytes)),
            content_type,
        });
    }
    Err(EmailError::new(
        "network",
        "That image address redirected too many times and was not loaded.",
    ))
}

#[tauri::command(rename_all = "camelCase")]
pub fn email_open_external(url: String) -> Result<Value, EmailError> {
    let trimmed = url.trim();
    if trimmed.is_empty()
        || trimmed.len() > 4096
        || trimmed.chars().any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return Err(EmailError::new("invalid_url", "That link is not valid."));
    }
    let parsed = url::Url::parse(trimmed)
        .map_err(|_| EmailError::new("invalid_url", "That link is not valid."))?;
    match parsed.scheme() {
        "http" | "https" => {
            if parsed.host().is_none() {
                return Err(EmailError::new("invalid_url", "That link is not valid."));
            }
        }
        "mailto" => {
            if parsed.path().trim().is_empty() {
                return Err(EmailError::new("invalid_url", "That email address is not valid."));
            }
        }
        _ => {
            return Err(EmailError::new(
                "invalid_url",
                "Beast can only open web and email links.",
            ))
        }
    }
    crate::extras::open_external_url(trimmed)
        .map_err(|_| EmailError::new("browser_open", "Could not open that link in your browser."))?;
    Ok(json!({ "ok": true }))
}

pub(super) fn normalize_draft_kind(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "reply" => "reply".to_string(),
        "replyall" | "reply_all" => "replyAll".to_string(),
        "forward" => "forward".to_string(),
        _ => "new".to_string(),
    }
}

pub(super) fn safe_draft_id(raw: &str) -> Option<String> {
    let value = raw.trim();
    if (1..=64).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        Some(value.to_string())
    } else {
        None
    }
}

pub(super) fn new_draft_id() -> Result<String, EmailError> {
    Ok(format!("dr_{}", URL_SAFE_NO_PAD.encode(random_bytes(9)?)))
}

pub(super) fn clean_draft_header(raw: &str, max_chars: usize) -> String {
    sanitize_header_text(raw).chars().take(max_chars).collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftsResponse {
    pub(super) ok: bool,
    pub(super) drafts: Vec<EmailDraft>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftSaveResponse {
    pub(super) ok: bool,
    pub(super) draft: EmailDraft,
}

#[tauri::command(rename_all = "camelCase")]
pub fn email_drafts_list(app: tauri::AppHandle) -> Result<DraftsResponse, EmailError> {
    ensure_platform()?;
    let dir = data_dir(&app)?;
    Ok(DraftsResponse {
        ok: true,
        drafts: load_drafts(&dir),
    })
}

#[tauri::command(rename_all = "camelCase")]
pub fn email_draft_save(
    app: tauri::AppHandle,
    draft: EmailDraft,
) -> Result<DraftSaveResponse, EmailError> {
    ensure_platform()?;
    let dir = data_dir(&app)?;
    let mut drafts = load_drafts(&dir);
    let id = match safe_draft_id(&draft.id) {
        Some(value) => value,
        None => new_draft_id()?,
    };
    let existing = drafts.iter().find(|item| item.id == id).cloned();
    if existing.is_none() && drafts.len() >= MAX_DRAFTS {
        return Err(EmailError::new(
            "drafts_full",
            "Local drafts are full. Delete an old draft before saving another.",
        ));
    }
    if draft.body.len() > MAX_BODY_BYTES {
        return Err(EmailError::new(
            "body_too_long",
            "That draft is too large. Keep the message under 1 MB.",
        ));
    }
    let now = now_iso();
    let next = EmailDraft {
        id: id.clone(),
        account_id: clean_draft_header(&draft.account_id, 64),
        kind: normalize_draft_kind(&draft.kind),
        to: clean_draft_header(&draft.to, 2000),
        cc: clean_draft_header(&draft.cc, 2000),
        bcc: clean_draft_header(&draft.bcc, 2000),
        subject: clean_draft_header(&draft.subject, 500),
        body: draft.body,
        in_reply_to: clean_draft_header(&draft.in_reply_to, 1000),
        references: clean_draft_header(&draft.references, 4000),
        thread_id: clean_draft_header(&draft.thread_id, 512),
        source_message_id: clean_draft_header(&draft.source_message_id, 512),
        created_at: existing
            .as_ref()
            .map(|item| item.created_at.clone())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| now.clone()),
        updated_at: now,
    };
    if let Some(position) = drafts.iter().position(|item| item.id == next.id) {
        drafts[position] = next.clone();
    } else {
        drafts.push(next.clone());
    }
    save_drafts(&dir, drafts)?;
    Ok(DraftSaveResponse {
        ok: true,
        draft: next,
    })
}

#[tauri::command(rename_all = "camelCase")]
pub fn email_draft_delete(app: tauri::AppHandle, draft_id: String) -> Result<Value, EmailError> {
    ensure_platform()?;
    let dir = data_dir(&app)?;
    let mut drafts = load_drafts(&dir);
    let before = drafts.len();
    drafts.retain(|item| item.id != draft_id.trim());
    if drafts.len() != before {
        save_drafts(&dir, drafts)?;
    }
    Ok(json!({ "ok": true }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendResponse {
    pub(super) ok: bool,
    pub(super) id: String,
    pub(super) thread_id: String,
    pub(super) sent_at: String,
}

#[tauri::command(rename_all = "camelCase")]
pub async fn email_send(
    app: tauri::AppHandle,
    state: tauri::State<'_, EmailState>,
    account_id: String,
    draft_id: Option<String>,
    kind: Option<String>,
    to: Option<String>,
    cc: Option<String>,
    bcc: Option<String>,
    subject: Option<String>,
    body: Option<String>,
    in_reply_to: Option<String>,
    references: Option<String>,
    thread_id: Option<String>,
    source_message_id: Option<String>,
) -> Result<SendResponse, EmailError> {
    ensure_platform()?;
    let state = state.inner().clone();
    let dir = data_dir(&app)?;
    let account = find_account(&state, &dir, &account_id)?;
    if !account.send {
        return Err(EmailError::new(
            "send_not_enabled",
            "Sending is off for this account. Enable sending in Email account settings first.",
        ));
    }
    let _ = source_message_id;
    let kind = normalize_draft_kind(kind.as_deref().unwrap_or("new"));
    let to_list = parse_recipients_input(to.as_deref().unwrap_or(""), "To")?;
    let cc_list = parse_recipients_input(cc.as_deref().unwrap_or(""), "Cc")?;
    let bcc_list = parse_recipients_input(bcc.as_deref().unwrap_or(""), "Bcc")?;
    let subject_clean = sanitize_header_text(subject.as_deref().unwrap_or(""));
    let body_value = body.unwrap_or_default();
    if subject_clean.chars().count() > 500 {
        return Err(EmailError::new(
            "subject_too_long",
            "Keep the subject to 500 characters or less.",
        ));
    }
    let mime = build_mime_message(
        &account.email,
        &to_list,
        &cc_list,
        &bcc_list,
        &subject_clean,
        &body_value,
        in_reply_to.as_deref().unwrap_or(""),
        references.as_deref().unwrap_or(""),
    )?;
    let thread = if matches!(kind.as_str(), "reply" | "replyAll") {
        validate_identifier(thread_id.as_deref().unwrap_or(""), "thread")?
    } else {
        String::new()
    };
    let thread_for_gmail = if thread.is_empty() { None } else { Some(thread.as_str()) };
    let (provider_id, provider_thread) = if account.provider == "microsoft" {
        graph_send_mail(&state, &dir, &account, &mime).await?
    } else {
        gmail_send_message(&state, &dir, &account, &mime, thread_for_gmail.unwrap_or("")).await?
    };
    if let Some(draft_id) = draft_id.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        let mut drafts = load_drafts(&dir);
        let before = drafts.len();
        drafts.retain(|item| item.id != draft_id);
        if drafts.len() != before {
            let _ = save_drafts(&dir, drafts);
        }
    }
    Ok(SendResponse {
        ok: true,
        id: provider_id,
        thread_id: if provider_thread.is_empty() { thread } else { provider_thread },
        sent_at: now_iso_utc(),
    })
}
