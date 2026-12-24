//! The profile routes: `GET /api/profile`, `POST /api/profile/resume` and `POST /api/profile`, in the shape of
//! `packages/api/openapi.json`. The login and `Host` check in front of the whole listener runs first. Each write then
//! checks, before it reads the body, that it comes from the dashboard's own page and is JSON
//! (docs/adr/0044-resume-reading-and-profile.md). No log line or error body holds a value, a file name or a key.

use std::sync::Arc;

use axoflow_db::{Error, Store, StoredProfile};
use axoflow_pipeline::profile::{
    Details, FileProblem, MAX_FILE_BYTES, check_resume_file, read_details,
};
use axum::body::{Body, Bytes, to_bytes};
use axum::extract::{Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::Response;
use axum::routing::{get, post};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tokio::sync::Mutex;

use crate::access::{Access, forbidden};
use crate::dashboard::{canonical_id, json_response, rfc3339};
use crate::resume::{ResumeParser, failure_line};

/// The largest upload body: a file of the largest size in base64, and room for its name and the JSON around it. A file
/// a little over the limit fits, so it is refused by its own size.
const MAX_UPLOAD_BYTES: usize = MAX_FILE_BYTES.div_ceil(3) * 4 + 16 * 1024;

/// The largest save body. It holds a profile with every list and text at its limit in ordinary text.
const MAX_SAVE_BYTES: usize = 12 * 1024 * 1024;

struct Shared<P> {
    store: Store,
    access: Arc<Access>,
    parser: Option<P>,
    /// Held while a résumé is read, so that only one paid call runs at a time.
    reading: Mutex<()>,
}

/// The three profile routes. Without a parser, reading is not set up and the rest works.
pub fn routes<P: ResumeParser>(
    store: Store,
    access: Arc<Access>,
    parser: Option<P>,
) -> axum::Router {
    let state = Arc::new(Shared {
        store,
        access,
        parser,
        reading: Mutex::new(()),
    });
    axum::Router::new()
        .route(
            "/api/profile",
            get(get_profile::<P>).post(save_profile::<P>),
        )
        .route("/api/profile/resume", post(read_resume::<P>))
        .with_state(state)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ReadRequest {
    file_name: String,
    content_base64: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SaveRequest {
    #[serde(deserialize_with = "Option::deserialize")]
    version: Option<i64>,
    #[serde(deserialize_with = "Option::deserialize")]
    resume_id: Option<String>,
    details: Details,
}

async fn get_profile<P: ResumeParser>(State(state): State<Arc<Shared<P>>>) -> Response {
    let profile = match state.store.profile().await {
        Ok(None) => Value::Null,
        Ok(Some(stored)) => match profile_json(&stored) {
            Some(value) => value,
            None => return internal("the profile"),
        },
        Err(error) => return failed("the profile", &error),
    };
    let reading = if state.parser.is_some() {
        "ready"
    } else {
        "not_set_up"
    };
    json_response(
        StatusCode::OK,
        &json!({ "profile": profile, "resumeReading": reading }),
    )
}

async fn read_resume<P: ResumeParser>(
    State(state): State<Arc<Shared<P>>>,
    request: Request,
) -> Response {
    let upload: ReadRequest = match accept(&state.access, request, MAX_UPLOAD_BYTES).await {
        Ok(upload) => upload,
        Err(refusal) => return refusal,
    };
    let Ok(pdf) = STANDARD.decode(upload.content_base64.as_bytes()) else {
        return invalid("The file could not be decoded.");
    };
    let file_name = match check_resume_file(&upload.file_name, &pdf) {
        Ok(name) => name,
        Err(FileProblem::TooLarge) => return too_large("The file is larger than 5 MB."),
        Err(FileProblem::NotPdf) => return invalid("The file must be a PDF."),
        Err(FileProblem::NoName) => return invalid("The file needs a name."),
        Err(FileProblem::NameTooLong) => {
            return invalid("The file name is longer than 200 characters.");
        }
    };
    let Some(parser) = &state.parser else {
        return refusal(
            StatusCode::SERVICE_UNAVAILABLE,
            "parser_unavailable",
            "Reading résumés is not set up on the server.",
        );
    };
    let Ok(_reading) = state.reading.try_lock() else {
        return refusal(
            StatusCode::CONFLICT,
            "resume_in_progress",
            "Another résumé is being read. Wait for it to finish.",
        );
    };
    // The future is dropped when the browser leaves, which drops the call to the API.
    let details = match parser.read(pdf.clone()).await {
        Ok(details) => details,
        Err(error) => {
            eprintln!("{}", failure_line(&error));
            return if error.failure.is_unavailable() {
                refusal(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "parser_unavailable",
                    "Reading résumés is not available right now. Try again later or fill in the form by hand.",
                )
            } else {
                refusal(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "resume_unreadable",
                    "This file could not be read. Check that it opens without a password.",
                )
            };
        }
    };
    let reading = read_details(details);
    // Stored only after a reading, so a failed one leaves no row.
    let id = match state.store.add_resume(&file_name, &pdf).await {
        Ok(id) => id,
        Err(error) => return failed("the résumé", &error),
    };
    json_response(
        StatusCode::OK,
        &json!({
            "resumeId": id.to_string(),
            "fileName": file_name,
            "details": reading.details,
            "notices": reading.notices,
        }),
    )
}

async fn save_profile<P: ResumeParser>(
    State(state): State<Arc<Shared<P>>>,
    request: Request,
) -> Response {
    let save: SaveRequest = match accept(&state.access, request, MAX_SAVE_BYTES).await {
        Ok(save) => save,
        Err(refusal) => return refusal,
    };
    let resume_id = match save.resume_id.as_deref().map(canonical_id) {
        None => None,
        Some(Some(id)) => Some(id),
        Some(None) => return invalid("The request is not valid."),
    };
    match state
        .store
        .save_profile(save.version, resume_id, save.details)
        .await
    {
        Ok(stored) => match profile_json(&stored) {
            Some(value) => json_response(StatusCode::OK, &value),
            None => internal("the profile"),
        },
        // The message names the field and holds no value.
        Err(Error::InvalidProfile(refused)) => invalid(&refused.to_string()),
        Err(Error::ProfileChanged) => refusal(
            StatusCode::CONFLICT,
            "profile_changed",
            "The profile changed since you loaded it.",
        ),
        Err(error) => failed("the save", &error),
    }
}

/// The checks every write passes, in order: the page's own origin (403), JSON (415), the size (413), and then the body
/// read strictly (400). The first two are made before any of the body is read.
async fn accept<T: DeserializeOwned>(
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

/// A stored profile as the contract describes a `Profile`. None when a time is one the calendar cannot hold.
fn profile_json(stored: &StoredProfile) -> Option<Value> {
    let resume = match &stored.resume {
        Some(resume) => json!({
            "fileName": resume.file_name,
            "uploadedAt": rfc3339(resume.uploaded_at_ms)?,
        }),
        None => Value::Null,
    };
    Some(json!({
        "version": stored.version,
        "savedAt": rfc3339(stored.saved_at_ms)?,
        "resume": resume,
        "details": stored.details,
    }))
}

fn refusal(status: StatusCode, code: &str, message: &str) -> Response {
    json_response(status, &json!({ "code": code, "message": message }))
}

fn invalid(message: &str) -> Response {
    refusal(StatusCode::BAD_REQUEST, "invalid_request", message)
}

fn too_large(message: &str) -> Response {
    refusal(StatusCode::PAYLOAD_TOO_LARGE, "file_too_large", message)
}

fn internal(what: &str) -> Response {
    eprintln!("dashboard: {what} could not be answered");
    refusal(
        StatusCode::INTERNAL_SERVER_ERROR,
        "internal",
        "Something went wrong on the server. Try again in a moment.",
    )
}

/// The store's failure, logged by its kind only: its own message can hold SQL or a value.
fn failed(what: &str, error: &Error) -> Response {
    let reason = match error {
        Error::StoredProfile => "the stored profile is not one the rules accept",
        Error::Database(_) => "a database query failed",
        _ => "the store refused",
    };
    eprintln!("dashboard: {what} failed: {reason}");
    internal(what)
}
