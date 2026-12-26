//! `POST /api/approvals` and `POST /api/jobs/{id}/send-back`: you approve the letter you read, or ask for it again
//! (docs/adr/0061-writer-and-reviewer.md). Both pass the checks of every write. Approving sends nothing: the job stays
//! held, and no station works on it.

use std::collections::HashSet;
use std::sync::Arc;

use axoflow_db::{Error, LetterRefusal, Owner, Store};
use axum::Extension;
use axum::extract::rejection::PathRejection;
use axum::extract::{Path, Request, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::post;
use serde::Deserialize;
use serde_json::{Value, json};

use axoflow_pipeline::letter::MAX_COMMENT_CHARS;

use crate::access::Access;
use crate::dashboard::{canonical_id, job_answer, json_response, not_found};
use crate::scoring::Scoring;
use crate::writes::{accept, internal, invalid, refusal, signed_out};
use crate::writing::Writing;

/// The most letters approved in one request.
const MAX_APPROVALS: usize = 20;

/// The body of an approval: 20 short items.
const APPROVALS_LIMIT: usize = 4096;

/// A comment of 1000 characters, each escaped, and its field name.
const COMMENT_LIMIT: usize = 8192;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Approvals {
    approvals: Vec<Item>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Item {
    job_id: String,
    brief_version: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Comment {
    comment: String,
}

/// What the job sent back says about the server.
struct Shown {
    scoring: bool,
    writing: Writing,
}

#[derive(Debug)]
struct Shared {
    store: Store,
    access: Arc<Access>,
}

pub(crate) fn routes(store: Store, access: Arc<Access>) -> axum::Router {
    axum::Router::new()
        .route("/api/approvals", post(approve))
        .route("/api/jobs/{id}/send-back", post(send_back))
        .with_state(Arc::new(Shared { store, access }))
}

async fn approve(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    scoring: Option<Extension<Scoring>>,
    writing: Option<Extension<Writing>>,
    request: Request,
) -> Response {
    let wanted = match accept::<Approvals>(&shared.access, request, APPROVALS_LIMIT).await {
        Ok(wanted) => wanted.approvals,
        Err(refused) => return refused,
    };
    let mut seen = HashSet::new();
    if wanted.is_empty()
        || wanted.len() > MAX_APPROVALS
        || wanted
            .iter()
            .any(|item| item.brief_version < 1 || !seen.insert(item.job_id.as_str()))
    {
        return invalid("Give 1 to 20 different jobs, each with the version you read.");
    }
    let shown = Shown {
        writing: writing
            .map(|Extension(writing)| writing)
            .unwrap_or_default(),
        scoring: scoring.is_some_and(|Extension(scoring)| scoring.is_on()),
    };
    let mut results = Vec::with_capacity(wanted.len());
    // Each on its own, in the order asked. A failure for one job says nothing about the others, and the ones that
    // were approved must be told.
    for item in &wanted {
        match approve_one(&shared.store, &owner, &shown, item).await {
            Ok(result) => results.push(result),
            Err(Error::SignedOut) if results.is_empty() => return signed_out(),
            Err(error) if results.len() < 99 => return failed("the approval", &error),
            Err(error) => {
                log_failure("the approval", &error);
                results.push(refused(
                    &item.job_id,
                    "wrong_stage",
                    "This job could not be approved. Reload its page and try again.",
                ));
            }
        }
    }
    json_response(StatusCode::OK, &json!({ "results": results }))
}

fn refused(job_id: &str, code: &str, message: &str) -> Value {
    json!({
        "jobId": job_id,
        "result": "refused",
        "error": { "code": code, "message": message },
    })
}

async fn approve_one(
    store: &Store,
    owner: &Owner,
    shown: &Shown,
    item: &Item,
) -> Result<Value, Error> {
    let refuse = |code: &str, message: &str| refused(&item.job_id, code, message);
    let missing = || refuse("not_found", "There is no job with this ID.");
    let Some(id) = canonical_id(&item.job_id) else {
        return Ok(missing());
    };
    let version = i32::try_from(item.brief_version).unwrap_or(i32::MAX);
    match store.approve_letter(owner, id, version).await {
        Ok(Ok(())) => {}
        Ok(Err(LetterRefusal::Changed)) => {
            return Ok(refuse(
                "brief_changed",
                "This letter changed. Read the new one before you approve.",
            ));
        }
        Ok(Err(LetterRefusal::WrongStage)) | Err(Error::Refused { .. }) => {
            return Ok(refuse(
                "wrong_stage",
                "This job is not in a stage where you can do that.",
            ));
        }
        Err(Error::NotFound { .. }) => return Ok(missing()),
        Err(error) => return Err(error),
    }
    // The approval took effect, so whatever fails now, the answer says approved. The job is left out when it cannot be
    // shown, and the page reads it again.
    let mut result = json!({ "jobId": item.job_id, "result": "approved" });
    match job_answer(store, &shown.writing, owner.account_id, id, shown.scoring).await {
        Ok(Some(Ok(job))) => {
            if let Value::Object(fields) = &mut result {
                fields.insert("job".to_string(), job);
            }
        }
        Ok(_) => return Ok(missing()),
        Err(error) => return Err(error),
    }
    Ok(result)
}

async fn send_back(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    scoring: Option<Extension<Scoring>>,
    writing: Option<Extension<Writing>>,
    path: Result<Path<String>, PathRejection>,
    request: Request,
) -> Response {
    let comment = match accept::<Comment>(&shared.access, request, COMMENT_LIMIT).await {
        Ok(body) => body.comment,
        Err(refused) => return refused,
    };
    if comment.chars().count() > MAX_COMMENT_CHARS || comment.contains('\0') {
        return invalid("The comment may have at most 1000 characters.");
    }
    let Some(id) = path.ok().and_then(|Path(text)| canonical_id(&text)) else {
        return not_found();
    };
    let shown = Shown {
        writing: writing
            .map(|Extension(writing)| writing)
            .unwrap_or_default(),
        scoring: scoring.is_some_and(|Extension(scoring)| scoring.is_on()),
    };
    match shared
        .store
        .send_back_letter(&owner, id, Some(&comment))
        .await
    {
        Ok(Ok(())) => {}
        Ok(Err(_)) | Err(Error::Refused { .. }) => {
            return refusal(
                StatusCode::CONFLICT,
                "wrong_stage",
                "This job is not in a stage where you can do that.",
            );
        }
        Err(Error::NotFound { .. }) => return not_found(),
        Err(error) => return failed("the send-back", &error),
    }
    match job_answer(
        &shared.store,
        &shown.writing,
        owner.account_id,
        id,
        shown.scoring,
    )
    .await
    {
        Ok(Some(Ok(job))) => json_response(StatusCode::OK, &job),
        Ok(Some(Err(()))) => internal("the job"),
        Ok(None) => not_found(),
        Err(error) => failed("the job", &error),
    }
}

fn failed(what: &str, error: &Error) -> Response {
    if matches!(error, Error::SignedOut) {
        return signed_out();
    }
    log_failure(what, error);
    internal(what)
}

/// The store's own message can hold SQL or a value, so only the kind is logged.
fn log_failure(what: &str, error: &Error) {
    let reason = match error {
        Error::SignedOut => "the session ended",
        Error::StoredState { .. } => "a stored job has a state the rules refuse",
        Error::StoredLetter => "a stored letter cannot be used",
        Error::Database(_) => "a database query failed",
        _ => "the store refused",
    };
    eprintln!("dashboard: {what} failed: {reason}");
}
