//! `POST /api/jobs/{id}/queue` and `POST /api/jobs/{id}/take-back`: you add a found job to your apply queue, or take it
//! back (docs/adr/0060-apply-queue.md). Both pass the checks of every write, and answer with the job as it is after.
//! Nothing is applied: the job stays held. Adding it releases it for its letter (docs/adr/0061-writer-and-reviewer.md),
//! and starts filling its form when it can be filled (docs/adr/0062-live-filling.md). Taking it back stops that.

use std::sync::Arc;

use axoflow_db::{Error, Owner, Store};
use axoflow_pipeline::claim::QueueRequest;
use axum::Extension;
use axum::extract::rejection::PathRejection;
use axum::extract::{Path, Request, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::post;
use serde::Deserialize;

use crate::access::Access;
use crate::dashboard::{canonical_id, job_answer, json_response, not_found};
use crate::fill::Filling;
use crate::scoring::Scoring;
use crate::writes::{accept, internal, refusal, signed_out};
use crate::writing::Writing;

/// The body of both moves is `{}`.
const LIMIT: usize = 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {}

#[derive(Debug)]
struct Shared {
    store: Store,
    access: Arc<Access>,
}

pub(crate) fn routes(store: Store, access: Arc<Access>) -> axum::Router {
    axum::Router::new()
        .route("/api/jobs/{id}/queue", post(queue))
        .route("/api/jobs/{id}/take-back", post(take_back))
        .with_state(Arc::new(Shared { store, access }))
}

async fn queue(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    scoring: Option<Extension<Scoring>>,
    writing: Option<Extension<Writing>>,
    filling: Option<Extension<Filling>>,
    path: Result<Path<String>, PathRejection>,
    request: Request,
) -> Response {
    let others = Others {
        scoring,
        writing,
        filling,
    };
    moved(&shared, &owner, others, path, request, QueueRequest::Add).await
}

async fn take_back(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    scoring: Option<Extension<Scoring>>,
    writing: Option<Extension<Writing>>,
    filling: Option<Extension<Filling>>,
    path: Result<Path<String>, PathRejection>,
    request: Request,
) -> Response {
    let others = Others {
        scoring,
        writing,
        filling,
    };
    moved(
        &shared,
        &owner,
        others,
        path,
        request,
        QueueRequest::TakeBack,
    )
    .await
}

/// What else a move reaches, each of them absent on a server that does not have it.
struct Others {
    scoring: Option<Extension<Scoring>>,
    writing: Option<Extension<Writing>>,
    filling: Option<Extension<Filling>>,
}

async fn moved(
    shared: &Shared,
    owner: &Owner,
    others: Others,
    path: Result<Path<String>, PathRejection>,
    request: Request,
    wanted: QueueRequest,
) -> Response {
    if let Err(refused) = accept::<Empty>(&shared.access, request, LIMIT).await {
        return refused;
    }
    let Some(id) = path.ok().and_then(|Path(text)| canonical_id(&text)) else {
        return not_found();
    };
    let writing = others
        .writing
        .map(|Extension(writing)| writing)
        .unwrap_or_default();
    let filling = others
        .filling
        .map(|Extension(filling)| filling)
        .unwrap_or_default();
    let on = others
        .scoring
        .is_some_and(|Extension(scoring)| scoring.is_on());
    let job = async {
        let was_started = filling.started(&shared.store, owner.account_id, id).await;
        shared.store.apply_queue_move(owner, id, wanted).await?;
        match wanted {
            // The move is saved: only a press that moved the job starts its fill.
            QueueRequest::Add if !was_started => filling.applied(&shared.store, owner, id).await,
            QueueRequest::Add => {}
            QueueRequest::TakeBack => filling.taken_back(owner.account_id, id),
        }
        job_answer(&shared.store, &writing, owner.account_id, id, on).await
    };
    match job.await {
        Ok(Some(Ok(value))) => json_response(StatusCode::OK, &value),
        Ok(Some(Err(()))) => internal("the job"),
        Ok(None) | Err(Error::NotFound { .. }) => not_found(),
        Err(Error::NotInApplyQueue { .. } | Error::Refused { .. }) => refusal(
            StatusCode::CONFLICT,
            "wrong_stage",
            "This job is not in a stage where you can do that.",
        ),
        Err(Error::SignedOut) => signed_out(),
        // The store's own message can hold SQL or a value, so only the kind is logged.
        Err(error) => {
            let reason = match error {
                Error::StoredState { .. } => "a stored job has a state the rules refuse",
                Error::Database(_) => "a database query failed",
                _ => "the store refused",
            };
            eprintln!("dashboard: the apply queue move failed: {reason}");
            internal("the job")
        }
    }
}
