//! The dashboard's listener: `GET /api/jobs` and `GET /api/jobs/{id}` in the shape of `packages/api/openapi.json`, the
//! account routes in `accounts.rs`, the profile and résumé routes in `profile.rs`, the application answers in `answers.rs`, the
//! reports in `reports.rs`, and
//! the built dashboard files for every other path. Every request passes the check in `access.rs` first, whatever its
//! method and path, and every API request then needs a session (`session.rs`), except sign up, log in, the session read
//! and the password reset. Your two apply-queue moves are in `apply_queue.rs`, and
//! filling a job's form is in `fill.rs`. The job reads change nothing: no lease
//! ends, no stage moves and no row is written. Each account
//! sees its own jobs, and the board also says where the pull of the company boards stands.
//!
//! A pulled job carries its match score and the list says where scoring stands for the account (`scoring.rs`).
//!
//! A job is remote when its stored location says so. The fields the database does not hold yet are sent empty, as the
//! contract allows: activity, flags, replies and proof. A pulled job's letter is its brief (`writing.rs`), and your
//! approval and ask again are in `approvals.rs`. The outcome of a submitted job is `pending`, because nothing can record another yet.

use std::collections::HashMap;
use std::sync::Arc;

use axoflow_db::{HistoryRow, JobDetail, JobView, Owner, Posting, PullStatus, Store};
use axoflow_pipeline::claim::apply_queue;
use axoflow_pipeline::matching::wanted_places;
use axoflow_pipeline::stage::Stage;
use axoflow_pipeline::{Locations, Salary, says_remote, wanted_first};
use axoflow_storage::Storage;
use axum::Extension;
use axum::extract::rejection::PathRejection;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, Uri, header};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use serde_json::{Value, json};
use tower_http::compression::CompressionLayer;

use crate::access::{Access, require_access};
use crate::accounts;
use crate::answers;
use crate::apply_queue as queue_routes;
use crate::approvals;
use crate::delegated;
use crate::files::{self, Files};
use crate::fill;
use crate::list_answer::{self, Steps};
use crate::profile;
use crate::pull::PULLED_SOURCE;
use crate::pull_start;
use crate::reports;
use crate::resume::ResumeParser;
use crate::scores::{self, AccountScores, JobScore};
use crate::scoring::Scoring;
use crate::session::require_session;
use crate::take_over;
use crate::writing::{self, Writing};

/// The longest URL the contract allows, in characters.
const MAX_URL_CHARS: usize = 2048;

/// The largest whole number JSON reads exactly (2^53 - 1), so an amount above it is refused.
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

/// What the handlers share: the store, the built files, if any, and whether this server pulls jobs.
#[derive(Debug)]
struct Shared {
    store: Store,
    files: Option<Files>,
    pull_jobs: bool,
}

/// The dashboard's router: the job, account, profile, answers and report endpoints, the files for every other GET or HEAD, and
/// the access check and then the session check in front of all of it. Without a files folder, only the API is served. Without a parser or a file store, résumés are not
/// read.
pub fn router<P: ResumeParser>(
    store: Store,
    files: Option<Files>,
    access: Access,
    parser: Option<P>,
    storage: Option<Storage>,
    pull_jobs: bool,
) -> axum::Router {
    let access = Arc::new(access);
    let profile_routes = profile::routes(store.clone(), Arc::clone(&access), parser, storage);
    let answer_routes = answers::routes(store.clone(), Arc::clone(&access));
    let account_routes = accounts::routes(store.clone(), Arc::clone(&access));
    let report_routes = reports::routes(Arc::clone(&access));
    let score_routes = scores::routes(store.clone(), Arc::clone(&access));
    let start_routes = pull_start::routes(store.clone(), Arc::clone(&access), pull_jobs);
    let apply_routes = queue_routes::routes(store.clone(), Arc::clone(&access));
    let approval_routes = approvals::routes(store.clone(), Arc::clone(&access));
    let fill_routes = fill::routes(store.clone(), Arc::clone(&access));
    let take_over_routes = take_over::routes(store.clone(), Arc::clone(&access));
    let delegated_routes = delegated::routes(store.clone(), Arc::clone(&access));
    let sessions = store.clone();
    let state = Arc::new(Shared {
        store,
        files,
        pull_jobs,
    });
    axum::Router::new()
        // Compressed on this route only: the list holds no password, token or code and repeats nothing from the
        // request, so its size gives no secret away (docs/adr/0059-faster-job-list.md).
        .route("/api/jobs", get(list_jobs).layer(CompressionLayer::new()))
        .route("/api/jobs/{id}", get(get_job))
        .fallback(fallback)
        .with_state(state)
        .merge(profile_routes)
        .merge(answer_routes)
        .merge(account_routes)
        .merge(report_routes)
        .merge(score_routes)
        .merge(start_routes)
        .merge(apply_routes)
        .merge(approval_routes)
        .merge(fill_routes)
        .merge(take_over_routes)
        .merge(delegated_routes)
        // The last layer runs first: the Tailscale and `Host` check, and then the session.
        .layer(middleware::from_fn_with_state(sessions, require_session))
        .layer(middleware::from_fn_with_state(access, require_access))
        // No page may frame the dashboard: a page on the same host could otherwise steer a press onto Submit.
        .layer(middleware::map_response(no_frame))
}

async fn no_frame(mut response: Response) -> Response {
    response.headers_mut().insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("frame-ancestors 'none'"),
    );
    response
}

async fn list_jobs(
    State(state): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    scoring: Option<Extension<Scoring>>,
    writing: Option<Extension<Writing>>,
    headers: HeaderMap,
) -> Response {
    let mut steps = Steps::start();
    // A router that was given none scores nothing.
    let scoring = scoring
        .map(|Extension(scoring)| scoring)
        .unwrap_or_default();
    let writing = writing
        .map(|Extension(writing)| writing)
        .unwrap_or_default();
    let read = async {
        let mut listing = state.store.list_jobs(owner.account_id).await?;
        steps.done("list");
        let places = places_of(&state.store, owner.account_id).await?;
        for view in &mut listing.jobs {
            put_wanted_first(view, &places);
        }
        steps.done("places");
        let status = state.store.pull_status(owner.account_id).await?;
        steps.done("pull");
        let mut scores = scores::read(&state.store, owner.account_id, None, &mut steps).await?;
        if !scoring.is_on() {
            scores.stop_waiting();
        }
        let summary = scores::summary(&state.store, &scoring, &scores).await?;
        steps.done("summary");
        let now = writing::Now::read(&state.store, &writing, owner.account_id).await?;
        steps.done("writing");
        Ok::<_, axoflow_db::Error>((listing, status, scores, summary, now))
    };
    let found = read.await;
    match found {
        Ok((listing, status, scores, summary, now)) => {
            for id in &listing.unreadable {
                eprintln!(
                    "dashboard: left stored job {id} off the list: its state is not one the rules accept"
                );
            }
            let jobs: Result<Vec<Value>, ()> = listing
                .jobs
                .iter()
                .map(|view| job_json(view, scores.jobs.get(&view.job.id), &now, None, None))
                .collect();
            let pull = pull_json(state.pull_jobs, &status, listing.not_shown);
            match (jobs, pull, summary.json()) {
                (Ok(jobs), Ok(pull), Ok(scoring)) => {
                    let body = json!({
                        "jobs": jobs,
                        "pull": pull,
                        "scoring": scoring,
                        "writing": { "on": now.on },
                    })
                    .to_string();
                    let tag = list_answer::tag(owner.account_id, &body);
                    // The list was built either way: a 304 saves the download only.
                    let unchanged = list_answer::names(&headers, &tag);
                    steps.done("json");
                    let mut response = if unchanged {
                        not_modified()
                    } else {
                        canonical_json(StatusCode::OK, body)
                    };
                    list_answer::mark(&mut response, &tag, &steps);
                    response
                }
                _ => internal("the list"),
            }
        }
        Err(error) => {
            log_failure("the list", &error);
            internal("the list")
        }
    }
}

/// Where the pull stands for one account, as the contract describes it.
fn pull_json(on: bool, status: &PullStatus, not_shown: i64) -> Result<Value, ()> {
    let running = status
        .running
        .filter(|_| on)
        .map(|(read, boards)| json!({ "boardsRead": read, "boards": boards }));
    let last_finished = match status.last_finished {
        Some((at, read, boards)) => Some(json!({
            "at": time(at)?,
            "boardsRead": read,
            "boards": boards,
            "newJobs": status.new_jobs,
        })),
        None => None,
    };
    Ok(json!({
        "on": on,
        "titlesSaved": status.titles_saved,
        "searched": status.searched,
        "running": running,
        "lastFinished": last_finished,
        "againAt": match status.again_at_ms {
            Some(at) => Some(time(at)?),
            None => None,
        },
        "nextAt": time(status.next_ms)?,
        "leftOutByLocation": status.left_out_by_location,
        "leftOutByOther": status.left_out_by_other,
        "notShown": not_shown,
    }))
}

async fn get_job(
    State(state): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    scoring: Option<Extension<Scoring>>,
    writing: Option<Extension<Writing>>,
    path: Result<Path<String>, PathRejection>,
) -> Response {
    // A rejected path (not UTF-8 once decoded) is one more ID that no job has, not axum's own 400.
    let Some(id) = path.ok().and_then(|Path(text)| canonical_id(&text)) else {
        return not_found();
    };
    let on = scoring.is_some_and(|Extension(scoring)| scoring.is_on());
    let writing = writing
        .map(|Extension(writing)| writing)
        .unwrap_or_default();
    match application(&state.store, &writing, owner.account_id, id, on).await {
        Ok(Some(Ok(value))) => json_response(StatusCode::OK, &value),
        Ok(Some(Err(()))) => internal("the job"),
        Ok(None) => not_found(),
        Err(error) => {
            log_failure("the job", &error);
            internal("the job")
        }
    }
}

/// The job page of one of the account's jobs.
async fn application(
    store: &Store,
    writing: &Writing,
    account_id: i64,
    id: i64,
    scoring_on: bool,
) -> Result<Option<Result<Value, ()>>, axoflow_db::Error> {
    let Some((detail, scores)) = read_job(store, account_id, id, scoring_on).await? else {
        return Ok(None);
    };
    let now = writing::Now::read(store, writing, account_id).await?;
    // A letter is shown once it has sentences or was checked; a row that holds only what you asked is not one.
    let letter = if detail.view.held {
        store
            .letter(id)
            .await?
            .filter(|letter| !letter.sentences.is_empty() || letter.passed.is_some())
    } else {
        None
    };
    let brief = match &letter {
        Some(letter) => match writing::brief(store, account_id, letter).await? {
            Ok(brief) => Some(brief),
            Err(()) => return Ok(Some(Err(()))),
        },
        None => None,
    };
    let version = letter.map(|letter| letter.version);
    Ok(Some(application_json(
        &detail,
        &scores.jobs,
        &now,
        version,
        brief,
    )))
}

/// One job as a write answers with it, or None when the account has no job with this ID.
pub(crate) async fn job_answer(
    store: &Store,
    writing: &Writing,
    account_id: i64,
    id: i64,
    scoring_on: bool,
) -> Result<Option<Result<Value, ()>>, axoflow_db::Error> {
    let Some((detail, scores)) = read_job(store, account_id, id, scoring_on).await? else {
        return Ok(None);
    };
    let now = writing::Now::read(store, writing, account_id).await?;
    let version = store
        .letter(id)
        .await?
        .filter(|letter| !letter.sentences.is_empty())
        .map(|letter| letter.version);
    Ok(Some(job_json(
        &detail.view,
        scores.jobs.get(&id),
        &now,
        version,
        problem_of(&detail),
    )))
}

/// Why a job needs you: the words of its latest step.
fn problem_of(detail: &JobDetail) -> Option<&str> {
    detail.history.last().map(|row| row.reason.as_str())
}

/// One of the account's jobs as the job page reads it, with its places in the person's order and its score.
pub(crate) async fn read_job(
    store: &Store,
    account_id: i64,
    id: i64,
    scoring_on: bool,
) -> Result<Option<(JobDetail, AccountScores)>, axoflow_db::Error> {
    let Some(mut detail) = store.job_detail(account_id, id).await? else {
        return Ok(None);
    };
    let places = places_of(store, account_id).await?;
    put_wanted_first(&mut detail.view, &places);
    let mut scores = scores::read(store, account_id, Some(id), &mut Steps::start()).await?;
    if !scoring_on {
        scores.stop_waiting();
    }
    Ok(Some((detail, scores)))
}

/// The places the signed-in person wants and excludes. Stored answers that the rules refuse give none, so the job
/// reads still work, with the places in their stored order.
async fn places_of(store: &Store, account_id: i64) -> Result<Locations, axoflow_db::Error> {
    match store.answers(account_id).await {
        Ok(answers) => Ok(wanted_places(
            answers.iter().map(|answer| (&answer.key, &answer.reply)),
        )),
        Err(axoflow_db::Error::StoredAnswers) => Ok(Locations::default()),
        Err(error) => Err(error),
    }
}

/// Orders the places of a job's location for the person who reads it.
fn put_wanted_first(view: &mut JobView, places: &Locations) {
    let posting = &mut view.job.posting;
    posting.location = posting
        .location
        .take()
        .map(|location| wanted_first(&location, &[places]));
}

/// Every path that no route names: an unknown API path gets the contract's 404, and anything else the built files.
async fn fallback(State(state): State<Arc<Shared>>, method: Method, uri: Uri) -> Response {
    if method != Method::GET && method != Method::HEAD {
        return (
            StatusCode::METHOD_NOT_ALLOWED,
            [(header::ALLOW, HeaderValue::from_static("GET, HEAD"))],
        )
            .into_response();
    }
    let path = uri.path();
    if path == "/api" || path.starts_with("/api/") {
        return no_such_address();
    }
    match &state.files {
        Some(files) => files.respond(path),
        None => files::not_found(),
    }
}

/// A job ID as the board gives it: decimal digits, with no leading zero, that fit in 64 bits. Anything else is not a
/// stored job's ID.
pub fn canonical_id(text: &str) -> Option<i64> {
    let bytes = text.as_bytes();
    if bytes.is_empty() || bytes[0] == b'0' || !bytes.iter().all(u8::is_ascii_digit) {
        return None;
    }
    text.parse::<i64>().ok()
}

/// True when the stored location says remote, and null otherwise: nothing says that a job is not remote.
fn remote_shown(location: Option<&str>) -> Value {
    if location.is_some_and(says_remote) {
        json!(true)
    } else {
        Value::Null
    }
}

/// One card on the board, as the contract describes a `Job`.
pub(crate) fn job_json(
    view: &JobView,
    score: Option<&JobScore>,
    writing: &writing::Now,
    brief_version: Option<i32>,
    problem: Option<&str>,
) -> Result<Value, ()> {
    let job = &view.job;
    let stage = job.state.stage();
    // A pulled job says why it matched.
    let shows_reason =
        view.held || matches!(stage, Stage::Skipped | Stage::Failed | Stage::NeedsYou);
    let reason = if shows_reason {
        non_blank(&job.reason)
    } else {
        None
    };
    let submitted = matches!(stage, Stage::Submitted | Stage::Confirmed);
    let submitted_at = match view.submitted_at_ms {
        Some(ms) => time(ms)?,
        None => Value::Null,
    };
    let mut value = json!({
        "id": job.id.to_string(),
        "company": job.posting.company,
        "title": job.posting.title,
        "platform": job.posting.platform,
        "source": source_shown(view),
        "location": job.posting.location,
        "remote": remote_shown(job.posting.location.as_deref()),
        "score": score.and_then(JobScore::score),
        "scoreState": score.map_or("none", |s| s.state.as_str()),
        "match": score.map_or(Ok(Value::Null), JobScore::json)?,
        "stage": stage.as_str(),
        "applyQueue": apply_queue(stage, view.held, view.listed, view.released).as_str(),
        "writing": writing.job_json(view, problem)?,
        "paused": view.paused,
        "guided": job.state.guided(),
        "activity": null,
        "reason": reason,
        "flags": [],
        "briefVersion": brief_version,
        "outcome": if submitted { json!("pending") } else { Value::Null },
        "foundAt": time(view.found_at_ms)?,
        "updatedAt": time(view.updated_at_ms)?,
        "submittedAt": submitted_at,
    });
    if let Some((taken, members)) = view.taken_over.zip(value.as_object_mut()) {
        members.insert("takeOver".to_string(), json!(taken.as_str()));
    }
    Ok(value)
}

/// The job page: the job, its posting, its letter, its history, and the empty fields the database does not hold yet.
fn application_json(
    detail: &JobDetail,
    scores: &HashMap<i64, JobScore>,
    writing: &writing::Now,
    brief_version: Option<i32>,
    brief: Option<Value>,
) -> Result<Value, ()> {
    let history: Result<Vec<Value>, ()> = detail.history.iter().map(history_json).collect();
    Ok(json!({
        "job": job_json(
            &detail.view,
            scores.get(&detail.view.job.id),
            writing,
            brief_version,
            problem_of(detail),
        )?,
        "posting": posting_json(&detail.view.job.posting)?,
        "brief": brief,
        "replies": [],
        "history": history?,
        "proof": null,
    }))
}

fn posting_json(posting: &Posting) -> Result<Value, ()> {
    let posted_at = match posting.posted_at {
        // A date the calendar cannot hold is not sent: RFC 3339 has no year outside 0000 to 9999.
        Some(ms) => rfc3339(ms as i64).map_or(Value::Null, Value::String),
        None => Value::Null,
    };
    Ok(json!({
        "url": public_url(&posting.url).ok_or(())?,
        "description": posting.description,
        "postedAt": posted_at,
        "salary": salary_json(posting.salary.as_ref()),
    }))
}

fn history_json(row: &HistoryRow) -> Result<Value, ()> {
    let text = if row.reason.trim().is_empty() {
        row.action.replace('_', " ")
    } else {
        row.reason.clone()
    };
    Ok(json!({
        "at": time(row.at_ms)?,
        "by": row.who,
        "text": text,
        "verdict": null,
    }))
}

/// Where this account's job came from: `You sent a link` for a link you sent, the pull's source for a job the pull
/// found, and the posting's stored source otherwise. A posting is shared, so its source can be another account's: one
/// added by hand and later found for this account by the pull is a pulled job here.
fn source_shown(view: &JobView) -> String {
    if view.job.state.sent_by_you() {
        "You sent a link".to_string()
    } else if view.held {
        PULLED_SOURCE.to_string()
    } else {
        view.job.posting.source.clone()
    }
}

fn non_blank(text: &str) -> Option<String> {
    (!text.trim().is_empty()).then(|| text.to_string())
}

/// A time in epoch milliseconds, as RFC 3339 in UTC. A time the calendar cannot hold is an error.
pub(crate) fn time(ms: i64) -> Result<Value, ()> {
    rfc3339(ms).map(Value::String).ok_or(())
}

/// Epoch milliseconds as `YYYY-MM-DDTHH:MM:SS.sssZ`, or None when the year is outside 0000 to 9999.
pub fn rfc3339(ms: i64) -> Option<String> {
    let seconds = ms.div_euclid(1000);
    let millis = ms.rem_euclid(1000);
    let (year, month, day) = civil_from_days(seconds.div_euclid(86_400));
    if !(0..=9999).contains(&year) {
        return None;
    }
    let second_of_day = seconds.rem_euclid(86_400);
    Some(format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{millis:03}Z",
        second_of_day / 3600,
        second_of_day % 3600 / 60,
        second_of_day % 60
    ))
}

/// The civil date of a day count from 1970-01-01 (Howard Hinnant's algorithm, for the proleptic Gregorian calendar).
fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

/// The URL as the contract takes it: the scheme in lower case, and white space and control characters
/// percent-encoded. U+FEFF counts as white space here, because it does in the contract's URL pattern (JavaScript's `\s`)
/// and not in Rust. None when the result is not an http or https link with something after the scheme, or is longer
/// than the contract allows.
pub fn public_url(url: &str) -> Option<String> {
    let rest = if url
        .get(..8)
        .is_some_and(|head| head.eq_ignore_ascii_case("https://"))
    {
        format!("https://{}", &url[8..])
    } else if url
        .get(..7)
        .is_some_and(|head| head.eq_ignore_ascii_case("http://"))
    {
        format!("http://{}", &url[7..])
    } else {
        return None;
    };
    let mut encoded = String::with_capacity(rest.len());
    for character in rest.chars() {
        if character.is_whitespace() || character.is_control() || character == '\u{feff}' {
            let mut buffer = [0_u8; 4];
            for byte in character.encode_utf8(&mut buffer).bytes() {
                encoded.push_str(&format!("%{byte:02X}"));
            }
        } else {
            encoded.push(character);
        }
    }
    let after_scheme = encoded.split_once("://").map_or("", |(_, after)| after);
    let well_formed = !after_scheme.is_empty() && encoded.chars().count() <= MAX_URL_CHARS;
    well_formed.then_some(encoded)
}

/// The salary as the contract takes it: whole amounts, the currency as three capital letters. A negative or huge
/// amount is null, and a salary with no usable amount or currency is null.
pub fn salary_json(salary: Option<&Salary>) -> Value {
    let Some(salary) = salary else {
        return Value::Null;
    };
    let Some(currency) = salary
        .currency
        .as_ref()
        .map(|text| text.trim().to_ascii_uppercase())
    else {
        return Value::Null;
    };
    let currency_ok = currency.len() == 3 && currency.bytes().all(|byte| byte.is_ascii_uppercase());
    let min = whole_amount(salary.min);
    let max = whole_amount(salary.max);
    if !currency_ok || (min.is_none() && max.is_none()) {
        return Value::Null;
    }
    json!({ "min": min, "max": max, "currency": currency })
}

fn whole_amount(value: Option<f64>) -> Option<i64> {
    let rounded = value?.round();
    (rounded.is_finite() && (0.0..=MAX_SAFE_INTEGER).contains(&rounded)).then_some(rounded as i64)
}

/// The 304 for a list the page holds: the headers of the list's answer that still apply, and no body.
fn not_modified() -> Response {
    (
        StatusCode::NOT_MODIFIED,
        [
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
            (
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            ),
        ],
    )
        .into_response()
}

fn canonical_json(status: StatusCode, body: String) -> Response {
    (
        status,
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/json"),
            ),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
            (
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            ),
        ],
        body,
    )
        .into_response()
}

pub(crate) fn json_response(status: StatusCode, value: &Value) -> Response {
    canonical_json(status, value.to_string())
}

pub(crate) fn not_found() -> Response {
    canonical_json(
        StatusCode::NOT_FOUND,
        "{\"code\":\"not_found\",\"message\":\"No job has this id.\"}".to_string(),
    )
}

/// A path under `/api` that no route serves. It says so, rather than reporting a missing job.
fn no_such_address() -> Response {
    canonical_json(
        StatusCode::NOT_FOUND,
        "{\"code\":\"not_found\",\"message\":\"There is no such address in this API.\"}"
            .to_string(),
    )
}

/// The contract's `internal` error. The detail is in the log line, never in the body.
fn internal(what: &str) -> Response {
    eprintln!("dashboard: {what} could not be shown");
    canonical_json(
        StatusCode::INTERNAL_SERVER_ERROR,
        "{\"code\":\"internal\",\"message\":\"Something went wrong on the server. Try again in a moment.\"}".to_string(),
    )
}

/// A line for stderr that names what failed, without the database's own message, which can hold SQL or a value.
fn log_failure(what: &str, error: &axoflow_db::Error) {
    let reason = match error {
        axoflow_db::Error::StoredState { id, .. } => {
            format!("stored job {id} has a state the rules refuse")
        }
        axoflow_db::Error::Connect => "the database could not be reached".to_string(),
        axoflow_db::Error::Database(_) => "a database query failed".to_string(),
        _ => "the store refused the read".to_string(),
    };
    eprintln!("dashboard: {what} failed: {reason}");
}

#[cfg(test)]
mod tests {
    use super::{canonical_id, civil_from_days, public_url, rfc3339, salary_json};
    use axoflow_pipeline::Salary;

    #[test]
    fn only_canonical_decimal_ids_are_accepted() {
        assert_eq!(canonical_id("12"), Some(12));
        assert_eq!(canonical_id("9223372036854775807"), Some(i64::MAX));
        for text in ["j_001", "0", "-1", "007", "", "9223372036854775808", "1 "] {
            assert_eq!(canonical_id(text), None, "{text}");
        }
    }

    #[test]
    fn times_are_rfc3339_in_utc_and_out_of_range_years_are_refused() {
        assert_eq!(rfc3339(0).as_deref(), Some("1970-01-01T00:00:00.000Z"));
        assert_eq!(
            rfc3339(1_767_139_200_123).as_deref(),
            Some("2025-12-31T00:00:00.123Z")
        );
        assert_eq!(civil_from_days(-719_162), (1, 1, 1));
        assert_eq!(rfc3339(-62_167_219_200_001), None);
        assert_eq!(rfc3339(253_402_300_800_000), None);
    }

    #[test]
    fn urls_get_a_lower_case_scheme_and_encoded_white_space() {
        assert_eq!(
            public_url("HTTPS://example.com/a b").as_deref(),
            Some("https://example.com/a%20b")
        );
        assert_eq!(
            public_url("https://example.com/a\u{feff}b").as_deref(),
            Some("https://example.com/a%EF%BB%BFb")
        );
        assert_eq!(public_url("ftp://example.com/a"), None);
        assert_eq!(public_url("https://"), None);
        let long = format!("https://example.com/{}", "a".repeat(2100));
        assert_eq!(public_url(&long), None);
    }

    #[test]
    fn salaries_round_and_refuse_what_the_contract_does_not_allow() {
        let usd = |min: Option<f64>, max: Option<f64>, currency: Option<&str>| Salary {
            min,
            max,
            currency: currency.map(str::to_string),
        };
        assert_eq!(
            salary_json(Some(&usd(Some(99_999.6), None, Some("usd")))),
            serde_json::json!({"min": 100_000, "max": null, "currency": "USD"})
        );
        assert!(salary_json(Some(&usd(Some(-1.0), None, Some("USD")))).is_null());
        assert!(salary_json(Some(&usd(Some(1.0), None, Some("US")))).is_null());
        assert!(salary_json(Some(&usd(None, None, Some("USD")))).is_null());
        assert!(salary_json(None).is_null());
    }
}
