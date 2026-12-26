//! The application answers: `GET /api/answers` and `POST /api/answers`, in the shape of `packages/api/openapi.json`. The
//! write passes the checks in `writes.rs`. No log line or error body holds an answer
//! (docs/adr/0046-application-answers.md).

use std::sync::Arc;

use axoflow_db::{Error, Owner, Store, StoredAnswer};
use axoflow_pipeline::answers::Change;
use axum::Extension;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::get;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::access::Access;
use crate::dashboard::{json_response, rfc3339};
use crate::writes::{accept, internal, invalid, refusal, signed_out};

/// The largest save body.
const MAX_SAVE_BYTES: usize = 1024 * 1024;

struct Shared {
    store: Store,
    access: Arc<Access>,
}

/// The two answers routes.
pub fn routes(store: Store, access: Arc<Access>) -> axum::Router {
    axum::Router::new()
        .route("/api/answers", get(get_answers).post(save_answers))
        .with_state(Arc::new(Shared { store, access }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SaveRequest {
    changes: Vec<Change>,
}

async fn get_answers(
    State(state): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
) -> Response {
    match state.store.answers(owner.account_id).await {
        Ok(answers) => listed(&answers),
        Err(error) => failed("the answers", &error),
    }
}

async fn save_answers(
    State(state): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    request: Request,
) -> Response {
    let save: SaveRequest = match accept(&state.access, request, MAX_SAVE_BYTES).await {
        Ok(save) => save,
        Err(refusal) => return refusal,
    };
    match state.store.save_answers(&owner, save.changes).await {
        Ok(answers) => listed(&answers),
        // The message names the question and holds no value.
        Err(Error::InvalidAnswers(refused)) => invalid(&refused.to_string()),
        Err(Error::AnswersChanged) => refusal(
            StatusCode::CONFLICT,
            "answers_changed",
            "The answers changed since you loaded them.",
        ),
        Err(error) => failed("the answers save", &error),
    }
}

/// The answers as the contract describes them. A time the calendar cannot hold is an error.
fn listed(answers: &[StoredAnswer]) -> Response {
    let entries: Option<Vec<Value>> = answers
        .iter()
        .map(|answer| {
            Some(json!({
                "question": answer.key.question.id,
                "country": answer.key.country,
                "reply": answer.reply,
                "savedAt": rfc3339(answer.saved_at_ms)?,
            }))
        })
        .collect();
    match entries {
        Some(entries) => json_response(StatusCode::OK, &json!({ "answers": entries })),
        None => internal("the answers"),
    }
}

/// The store's failure, logged by its kind only: its own message can hold SQL or a value.
fn failed(what: &str, error: &Error) -> Response {
    if matches!(error, Error::SignedOut) {
        return signed_out();
    }
    let reason = match error {
        Error::StoredAnswers => "a stored answer is not one the rules accept",
        Error::Database(_) => "a database query failed",
        _ => "the store refused",
    };
    eprintln!("dashboard: {what} failed: {reason}");
    internal(what)
}
