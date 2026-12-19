
use base64::engine::general_purpose::{STANDARD, URL_SAFE, URL_SAFE_NO_PAD};
use base64::Engine as _;

use super::model::*;

/* ------------------------------------------------------------------ */
/* Text, address, date, and MIME helpers                               */
/* ------------------------------------------------------------------ */

pub(super) fn decode_base64_any(raw: &str) -> Option<Vec<u8>> {
    let cleaned: String = raw.chars().filter(|ch| !ch.is_whitespace()).collect();
    if cleaned.is_empty() {
        return Some(Vec::new());
    }
    URL_SAFE_NO_PAD
        .decode(&cleaned)
        .or_else(|_| URL_SAFE.decode(&cleaned))
        .or_else(|_| STANDARD.decode(&cleaned))
        .ok()
}

pub(super) fn decode_html_entities_basic(raw: &str) -> String {
    let mut result = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(index) = rest.find('&') {
        result.push_str(&rest[..index]);
        let after = &rest[index + 1..];
        let mut replaced = false;
        if let Some(semi) = after.find(';') {
            if semi > 0 && semi <= 10 {
                let entity = &after[..semi];
                let replacement: Option<String> = match entity {
                    "amp" => Some("&".to_string()),
                    "lt" => Some("<".to_string()),
                    "gt" => Some(">".to_string()),
                    "quot" => Some("\"".to_string()),
                    "apos" | "#39" => Some("'".to_string()),
                    "nbsp" | "#160" => Some(" ".to_string()),
                    _ => {
                        let code = if let Some(hex) = entity.strip_prefix("#x").or_else(|| entity.strip_prefix("#X")) {
                            u32::from_str_radix(hex, 16).ok()
                        } else if let Some(dec) = entity.strip_prefix('#') {
                            dec.parse::<u32>().ok()
                        } else {
                            None
                        };
                        code.and_then(char::from_u32).map(|value| value.to_string())
                    }
                };
                if let Some(replacement) = replacement {
                    result.push_str(&replacement);
                    rest = &after[semi + 1..];
                    replaced = true;
                }
            }
        }
        if !replaced {
            result.push('&');
            rest = after;
        }
    }
    result.push_str(rest);
    result
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

pub(super) fn decode_quoted_printable(raw: &str) -> Vec<u8> {
    let mut result = Vec::new();
    let bytes = raw.as_bytes();
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] == b'=' && index + 2 < bytes.len() {
            if bytes[index + 1] == b'\r' || bytes[index + 1] == b'\n' {
                index += 1;
                if bytes[index] == b'\r' && index + 1 < bytes.len() && bytes[index + 1] == b'\n' {
                    index += 2;
                } else {
                    index += 1;
                }
                continue;
            }
            if let (Some(high), Some(low)) = (hex_value(bytes[index + 1]), hex_value(bytes[index + 2])) {
                result.push((high << 4) | low);
                index += 3;
                continue;
            }
        }
        if bytes[index] == b'_' {
            result.push(b' ');
        } else {
            result.push(bytes[index]);
        }
        index += 1;
    }
    result
}

pub(super) fn decode_mime_header(raw: &str) -> String {
    if !raw.contains("=?") {
        return raw.trim().to_string();
    }
    let mut result = String::new();
    let mut rest = raw;
    let mut last_was_encoded = false;
    while let Some(start) = rest.find("=?") {
        if start > 0 {
            let prefix = &rest[..start];
            if !(last_was_encoded && prefix.trim().is_empty()) {
                result.push_str(prefix);
            }
        }
        let after = &rest[start + 2..];
        let Some(first_sep) = after.find('?') else {
            result.push_str(&rest[start..]);
            return result.trim().to_string();
        };
        let Some(second_sep_rel) = after[first_sep + 1..].find('?') else {
            result.push_str(&rest[start..]);
            return result.trim().to_string();
        };
        let second_sep = first_sep + 1 + second_sep_rel;
        let Some(end_rel) = after[second_sep + 1..].find("?=") else {
            result.push_str(&rest[start..]);
            return result.trim().to_string();
        };
        let end = second_sep + 1 + end_rel;
        let word = &after[..end];
        let bits: Vec<&str> = word.splitn(3, '?').collect();
        let mut decoded = false;
        if bits.len() == 3 {
            let charset = bits[0].to_ascii_lowercase();
            let encoding = bits[1].to_ascii_uppercase();
            let payload = bits[2];
            if let Some(bytes) = if encoding == "B" {
                decode_base64_any(payload)
            } else if encoding == "Q" {
                Some(decode_quoted_printable(payload))
            } else {
                None
            } {
                let text = if charset.contains("utf-8") || charset.contains("utf8") {
                    String::from_utf8_lossy(&bytes).to_string()
                } else {
                    bytes.iter().map(|byte| *byte as char).collect()
                };
                result.push_str(&text);
                decoded = true;
            }
        }
        if decoded {
            last_was_encoded = true;
            rest = &after[end + 2..];
        } else {
            result.push_str("=?");
            rest = after;
            last_was_encoded = false;
        }
    }
    result.push_str(rest);
    result.trim().to_string()
}

pub(super) fn html_to_text(html: &str) -> String {
    let mut text = String::with_capacity(html.len());
    let mut in_tag = false;
    let mut lower = String::new();
    for ch in html.chars() {
        if ch == '<' {
            in_tag = true;
            lower.clear();
            continue;
        }
        if in_tag {
            if ch == '>' {
                let tag = lower.trim().to_ascii_lowercase();
                if tag.starts_with("br") || tag.starts_with("/p") || tag.starts_with("/div") || tag.starts_with("/tr") || tag.starts_with("/li") || tag.starts_with("hr") {
                    text.push('\n');
                }
                in_tag = false;
                lower.clear();
            } else if lower.len() < 20 {
                lower.push(ch);
            }
            continue;
        }
        if ch == '>' {
            text.push_str("&gt;");
        } else {
            text.push(ch);
        }
    }
    let decoded = decode_html_entities_basic(&text);
    let mut lines = decoded
        .lines()
        .map(|line| line.trim_end().to_string())
        .collect::<Vec<_>>();
    while lines.last().map(|line| line.trim().is_empty()).unwrap_or(false) {
        lines.pop();
    }
    lines.join("\n").trim().to_string()
}

pub(super) fn is_valid_email(raw: &str) -> bool {
    let email = raw.trim();
    if email.is_empty()
        || email.len() > 254
        || email.chars().any(|ch| ch.is_control() || ch.is_whitespace() || matches!(ch, '<' | '>' | ',' | ';' | ':' | '"' | '[' | ']' | '\\'))
    {
        return false;
    }
    let Some((local, domain)) = email.rsplit_once('@') else {
        return false;
    };
    if local.is_empty()
        || local.len() > 64
        || local.starts_with('.')
        || local.ends_with('.')
        || local.contains("..")
        || domain.is_empty()
        || domain.len() > 253
        || domain.contains("..")
        || domain.starts_with('.')
        || domain.ends_with('.')
        || !domain.contains('.')
        || !local.bytes().all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-/=?^_`{|}~.".contains(&b))
        || !domain.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
    {
        return false;
    }
    domain
        .split('.')
        .all(|label| !label.is_empty() && !label.starts_with('-') && !label.ends_with('-') && label.len() <= 63)
}

pub(super) fn split_address_segments(raw: &str) -> Vec<String> {
    let mut segments = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut in_angle = false;
    let mut escaped = false;
    for ch in raw.chars() {
        if escaped {
            current.push(ch);
            escaped = false;
            continue;
        }
        if ch == '\\' && in_quotes {
            current.push(ch);
            escaped = true;
            continue;
        }
        if ch == '"' {
            in_quotes = !in_quotes;
            current.push(ch);
            continue;
        }
        if ch == '<' && !in_quotes {
            in_angle = true;
            current.push(ch);
            continue;
        }
        if ch == '>' && !in_quotes {
            in_angle = false;
            current.push(ch);
            continue;
        }
        if !in_quotes && !in_angle && matches!(ch, ',' | ';' | '\r' | '\n') {
            if !current.trim().is_empty() {
                segments.push(current.trim().to_string());
            }
            current.clear();
            continue;
        }
        current.push(ch);
    }
    if !current.trim().is_empty() {
        segments.push(current.trim().to_string());
    }
    segments
}

pub(super) fn parse_mailbox_segment(segment: &str) -> Option<EmailAddress> {
    let value = segment.trim();
    if value.is_empty() {
        return None;
    }
    let (name, email) = if let Some(open) = value.rfind('<') {
        let close = value[open..].find('>')?;
        let name = value[..open].trim().trim_matches('"').replace("\\\"", "\"").replace("\\\\", "\\");
        let email = value[open + 1..open + close].trim().to_string();
        (name, email)
    } else {
        (String::new(), value.to_string())
    };
    if !is_valid_email(&email) {
        return None;
    }
    Some(EmailAddress {
        name: decode_mime_header(&name).chars().take(200).collect(),
        email,
    })
}

pub(super) fn parse_address_header(raw: &str) -> Vec<EmailAddress> {
    let decoded = decode_mime_header(raw);
    split_address_segments(&decoded)
        .into_iter()
        .filter_map(|segment| parse_mailbox_segment(&segment))
        .collect()
}

pub(super) fn parse_recipients_input(raw: &str, label: &str) -> Result<Vec<EmailAddress>, EmailError> {
    if raw.trim().is_empty() {
        return Ok(Vec::new());
    }
    let segments = split_address_segments(raw);
    let mut result = Vec::new();
    for segment in segments {
        match parse_mailbox_segment(&segment) {
            Some(address) => result.push(address),
            None => {
                return Err(EmailError::new(
                    "invalid_recipient",
                    format!("Check the {label} addresses. Use addresses like name@example.com, separated by commas."),
                ))
            }
        }
    }
    if result.is_empty() {
        return Err(EmailError::new(
            "invalid_recipient",
            format!("Check the {label} addresses. Use addresses like name@example.com."),
        ));
    }
    Ok(result)
}

pub(super) fn sanitize_header_text(raw: &str) -> String {
    raw.chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect::<String>()
        .trim()
        .to_string()
}

pub(super) fn encode_header_value(raw: &str) -> String {
    let cleaned = sanitize_header_text(raw);
    if cleaned.is_empty() {
        return String::new();
    }
    if cleaned.is_ascii() {
        return cleaned;
    }
    let mut words = Vec::new();
    let mut chunk = String::new();
    for ch in cleaned.chars() {
        if !chunk.is_empty() && chunk.len() + ch.len_utf8() > 36 {
            words.push(format!("=?UTF-8?B?{}?=", STANDARD.encode(chunk.as_bytes())));
            chunk.clear();
        }
        chunk.push(ch);
    }
    if !chunk.is_empty() {
        words.push(format!("=?UTF-8?B?{}?=", STANDARD.encode(chunk.as_bytes())));
    }
    words.join("\r\n ")
}

pub(super) fn encode_phrase(raw: &str) -> String {
    let cleaned = sanitize_header_text(raw).chars().take(200).collect::<String>();
    if cleaned.is_empty() || cleaned == raw.trim() && cleaned.is_ascii() && !cleaned.contains(|ch: char| matches!(ch, '(' | ')' | '<' | '>' | '[' | ']' | ':' | ';' | '@' | '\\' | ',' | '.' | '"')) {
        return cleaned;
    }
    if !cleaned.is_ascii() {
        return encode_header_value(&cleaned);
    }
    format!("\"{}\"", cleaned.replace('\\', "\\\\").replace('"', "\\\""))
}

pub(super) fn format_mailbox_header(address: &EmailAddress) -> String {
    let email = sanitize_header_text(&address.email);
    let name = sanitize_header_text(&address.name);
    if name.is_empty() || name.eq_ignore_ascii_case(&email) {
        email
    } else {
        format!("{} <{}>", encode_phrase(&name), email)
    }
}

pub(super) fn fold_address_header(name: &str, addresses: &[EmailAddress]) -> Option<String> {
    if addresses.is_empty() {
        return None;
    }
    let mut lines: Vec<String> = Vec::new();
    let mut current = String::new();
    for address in addresses {
        let formatted = format_mailbox_header(address);
        let addition = if current.is_empty() {
            formatted.clone()
        } else {
            format!(", {formatted}")
        };
        let path_len = if lines.is_empty() { name.len() + 2 } else { 1 };
        if !current.is_empty() && path_len + current.len() + addition.len() > 900 {
            lines.push(current.clone());
            current = formatted;
        } else {
            current.push_str(&addition);
        }
    }
    if !current.is_empty() {
        lines.push(current);
    }
    let mut result = format!("{name}: {}", lines[0]);
    for line in lines.iter().skip(1) {
        result.push_str("\r\n ");
        result.push_str(line);
    }
    Some(result)
}

pub(super) fn sanitize_message_id_list(raw: &str) -> String {
    let cleaned = raw.chars().map(|ch| if ch.is_control() { ' ' } else { ch }).collect::<String>();
    let mut tokens = Vec::new();
    for token in cleaned.split_whitespace() {
        let token = token.trim();
        if token.is_empty() || token.len() > 998 {
            continue;
        }
        if token.starts_with('<') && token.ends_with('>') {
            if !token.chars().any(|ch| ch.is_control()) {
                tokens.push(token.to_string());
            }
        } else if token.contains('@') && !token.chars().any(|ch| matches!(ch, '<' | '>' | ',' | ';' | '"')) {
            tokens.push(format!("<{token}>"));
        }
        if tokens.len() >= 40 {
            break;
        }
    }
    tokens.join(" ")
}

pub(super) fn parse_reference_ids(raw: &str) -> Vec<String> {
    let cleaned = sanitize_message_id_list(raw);
    cleaned
        .split_whitespace()
        .map(|token| token.to_string())
        .collect()
}

pub(super) fn build_mime_message(
    account_email: &str,
    to: &[EmailAddress],
    cc: &[EmailAddress],
    bcc: &[EmailAddress],
    subject: &str,
    body: &str,
    in_reply_to: &str,
    references: &str,
) -> Result<Vec<u8>, EmailError> {
    if !is_valid_email(account_email) {
        return Err(EmailError::new(
            "account_invalid",
            "This email account has an invalid sending address. Reconnect it in Email settings.",
        ));
    }
    let total_recipients = to.len() + cc.len() + bcc.len();
    if total_recipients == 0 {
        return Err(EmailError::new(
            "recipient_required",
            "Add at least one recipient before sending.",
        ));
    }
    if total_recipients > 100 {
        return Err(EmailError::new(
            "too_many_recipients",
            "Add no more than 100 recipients to one message.",
        ));
    }
    for address in to.iter().chain(cc.iter()).chain(bcc.iter()) {
        if !is_valid_email(&address.email) {
            return Err(EmailError::new(
                "invalid_recipient",
                "Check the recipient addresses. Use addresses like name@example.com.",
            ));
        }
    }
    let subject_clean = sanitize_header_text(subject);
    if subject_clean.chars().count() > 500 {
        return Err(EmailError::new(
            "subject_too_long",
            "Keep the subject to 500 characters or less.",
        ));
    }
    if body.len() > MAX_BODY_BYTES {
        return Err(EmailError::new(
            "body_too_long",
            "That message is too large to save or send. Keep it under 1 MB.",
        ));
    }
    let from = sanitize_header_text(account_email);
    let mut headers: Vec<String> = Vec::new();
    headers.push(format!("From: {from}"));
    if let Some(line) = fold_address_header("To", to) {
        headers.push(line);
    }
    if let Some(line) = fold_address_header("Cc", cc) {
        headers.push(line);
    }
    if let Some(line) = fold_address_header("Bcc", bcc) {
        headers.push(line);
    }
    let encoded_subject = encode_header_value(&subject_clean);
    headers.push(format!("Subject: {encoded_subject}"));
    let reply_to = sanitize_message_id_list(in_reply_to);
    let reply_refs = sanitize_message_id_list(references);
    if !reply_to.is_empty() {
        headers.push(format!("In-Reply-To: {reply_to}"));
    }
    if !reply_refs.is_empty() {
        headers.push(format!("References: {reply_refs}"));
    }
    headers.push("MIME-Version: 1.0".to_string());
    headers.push("Content-Type: text/plain; charset=UTF-8".to_string());
    headers.push("Content-Transfer-Encoding: base64".to_string());
    let mut message = String::new();
    for line in headers {
        message.push_str(&line.replace("\r\n", "\r\n"));
        message.push_str("\r\n");
    }
    message.push_str("\r\n");
    let encoded_body = STANDARD.encode(body.as_bytes());
    for chunk in encoded_body.as_bytes().chunks(76) {
        message.push_str(std::str::from_utf8(chunk).unwrap_or(""));
        message.push_str("\r\n");
    }
    Ok(message.into_bytes())
}

pub(super) fn now_iso_utc() -> String {
    now_iso()
}
