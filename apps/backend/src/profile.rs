//! The profile routes: `GET /api/profile`, `GET` and `POST /api/profile/resume` and `POST /api/profile`, in the shape of
//! `packages/api/openapi.json`. The checks in front of the whole listener run first and name the account. Each write then
//! passes the checks in `writes.rs` (docs/adr/0044-resume-reading-and-profile.md). No log line or error body holds a value, a file name or a key.
//! A résumé's file is kept in the object store, and is read back and matched before its row is written
//! (docs/adr/0049-resume-files-in-minio.md).

use std::sync::Arc;

use axoflow_db::{Error, Owner, ResumePlace, Store, StoredFile, StoredProfile};
use axoflow_langfuse::Account;
use axoflow_pipeline::profile::{
    Details, FileProblem, MAX_FILE_BYTES, check_resume_file, read_details,
};
use axoflow_resume::started_call;
use axoflow_storage::{Storage, new_key, sha256_hex};
use axum::Extension;
use axum::extract::{Request, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::Mutex;

use crate::access::Access;
use crate::dashboard::{canonical_id, json_response, rfc3339};
use crate::resume::{ResumeParser, failure_line};
use crate::session::trace_session_id;
use crate::tracing::Tracer;
use crate::writes::{accept, internal, invalid, refusal, signed_out, too_large};

/// The largest upload body: a file of the largest size in base64, and room for its name and the JSON around it. A file
/// a little over the limit fits, so it is refused by its own size.
const MAX_UPLOAD_BYTES: usize = MAX_FILE_BYTES.div_ceil(3) * 4 + 16 * 1024;

/// The largest save body. It holds a profile with every list and text at its limit in ordinary text.
const MAX_SAVE_BYTES: usize = 12 * 1024 * 1024;

struct Shared<P> {
    store: Store,
    access: Arc<Access>,
    parser: Option<P>,
    storage: Option<Storage>,
    /// Held while a résumé is read, so that only one paid call runs at a time.
    reading: Mutex<()>,
}

/// The profile routes. Without a parser or a file store, reading is not set up and the rest works.
pub fn routes<P: ResumeParser>(
    store: Store,
    access: Arc<Access>,
    parser: Option<P>,
    storage: Option<Storage>,
) -> axum::Router {
    let state = Arc::new(Shared {
        store,
        access,
        parser,
        storage,
        reading: Mutex::new(()),
    });
    axum::Router::new()
        .route(
            "/api/profile",
            get(get_profile::<P>).post(save_profile::<P>),
        )
        .route(
            "/api/profile/resume",
            get(download_resume::<P>).post(read_resume::<P>),
        )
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

async fn get_profile<P: ResumeParser>(
    State(state): State<Arc<Shared<P>>>,
    Extension(owner): Extension<Owner>,
) -> Response {
    let profile = match state.store.profile(owner.account_id).await {
        Ok(None) => Value::Null,
        Ok(Some(stored)) => match profile_json(&stored) {
            Some(value) => value,
            None => return internal("the profile"),
        },
        Err(error) => return failed("the profile", &error),
    };
    let reading = if state.parser.is_some() && state.storage.is_some() {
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
    Extension(owner): Extension<Owner>,
    tracer: Option<Extension<Tracer>>,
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
    let (Some(parser), Some(storage)) = (&state.parser, &state.storage) else {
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
    // Asked before the paid call, so that a store that is down is said at once and nothing is read.
    if storage.ensure_bucket().await.is_err() {
        return storage_unavailable();
    }
    // The future is dropped when the browser leaves, which drops the call to the API.
    // A record that is dropped with it is sent as cancelled.
    let tracer = tracer.map_or_else(Tracer::off, |Extension(tracer)| tracer);
    let account = Account {
        user_id: owner.email.clone(),
        session_id: Some(trace_session_id(&owner.session)),
    };
    let record = tracer.record(started_call(pdf.len()), Some(account));
    let (result, call) = parser.read(pdf.clone()).await;
    record.finish(call);
    let details = match result {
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
    let file = match keep(storage, &pdf).await {
        Ok(file) => file,
        Err(refused) => return refused,
    };
    let id = match state.store.add_resume(&owner, &file_name, &file).await {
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

/// Puts an uploaded PDF in the store under a new name and reads it back, before any row names it.
async fn keep(storage: &Storage, pdf: &[u8]) -> Result<StoredFile, Response> {
    let key = new_key(pdf).map_err(|_| internal("the résumé"))?;
    match storage.put_checked(&key, pdf).await {
        Ok(()) => Ok(StoredFile {
            key,
            size_bytes: i64::try_from(pdf.len()).map_err(|_| internal("the résumé"))?,
            sha256: sha256_hex(pdf),
        }),
        Err(axoflow_storage::Error::Unavailable) => Err(storage_unavailable()),
        Err(error) => {
            eprintln!("dashboard: an upload was not stored: {error}");
            Err(internal("the résumé"))
        }
    }
}

/// The account's own résumé, the one its saved profile links. The route takes no ID or name: the account comes from
/// the session alone. A stored file is sent only after its size and SHA-256 match the row.
async fn download_resume<P: ResumeParser>(
    State(state): State<Arc<Shared<P>>>,
    Extension(owner): Extension<Owner>,
) -> Response {
    let file = match state.store.resume_file(owner.account_id).await {
        Ok(Some(file)) => file,
        Ok(None) => {
            return refusal(StatusCode::NOT_FOUND, "not_found", "There is no résumé.");
        }
        Err(error) => return failed("the résumé", &error),
    };
    let pdf = match file.place {
        // Not moved yet: the bytes are the row's own.
        ResumePlace::Database(pdf) => pdf,
        ResumePlace::Store(stored) => {
            let Some(storage) = &state.storage else {
                return storage_unavailable();
            };
            match storage.get(&stored.key).await {
                Ok(bytes)
                    if i64::try_from(bytes.len()) == Ok(stored.size_bytes)
                        && sha256_hex(&bytes) == stored.sha256 =>
                {
                    bytes
                }
                Err(axoflow_storage::Error::Unavailable) => return storage_unavailable(),
                _ => {
                    eprintln!(
                        "dashboard: the stored file of résumé {} is missing or does not match",
                        file.id
                    );
                    return internal("the résumé");
                }
            }
        }
    };
    (
        [
            (header::CONTENT_TYPE, "application/pdf"),
            (header::CONTENT_DISPOSITION, "attachment"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        pdf,
    )
        .into_response()
}

fn storage_unavailable() -> Response {
    refusal(
        StatusCode::SERVICE_UNAVAILABLE,
        "storage_unavailable",
        "Résumé files are not available right now. Try again later.",
    )
}

async fn save_profile<P: ResumeParser>(
    State(state): State<Arc<Shared<P>>>,
    Extension(owner): Extension<Owner>,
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
        .save_profile(&owner, save.version, resume_id, save.details)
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

/// The store's failure, logged by its kind only: its own message can hold SQL or a value.
fn failed(what: &str, error: &Error) -> Response {
    if matches!(error, Error::SignedOut) {
        return signed_out();
    }
    let reason = match error {
        Error::StoredProfile => "the stored profile is not one the rules accept",
        Error::Database(_) => "a database query failed",
        _ => "the store refused",
    };
    eprintln!("dashboard: {what} failed: {reason}");
    internal(what)
}
