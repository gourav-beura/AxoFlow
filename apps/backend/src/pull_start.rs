//! `POST /api/pull/start`: "Run now" on Home, which starts the search of the company boards that runs on the daily
//! times (docs/adr/0063-run-now.md). It passes the checks of every write and records the pull; it reads no board. The
//! pull task takes the record up at its next check (`pull.rs`), so there is one reader of the boards.

use std::sync::Arc;

use axoflow_db::{Error, Owner, Store};
use axum::Extension;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use serde::Deserialize;

use crate::access::Access;
use crate::pull::seed_boards;
use crate::writes::{accept, internal, refusal, signed_out};

/// The body is `{}`.
const LIMIT: usize = 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {}

#[derive(Debug)]
struct Shared {
    store: Store,
    access: Arc<Access>,
    /// Whether this server searches.
    on: bool,
    /// The boards of the list, which the dashboard shows until the pull task takes the pull up.
    boards: i32,
}

pub(crate) fn routes(store: Store, access: Arc<Access>, on: bool) -> axum::Router {
    let boards = i32::try_from(seed_boards().len()).unwrap_or(i32::MAX);
    axum::Router::new()
        .route("/api/pull/start", post(start))
        .with_state(Arc::new(Shared {
            store,
            access,
            on,
            boards,
        }))
}

async fn start(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    request: Request,
) -> Response {
    if let Err(refused) = accept::<Empty>(&shared.access, request, LIMIT).await {
        return refused;
    }
    if !shared.on {
        return not_started();
    }
    match shared.store.press_pull(&owner, shared.boards).await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(Error::SearchNotStarted) => not_started(),
        Err(Error::SignedOut) => signed_out(),
        // The store's own message can hold SQL or a value, so it is not logged.
        Err(_) => internal("the start of a search"),
    }
}

fn not_started() -> Response {
    refusal(
        StatusCode::CONFLICT,
        "search_not_started",
        "A search can't be started right now.",
    )
}
