use std::collections::HashMap;

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine as _;
use serde_json::json;

use super::model::*;
use super::storage::*;
use super::provider_http::*;
use super::oauth::*;
use super::mime::*;
use super::gmail::*;
use super::graph::*;
use super::content::*;


#[test]
fn pkce_matches_rfc_vector() {
    let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    assert_eq!(pkce_challenge(verifier), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
}

#[test]
fn provider_scopes_and_urls_are_correct() {
    let read = scopes_for("google", false, false);
    assert!(read.contains("gmail.readonly"));
    assert!(!read.contains("gmail.send"));
    let send = scopes_for("google", true, true);
    assert!(send.contains("gmail.send"));
    let ms = scopes_for("microsoft", true, true);
    assert!(ms.contains("Mail.Read"));
    assert!(ms.contains("Mail.Send"));
    assert!(ms.contains("offline_access"));
    assert!(!ms.contains("Mail.ReadWrite"));
    assert!(scope_has_read("google", &read));
    assert!(!scope_has_read("google", "openid email profile"));
    assert!(scope_has_send("google", &send));
    assert!(!scope_has_send("google", &read));
    assert!(scope_has_read("microsoft", &ms));
    assert!(scope_has_send("microsoft", &ms));
    assert!(scope_has_send("microsoft", "https%3A%2F%2Fgraph.microsoft.com%2Fmail.send User.Read"));
    assert!(scope_has_read("microsoft", "https://graph.microsoft.com/mail.read profile"));
    assert!(!scope_has_read("microsoft", "User.Read profile"));
    let url = build_authorize_url(
        "google",
        "client-123.apps.googleusercontent.com",
        "http://127.0.0.1:5555",
        &scopes_for("google", false, true),
        "state-value",
        "challenge-value",
        true,
    )
    .unwrap();
    assert!(url.contains("code_challenge_method=S256"));
    assert!(url.contains("access_type=offline"));
    assert!(url.contains("state=state-value"));
    assert!(!url.contains("client_secret"));
    let ms_url = build_authorize_url(
        "microsoft",
        "00000000-0000-0000-0000-000000000000",
        "http://localhost:5555",
        &scopes_for("microsoft", false, false),
        "state-value",
        "challenge-value",
        false,
    )
    .unwrap();
    assert!(ms_url.starts_with(MS_AUTH_URL));
    assert!(ms_url.contains("redirect_uri=http%3A%2F%2Flocalhost%3A5555"));
    assert!(!ms_url.contains("offline_access"));
}

#[test]
fn callback_validation_checks_path_state_and_errors() {
    assert!(matches!(evaluate_callback("/?code=abc&state=good", "good"), CallbackEvaluation::Code(code) if code == "abc"));
    assert!(matches!(evaluate_callback("/callback?code=abc&state=bad", "good"), CallbackEvaluation::InvalidState));
    assert!(matches!(evaluate_callback("/other?code=abc&state=good", "good"), CallbackEvaluation::BadPath));
    assert!(matches!(evaluate_callback("/?error=access_denied&state=good", "good"), CallbackEvaluation::Denied));
    assert!(matches!(evaluate_callback("/?error=server_error&state=good", "good"), CallbackEvaluation::AuthError));
    assert!(matches!(evaluate_callback("/?state=good", "good"), CallbackEvaluation::BadRequest));
    let google = sign_in_denied_error("google");
    assert_eq!(google.code, "google_access_denied");
    assert!(google.message.contains("Test users"));
    assert!(google.message.contains("Google Auth Platform"));
    let microsoft = sign_in_denied_error("microsoft");
    assert_eq!(microsoft.code, "auth_denied");
    assert!(microsoft.message.contains("administrator"));
    let token = token_error(
        reqwest::StatusCode::FORBIDDEN,
        "{\"error\":\"access_denied\",\"error_description\":\"The app is being tested\"}",
        "google",
        true,
    );
    assert_eq!(token.code, "google_access_denied");
    assert!(token.message.contains("Test users"));
}

#[test]
fn addresses_and_mime_reject_injection() {
    let parsed = parse_address_header("Maya <maya@example.com>, bob@example.com");
    assert_eq!(parsed.len(), 2);
    assert_eq!(parsed[0].email, "maya@example.com");
    assert_eq!(parsed[1].email, "bob@example.com");
    assert!(parse_recipients_input("not-an-email", "To").is_err());
    assert!(parse_recipients_input("evil@example.com\r\nBcc: other@example.com", "To").is_err());
    let to = parse_recipients_input("Maya <maya@example.com>", "To").unwrap();
    let mime = build_mime_message(
        "me@example.com",
        &to,
        &[],
        &[EmailAddress { name: String::new(), email: "hidden@example.com".to_string() }],
        "Hello\r\nBcc: injected@example.com",
        "Body text with Café",
        "<parent@example.com>",
        "<root@example.com> <parent@example.com>",
    )
    .unwrap();
    let text = String::from_utf8(mime).unwrap();
    assert!(text.starts_with("From: me@example.com\r\n"));
    assert!(text.contains("To: Maya <maya@example.com>\r\n"));
    assert!(text.contains("Bcc: hidden@example.com\r\n"));
    assert!(text.contains("In-Reply-To: <parent@example.com>\r\n"));
    assert!(text.contains("References: <root@example.com> <parent@example.com>\r\n"));
    assert!(!text.contains("\r\nBcc: injected@example.com"));
    assert!(text.contains("Content-Transfer-Encoding: base64\r\n\r\n"));
    let body_part = text.split("\r\n\r\n").nth(1).unwrap().replace("\r\n", "");
    assert_eq!(String::from_utf8(STANDARD.decode(body_part).unwrap()).unwrap(), "Body text with Café");
    let unicode = build_mime_message(
        "me@example.com",
        &to,
        &[],
        &[],
        "Café update",
        "Hi",
        "",
        "",
    )
    .unwrap();
    let unicode_text = String::from_utf8(unicode).unwrap();
    assert!(unicode_text.contains("Subject: =?UTF-8?B?"));
}

#[test]
fn gmail_message_parsing_decodes_body_and_attachments() {
    let body = URL_SAFE_NO_PAD.encode("<p>Hello &amp; welcome</p>");
    let value = json!({
        "id": "msg123",
        "threadId": "thread123",
        "labelIds": ["INBOX", "UNREAD", "STARRED"],
        "snippet": "Hello &amp; welcome",
        "payload": {
            "mimeType": "multipart/mixed",
            "headers": [
                {"name": "From", "value": "Maya <maya@example.com>"},
                {"name": "To", "value": "me@example.com"},
                {"name": "Subject", "value": "=?UTF-8?B?Q2Fmw6k=?="},
                {"name": "Date", "value": "Wed, 17 Dec 2026 10:00:00 +0000"},
                {"name": "Message-ID", "value": "<msg123@example.com>"},
                {"name": "References", "value": "<root@example.com>"}
            ],
            "parts": [
                {"mimeType": "text/html", "body": {"data": body}},
                {"mimeType": "application/pdf", "filename": "note.pdf", "headers": [{"name": "Content-Disposition", "value": "attachment"}], "body": {"attachmentId": "att1", "size": 1234}}
            ]
        }
    });
    let detail = gmail_detail_from_message(&value);
    assert_eq!(detail.id, "msg123");
    assert_eq!(detail.thread_id, "thread123");
    assert_eq!(detail.subject, "Café");
    assert_eq!(detail.date, "2026-12-17T10:00:00.000Z");
    assert!(detail.unread && detail.starred);
    assert!(detail.body_html.contains("Hello &amp; welcome"));
    assert!(detail.body_text.contains("Hello & welcome"));
    assert_eq!(detail.attachments.len(), 1);
    assert_eq!(detail.attachments[0].name, "note.pdf");
    assert_eq!(detail.references, vec!["<root@example.com>".to_string()]);
    let summary = gmail_summary_from_meta(&value, "INBOX");
    assert_eq!(summary.id, "msg123");
    assert!(summary.unread && summary.starred);
    assert!(summary.has_attachments);
    assert_eq!(summary.from.email, "maya@example.com");
    assert_eq!(summary.date, "2026-12-17T10:00:00.000Z");
}

#[test]
fn gmail_folders_use_friendly_names_hide_unknown_system_labels_and_read_counts() {
    let labels = json!([
        {"id": "INBOX", "name": "INBOX", "type": "system"},
        {"id": "SENT", "name": "SENT", "type": "system"},
        {"id": "DRAFT", "name": "DRAFT", "type": "system"},
        {"id": "SPAM", "name": "SPAM", "type": "system"},
        {"id": "TRASH", "name": "TRASH", "type": "system"},
        {"id": "STARRED", "name": "STARRED", "type": "system"},
        {"id": "IMPORTANT", "name": "IMPORTANT", "type": "system"},
        {"id": "UNREAD", "name": "UNREAD", "type": "system"},
        {"id": "YELLOW_STAR", "name": "YELLOW_STAR", "type": "system"},
        {"id": "CHAT", "name": "CHAT", "type": "system"},
        {"id": "CATEGORY_SOCIAL", "name": "CATEGORY_SOCIAL", "type": "system"},
        {"id": "Label_9", "name": "Receipts", "type": "user"},
        {"id": "Label_10", "name": "", "type": "user"}
    ]);
    let folders: Vec<Folder> = labels
        .as_array()
        .unwrap()
        .iter()
        .filter_map(gmail_folder_from_label)
        .collect();
    let names: Vec<&str> = folders.iter().map(|folder| folder.name.as_str()).collect();
    assert_eq!(
        names,
        vec!["Inbox", "Sent", "Drafts", "Spam", "Trash", "Starred", "Important", "Unread", "Receipts", "Label_10"]
    );
    let inbox = folders.iter().find(|folder| folder.id == "INBOX").unwrap();
    assert_eq!(inbox.kind, "inbox");
    assert_eq!(folders.iter().find(|folder| folder.id == "DRAFT").unwrap().kind, "drafts");
    assert_eq!(folders.iter().find(|folder| folder.id == "Label_9").unwrap().kind, "custom");
    assert_eq!(gmail_label_counts(&json!({"id": "INBOX", "type": "system"})), None);
    assert_eq!(gmail_label_counts(&json!({"messagesTotal": 119, "messagesUnread": 83})), Some((83, 119)));
}

#[test]
fn gmail_partial_summary_payload_detects_attachments_without_body_data() {
    let payload_only = json!({
        "id": "m1",
        "labelIds": ["INBOX"],
        "snippet": "See attached",
        "payload": {
            "mimeType": "multipart/related",
            "filename": "",
            "headers": [
                {"name": "From", "value": "Maya <maya@example.com>"},
                {"name": "Subject", "value": "Photo"}
            ],
            "parts": [
                {"mimeType": "multipart/alternative", "filename": "", "parts": [{"mimeType": "text/plain", "filename": ""}]},
                {"mimeType": "image/png", "filename": "image.png", "body": {"attachmentId": "att-1"}}
            ]
        }
    });
    let summary = gmail_summary_from_meta(&payload_only, "INBOX");
    assert!(summary.has_attachments);
    assert_eq!(summary.subject, "Photo");
    assert_eq!(summary.snippet, "See attached");
    let attachment_only = json!({"payload": {"mimeType": "application/pdf", "body": {"attachmentId": "att-2"}}});
    assert!(gmail_payload_has_attachment(attachment_only.get("payload").unwrap()));
    let no_attachment = json!({"payload": {"mimeType": "multipart/mixed", "parts": [{"mimeType": "text/html", "body": {"data": "PGgxPkhlbGxvPC9oMT4"}}]}});
    assert!(!gmail_payload_has_attachment(no_attachment.get("payload").unwrap()));
}

#[test]
fn graph_message_and_folder_parsing() {
    let value = json!({
        "id": "AAMk123",
        "conversationId": "conv1",
        "parentFolderId": "inbox",
        "subject": "Hello",
        "from": {"emailAddress": {"name": "Maya", "address": "maya@example.com"}},
        "toRecipients": [{"emailAddress": {"name": "Me", "address": "me@example.com"}}],
        "receivedDateTime": "2026-12-17T10:00:00Z",
        "isRead": false,
        "isStarred": true,
        "hasAttachments": true,
        "bodyPreview": "Preview text",
        "importance": "high",
        "body": {"contentType": "html", "content": "<p>Hello<br>world</p>"},
        "internetMessageId": "<AAMk123@example.com>",
        "internetMessageHeaders": [{"name": "References", "value": "<root@example.com>"}]
    });
    let detail = graph_detail_from_value(&value, vec![]);
    assert_eq!(detail.id, "AAMk123");
    assert_eq!(detail.thread_id, "conv1");
    assert_eq!(detail.from.email, "maya@example.com");
    assert!(detail.unread && detail.starred);
    assert!(detail.body_html.contains("<p>Hello"));
    assert!(detail.body_text.contains("Hello"));
    assert_eq!(detail.references, vec!["<root@example.com>".to_string()]);
    let summary = graph_summary_from_value(&value);
    assert!(summary.has_attachments && summary.important && summary.unread);
    let folder = parse_graph_folder(&json!({"id": "inbox", "displayName": "Posteingang", "unreadItemCount": 3, "totalItemCount": 9})).unwrap();
    assert_eq!(folder.kind, "custom");
    assert_eq!(folder.unread_count, 3);
    let sent = parse_graph_folder(&json!({"id": "x", "displayName": "Sent Items"})).unwrap();
    assert_eq!(sent.kind, "sent");
    let mut kinds = HashMap::new();
    kinds.insert("inbox".to_string(), graph_folder_kind("inbox").to_string());
    let mut localized = vec![folder];
    apply_graph_folder_kinds(&mut localized, &kinds);
    assert_eq!(localized[0].kind, "inbox");
    assert_eq!(graph_folder_kind("sentitems"), "sent");
}

#[test]
fn config_ids_and_public_address_checks() {
    assert_eq!(clean_google_client_id("  123-abc.apps.googleusercontent.com  ").unwrap(), "123-abc.apps.googleusercontent.com");
    assert!(clean_google_client_id("secret with spaces").is_err());
    assert!(clean_google_client_id("GOCSPX-abc_123-XYZ").is_err());
    assert!(clean_microsoft_client_id("123-abc.apps.googleusercontent.com").is_err());
    assert_eq!(
        clean_microsoft_client_id("12345678-1234-1234-1234-123456789012").unwrap(),
        "12345678-1234-1234-1234-123456789012"
    );
    assert!(clean_microsoft_client_id("not-a-uuid").is_err());
    assert_eq!(clean_google_client_id("").unwrap(), "");
    assert_eq!(clean_google_client_secret("  GOCSPX-abc_123-XYZ  ").unwrap(), "GOCSPX-abc_123-XYZ");
    assert_eq!(clean_google_client_secret("   ").unwrap(), "");
    assert!(clean_google_client_secret("short").is_err());
    assert!(clean_google_client_secret("GOCSPX-abc 123").is_err());
    assert!(clean_google_client_secret("GOCSPX-abc\n123").is_err());
    assert!(is_public_ip("8.8.8.8".parse().unwrap()));
    assert!(!is_public_ip("127.0.0.1".parse().unwrap()));
    assert!(!is_public_ip("192.168.1.5".parse().unwrap()));
    assert!(!is_public_ip("::1".parse().unwrap()));
    assert!(validate_graph_next_link("https://graph.microsoft.com/v1.0/me/messages?$skiptoken=abc").is_ok());
    assert!(validate_graph_next_link("https://evil.example/v1.0/me/messages").is_err());
    assert!(validate_graph_next_link("http://graph.microsoft.com/v1.0/me/messages").is_err());
}

#[test]
fn malformed_encoded_headers_and_dates_do_not_panic() {
    assert_eq!(decode_mime_header("=?UTF-8?Q?=€?="), "=€");
    assert_eq!(decode_quoted_printable("=€"), "=€".as_bytes());
    assert_eq!(parse_rfc2822_to_iso("Mon, 1 Jan 2026 10:00:00 +€a"), None);
    assert_eq!(parse_rfc2822_to_iso("Mon, 1 Jan 2026 10:00:00 +9999"), None);
    assert_eq!(
        parse_rfc2822_to_iso("Mon, 1 Jan 2026 10:00:00 +0000"),
        Some("2026-01-01T10:00:00.000Z".to_string())
    );
    assert_eq!(
        parse_rfc2822_to_iso("Thu, 18 Dec 2025 12:30:45 -0500"),
        Some("2025-12-18T17:30:45.000Z".to_string())
    );
}

#[test]
fn google_token_forms_include_optional_secret_only_for_google() {
    let exchange = token_exchange_form(
        "google",
        "client-123.apps.googleusercontent.com",
        "http://127.0.0.1:5555",
        "verifier-123",
        "code-123",
        Some("GOCSPX-test-secret"),
    );
    assert!(exchange.contains("client_secret=GOCSPX-test-secret"));
    assert!(exchange.contains("code_verifier=verifier-123"));
    let exchange_without = token_exchange_form(
        "google",
        "client-123.apps.googleusercontent.com",
        "http://127.0.0.1:5555",
        "verifier-123",
        "code-123",
        None,
    );
    assert!(!exchange_without.contains("client_secret"));
    let refresh = refresh_token_form("google", "client-123.apps.googleusercontent.com", "refresh-123", Some("GOCSPX-test-secret"));
    assert!(refresh.contains("client_secret=GOCSPX-test-secret"));
    let refresh_without = refresh_token_form("google", "client-123.apps.googleusercontent.com", "refresh-123", None);
    assert!(!refresh_without.contains("client_secret"));
    let microsoft = token_exchange_form(
        "microsoft",
        "00000000-0000-0000-0000-000000000000",
        "http://localhost:5555",
        "verifier-123",
        "code-123",
        Some("should-not-be-sent"),
    );
    assert!(!microsoft.contains("client_secret"));
    let microsoft_refresh = refresh_token_form("microsoft", "00000000-0000-0000-0000-000000000000", "refresh-123", Some("should-not-be-sent"));
    assert!(!microsoft_refresh.contains("client_secret"));
}

#[test]
fn google_missing_secret_error_is_actionable() {
    let error = token_error(
        reqwest::StatusCode::BAD_REQUEST,
        "{\"error\":\"invalid_request\",\"error_description\":\"client_secret is missing.\"}",
        "google",
        true,
    );
    assert_eq!(error.code, "invalid_config");
    assert!(error.message.contains("Desktop app client secret"));
    assert!(error.message.contains("Email setup"));
}

#[test]
fn status_reports_secret_presence_without_value() {
    let status = EmailStatus {
        available: true,
        config: EmailConfig::default(),
        google_client_secret_set: true,
        accounts: vec![],
        drafts_count: 0,
        cache_total_bytes: 0,
    };
    let json = serde_json::to_string(&status).unwrap();
    assert!(json.contains("\"googleClientSecretSet\":true"));
    assert!(!json.contains("\"googleClientSecret\""));
    assert!(!json.contains("\"clientSecret\""));
}

#[test]
fn html_entities_and_text_helpers_work() {
    assert_eq!(decode_html_entities_basic("A &amp; B &#x43; &#39;ok&#39;"), "A & B C 'ok'");
    assert_eq!(html_to_text("<p>Hello &amp; <b>bye</b></p><p>Next</p>"), "Hello & bye\nNext");
    assert_eq!(sanitize_attachment_name("../../evil\\name.pdf"), "name.pdf");
    assert_eq!(normalize_draft_kind("reply_all"), "replyAll");
}

#[cfg(windows)]
#[test]
fn dpapi_roundtrip_protects_bytes() {
    let plain = b"local draft text";
    let protected = dpapi_protect(plain).unwrap();
    assert_ne!(protected, plain);
    assert_eq!(dpapi_unprotect(&protected).unwrap(), plain);
}
