use std::collections::HashMap;
use std::path::Path;

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use reqwest::Method;
use serde_json::Value;

use super::model::*;
use super::provider_http::*;
use super::http::*;
use super::mime::*;

/* ------------------------------------------------------------------ */
/* Microsoft Graph API                                                 */
/* ------------------------------------------------------------------ */

pub(super) const MSG_LIST_SELECT: &str = "id,conversationId,parentFolderId,subject,from,toRecipients,ccRecipients,receivedDateTime,isRead,isStarred,hasAttachments,bodyPreview,importance";
pub(super) const MSG_DETAIL_SELECT: &str = "id,conversationId,parentFolderId,subject,from,toRecipients,ccRecipients,bccRecipients,receivedDateTime,isRead,isStarred,hasAttachments,body,bodyPreview,internetMessageId,internetMessageHeaders";

pub(super) fn graph_recipients(value: &Value, key: &str) -> Vec<EmailAddress> {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let address = item.get("emailAddress")?;
                    let email = address.get("address").and_then(Value::as_str)?.trim();
                    if !is_valid_email(email) {
                        return None;
                    }
                    Some(EmailAddress {
                        name: address.get("name").and_then(Value::as_str).unwrap_or("").trim().to_string(),
                        email: email.to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

pub(super) fn graph_headers(value: &Value) -> HashMap<String, String> {
    let mut headers = HashMap::new();
    if let Some(items) = value.get("internetMessageHeaders").and_then(Value::as_array) {
        for item in items {
            let name = item.get("name").and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
            let val = item.get("value").and_then(Value::as_str).unwrap_or("");
            if !name.is_empty() {
                headers.insert(name, val.to_string());
            }
        }
    }
    headers
}

pub(super) fn graph_detail_from_value(value: &Value, attachments: Vec<Attachment>) -> EmailDetail {
    let headers = graph_headers(value);
    let get = |key: &str| headers.get(key).map(|text| text.as_str()).unwrap_or("");
    let body_obj = value.get("body").cloned().unwrap_or(Value::Null);
    let content_type = body_obj.get("contentType").and_then(Value::as_str).unwrap_or("html").to_ascii_lowercase();
    let content = body_obj.get("content").and_then(Value::as_str).unwrap_or("").to_string();
    let (body_html, body_text) = if content_type == "html" {
        (content.clone(), html_to_text(&content))
    } else if content_type == "text" {
        (String::new(), content.clone())
    } else {
        (String::new(), content.clone())
    };
    let internet_message_id = value
        .get("internetMessageId")
        .and_then(Value::as_str)
        .map(|text| sanitize_message_id_list(text))
        .filter(|text| !text.is_empty())
        .unwrap_or_else(|| sanitize_message_id_list(get("message-id")));
    let references = parse_reference_ids(get("references"));
    let mut from_list = graph_recipients(value, "from");
    let from = if let Some(first) = from_list.pop() {
        first
    } else {
        let from_obj = value.get("from").and_then(|item| item.get("emailAddress"));
        from_obj
            .map(|item| EmailAddress {
                name: item.get("name").and_then(Value::as_str).unwrap_or("").to_string(),
                email: item.get("address").and_then(Value::as_str).unwrap_or("").to_string(),
            })
            .unwrap_or_default()
    };
    EmailDetail {
        id: value.get("id").and_then(Value::as_str).unwrap_or("").to_string(),
        thread_id: value.get("conversationId").and_then(Value::as_str).unwrap_or("").to_string(),
        folder_id: value.get("parentFolderId").and_then(Value::as_str).unwrap_or("").to_string(),
        internet_message_id,
        references,
        subject: decode_mime_header(value.get("subject").and_then(Value::as_str).unwrap_or("")),
        from,
        to: graph_recipients(value, "toRecipients"),
        cc: graph_recipients(value, "ccRecipients"),
        bcc: graph_recipients(value, "bccRecipients"),
        date: value.get("receivedDateTime").and_then(Value::as_str).unwrap_or("").to_string(),
        unread: value.get("isRead").and_then(Value::as_bool).map(|read| !read).unwrap_or(false),
        starred: value.get("isStarred").and_then(Value::as_bool).unwrap_or(false),
        body_html,
        body_text,
        attachments,
        provider: "microsoft".to_string(),
    }
}

pub(super) fn graph_summary_from_value(value: &Value) -> EmailSummary {
    let mut from_list = graph_recipients(value, "from");
    let from = if let Some(first) = from_list.pop() {
        first
    } else {
        value
            .get("from")
            .and_then(|item| item.get("emailAddress"))
            .map(|item| EmailAddress {
                name: item.get("name").and_then(Value::as_str).unwrap_or("").to_string(),
                email: item.get("address").and_then(Value::as_str).unwrap_or("").to_string(),
            })
            .unwrap_or_default()
    };
    EmailSummary {
        id: value.get("id").and_then(Value::as_str).unwrap_or("").to_string(),
        thread_id: value.get("conversationId").and_then(Value::as_str).unwrap_or("").to_string(),
        folder_id: value.get("parentFolderId").and_then(Value::as_str).unwrap_or("").to_string(),
        from,
        to: graph_recipients(value, "toRecipients"),
        cc: graph_recipients(value, "ccRecipients"),
        subject: decode_mime_header(value.get("subject").and_then(Value::as_str).unwrap_or("")),
        snippet: value.get("bodyPreview").and_then(Value::as_str).unwrap_or("").to_string(),
        date: value.get("receivedDateTime").and_then(Value::as_str).unwrap_or("").to_string(),
        unread: value.get("isRead").and_then(Value::as_bool).map(|read| !read).unwrap_or(false),
        starred: value.get("isStarred").and_then(Value::as_bool).unwrap_or(false),
        has_attachments: value.get("hasAttachments").and_then(Value::as_bool).unwrap_or(false),
        important: value
            .get("importance")
            .and_then(Value::as_str)
            .map(|level| level.eq_ignore_ascii_case("high"))
            .unwrap_or(false),
    }
}

async fn graph_api_with_limit(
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

pub(super) async fn graph_api(
    state: &EmailState,
    dir: &Path,
    account: &AccountRecord,
    method: Method,
    url: url::Url,
    body: Option<Value>,
) -> Result<Value, EmailError> {
    graph_api_with_limit(state, dir, account, method, url, body, 16 * 1024 * 1024).await
}

pub(super) fn graph_folder_kind(well_known: &str) -> &'static str {
    match well_known.to_ascii_lowercase().as_str() {
        "inbox" => "inbox",
        "sentitems" => "sent",
        "drafts" => "drafts",
        "junkemail" => "spam",
        "deleteditems" => "trash",
        "archive" => "archive",
        _ => "custom",
    }
}

pub(super) fn graph_folder_kind_by_name(name: &str) -> &'static str {
    match name.trim().to_ascii_lowercase().as_str() {
        "inbox" => "inbox",
        "sent items" | "sent" => "sent",
        "drafts" | "draft" => "drafts",
        "junk email" | "junk" | "spam" => "spam",
        "deleted items" | "trash" => "trash",
        "archive" => "archive",
        _ => "custom",
    }
}

pub(super) fn parse_graph_folder(value: &Value) -> Option<Folder> {
    let id = value.get("id").and_then(Value::as_str)?.to_string();
    let name = value
        .get("displayName")
        .and_then(Value::as_str)
        .unwrap_or("Folder")
        .to_string();
    let kind = graph_folder_kind_by_name(&name);
    Some(Folder {
        id,
        name,
        kind: kind.to_string(),
        unread_count: value.get("unreadItemCount").and_then(Value::as_u64).unwrap_or(0),
        total_count: value.get("totalItemCount").and_then(Value::as_u64).unwrap_or(0),
    })
}

pub(super) async fn graph_well_known_folder_id(
    state: &EmailState,
    dir: &Path,
    account: &AccountRecord,
    name: &str,
) -> Option<String> {
    let url = endpoint_url(
        MS_GRAPH_API,
        &["me", "mailFolders", name],
        &[("$select", "id")],
    )
    .ok()?;
    let value = graph_api(state, dir, account, Method::GET, url, None).await.ok()?;
    value
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.trim().is_empty())
        .map(str::to_string)
}

pub(super) fn apply_graph_folder_kinds(folders: &mut [Folder], kinds: &HashMap<String, String>) {
    for folder in folders.iter_mut() {
        if let Some(kind) = kinds.get(&folder.id) {
            folder.kind = kind.clone();
        }
    }
}

pub(super) async fn graph_fetch_folders(
    state: &EmailState,
    dir: &Path,
    account: &AccountRecord,
) -> Result<Vec<Folder>, EmailError> {
    // v1.0 mailFolder does not expose wellKnownName, so resolve the documented well-known
    // folder aliases to IDs and match those IDs against the listed folders.
    let mut kinds: HashMap<String, String> = HashMap::new();
    for name in ["inbox", "sentitems", "drafts", "junkemail", "deleteditems", "archive"] {
        if let Some(id) = graph_well_known_folder_id(state, dir, account, name).await {
            kinds.insert(id, graph_folder_kind(name).to_string());
        }
    }
    let url = endpoint_url(
        MS_GRAPH_API,
        &["me", "mailFolders"],
        &[
            ("$top", "100"),
            ("$select", "id,displayName,totalItemCount,unreadItemCount,childFolderCount"),
        ],
    )?;
    let value = graph_api(state, dir, account, Method::GET, url, None).await?;
    let mut folders = Vec::new();
    let mut children_sources: Vec<String> = Vec::new();
    for entry in value.get("value").and_then(Value::as_array).into_iter().flatten() {
        if let Some(folder) = parse_graph_folder(entry) {
            folders.push(folder);
            if entry.get("childFolderCount").and_then(Value::as_u64).unwrap_or(0) > 0 {
                if let Some(id) = entry.get("id").and_then(Value::as_str) {
                    children_sources.push(id.to_string());
                }
            }
        }
    }
    for parent in children_sources.into_iter().take(20) {
        let Ok(child_url) = endpoint_url(
            MS_GRAPH_API,
            &["me", "mailFolders", &parent, "childFolders"],
            &[
                ("$top", "100"),
                ("$select", "id,displayName,totalItemCount,unreadItemCount"),
            ],
        ) else {
            continue;
        };
        if let Ok(child_value) = graph_api(state, dir, account, Method::GET, child_url, None).await {
            for entry in child_value.get("value").and_then(Value::as_array).into_iter().flatten() {
                if let Some(folder) = parse_graph_folder(entry) {
                    folders.push(folder);
                }
            }
        }
    }
    apply_graph_folder_kinds(&mut folders, &kinds);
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
            id: "inbox".to_string(),
            name: "Inbox".to_string(),
            kind: "inbox".to_string(),
            unread_count: 0,
            total_count: 0,
        });
    }
    Ok(folders)
}

pub(super) async fn graph_fetch_messages(
    state: &EmailState,
    dir: &Path,
    account: &AccountRecord,
    folder_id: &str,
    query: &str,
    page_token: &str,
    page_size: usize,
) -> Result<CachedMessages, EmailError> {
    let max_string = page_size.to_string();
    let folder = if folder_id.is_empty() || folder_id == "all" { None } else { Some(folder_id) };
    let url = if !page_token.is_empty() {
        validate_graph_next_link(page_token)?
    } else if !query.is_empty() {
        let search_value = format!("\"{}\"", query.replace('"', " "));
        endpoint_url(
            MS_GRAPH_API,
            &["me", "messages"],
            &[
                ("$top", max_string.as_str()),
                ("$search", search_value.as_str()),
                ("$select", MSG_LIST_SELECT),
            ],
        )?
    } else if let Some(folder_id) = folder {
        endpoint_url(
            MS_GRAPH_API,
            &["me", "mailFolders", folder_id, "messages"],
            &[
                ("$top", max_string.as_str()),
                ("$select", MSG_LIST_SELECT),
                ("$orderby", "receivedDateTime desc"),
            ],
        )?
    } else {
        endpoint_url(
            MS_GRAPH_API,
            &["me", "messages"],
            &[
                ("$top", max_string.as_str()),
                ("$select", MSG_LIST_SELECT),
                ("$orderby", "receivedDateTime desc"),
            ],
        )?
    };
    let value = graph_api(state, dir, account, Method::GET, url, None).await?;
    let next_page_token = value.get("@odata.nextLink").and_then(Value::as_str).unwrap_or("").to_string();
    let messages = value
        .get("value")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(graph_summary_from_value)
                .filter(|item| !item.id.is_empty())
                .collect()
        })
        .unwrap_or_default();
    Ok(CachedMessages {
        messages,
        next_page_token,
        total: None,
    })
}

pub(super) async fn graph_attachments(
    state: &EmailState,
    dir: &Path,
    account: &AccountRecord,
    message_id: &str,
) -> Vec<Attachment> {
    let Ok(url) = endpoint_url(
        MS_GRAPH_API,
        &["me", "messages", message_id, "attachments"],
        &[("$select", "id,name,contentType,size,isInline,contentId")],
    ) else {
        return Vec::new();
    };
    let Ok(value) = graph_api(state, dir, account, Method::GET, url, None).await else {
        return Vec::new();
    };
    value
        .get("value")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let id = item.get("id").and_then(Value::as_str)?;
                    Some(Attachment {
                        id: id.to_string(),
                        name: item.get("name").and_then(Value::as_str).unwrap_or("attachment").to_string(),
                        mime_type: item.get("contentType").and_then(Value::as_str).unwrap_or("application/octet-stream").to_string(),
                        size: item.get("size").and_then(Value::as_u64).unwrap_or(0),
                        inline: item.get("isInline").and_then(Value::as_bool).unwrap_or(false),
                        content_id: item
                            .get("contentId")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .trim_matches('<')
                            .trim_matches('>')
                            .to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

pub(super) async fn graph_fetch_message(
    state: &EmailState,
    dir: &Path,
    account: &AccountRecord,
    message_id: &str,
) -> Result<CachedMessage, EmailError> {
    let url = endpoint_url(
        MS_GRAPH_API,
        &["me", "messages", message_id],
        &[("$select", MSG_DETAIL_SELECT)],
    )?;
    let value = graph_api(state, dir, account, Method::GET, url, None).await?;
    let attachments = graph_attachments(state, dir, account, message_id).await;
    let message = graph_detail_from_value(&value, attachments);
    let mut thread = vec![message.clone()];
    if !message.thread_id.is_empty() {
        let safe_filter = message.thread_id.replace('\'', "''");
        let filter = format!("conversationId eq '{safe_filter}'");
        let thread_url = endpoint_url(
            MS_GRAPH_API,
            &["me", "messages"],
            &[
                ("$filter", filter.as_str()),
                ("$top", "25"),
                ("$select", MSG_DETAIL_SELECT),
            ],
        );
        if let Ok(url) = thread_url {
            if let Ok(thread_value) = graph_api(state, dir, account, Method::GET, url, None).await {
                let mut items: Vec<EmailDetail> = thread_value
                    .get("value")
                    .and_then(Value::as_array)
                    .map(|list| {
                        list.iter()
                            .map(|entry| {
                                let id = entry.get("id").and_then(Value::as_str).unwrap_or("");
                                let extra = if id == message.id { message.attachments.clone() } else { Vec::new() };
                                graph_detail_from_value(entry, extra)
                            })
                            .collect()
                    })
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
    }
    Ok(CachedMessage { message, thread })
}

pub(super) async fn graph_attachment_bytes(
    state: &EmailState,
    dir: &Path,
    account: &AccountRecord,
    message_id: &str,
    attachment_id: &str,
) -> Result<Vec<u8>, EmailError> {
    let url = endpoint_url(
        MS_GRAPH_API,
        &["me", "messages", message_id, "attachments", attachment_id],
        &[],
    )?;
    let value = graph_api_with_limit(
        state,
        dir,
        account,
        Method::GET,
        url,
        None,
        MAX_ATTACHMENT_RESPONSE_BYTES,
    )
    .await?;
    if let Some(encoded) = value.get("contentBytes").and_then(Value::as_str) {
        let bytes = decode_base64_any(encoded)
            .ok_or_else(|| EmailError::new("attachment_empty", "Outlook returned an attachment Beast could not read."))?;
        if bytes.len() > MAX_ATTACHMENT_BYTES {
            return Err(EmailError::new(
                "attachment_too_large",
                "That attachment is larger than 25 MB and cannot be saved here.",
            ));
        }
        return Ok(bytes);
    }
    let raw_url = endpoint_url(
        MS_GRAPH_API,
        &["me", "messages", message_id, "attachments", attachment_id, "$value"],
        &[],
    )?;
    let raw = send_provider_request(
        state,
        dir,
        account,
        Method::GET,
        raw_url,
        &[],
        None,
        "application/octet-stream",
        MAX_ATTACHMENT_BYTES,
    )
    .await?;
    Ok(raw.bytes)
}

pub(super) async fn graph_send_mail(
    state: &EmailState,
    dir: &Path,
    account: &AccountRecord,
    mime: &[u8],
) -> Result<(String, String), EmailError> {
    let url = endpoint_url(MS_GRAPH_API, &["me", "sendMail"], &[])?;
    send_provider_request(
        state,
        dir,
        account,
        Method::POST,
        url,
        &[],
        Some(RequestBody::Raw {
            content_type: "text/plain".to_string(),
            data: STANDARD.encode(mime),
        }),
        "application/json",
        1024 * 1024,
    )
    .await?;
    Ok((String::new(), String::new()))
}
