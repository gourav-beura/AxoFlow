//! You take over a filling form, finish it and submit it yourself (docs/adr/0065-take-over.md), under
//! `/api/jobs/{id}/fill` and `/api/jobs/{id}/submit-outcome`. Every request passes the dashboard's Tailscale, session,
//! origin and account checks, and names the control ID of the take-over. The take-over is saved before the worker lifts
//! its block; from then the loop is over for that fill. A job is `submitted` only on your word: a browser that closes
//! with nothing sent releases it, and one that sent something, or that was lost, leaves it asking.
//!
//! What you type, where you press and the file you attach go to the worker and nowhere else: none of it is stored,
//! traced, reported or logged.

use std::sync::Arc;
use std::time::Duration;

use axoflow_db::{Error as StoreError, Owner, Store};
use axoflow_worker_client::{
    Batch, ChosenFile, End, Error as WorkerError, Feedback, Sends, Size, State as WorkerState,
};
use axum::Extension;
use axum::extract::rejection::PathRejection;
use axum::extract::{Path, Request, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::post;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::access::Access;
use crate::dashboard::{canonical_id, job_answer, json_response, not_found};
use crate::fill::{Filling, Inner, Phase, ShareHold, Timing, fill_json, finish, finish_as};
use crate::scoring::Scoring;
use crate::writes::{accept, internal, invalid, refusal, signed_out};
use crate::writing::Writing;

/// The body of a take-over, a renewal and an answer is a few words.
const SMALL: usize = 1024;
/// A batch of input, with a pasted text.
const INPUT: usize = 128 * 1024;
/// A file of at most 5 MB, as base64.
const FILE: usize = 7 * 1024 * 1024;
/// How many events one batch may hold.
const MAX_EVENTS: usize = 64;
/// How long before the end of the idle limit the page warns.
const IDLE_WARNING: Duration = Duration::from_secs(5 * 60);
/// The smallest and largest screen the page is laid out for.
const WIDTH: core::ops::RangeInclusive<u32> = 320..=1600;
const HEIGHT: core::ops::RangeInclusive<u32> = 200..=1600;

/// A take-over as the list follows it.
pub(crate) struct Take {
    /// The control ID of the device that has the form.
    control: String,
    /// On the clock: the last renewal of that device's page.
    pub(crate) renewed: Duration,
    /// On the clock: the last thing you did.
    input: Duration,
    sends: Sends,
    blocked: Option<String>,
    /// The database already asks whether you submitted it.
    asked: bool,
}

impl Take {
    pub(crate) fn is_connected(&self, now: Duration, limit: Duration) -> bool {
        now.saturating_sub(self.renewed) < limit
    }

    pub(crate) fn json(&self, now: Duration, timing: &Timing) -> Value {
        let sends = match self.sends {
            Sends::None => "none",
            Sends::Sent => "sent",
            Sends::Failed => "failed",
        };
        json!({
            "connected": self.is_connected(now, timing.connected),
            "sends": sends,
            "blocked": self.blocked,
            "idleSoon": now.saturating_sub(self.input) >= timing.idle.saturating_sub(IDLE_WARNING),
        })
    }
}

/// Records what is known of a taken-over fill whose browser has been closed: nothing sent releases the job, and anything
/// else, a worker that no longer answers included, asks you.
pub(crate) async fn settle(inner: &Inner, job_id: i64, worker_id: &str) {
    let nothing_sent = match inner.worker.report(worker_id).await {
        Ok(report) => report
            .take_over
            .is_none_or(|take| take.sends == Sends::None),
        Err(_) => false,
    };
    let saved = if nothing_sent {
        let unsent = inner.store.take_over_unsent(job_id).await;
        if unsent.is_ok() {
            let _ = inner.store.delegated_unsent(job_id).await;
        }
        unsent
    } else {
        inner.store.take_over_sent(job_id).await
    };
    if saved.is_err() {
        // It stays open, which the next start of the server reads as unknown.
        eprintln!("fill: job {job_id}: the end of its take-over could not be saved");
    }
}

/// When the server stops, each taken-over browser is closed and recorded.
pub(crate) async fn settle_all(inner: &Inner) {
    let taken: Vec<(i64, String)> = inner
        .list()
        .entries()
        .filter(|entry| entry.phase == Phase::TakenOver)
        .filter_map(|entry| Some((entry.job_id, entry.worker_id.clone()?)))
        .collect();
    for (job_id, worker_id) in taken {
        let _ = inner.worker.end(&worker_id, End::Stopped).await;
        settle(inner, job_id, &worker_id).await;
    }
}

/// Follows one taken-over fill until it closes: what was sent, and the limits of being away and of doing nothing.
async fn watch(inner: Arc<Inner>, session: u64, job_id: i64, worker_id: String) {
    let mut heard = inner.now();
    loop {
        tokio::time::sleep(inner.timing.poll).await;
        if inner.stopping.load(std::sync::atomic::Ordering::SeqCst) {
            return;
        }
        let now = inner.now();
        let due = {
            let mut list = inner.list();
            let Some(entry) = list.of_session(session) else {
                return;
            };
            if entry.phase != Phase::TakenOver {
                return;
            }
            entry.take.as_ref().is_some_and(|take| {
                now.saturating_sub(take.renewed) >= inner.timing.away
                    || now.saturating_sub(take.input) >= inner.timing.idle
            })
        };
        if due {
            finish(&inner, session, End::Parked);
            return;
        }
        let report = match inner.worker.report(&worker_id).await {
            Ok(report) => report,
            Err(WorkerError::Missing) => {
                // A worker that restarted lost the browser, and what it sent is not known.
                if let Some(entry) = inner.list().of_session(session) {
                    entry.phase = Phase::Ended;
                    entry.reason = Some("restarted");
                    entry.worker_id = None;
                    entry.picture = None;
                }
                if inner.store.take_over_sent(job_id).await.is_err() {
                    eprintln!("fill: job {job_id}: the end of its take-over could not be saved");
                }
                return;
            }
            Err(_) => {
                if now.saturating_sub(heard) >= inner.timing.silent {
                    finish_as(&inner, session, "restarted", End::Stopped);
                    return;
                }
                continue;
            }
        };
        heard = now;
        if report.state == WorkerState::Ended {
            let reason = report
                .reason
                .map_or("browser_crashed", |reason| reason.as_str());
            finish_as(&inner, session, reason, End::Stopped);
            return;
        }
        let ask = {
            let mut list = inner.list();
            let Some(entry) = list.of_session(session) else {
                return;
            };
            entry.fields.clone_from(&report.fields);
            let Some((take, seen)) = entry.take.as_mut().zip(report.take_over) else {
                continue;
            };
            take.sends = seen.sends;
            take.blocked = seen.blocked;
            seen.sends != Sends::None && !take.asked
        };
        if ask
            && inner.store.take_over_sent(job_id).await.is_ok()
            && let Some(take) = inner
                .list()
                .of_session(session)
                .and_then(|entry| entry.take.as_mut())
        {
            take.asked = true;
        }
    }
}

struct Shared {
    store: Store,
    access: Arc<Access>,
}

pub(crate) fn routes(store: Store, access: Arc<Access>) -> axum::Router {
    axum::Router::new()
        .route("/api/jobs/{id}/fill/take-over", post(take_over))
        .route("/api/jobs/{id}/fill/share", post(share))
        .route("/api/jobs/{id}/fill/hand-back", post(hand_back))
        .route("/api/jobs/{id}/fill/renew", post(renew))
        .route("/api/jobs/{id}/fill/input", post(input))
        .route("/api/jobs/{id}/fill/file", post(file))
        .route("/api/jobs/{id}/submit-outcome", post(outcome))
        .with_state(Arc::new(Shared { store, access }))
}

fn changed() -> Response {
    refusal(
        StatusCode::CONFLICT,
        "fill_changed",
        "This fill has moved on. The page shows where it is now.",
    )
}

fn unavailable() -> Response {
    refusal(
        StatusCode::SERVICE_UNAVAILABLE,
        "fill_unavailable",
        "Filling did not answer. Try again in a moment.",
    )
}

fn moved() -> Response {
    refusal(
        StatusCode::CONFLICT,
        "control_moved",
        "Control moved to another device.",
    )
}

/// What a worker's refusal becomes.
fn refused(error: WorkerError) -> Response {
    match error {
        WorkerError::Control => moved(),
        WorkerError::Lapsed => refusal(
            StatusCode::CONFLICT,
            "take_over_lapsed",
            "The connection lapsed, so the form was blocked again.",
        ),
        WorkerError::Kind => invalid("This box does not take that kind of file."),
        WorkerError::Invalid => invalid("The request is not valid."),
        WorkerError::State | WorkerError::Missing | WorkerError::Gone => changed(),
        _ => unavailable(),
    }
}

/// The account's job named by the path, or the answer that says why not.
async fn own_job(
    shared: &Shared,
    owner: &Owner,
    path: Result<Path<String>, PathRejection>,
) -> Result<i64, Response> {
    let Some(id) = path.ok().and_then(|Path(text)| canonical_id(&text)) else {
        return Err(not_found());
    };
    match shared.store.fill_job(owner.account_id, id).await {
        Ok(Some(_)) => Ok(id),
        Ok(None) => Err(not_found()),
        Err(_) => Err(internal("the fill")),
    }
}

fn inner_of(filling: Option<Extension<Filling>>) -> Option<(Filling, Arc<Inner>)> {
    let filling = filling.map(|Extension(filling)| filling)?;
    let inner = filling.0.clone()?;
    Some((filling, inner))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Screen {
    width: u32,
    height: u32,
}

/// Take over, or take control back on this device.
async fn take_over(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    filling: Option<Extension<Filling>>,
    path: Result<Path<String>, PathRejection>,
    request: Request,
) -> Response {
    let screen = match accept::<Screen>(&shared.access, request, SMALL).await {
        Ok(screen) => screen,
        Err(refused) => return refused,
    };
    let id = match own_job(&shared, &owner, path).await {
        Ok(id) => id,
        Err(answer) => return answer,
    };
    if !WIDTH.contains(&screen.width) || !HEIGHT.contains(&screen.height) {
        return invalid("The request is not valid.");
    }
    let Some((filling, inner)) = inner_of(filling) else {
        return changed();
    };
    // From here the loop sends nothing more for this fill.
    let found = {
        let mut list = inner.list();
        match list.of_job(owner.account_id, id) {
            Some(entry) if entry.can_be_taken() => {
                entry.taking = true;
                entry
                    .worker_id
                    .clone()
                    .map(|worker| (entry.session, worker, entry.take.is_some()))
            }
            _ => None,
        }
    };
    let Some((session, worker_id, again)) = found else {
        return changed();
    };
    let release = |inner: &Inner| {
        if let Some(entry) = inner.list().of_session(session) {
            entry.taking = false;
        }
    };
    // Saved first: without the record, nothing is lifted.
    if let Err(error) = shared.store.take_over(&owner, id).await {
        release(&inner);
        return match error {
            StoreError::NotInApplyQueue { .. } | StoreError::Refused { .. } => changed(),
            StoreError::NotFound { .. } => not_found(),
            StoreError::SignedOut => signed_out(),
            _ => internal("the take-over"),
        };
    }
    if let Err(error) = shared.store.person_start_submitting(&owner, id).await {
        release(&inner);
        return match error {
            StoreError::NotInApplyQueue { .. } | StoreError::Refused { .. } => changed(),
            StoreError::NotFound { .. } => not_found(),
            StoreError::SignedOut => signed_out(),
            _ => internal("the take-over"),
        };
    }
    let size = Size {
        width: screen.width,
        height: screen.height,
    };
    let (control, feedback) = match inner.worker.take_over(&worker_id, size).await {
        Ok(taken) => taken,
        Err(error) => {
            match error {
                // The browser is gone, so nothing was sent from this take-over.
                WorkerError::State | WorkerError::Missing => {
                    release(&inner);
                    if !again && shared.store.take_over_unsent(id).await.is_err() {
                        eprintln!("fill: job {id}: the end of its take-over could not be saved");
                    }
                }
                // The worker may have lifted its block and only the answer was lost, so the fill is followed as taken
                // over, with a control ID that no device holds, until you press Take over again or you are away too long.
                _ => adopt(&inner, session, (id, worker_id.clone()), String::new()),
            }
            return refused(error);
        }
    };
    adopt(&inner, session, (id, worker_id.clone()), control.clone());
    let offered = match filling.offer_for(&shared.store, &owner, id).await {
        Ok(Some(found)) => found,
        Ok(None) => return not_found(),
        Err(_) => return internal("the fill"),
    };
    json_response(
        StatusCode::OK,
        &json!({
            "control": control,
            "input": feedback,
            "fill": fill_json(&filling, offered.0, &offered.1, owner.account_id, id),
        }),
    )
}

/// Marks the fill as yours under `control`, and follows it from the first time.
fn adopt(inner: &Arc<Inner>, session: u64, (job_id, worker_id): (i64, String), control: String) {
    let now = inner.now();
    let first = {
        let mut list = inner.list();
        let Some(entry) = list.of_session(session) else {
            return;
        };
        entry.taking = false;
        if !entry.phase.is_active() && entry.phase != Phase::Done {
            return;
        }
        entry.phase = Phase::TakenOver;
        entry.reason = None;
        entry.shown.step = None;
        entry.held_since = None;
        entry.sharing = false;
        entry.share = None;
        let first = entry.take.is_none();
        match entry.take.as_mut() {
            Some(take) => {
                take.control = control;
                take.renewed = now;
                take.input = now;
            }
            None => {
                entry.take = Some(Take {
                    control,
                    renewed: now,
                    input: now,
                    sends: Sends::None,
                    blocked: None,
                    asked: false,
                });
            }
        }
        first
    };
    if first {
        tokio::spawn(watch(Arc::clone(inner), session, job_id, worker_id));
    }
}

/// The worker's ID of the job's taken-over fill, when `control` is the one that has it.
fn holder(inner: &Inner, account_id: i64, job_id: i64, control: &str) -> Result<String, Response> {
    let mut list = inner.list();
    let Some(entry) = list.of_job(account_id, job_id) else {
        return Err(changed());
    };
    if entry.phase == Phase::TakenOver {
        return match (&entry.take, &entry.worker_id) {
            (Some(take), Some(worker)) if take.control == control => Ok(worker.clone()),
            _ => Err(moved()),
        };
    }
    match (&entry.share, &entry.worker_id) {
        (Some(share), Some(worker)) if entry.sharing && share.control == control => {
            Ok(worker.clone())
        }
        (Some(_), _) => Err(moved()),
        _ => Err(changed()),
    }
}

/// Notes a renewal or an input of the device that has the form.
fn heard(inner: &Inner, account_id: i64, job_id: i64, control: &str, did: bool) {
    let now = inner.now();
    if let Some(entry) = inner.list().of_job(account_id, job_id) {
        if let Some(take) = entry.take.as_mut().filter(|take| take.control == control) {
            if did {
                take.input = now;
            } else {
                take.renewed = now;
            }
        } else if let Some(share) = entry
            .share
            .as_mut()
            .filter(|share| share.control == control)
        {
            if did {
                share.input = now;
            } else {
                share.renewed = now;
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Renewal {
    control: String,
}

fn feedback(result: Result<Feedback, WorkerError>) -> Response {
    match result {
        Ok(feedback) => json_response(StatusCode::OK, &json!({ "input": feedback })),
        Err(error) => refused(error),
    }
}

async fn renew(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    filling: Option<Extension<Filling>>,
    path: Result<Path<String>, PathRejection>,
    request: Request,
) -> Response {
    let body = match accept::<Renewal>(&shared.access, request, SMALL).await {
        Ok(body) => body,
        Err(refused) => return refused,
    };
    let id = match own_job(&shared, &owner, path).await {
        Ok(id) => id,
        Err(answer) => return answer,
    };
    let Some((_, inner)) = inner_of(filling) else {
        return changed();
    };
    let worker_id = match holder(&inner, owner.account_id, id, &body.control) {
        Ok(worker) => worker,
        Err(answer) => return answer,
    };
    let result = inner.worker.renew(&worker_id, &body.control).await;
    if result.is_ok() {
        heard(&inner, owner.account_id, id, &body.control, false);
    }
    feedback(result)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    control: String,
    seq: u64,
    seen: Size,
    events: Vec<axoflow_worker_client::Input>,
}

async fn input(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    filling: Option<Extension<Filling>>,
    path: Result<Path<String>, PathRejection>,
    request: Request,
) -> Response {
    let body = match accept::<Input>(&shared.access, request, INPUT).await {
        Ok(body) => body,
        Err(refused) => return refused,
    };
    let id = match own_job(&shared, &owner, path).await {
        Ok(id) => id,
        Err(answer) => return answer,
    };
    if body.events.is_empty() || body.events.len() > MAX_EVENTS {
        return invalid("The request is not valid.");
    }
    let Some((_, inner)) = inner_of(filling) else {
        return changed();
    };
    let worker_id = match holder(&inner, owner.account_id, id, &body.control) {
        Ok(worker) => worker,
        Err(answer) => return answer,
    };
    let batch = Batch {
        seq: body.seq,
        seen: body.seen,
        events: body.events,
    };
    let result = inner.worker.input(&worker_id, &body.control, &batch).await;
    if result.is_ok() {
        heard(&inner, owner.account_id, id, &body.control, true);
    }
    feedback(result)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    control: String,
    #[serde(rename = "box")]
    field: String,
    name: String,
    #[serde(rename = "type")]
    media: String,
    data: String,
}

async fn file(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    filling: Option<Extension<Filling>>,
    path: Result<Path<String>, PathRejection>,
    request: Request,
) -> Response {
    let body = match accept::<File>(&shared.access, request, FILE).await {
        Ok(body) => body,
        Err(refused) => return refused,
    };
    let id = match own_job(&shared, &owner, path).await {
        Ok(id) => id,
        Err(answer) => return answer,
    };
    let Some((_, inner)) = inner_of(filling) else {
        return changed();
    };
    let worker_id = match holder(&inner, owner.account_id, id, &body.control) {
        Ok(worker) => worker,
        Err(answer) => return answer,
    };
    let chosen = ChosenFile {
        field: body.field,
        name: body.name,
        media: body.media,
        data: body.data,
    };
    let result = inner
        .worker
        .attach(&worker_id, &body.control, &chosen)
        .await;
    if result.is_ok() {
        heard(&inner, owner.account_id, id, &body.control, true);
    }
    feedback(result)
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Answer {
    Submitted,
    NotSubmitted,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Outcome {
    answer: Answer,
    control: Option<String>,
}

/// Your answer to "Did you submit it?". The browser, if one is still held, is closed.
async fn outcome(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    scoring: Option<Extension<Scoring>>,
    writing: Option<Extension<Writing>>,
    filling: Option<Extension<Filling>>,
    path: Result<Path<String>, PathRejection>,
    request: Request,
) -> Response {
    let body = match accept::<Outcome>(&shared.access, request, SMALL).await {
        Ok(body) => body,
        Err(refused) => return refused,
    };
    let id = match own_job(&shared, &owner, path).await {
        Ok(id) => id,
        Err(answer) => return answer,
    };
    let inner = inner_of(filling).map(|(_, inner)| inner);
    if let Some(inner) = &inner {
        let now = inner.now();
        let limit = inner.timing.connected;
        let mut list = inner.list();
        let take = list
            .of_job(owner.account_id, id)
            .filter(|entry| entry.phase == Phase::TakenOver)
            .and_then(|entry| entry.take.as_ref());
        let allowed = match (&body.control, take) {
            (Some(control), Some(take)) => &take.control == control,
            // A device that is connected answers with its own control ID.
            (None, Some(take)) => !take.is_connected(now, limit),
            // A closed form has no control left to check.
            (_, None) => true,
        };
        if !allowed {
            return moved();
        }
    } else if body.control.is_some() {
        return changed();
    }
    let submitted = matches!(body.answer, Answer::Submitted);
    if let Err(error) = shared.store.take_over_answer(&owner, id, submitted).await {
        return match error {
            StoreError::NotInApplyQueue { .. } | StoreError::Refused { .. } => refusal(
                StatusCode::CONFLICT,
                "wrong_stage",
                "This job is not in a stage where you can do that.",
            ),
            StoreError::NotFound { .. } => not_found(),
            StoreError::SignedOut => signed_out(),
            _ => internal("the job"),
        };
    }
    if let Some(inner) = &inner {
        let session = inner
            .list()
            .of_job(owner.account_id, id)
            .filter(|entry| entry.take.is_some())
            .map(|entry| entry.session);
        if let Some(session) = session {
            finish(inner, session, End::Stopped);
            inner.list().forget(session);
        }
    }
    let writing = writing
        .map(|Extension(writing)| writing)
        .unwrap_or_default();
    let on = scoring.is_some_and(|Extension(scoring)| scoring.is_on());
    match job_answer(&shared.store, &writing, owner.account_id, id, on).await {
        Ok(Some(Ok(value))) => json_response(StatusCode::OK, &value),
        Ok(None) => not_found(),
        _ => internal("the job"),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ShareScreen {
    width: u32,
    height: u32,
    #[serde(default)]
    click: Option<Click>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Click {
    x: u32,
    y: u32,
}

fn grouped(prefix: &str, labels: &[String]) -> String {
    let mut out = prefix.to_string();
    let mut used = 0usize;
    for (at, label) in labels.iter().enumerate() {
        let cut: String = label.chars().take(80).collect();
        let piece = if at == 0 {
            format!("\"{cut}\"")
        } else {
            format!(", \"{cut}\"")
        };
        if out.len() + piece.len() + 1 > 400 {
            let left = labels.len() - at;
            let more = format!(" and {left} more.");
            if out.len() + more.len() <= 400 {
                out.push_str(&more);
            }
            return out;
        }
        out.push_str(&piece);
        used += 1;
    }
    let _ = used;
    out.push('.');
    out.chars().take(400).collect()
}

/// Take shared control after the first read. Blocks stay on. No take-over row is written.
async fn share(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    filling: Option<Extension<Filling>>,
    path: Result<Path<String>, PathRejection>,
    request: Request,
) -> Response {
    let screen = match accept::<ShareScreen>(&shared.access, request, SMALL).await {
        Ok(screen) => screen,
        Err(refused) => return refused,
    };
    let id = match own_job(&shared, &owner, path).await {
        Ok(id) => id,
        Err(answer) => return answer,
    };
    if !WIDTH.contains(&screen.width) || !HEIGHT.contains(&screen.height) {
        return invalid("The request is not valid.");
    }
    let Some((filling, inner)) = inner_of(filling) else {
        return changed();
    };
    let found = {
        let mut list = inner.list();
        list.of_job(owner.account_id, id).and_then(|entry| {
            if entry.answering {
                None
            } else if entry.can_share() || entry.sharing {
                entry
                    .worker_id
                    .clone()
                    .map(|worker| (entry.session, worker))
            } else {
                None
            }
        })
    };
    let Some((session, worker_id)) = found else {
        if inner
            .list()
            .of_job(owner.account_id, id)
            .is_some_and(|entry| entry.answering)
        {
            return refusal(
                StatusCode::CONFLICT,
                "fill_busy",
                "The form is being filled.",
            );
        }
        return changed();
    };
    let size = Size {
        width: screen.width,
        height: screen.height,
    };
    let click = screen.click.map(|click| (click.x, click.y));
    let (control, feedback, _dropped) = match inner.worker.share(&worker_id, size, click).await {
        Ok(taken) => taken,
        Err(error) => return refused(error),
    };
    let now = inner.now();
    if let Some(entry) = inner.list().of_session(session) {
        entry.sharing = true;
        entry.form_read = true;
        entry.share = Some(ShareHold {
            control: control.clone(),
            renewed: now,
            input: now,
        });
    }
    let _ = axoflow_db::note_share(
        &shared.store,
        &owner,
        id,
        "took_control",
        "you",
        "You took control of the form. AxoFlow paused.",
    )
    .await;
    let offered = match filling.offer_for(&shared.store, &owner, id).await {
        Ok(Some(found)) => found,
        Ok(None) => return not_found(),
        Err(_) => return internal("the fill"),
    };
    json_response(
        StatusCode::OK,
        &json!({
            "control": control,
            "input": feedback,
            "fill": fill_json(&filling, offered.0, &offered.1, owner.account_id, id),
        }),
    )
}

async fn hand_back(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    filling: Option<Extension<Filling>>,
    path: Result<Path<String>, PathRejection>,
    request: Request,
) -> Response {
    let body = match accept::<Renewal>(&shared.access, request, SMALL).await {
        Ok(body) => body,
        Err(refused) => return refused,
    };
    let id = match own_job(&shared, &owner, path).await {
        Ok(id) => id,
        Err(answer) => return answer,
    };
    let Some((filling, inner)) = inner_of(filling) else {
        return changed();
    };
    let worker_id = match holder(&inner, owner.account_id, id, &body.control) {
        Ok(worker) => worker,
        Err(answer) => return answer,
    };
    if inner
        .worker
        .hand_back(&worker_id, &body.control)
        .await
        .is_err()
    {
        return refusal(
            StatusCode::CONFLICT,
            "fill_changed",
            "The form could not be read. You still have control.",
        );
    }
    let report = inner.worker.report(&worker_id).await.ok();
    let labels: Vec<String> = report
        .as_ref()
        .map(|report| {
            report
                .person_edits
                .iter()
                .filter_map(|key| {
                    report
                        .fields
                        .iter()
                        .find(|field| &field.key == key)
                        .map(|field| field.label.clone())
                })
                .collect()
        })
        .unwrap_or_default();
    if let Some(entry) = inner.list().of_job(owner.account_id, id) {
        entry.sharing = false;
        entry.share = None;
        if let Some(report) = &report {
            entry.person_edits.clone_from(&report.person_edits);
            entry.person_edited = !report.person_edits.is_empty();
            entry.fields.clone_from(&report.fields);
            entry.form_version = report.form_version;
        }
    }
    if !labels.is_empty() {
        let reason = grouped("You changed ", &labels);
        let _ =
            axoflow_db::note_share(&shared.store, &owner, id, "kept_edits", "you", &reason).await;
    }
    let _ = axoflow_db::note_share(
        &shared.store,
        &owner,
        id,
        "handed_back",
        "you",
        "You handed control back. Your edits were kept.",
    )
    .await;
    let offered = match filling.offer_for(&shared.store, &owner, id).await {
        Ok(Some(found)) => found,
        Ok(None) => return not_found(),
        Err(_) => return internal("the fill"),
    };
    json_response(
        StatusCode::OK,
        &fill_json(&filling, offered.0, &offered.1, owner.account_id, id),
    )
}
