use std::collections::HashMap;
use std::path::Path;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use reqwest::Method;
use serde_json::{json, Value};

use super::model::*;
use super::provider_http::*;
use super::http::*;
use super::mime::*;

/* ------------------------------------------------------------------ */
/* Gmail API                                                           */
/* ------------------------------------------------------------------ */

pub(super) fn gmail_headers(payload: &Value) -> HashMap<String, String> {
    let mut headers = HashMap::new();
    if let Some(items) = payload.get("headers").and_then(Value::as_array) {
        for item in items {
            let name = item.get("name").and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
            let value = item.get("value").and_then(Value::as_str).unwrap_or("");
            if !name.is_empty() {
                headers.insert(name, value.to_string());
            }
        }
    }
    headers
}

pub(super) struct GmailBodyParts {
    pub(super) html: String,
    pub(super) text: String,
    pub(super) attachments: Vec<Attachment>,
}

pub(super) fn gmail_collect_parts(part: &Value, out: &mut GmailBodyParts) {
    if !part.is_object() {
        return;
    }
    let mime = part.get("mimeType").and_then(Value::as_str).unwrap_or("");
    let filename = part.get("filename").and_then(Value::as_str).unwrap_or("");
    let headers = gmail_headers(part);
    let attachment_id = part
        .get("body")
        .and_then(|body| body.get("attachmentId"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let has_filename = !filename.trim().is_empty();
    if !attachment_id.is_empty() {
        let disposition = headers.get("content-disposition").cloned().unwrap_or_default().to_ascii_lowercase();
        let content_id = headers
            .get("content-id")
            .map(|value| value.trim().trim_start_matches('<').trim_end_matches('>').to_string())
            .unwrap_or_default();
        let size = part
            .get("body")
            .and_then(|body| body.get("size"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        out.attachments.push(Attachment {
            id: attachment_id.to_string(),
            name: if filename.trim().is_empty() { "attachment".to_string() } else { filename.trim().to_string() },
            mime_type: if mime.is_empty() { "application/octet-stream" } else { mime }.to_string(),
            size,
            inline: disposition.contains("inline"),
            content_id,
        });
    } else if !has_filename {
        if mime.eq_ignore_ascii_case("text/html") && out.html.is_empty() {
            if let Some(data) = part.get("body").and_then(|body| body.get("data")).and_then(Value::as_str) {
                if let Some(bytes) = decode_base64_any(data) {
                    out.html = String::from_utf8_lossy(&bytes).to_string();
                }
            }
        } else if mime.eq_ignore_ascii_case("text/plain") && out.text.is_empty() {
            if let Some(data) = part.get("body").and_then(|body| body.get("data")).and_then(Value::as_str) {
                if let Some(bytes) = decode_base64_any(data) {
                    out.text = String::from_utf8_lossy(&bytes).to_string();
                }
            }
        }
    }
    if let Some(children) = part.get("parts").and_then(Value::as_array) {
        for child in children {
            gmail_collect_parts(child, out);
        }
    }
}

pub(super) fn gmail_payload_has_attachment(part: &Value) -> bool {
    let filename = part.get("filename").and_then(Value::as_str).unwrap_or("");
    if !filename.trim().is_empty() {
        return true;
    }
    let attachment_id = part
        .get("body")
        .and_then(|body| body.get("attachmentId"))
        .and_then(Value::as_str)
        .unwrap_or("");
    if !attachment_id.trim().is_empty() {
        return true;
    }
    if let Some(children) = part.get("parts").and_then(Value::as_array) {
        return children.iter().any(gmail_payload_has_attachment);
    }
    false
}

/// Partial response fields for list rows. Gmail omits parts entirely for
/// `format=metadata`, so use `format=full` with a small bounded field selector
/// to get headers and attachment filenames without message bodies.
const GMAIL_SUMMARY_FIELDS: &str = "id,threadId,labelIds,snippet,payload(filename,mimeType,body(attachmentId),headers,parts(filename,mimeType,body(attachmentId),parts(filename,mimeType,body(attachmentId),parts(filename,mimeType,body(attachmentId)))))";

/// Gmail system labels that Beast shows, with friendly names and folder kinds.
/// Other system labels (for example YELLOW_STAR, CHAT, and categories) are hidden.
const GMAIL_SYSTEM_FOLDERS: &[(&str, &str, &str)] = &[
    ("INBOX", "Inbox", "inbox"),
    ("SENT", "Sent", "sent"),
    ("DRAFT", "Drafts", "drafts"),
    ("STARRED", "Starred", "custom"),
    ("IMPORTANT", "Important", "custom"),
    ("UNREAD", "Unread", "custom"),
    ("SPAM", "Spam", "spam"),
    ("TRASH", "Trash", "trash"),
];

pub(super) fn gmail_folder_from_label(label: &Value) -> Option<Folder> {
    let id = label.get("id").and_then(Value::as_str).unwrap_or("");
    if id.is_empty() || id == "CHAT" || id.starts_with("CATEGORY_") {
        return None;
    }
    let label_type = label.get("type").and_then(Value::as_str).unwrap_or("");
    let (name, kind) = if label_type == "system" {
        let (_, name, kind) = GMAIL_SYSTEM_FOLDERS.iter().find(|(system_id, _, _)| *system_id == id)?;
        (name.to_string(), kind.to_string())
    } else {
        let name = label
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or(id)
            .to_string();
        (name, "custom".to_string())
    };
    Some(Folder {
        id: id.to_string(),
        name,
        kind,
        unread_count: 0,
        total_count: 0,
    })
}

pub(super) fn gmail_label_counts(label: &Value) -> Option<(u64, u64)> {
    let total = label.get("messagesTotal").and_then(Value::as_u64)?;
    let unread = label.get("messagesUnread").and_then(Value::as_u64).unwrap_or(0);
    Some((unread, total))
}

pub(super) fn gmail_detail_from_message(value: &Value) -> EmailDetail {
    let payload = value.get("payload").cloned().unwrap_or(Value::Null);
    let headers = gmail_headers(&payload);
    let get = |key: &str| headers.get(key).map(|text| text.as_str()).unwrap_or("");
    let mut parts = GmailBodyParts {
        html: String::new(),
        text: String::new(),
        attachments: Vec::new(),
    };
    gmail_collect_parts(&payload, &mut parts);
    let labels: Vec<String> = value
        .get("labelIds")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(|item| item.as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    let folder_id = ["INBOX", "SENT", "DRAFT", "SPAM", "TRASH"]
        .iter()
        .find(|label| labels.iter().any(|item| item == *label))
        .copied()
        .unwrap_or_else(|| labels.first().map(|value| value.as_str()).unwrap_or(""))
        .to_string();
    let from = parse_address_header(get("from"))
        .into_iter()
        .next()
        .unwrap_or_default();
    let to = parse_address_header(get("to"));
    let cc = parse_address_header(get("cc"));
    let bcc = parse_address_header(get("bcc"));
    let subject = decode_mime_header(get("subject"));
    let date = parse_rfc2822_to_iso(get("date")).unwrap_or_default();
    let internet_message_id = sanitize_message_id_list(get("message-id"));
    let references = parse_reference_ids(get("references"));
    let body_text = if parts.text.trim().is_empty() && !parts.html.trim().is_empty() {
        html_to_text(&parts.html)
    } else {
        parts.text
    };
    EmailDetail {
        id: value.get("id").and_then(Value::as_str).unwrap_or("").to_string(),
        thread_id: value.get("threadId").and_then(Value::as_str).unwrap_or("").to_string(),
        folder_id,
        internet_message_id,
        references,
        subject,
        from,
        to,
        cc,
        bcc,
        date,
        unread: labels.iter().any(|label| label == "UNREAD"),
        starred: labels.iter().any(|label| label == "STARRED"),
        body_html: parts.html,
        body_text,
        attachments: parts.attachments,
        provider: "google".to_string(),
    }
}

pub(super) fn gmail_summary_from_meta(value: &Value, fallback_folder: &str) -> EmailSummary {
    let payload = value.get("payload").cloned().unwrap_or(Value::Null);
    let headers = gmail_headers(&payload);
    let get = |key: &str| headers.get(key).map(|text| text.as_str()).unwrap_or("");
    let labels: Vec<String> = value
        .get("labelIds")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(|item| item.as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    let folder_id = if labels.iter().any(|label| label == "INBOX") {
        "INBOX"
    } else if labels.iter().any(|label| label == "SENT") {
        "SENT"
    } else if labels.iter().any(|label| label == "DRAFT") {
        "DRAFT"
    } else if labels.iter().any(|label| label == "SPAM") {
        "SPAM"
    } else if labels.iter().any(|label| label == "TRASH") {
        "TRASH"
    } else {
        fallback_folder
    };
    EmailSummary {
        id: value.get("id").and_then(Value::as_str).unwrap_or("").to_string(),
        thread_id: value.get("threadId").and_then(Value::as_str).unwrap_or("").to_string(),
        folder_id: folder_id.to_string(),
        from: parse_address_header(get("from")).into_iter().next().unwrap_or_default(),
        to: parse_address_header(get("to")),
        cc: parse_address_header(get("cc")),
        subject: decode_mime_header(get("subject")),
        snippet: decode_html_entities_basic(value.get("snippet").and_then(Value::as_str).unwrap_or("")),
        date: parse_rfc2822_to_iso(get("date")).unwrap_or_default(),
        unread: labels.iter().any(|label| label == "UNREAD"),
        starred: labels.iter().any(|label| label == "STARRED"),
        has_attachments: gmail_payload_has_attachment(&payload),
        important: labels.iter().any(|label| label == "IMPORTANT"),
    }
}

async fn gmail_api_with_limit(
    state: &EmailState,
    dir: &Path,
    account: &AccountRecord,
    method: Method,
    url: url::Url,
    body: Option<Value>,
    max_bytes: usize,
) -> Result<Value, EmailError> {
    let raw = send_provider_request(
        state,
        dir,
        account,
        method,
        url,
        &[],
        body.map(RequestBody::Json),
        "application/json",
        max_bytes,
    )
    .await?;
    parse_json_bytes(&raw.bytes)
}

pub(super) async fn gmail_api(
    state: &EmailState,
    dir: &Path,
    account: &AccountRecord,
    method: Method,
    url: url::Url,
    body: Option<Value>,
) -> Result<Value, EmailError> {
    gmail_api_with_limit(state, dir, account, method, url, body, 16 * 1024 * 1024).await
}

pub(super) async fn gmail_fetch_folders(
    state: &EmailState,
    dir: &Path,
    account: &AccountRecord,
) -> Result<Vec<Folder>, EmailError> {
    let url = endpoint_url(GOOGLE_GMAIL_API, &["labels"], &[])?;
    let value = gmail_api(state, dir, account, Method::GET, url, None).await?;
    let mut folders = Vec::new();
    for label in value.get("labels").and_then(Value::as_array).into_iter().flatten() {
        let Some(mut folder) = gmail_folder_from_label(label) else {
            continue;
        };
        // labels.list returns only id, name, and type. Get exact counts from labels.get.
        let counts = match gmail_label_counts(label) {
            Some(counts) => Some(counts),
            None => {
                let count_url = endpoint_url(GOOGLE_GMAIL_API, &["labels", &folder.id], &[])?;
                match gmail_api(state, dir, account, Method::GET, count_url, None).await {
                    Ok(detail) => gmail_label_counts(&detail),
                    Err(error) if error.code == "not_found" => continue,
                    Err(error) => return Err(error),
                }
            }
        };
        if let Some((unread, total)) = counts {
            folder.unread_count = unread;
            folder.total_count = total;
        }
        folders.push(folder);
    }
    let priority = |folder: &Folder| match folder.kind.as_str() {
        "inbox" => 0,
        "sent" => 1,
        "drafts" => 2,
        "archive" => 3,
        "spam" => 4,
        "trash" => 5,
        _ => 6,
    };
    folders.sort_by(|a, b| priority(a).cmp(&priority(b)).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    if folders.is_empty() {
        folders.push(Folder {
            id: "INBOX".to_string(),
            name: "Inbox".to_string(),
            kind: "inbox".to_string(),
            unread_count: 0,
            total_count: 0,
        });
    }
    Ok(folders)
}

pub(super) async fn gmail_fetch_messages(
    state: &EmailState,
    dir: &Path,
    account: &AccountRecord,
    folder_id: &str,
    query: &str,
    page_token: &str,
    page_size: usize,
) -> Result<CachedMessages, EmailError> {
    let folder = if folder_id.is_empty() || folder_id == "all" { "" } else { folder_id };
    let max_string = page_size.to_string();
    let mut pairs: Vec<(&str, &str)> = Vec::new();
    pairs.push(("maxResults", max_string.as_str()));
    if !folder.is_empty() {
        pairs.push(("labelIds", folder));
    }
    if !query.is_empty() {
        pairs.push(("q", query));
    }
    if !page_token.is_empty() {
        pairs.push(("pageToken", page_token));
    }
    if folder == "SPAM" || folder == "TRASH" {
        pairs.push(("includeSpamTrash", "true"));
    }
    let url = endpoint_url(GOOGLE_GMAIL_API, &["messages"], &pairs)?;
    let value = gmail_api(state, dir, account, Method::GET, url, None).await?;
    let next_page_token = value.get("nextPageToken").and_then(Value::as_str).unwrap_or("").to_string();
    // Gmail's resultSizeEstimate is an approximation and can be much larger than
    // the folder or search result. Do not present it as an exact total.
    let total = None;
    let mut messages = Vec::new();
    for entry in value.get("messages").and_then(Value::as_array).into_iter().flatten() {
        let Some(id) = entry.get("id").and_then(Value::as_str) else {
            continue;
        };
        let id = validate_identifier(id, "message")?;
        let meta_url = endpoint_url(
            GOOGLE_GMAIL_API,
            &["messages", &id],
            &[
                ("format", "full"),
                ("fields", GMAIL_SUMMARY_FIELDS),
            ],
        )?;
        match gmail_api(state, dir, account, Method::GET, meta_url, None).await {
            Ok(meta) => {
                let summary = gmail_summary_from_meta(&meta, if folder.is_empty() { "" } else { folder });
                if !summary.id.is_empty() {
                    messages.push(summary);
                }
            }
            Err(error) if error.code == "not_found" => continue,
            Err(error) => return Err(error),
        }
    }
    Ok(CachedMessages {
        messages,
        next_page_token,
        total,
    })
}

pub(super) async fn gmail_fetch_message(
    state: &EmailState,
    dir: &Path,
    account: &AccountRecord,
    message_id: &str,
) -> Result<CachedMessage, EmailError> {
    let url = endpoint_url(GOOGLE_GMAIL_API, &["messages", message_id], &[("format", "full")])?;
    let value = gmail_api(state, dir, account, Method::GET, url, None).await?;
    let message = gmail_detail_from_message(&value);
    let mut thread = vec![message.clone()];
    if !message.thread_id.is_empty() {
        let thread_url = endpoint_url(GOOGLE_GMAIL_API, &["threads", &message.thread_id], &[("format", "full")])?;
        if let Ok(thread_value) = gmail_api(state, dir, account, Method::GET, thread_url, None).await {
            let mut items: Vec<EmailDetail> = thread_value
                .get("messages")
                .and_then(Value::as_array)
                .map(|list| list.iter().map(gmail_detail_from_message).collect())
                .unwrap_or_default();
            if !items.is_empty() {
                if !items.iter().any(|item| item.id == message.id) {
                    items.push(message.clone());
                }
                items.sort_by(|a, b| a.date.cmp(&b.date));
                items.truncate(25);
                thread = items;
            }
        }
    }
    Ok(CachedMessage { message, thread })
}

pub(super) async fn gmail_attachment_bytes(
    state: &EmailState,
    dir: &Path,
    account: &AccountRecord,
    message_id: &str,
    attachment_id: &str,
) -> Result<Vec<u8>, EmailError> {
    let url = endpoint_url(
        GOOGLE_GMAIL_API,
        &["messages", message_id, "attachments", attachment_id],
        &[],
    )?;
    let value = gmail_api_with_limit(
        state,
        dir,
        account,
        Method::GET,
        url,
        None,
        MAX_ATTACHMENT_RESPONSE_BYTES,
    )
    .await?;
    let data = value
        .get("data")
        .and_then(Value::as_str)
        .ok_or_else(|| EmailError::new("attachment_empty", "Gmail did not return that attachment."))?;
    let bytes = decode_base64_any(data)
        .ok_or_else(|| EmailError::new("attachment_empty", "Gmail returned an attachment Beast could not read."))?;
    if bytes.len() > MAX_ATTACHMENT_BYTES {
        return Err(EmailError::new(
            "attachment_too_large",
            "That attachment is larger than 25 MB and cannot be saved here.",
        ));
    }
    Ok(bytes)
}

pub(super) async fn gmail_send_message(
    state: &EmailState,
    dir: &Path,
    account: &AccountRecord,
    mime: &[u8],
    thread_id: &str,
) -> Result<(String, String), EmailError> {
    let url = endpoint_url(GOOGLE_GMAIL_API, &["messages", "send"], &[])?;
    let mut payload = json!({ "raw": URL_SAFE_NO_PAD.encode(mime) });
    if !thread_id.is_empty() {
        payload["threadId"] = Value::String(thread_id.to_string());
    }
    let value = gmail_api(state, dir, account, Method::POST, url, Some(payload)).await?;
    Ok((
        value.get("id").and_then(Value::as_str).unwrap_or("").to_string(),
        value.get("threadId").and_then(Value::as_str).unwrap_or("").to_string(),
    ))
}
