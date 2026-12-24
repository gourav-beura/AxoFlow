//! The account routes: the session read, log in, log out, sign up and the password reset, in the shape of
//! `packages/api/openapi.json` (docs/adr/0047-accounts.md). Each write passes the checks in `writes.rs`. No log line or
//! error body holds an email, a password, a code, a token or a hash.

use std::sync::Arc;
use std::time::Instant;

use axoflow_db::{Error, Owner, Store};
use axoflow_pipeline::account::{check_email, check_password};
use axum::extract::{Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Extension, Router};
use serde::Deserialize;
use serde_json::json;

use crate::access::Access;
use crate::dashboard::json_response;
use crate::password::{Attempts, DUMMY_HASH, Hasher};
use crate::session::{self, hash_secret};
use crate::writes::{accept, internal, invalid, refusal, signed_out};

/// The largest body of an account write.
const MAX_BODY_BYTES: usize = 16 * 1024;

struct Shared {
    store: Store,
    access: Arc<Access>,
    hasher: Hasher,
    attempts: Attempts,
}

pub(crate) fn routes(store: Store, access: Arc<Access>) -> Router {
    Router::new()
        .route("/api/session", get(read_session).post(log_in))
        .route("/api/session/end", post(log_out))
        .route("/api/accounts", post(sign_up))
        .route("/api/password-reset", post(reset_password))
        .with_state(Arc::new(Shared {
            store,
            access,
            hasher: Hasher::default(),
            attempts: Attempts::default(),
        }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Login {
    email: String,
    password: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reset {
    email: String,
    code: String,
    password: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Nothing {}

async fn read_session(State(state): State<Arc<Shared>>, headers: HeaderMap) -> Response {
    match session::current(&state.store, &headers).await {
        Ok(Some(owner)) => account(&owner),
        Ok(None) => signed_out(),
        Err(()) => internal("the session"),
    }
}

async fn log_in(State(state): State<Arc<Shared>>, request: Request) -> Response {
    let login: Login = match accept(&state.access, request, MAX_BODY_BYTES).await {
        Ok(login) => login,
        Err(refusal) => return refusal,
    };
    // An email that no account could have is counted and hashed like any unknown one.
    let checked = check_email(&login.email).ok();
    let key = hash_secret(
        checked
            .as_deref()
            .unwrap_or(&login.email.trim().to_lowercase()),
    );
    if !state.attempts.begin(key, Instant::now()) {
        return refusal(
            StatusCode::TOO_MANY_REQUESTS,
            "too_many_attempts",
            "Too many failed tries. Wait 15 minutes.",
        );
    }
    let found = match &checked {
        Some(email) => match state.store.credentials(email).await {
            Ok(found) => found,
            Err(error) => return failed("the login", &error),
        },
        None => None,
    };
    let hash = found
        .as_ref()
        .map_or(DUMMY_HASH, |found| &found.password_hash)
        .to_string();
    let Ok(matches) = state.hasher.verify(login.password, hash).await else {
        return internal("the login");
    };
    let Some(found) = found.filter(|_| matches) else {
        return wrong_login();
    };
    let Ok((token, session)) = session::new_token() else {
        return internal("the login");
    };
    match state.store.start_session(&found, session).await {
        Ok(Some(owner)) => {
            state.attempts.clear(key);
            signed_in(&owner, &token)
        }
        Ok(None) => wrong_login(),
        Err(error) => failed("the login", &error),
    }
}

async fn log_out(
    State(state): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    request: Request,
) -> Response {
    let Nothing {} = match accept(&state.access, request, MAX_BODY_BYTES).await {
        Ok(nothing) => nothing,
        Err(refusal) => return refusal,
    };
    if let Err(error) = state.store.end_session(owner.session).await {
        return failed("the logout", &error);
    }
    let Some(cookie) = session::clear_cookie() else {
        return internal("the logout");
    };
    (
        StatusCode::NO_CONTENT,
        [
            (header::SET_COOKIE, cookie),
            (
                header::CACHE_CONTROL,
                header::HeaderValue::from_static("no-store"),
            ),
        ],
    )
        .into_response()
}

async fn sign_up(State(state): State<Arc<Shared>>, request: Request) -> Response {
    let may_be_first = state.access.is_owner(request.headers());
    let asked: Login = match accept(&state.access, request, MAX_BODY_BYTES).await {
        Ok(asked) => asked,
        Err(refusal) => return refusal,
    };
    let email = match check_email(&asked.email) {
        Ok(email) => email,
        Err(refused) => return invalid(&refused.to_string()),
    };
    if let Err(refused) = check_password(&asked.password, &email) {
        return invalid(&refused.to_string());
    }
    let Ok(hash) = state.hasher.hash(asked.password).await else {
        return internal("the sign-up");
    };
    let Ok((token, session)) = session::new_token() else {
        return internal("the sign-up");
    };
    match state
        .store
        .create_account(&email, &hash, may_be_first, session)
        .await
    {
        Ok(owner) => signed_in(&owner, &token),
        Err(Error::EmailTaken) => refusal(
            StatusCode::CONFLICT,
            "email_taken",
            "An account with this email exists. Log in instead.",
        ),
        Err(Error::FirstAccountNeeded) => refusal(
            StatusCode::CONFLICT,
            "first_account_needed",
            "The owner must create the first account.",
        ),
        Err(error) => failed("the sign-up", &error),
    }
}

async fn reset_password(State(state): State<Arc<Shared>>, request: Request) -> Response {
    let asked: Reset = match accept(&state.access, request, MAX_BODY_BYTES).await {
        Ok(asked) => asked,
        Err(refusal) => return refusal,
    };
    let email = match check_email(&asked.email) {
        Ok(email) => email,
        Err(refused) => return invalid(&refused.to_string()),
    };
    // Before the code, so a refused password does not use it up.
    if let Err(refused) = check_password(&asked.password, &email) {
        return invalid(&refused.to_string());
    }
    let Some(code) = session::reset_code_hash(&asked.code) else {
        return code_invalid();
    };
    match state.store.reset_code_works(&email, code).await {
        Ok(true) => {}
        Ok(false) => return code_invalid(),
        Err(error) => return failed("the reset", &error),
    }
    let Ok(hash) = state.hasher.hash(asked.password).await else {
        return internal("the reset");
    };
    let Ok((token, session)) = session::new_token() else {
        return internal("the reset");
    };
    match state
        .store
        .reset_password(&email, code, &hash, session)
        .await
    {
        Ok(Some(owner)) => {
            state.attempts.clear(hash_secret(&email));
            signed_in(&owner, &token)
        }
        Ok(None) => code_invalid(),
        Err(error) => failed("the reset", &error),
    }
}

/// A session as the contract describes it.
fn account(owner: &Owner) -> Response {
    json_response(
        StatusCode::OK,
        &json!({ "email": owner.email, "hasJobs": owner.first }),
    )
}

/// The session, with the cookie that carries it.
fn signed_in(owner: &Owner, token: &str) -> Response {
    let Some(cookie) = session::set_cookie(token) else {
        return internal("the session");
    };
    let mut response = account(owner);
    response.headers_mut().insert(header::SET_COOKIE, cookie);
    response
}

fn wrong_login() -> Response {
    refusal(
        StatusCode::UNAUTHORIZED,
        "wrong_login",
        "The email or the password is wrong.",
    )
}

fn code_invalid() -> Response {
    refusal(
        StatusCode::BAD_REQUEST,
        "reset_code_invalid",
        "This code does not work. Ask the owner for a new one.",
    )
}

/// The store's failure, logged by its kind only: its own message can hold SQL or a value.
fn failed(what: &str, error: &Error) -> Response {
    let reason = match error {
        Error::Database(_) => "a database query failed",
        _ => "the store refused",
    };
    eprintln!("dashboard: {what} failed: {reason}");
    internal(what)
}
