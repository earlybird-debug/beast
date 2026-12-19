use std::sync::Once;
use std::time::Duration;

use reqwest::redirect::Policy;
use serde_json::Value;

use super::model::*;

pub(super) fn init_tls() {
    static TLS_INIT: Once = Once::new();
    TLS_INIT.call_once(|| {
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

pub(super) fn http_client(state: &EmailState) -> Result<reqwest::Client, EmailError> {
    {
        let guard = state
            .inner
            .client
            .lock()
            .map_err(|_| EmailError::new("internal", "Email connection state is unavailable. Try again."))?;
        if let Some(client) = guard.as_ref() {
            return Ok(client.clone());
        }
    }
    init_tls();
    let client = reqwest::Client::builder()
        .user_agent(format!("Beast/{} (Windows; Tauri)", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(25))
        .redirect(Policy::none())
        .build()
        .map_err(|_| EmailError::new("network", "Could not prepare a secure connection to the email provider."))?;
    let mut guard = state
        .inner
        .client
        .lock()
        .map_err(|_| EmailError::new("internal", "Email connection state is unavailable. Try again."))?;
    *guard = Some(client.clone());
    Ok(client)
}


/* ------------------------------------------------------------------ */
/* Provider HTTP helpers                                               */
/* ------------------------------------------------------------------ */

pub(super) enum RequestBody {
    Json(Value),
    Raw { content_type: String, data: String },
}

pub(super) struct ProviderRaw {
    pub(super) bytes: Vec<u8>,
}

pub(super) fn parse_json_bytes(bytes: &[u8]) -> Result<Value, EmailError> {
    if bytes.is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(bytes).map_err(|_| {
        EmailError::new(
            "provider_response",
            "The email provider returned a response Beast could not read.",
        )
    })
}

pub(super) fn parse_retry_after(headers: &reqwest::header::HeaderMap) -> Option<u64> {
    headers
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|text| text.trim().parse::<u64>().ok())
        .map(|seconds| seconds.clamp(1, 3600))
}

pub(super) async fn read_limited_response(
    mut response: reqwest::Response,
    max_bytes: usize,
    too_large_code: &str,
    too_large_message: &str,
    network_message: &str,
) -> Result<Vec<u8>, EmailError> {
    if let Some(length) = response.content_length() {
        if length as usize > max_bytes {
            return Err(EmailError::new(too_large_code, too_large_message));
        }
    }
    let mut bytes: Vec<u8> = Vec::new();
    loop {
        let chunk = response
            .chunk()
            .await
            .map_err(|_| EmailError::new("network", network_message))?;
        let Some(chunk) = chunk else {
            break;
        };
        if bytes.len().saturating_add(chunk.len()) > max_bytes {
            return Err(EmailError::new(too_large_code, too_large_message));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub(super) async fn read_response_bytes(
    response: reqwest::Response,
    provider: &str,
    max_bytes: usize,
) -> Result<Vec<u8>, EmailError> {
    let label = provider_label(provider);
    let too_large = format!("That response from {label} is too large to load here.");
    let network = format!("Could not reach {label}. Check your internet connection and try again.");
    read_limited_response(response, max_bytes, "response_too_large", &too_large, &network).await
}

pub(super) fn api_error_bytes(
    provider: &str,
    status: reqwest::StatusCode,
    bytes: &[u8],
    retry_after: Option<u64>,
) -> EmailError {
    let label = provider_label(provider);
    let value: Value = serde_json::from_slice(bytes).unwrap_or(Value::Null);
    let haystack = serde_json::to_string(&value)
        .unwrap_or_default()
        .to_ascii_lowercase();
    let code = status.as_u16();
    if code == 401 {
        return EmailError::new(
            "session_expired",
            format!("Your {label} session expired or was revoked. Reconnect the account in Email settings."),
        );
    }
    if code == 403 {
        if haystack.contains("userratelimit") || haystack.contains("rate limit") || haystack.contains("quota") || haystack.contains("throttl") {
            return EmailError::with_retry(
                "rate_limited",
                format!("{label} asked Beast to slow down. Wait a moment, then try again."),
                retry_after,
            );
        }
        if haystack.contains("aadsts65001") || (haystack.contains("admin") && (haystack.contains("consent") || haystack.contains("approval"))) {
            return EmailError::new(
                "admin_consent",
                format!("Your organization needs an administrator to approve Beast for this {label} account. Ask your administrator, or connect a personal account."),
            );
        }
        if haystack.contains("scope") || haystack.contains("insufficient") || haystack.contains("accessdenied") || haystack.contains("authorization_requestdenied") || haystack.contains("erroraccessdenied") {
            return EmailError::new(
                "permission_denied",
                format!("{label} did not grant the permission needed for that action. Enable sending for this account or reconnect it in Email settings."),
            );
        }
        return EmailError::new(
            "permission_denied",
            format!("{label} refused that request for this account. Check the account's permissions or your organization's mailbox policy."),
        );
    }
    if code == 404 {
        return EmailError::new(
            "not_found",
            "That message, folder, or attachment no longer exists in this mailbox.",
        );
    }
    if code == 429 {
        return EmailError::with_retry(
            "rate_limited",
            format!("{label} asked Beast to slow down. Wait a moment, then try again."),
            retry_after,
        );
    }
    if status.is_server_error() {
        return EmailError::new(
            "provider_unavailable",
            format!("{label} is having trouble right now. Try again in a moment."),
        );
    }
    if code == 400 {
        return EmailError::new(
            "bad_request",
            format!("{label} rejected that request. Check the details and try again."),
        );
    }
    EmailError::new(
        "provider_error",
        format!("{label} could not complete that request. Try again."),
    )
}


pub(super) fn endpoint_url(base: &str, segments: &[&str], query: &[(&str, &str)]) -> Result<url::Url, EmailError> {
    let mut url = url::Url::parse(base)
        .map_err(|_| EmailError::new("internal", "Could not prepare the provider address."))?;
    {
        let mut path = url
            .path_segments_mut()
            .map_err(|_| EmailError::new("internal", "Could not prepare the provider address."))?;
        path.pop_if_empty();
        for segment in segments {
            path.push(segment);
        }
    }
    if !query.is_empty() {
        let mut pairs = url.query_pairs_mut();
        for (key, value) in query {
            pairs.append_pair(key, value);
        }
    }
    Ok(url)
}

pub(super) fn validate_identifier(raw: &str, what: &str) -> Result<String, EmailError> {
    let value = raw.trim();
    if value.is_empty()
        || value.len() > 1024
        || value.chars().any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return Err(EmailError::new(
            "invalid_id",
            format!("That {what} reference is not valid."),
        ));
    }
    Ok(value.to_string())
}

pub(super) fn validate_query(raw: &str) -> Result<String, EmailError> {
    let cleaned: String = raw
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.chars().count() > 500 {
        return Err(EmailError::new(
            "invalid_query",
            "Keep the search to 500 characters or less.",
        ));
    }
    Ok(trimmed.to_string())
}

pub(super) fn validate_graph_next_link(raw: &str) -> Result<url::Url, EmailError> {
    let value = raw.trim();
    if value.is_empty() || value.len() > 8192 || value.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
        return Err(EmailError::new("invalid_page", "The next page link is not valid. Refresh the folder and try again."));
    }
    let url = url::Url::parse(value)
        .map_err(|_| EmailError::new("invalid_page", "The next page link is not valid. Refresh the folder and try again."))?;
    if url.scheme() != "https"
        || url.host_str() != Some("graph.microsoft.com")
        || !url.path().starts_with("/v1.0/")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.fragment().is_some()
    {
        return Err(EmailError::new("invalid_page", "The next page link is not valid. Refresh the folder and try again."));
    }
    Ok(url)
}
