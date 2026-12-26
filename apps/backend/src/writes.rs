//! What every write of the dashboard shares: the checks made on the request, and the refusals in the contract's shape
//! (docs/adr/0044-resume-reading-and-profile.md).

use axum::body::{Body, Bytes, to_bytes};
use axum::extract::Request;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::Response;
use serde::de::DeserializeOwned;
use serde_json::json;

use crate::access::{Access, forbidden};
use crate::dashboard::json_response;

/// The checks every write passes, in order: the page's own origin (403), JSON (415), the size (413), and then the body
/// read strictly (400). The first two are made before any of the body is read.
pub(crate) async fn accept<T: DeserializeOwned>(
    access: &Access,
    request: Request,
    limit: usize,
) -> Result<T, Response> {
    let (parts, body) = request.into_parts();
    if !access.same_origin(&parts.headers) {
        return Err(forbidden());
    }
    if !is_json(&parts.headers) {
        return Err(refusal(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "unsupported_media_type",
            "The body must be application/json.",
        ));
    }
    let body = bounded(&parts.headers, limit, body).await?;
    serde_json::from_slice(&body).map_err(|_| invalid("The request is not valid."))
}

/// The body, when it is no longer than `limit`. A length the request declares is checked before anything is read.
async fn bounded(headers: &HeaderMap, limit: usize, body: Body) -> Result<Bytes, Response> {
    let declared = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|text| text.parse::<u64>().ok());
    if declared.is_some_and(|length| usize::try_from(length).map_or(true, |length| length > limit))
    {
        return Err(too_large("The request is too large."));
    }
    to_bytes(body, limit)
        .await
        .map_err(|_| too_large("The request is too large."))
}

/// Exactly one `Content-Type`, of `application/json`, with or without parameters.
fn is_json(headers: &HeaderMap) -> bool {
    let mut values = headers.get_all(header::CONTENT_TYPE).iter();
    let (Some(only), None) = (values.next(), values.next()) else {
        return false;
    };
    only.to_str().is_ok_and(|value| {
        let media = value.split(';').next().unwrap_or_default().trim();
        media.eq_ignore_ascii_case("application/json")
    })
}

pub(crate) fn refusal(status: StatusCode, code: &str, message: &str) -> Response {
    json_response(status, &json!({ "code": code, "message": message }))
}

/// The answer to an API request with no session that stands.
pub(crate) fn signed_out() -> Response {
    refusal(
        StatusCode::UNAUTHORIZED,
        "signed_out",
        "Log in to continue.",
    )
}

pub(crate) fn invalid(message: &str) -> Response {
    refusal(StatusCode::BAD_REQUEST, "invalid_request", message)
}

pub(crate) fn too_large(message: &str) -> Response {
    refusal(StatusCode::PAYLOAD_TOO_LARGE, "file_too_large", message)
}

pub(crate) fn internal(what: &str) -> Response {
    eprintln!("dashboard: {what} could not be answered");
    refusal(
        StatusCode::INTERNAL_SERVER_ERROR,
        "internal",
        "Something went wrong on the server. Try again in a moment.",
    )
}
