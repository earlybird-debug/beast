use std::path::Path;

use reqwest::Method;

use super::model::*;
use super::oauth::*;
use super::provider_http::*;

#[allow(clippy::too_many_arguments)]
pub(super) async fn send_provider_request(
    state: &EmailState,
    dir: &Path,
    account: &AccountRecord,
    method: Method,
    url: url::Url,
    headers: &[(&str, &str)],
    body: Option<RequestBody>,
    accept: &str,
    max_bytes: usize,
) -> Result<ProviderRaw, EmailError> {
    let client = http_client(state)?;
    let provider = account.provider.as_str();
    let mut stale: Option<String> = None;
    for attempt in 0..2 {
        let token = ensure_access_token(state, dir, &account.id, stale.as_deref()).await?;
        let mut request = client
            .request(method.clone(), url.clone())
            .bearer_auth(&token)
            .header(reqwest::header::ACCEPT, accept);
        for (key, value) in headers {
            request = request.header(*key, *value);
        }
        request = match body.as_ref() {
            Some(RequestBody::Json(value)) => request.json(value),
            Some(RequestBody::Raw { content_type, data }) => {
                request.header(reqwest::header::CONTENT_TYPE, content_type.as_str()).body(data.clone())
            }
            None => request,
        };
        let response = request.send().await.map_err(|_| {
            EmailError::new(
                "network",
                format!("Could not reach {}. Check your internet connection and try again.", provider_label(provider)),
            )
        })?;
        let status = response.status();
        let retry_after = parse_retry_after(response.headers());
        let bytes = read_response_bytes(response, provider, max_bytes).await?;
        if status.as_u16() == 401 && attempt == 0 {
            stale = Some(token);
            continue;
        }
        if !status.is_success() {
            return Err(api_error_bytes(provider, status, &bytes, retry_after));
        }
        return Ok(ProviderRaw { bytes });
    }
    Err(EmailError::new(
        "session_expired",
        format!("Your {} session expired or was revoked. Reconnect the account in Email settings.", provider_label(provider)),
    ))
}
