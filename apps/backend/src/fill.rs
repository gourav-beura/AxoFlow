//! Filling the employer's form (docs/adr/0062-live-filling.md, docs/adr/0064-fill-the-whole-form.md): Apply adds the job
//! to the fill list, up to five fills run at once, and the dashboard watches and controls them under `/api/fills` and
//! `/api/jobs/{id}/fill`. The core says whether a job can be filled; `form_loop` answers, checks and approves the form;
//! the worker fills. Filling itself writes no stage. A delegated click records `submitting` in `delegated.rs` before the
//! worker lifts or clicks. A browser that needs
//! you, is paused or has finished is held for 30 minutes, for you to take over (`take_over.rs`) or to fill the missing
//! answers on that same held form.
//!
//! Fills, their fields, their answers and their last pictures are in memory only, and are shown only to the job's own
//! account. No log line holds a value, a picture or the token.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axoflow_db::{FillJob, Owner, Store};
use axoflow_pipeline::claim::{ApplyQueue, TakenOver};
use axoflow_pipeline::fill::{
    Compare, FORM_HOST, Facts, Kind, MAX_OPEN_FILLS, MAX_WAITING_FILLS, Note, Offer, form_address,
    offer,
};
use axoflow_pipeline::formfill::{Control as FieldControl, Source};
use axoflow_worker_client::{
    Action, End, Error as WorkerError, Field, PersonValue, Picture, Report, State as WorkerState,
    Status, Worker,
};
use axum::Extension;
use axum::extract::rejection::PathRejection;
use axum::extract::{Path, Request, State};
use axum::http::{HeaderValue, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::Notify;

use crate::access::Access;
use crate::dashboard::{canonical_id, json_response, not_found, rfc3339};
pub use crate::form_loop::Helpers;
use crate::form_loop::{Info, Loop, Next, Shown, Step, Watch};
use crate::take_over;
use crate::writes::{accept, internal, refusal};

/// The body of a write here is at most a few words.
const LIMIT: usize = 1024;
/// The person's missing answers: several long texts, and no file.
const ANSWERS_LIMIT: usize = 256 * 1024;
/// The longest label sent, in characters.
const MAX_LABEL_CHARS: usize = 200;

/// The time since some fixed moment. A test passes its own, so no limit is waited out for real.
pub type Clock = Arc<dyn Fn() -> Duration + Send + Sync>;

/// The real clock.
pub fn monotonic() -> Clock {
    let start = std::time::Instant::now();
    Arc::new(move || start.elapsed())
}

/// The limits and the paces of filling. The limits are read on the clock; the paces are real waits.
#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// Between looks at the waiting list.
    pub tick: Duration,
    /// Between two looks at one open fill.
    pub poll: Duration,
    /// Between two checks that a job is still in the apply queue.
    pub job_check: Duration,
    /// Between two checks of the worker's health.
    pub health: Duration,
    /// On the clock: the least time between two starts.
    pub spacing: Duration,
    /// On the clock: how long a browser that needs you, is paused or has finished is held for you to take over.
    pub parked: Duration,
    /// On the clock: how long a taken-over browser is held after your page stops renewing it.
    pub away: Duration,
    /// On the clock: how long a taken-over browser may stand with no input.
    pub idle: Duration,
    /// On the clock: how long after a renewal your page still counts as connected.
    pub connected: Duration,
    /// On the clock: how long one fill may last.
    pub limit: Duration,
    /// On the clock: how long a finished fill is kept.
    pub keep: Duration,
    /// On the clock: how long the worker may not answer before a fill counts as lost.
    pub silent: Duration,
    /// How long a fill waits for the cover letter.
    pub letter_wait: Duration,
}

impl Default for Timing {
    fn default() -> Timing {
        Timing {
            tick: Duration::from_millis(250),
            poll: Duration::from_millis(500),
            job_check: Duration::from_secs(2),
            health: Duration::from_secs(30),
            spacing: Duration::from_secs(2),
            parked: Duration::from_secs(30 * 60),
            away: Duration::from_secs(30 * 60),
            idle: Duration::from_secs(60 * 60),
            connected: Duration::from_secs(20),
            limit: Duration::from_secs(20 * 60),
            keep: Duration::from_secs(24 * 60 * 60),
            silent: Duration::from_secs(30),
            letter_wait: Duration::from_secs(15 * 60),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Phase {
    Waiting,
    Opening,
    Filling,
    Pausing,
    Paused,
    NeedsYou,
    Done,
    /// You have the form: the loop has ended, and nothing but closing leaves this.
    TakenOver,
    Ended,
}

impl Phase {
    fn as_str(self) -> &'static str {
        match self {
            Phase::Waiting => "waiting",
            Phase::Opening => "opening",
            Phase::Filling => "filling",
            Phase::Pausing => "pausing",
            Phase::Paused => "paused",
            Phase::NeedsYou => "needs_you",
            Phase::Done => "done",
            Phase::TakenOver => "taken_over",
            Phase::Ended => "ended",
        }
    }

    /// Waiting or holding a place: not finished.
    pub(crate) fn is_active(self) -> bool {
        !matches!(self, Phase::Done | Phase::Ended)
    }

    fn allows(self, action: Action) -> bool {
        match action {
            Action::Pause => self == Phase::Filling,
            Action::Continue => self == Phase::Paused,
            Action::CarryOn => self == Phase::NeedsYou,
            Action::Stop => self.is_active(),
            // Only the loop finishes a fill.
            Action::Finish => false,
        }
    }
}

pub(crate) struct Entry {
    pub(crate) session: u64,
    pub(crate) job_id: i64,
    pub(crate) account_id: i64,
    company: Option<String>,
    title: Option<String>,
    pub(crate) phase: Phase,
    pub(crate) reason: Option<&'static str>,
    pressed: Duration,
    started_at_ms: i64,
    pub(crate) worker_id: Option<String>,
    pub(crate) fields: Vec<Field>,
    /// What the loop says of the fill: its step, round, answers and verdict.
    pub(crate) shown: Shown,
    pub(crate) picture: Option<Picture>,
    /// The worker is closing this fill's browser, so its place is not free yet.
    pub(crate) closing: bool,
    /// Since when, on the clock and in wall time, the browser is held for you.
    pub(crate) held_since: Option<(Duration, i64)>,
    /// A take-over is being saved: the loop waits and sends nothing.
    pub(crate) taking: bool,
    /// Set by the take-over, and kept after the fill ends.
    pub(crate) take: Option<take_over::Take>,
    /// The worker's reading of the form.
    pub(crate) form_version: u32,
    /// The person is putting missing answers in: take-over waits.
    pub(crate) answering: bool,
    /// The worker has finished the first read.
    pub(crate) form_read: bool,
    /// The person has shared control. The loop sends nothing.
    pub(crate) sharing: bool,
    /// The device that has shared control.
    pub(crate) share: Option<ShareHold>,
    /// This fill has at least one person edit.
    pub(crate) person_edited: bool,
    /// Field keys the person edited, for the loop and the field list.
    pub(crate) person_edits: Vec<String>,
    /// Last Show matches texts per search key. Memory only; never logged.
    pub(crate) last_matches: HashMap<String, (String, Vec<String>)>,
    /// Ask or the dry-run check holds the form. The agent does not fill.
    pub(crate) ask_hold: bool,
    /// Shared control was on when Ask started, so cancel can restore it.
    pub(crate) ask_from_share: bool,
    /// The confirm snapshot, in memory only.
    pub(crate) ask_snapshot: Option<AskSnapshot>,
    /// After a delegated click: the outcome question, finish-by-hand, or proved not sent.
    pub(crate) delegated: Option<DelegatedHold>,
    /// The finish-by-hand control ID, while the person finishes a code or CAPTCHA.
    pub(crate) finish_control: Option<String>,
}

/// What the Live tab shows after a delegated click. Values are not stored.
#[derive(Clone)]
pub(crate) struct DelegatedHold {
    pub(crate) asking: bool,
    pub(crate) finish: bool,
    pub(crate) unsent: bool,
}

/// A confirm snapshot. Values stay in memory and are not logged.
#[derive(Clone)]
pub(crate) struct AskSnapshot {
    pub(crate) id: String,
    pub(crate) form_version: u32,
    pub(crate) fields: Vec<axoflow_worker_client::InspectField>,
    pub(crate) submits: u32,
    pub(crate) dry_run: bool,
}

/// Shared control as the list follows it. Blocks stay on.
pub(crate) struct ShareHold {
    pub(crate) control: String,
    pub(crate) renewed: Duration,
    pub(crate) input: Duration,
}

impl ShareHold {
    pub(crate) fn json(&self, now: Duration, timing: &Timing) -> Value {
        json!({
            "connected": now.saturating_sub(self.renewed) < timing.connected,
            "idleSoon": now.saturating_sub(self.input) >= timing.idle.saturating_sub(Duration::from_secs(5 * 60)),
        })
    }
}

impl Entry {
    /// Holds a browser in which the worker is not working, so that you may take it over.
    pub(crate) fn can_be_taken(&self) -> bool {
        self.worker_id.is_some()
            && !self.closing
            && !self.taking
            && !self.answering
            && (self.sharing
                || matches!(
                    self.phase,
                    Phase::NeedsYou | Phase::Paused | Phase::Done | Phase::TakenOver
                ))
    }

    /// The browser of a finished fill that the list still follows.
    fn holds_finished(&self) -> bool {
        self.phase == Phase::Done && self.worker_id.is_some()
    }

    /// Shared control may be taken: first read finished, not take-over, not filling missing answers.
    pub(crate) fn can_share(&self) -> bool {
        self.worker_id.is_some()
            && !self.closing
            && !self.taking
            && !self.answering
            && self.form_read
            && !self.ask_hold
            && self.take.is_none()
            && self.phase != Phase::TakenOver
            && self.phase != Phase::Opening
            && self.phase != Phase::Waiting
            && self.phase != Phase::Ended
    }
}

#[derive(Default)]
pub(crate) struct List {
    /// One entry for each job, in the order of the presses.
    entries: Vec<Entry>,
    sessions: u64,
    last_start: Option<Duration>,
    /// Starts whose fill the list does not name yet.
    starting: usize,
}

impl List {
    fn waiting(&self) -> usize {
        self.entries
            .iter()
            .filter(|e| e.phase == Phase::Waiting)
            .count()
    }

    fn open(&self) -> usize {
        self.entries
            .iter()
            .filter(|e| {
                e.closing
                    || e.holds_finished()
                    || (e.phase.is_active() && e.phase != Phase::Waiting)
            })
            .count()
    }

    pub(crate) fn entries(&self) -> impl Iterator<Item = &Entry> {
        self.entries.iter()
    }

    pub(crate) fn forget(&mut self, session: u64) {
        self.entries.retain(|e| e.session != session);
    }

    pub(crate) fn of_job(&mut self, account_id: i64, job_id: i64) -> Option<&mut Entry> {
        self.entries
            .iter_mut()
            .find(|e| e.account_id == account_id && e.job_id == job_id)
    }

    pub(crate) fn of_session(&mut self, session: u64) -> Option<&mut Entry> {
        self.entries.iter_mut().find(|e| e.session == session)
    }

    /// The place in the waiting list, from 1.
    fn position(&self, session: u64) -> Option<usize> {
        self.entries
            .iter()
            .filter(|e| e.phase == Phase::Waiting)
            .position(|e| e.session == session)
            .map(|at| at + 1)
    }
}

pub(crate) struct Inner {
    pub(crate) store: Store,
    pub(crate) worker: Worker,
    helpers: Helpers,
    pub(crate) timing: Timing,
    clock: Clock,
    list: Mutex<List>,
    pub(crate) wake: Notify,
    walls_missing: AtomicBool,
    pub(crate) stopping: AtomicBool,
}

impl Inner {
    pub(crate) fn list(&self) -> MutexGuard<'_, List> {
        self.list.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn now(&self) -> Duration {
        (self.clock)()
    }
}

/// The fill list and what runs it. The default is off: nothing is filled, and the offer is `not_set_up`.
#[derive(Clone, Default)]
pub struct Filling(pub(crate) Option<Arc<Inner>>);

impl core::fmt::Debug for Filling {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("Filling(..)")
    }
}

pub(crate) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| {
            i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX)
        })
}

impl Filling {
    /// Starts the task that runs the waiting list. It first stops any fill the worker still has, and starts none of them
    /// again.
    pub fn start(store: Store, worker: Worker, timing: Timing, clock: Clock) -> Filling {
        Filling::start_with(store, worker, Helpers::default(), timing, clock)
    }

    /// As `start`, with what the loop needs to ask models and to read the résumé.
    pub fn start_with(
        store: Store,
        worker: Worker,
        helpers: Helpers,
        timing: Timing,
        clock: Clock,
    ) -> Filling {
        let inner = Arc::new(Inner {
            store,
            worker,
            helpers,
            timing,
            clock,
            list: Mutex::new(List::default()),
            wake: Notify::new(),
            walls_missing: AtomicBool::new(false),
            stopping: AtomicBool::new(false),
        });
        tokio::spawn(schedule(Arc::clone(&inner)));
        Filling(Some(inner))
    }

    /// Ends every fill the worker has, when the server stops. A taken-over one is recorded first as what is known of it.
    pub async fn stop_all(&self) {
        if let Some(inner) = &self.0 {
            inner.stopping.store(true, Ordering::SeqCst);
            inner.wake.notify_one();
            take_over::settle_all(inner).await;
            stop_worker_fills(inner).await;
        }
    }

    fn set_up(&self) -> bool {
        self.0
            .as_ref()
            .is_some_and(|inner| !inner.walls_missing.load(Ordering::SeqCst))
    }

    fn waiting(&self) -> usize {
        self.0.as_ref().map_or(0, |inner| inner.list().waiting())
    }

    /// Whether the job can be filled, or None when the account has no such job.
    pub(crate) async fn offer_for(
        &self,
        store: &Store,
        owner: &Owner,
        job_id: i64,
    ) -> Result<Option<(Offer, FillJob)>, axoflow_db::Error> {
        let Some(job) = store.fill_job(owner.account_id, job_id).await? else {
            return Ok(None);
        };
        let has_profile = store.profile(owner.account_id).await?.is_some();
        let offered = offer(&Facts {
            set_up: self.set_up(),
            first_account: owner.first,
            platform: &job.platform,
            requisition_id: job.requisition_id.as_deref(),
            queue: job.apply_queue,
            board: job.board.as_deref(),
            taken_over: job.taken_over.is_some_and(TakenOver::blocks),
            has_profile,
            waiting: self.waiting(),
        });
        Ok(Some((offered, job)))
    }

    /// Whether the job stands in the apply queue now, so that Apply knows whether its press moved it there.
    pub(crate) async fn started(&self, store: &Store, account_id: i64, job_id: i64) -> bool {
        matches!(
            store.fill_job(account_id, job_id).await,
            Ok(Some(job)) if job.apply_queue == ApplyQueue::Started
        )
    }

    /// Adds the job after Apply moved it, when it can be filled. A fill that cannot start never fails Apply.
    pub(crate) async fn applied(&self, store: &Store, owner: &Owner, job_id: i64) {
        match self.offer_for(store, owner, job_id).await {
            Ok(Some((Offer::CanStart, job))) => self.add(owner.account_id, job_id, job),
            Ok(_) => {}
            Err(_) => eprintln!("fill: job {job_id} could not be added to the fill list"),
        }
    }

    /// Adds the job to the waiting list, unless it already waits or is open. An earlier finished fill is replaced.
    fn add(&self, account_id: i64, job_id: i64, job: FillJob) {
        let Some(inner) = &self.0 else { return };
        let now = inner.now();
        let mut list = inner.list();
        if list
            .of_job(account_id, job_id)
            .is_some_and(|e| e.phase.is_active())
        {
            return;
        }
        let replaced = list
            .entries
            .iter()
            .position(|e| e.account_id == account_id && e.job_id == job_id);
        if let Some(at) = replaced {
            let old = list.entries.remove(at);
            release(inner, old.worker_id, old.phase);
        }
        // The oldest finished fills make room.
        while list.entries.len() >= MAX_WAITING_FILLS {
            let Some(at) = list.entries.iter().position(|e| !e.phase.is_active()) else {
                break;
            };
            let old = list.entries.remove(at);
            release(inner, old.worker_id, old.phase);
        }
        list.sessions += 1;
        let session = list.sessions;
        list.entries.push(Entry {
            session,
            job_id,
            account_id,
            company: job.company,
            title: job.title,
            phase: Phase::Waiting,
            reason: None,
            pressed: now,
            started_at_ms: now_ms(),
            worker_id: None,
            fields: Vec::new(),
            shown: Shown::default(),
            picture: None,
            closing: false,
            held_since: None,
            taking: false,
            take: None,
            form_version: 0,
            answering: false,
            form_read: false,
            sharing: false,
            share: None,
            person_edited: false,
            person_edits: Vec::new(),
            last_matches: HashMap::new(),
            ask_hold: false,
            ask_from_share: false,
            ask_snapshot: None,
            delegated: None,
            finish_control: None,
        });
        drop(list);
        inner.wake.notify_one();
    }

    /// Stops the job's fill when it was taken back, or takes it off the waiting list.
    pub(crate) fn taken_back(&self, account_id: i64, job_id: i64) {
        let Some(inner) = &self.0 else { return };
        let session = {
            let mut list = inner.list();
            list.of_job(account_id, job_id)
                .map(|e| (e.session, e.phase))
        };
        if let Some((session, phase)) = session {
            // A job you took over cannot be taken back while it asks, so nothing of yours is closed here.
            if phase != Phase::TakenOver {
                drop_or_end(inner, session, phase, End::JobChanged);
            }
        }
    }
}

/// A job that is no longer in the apply queue: a waiting one leaves the list, and an open one ends.
fn drop_or_end(inner: &Arc<Inner>, session: u64, phase: Phase, why: End) {
    if phase == Phase::Waiting {
        inner.list().entries.retain(|e| e.session != session);
    } else if phase == Phase::Done {
        let worker_id = inner
            .list()
            .of_session(session)
            .and_then(|e| e.worker_id.take());
        release(inner, worker_id, phase);
    } else {
        finish(inner, session, why);
    }
}

/// Closes the browser a finished fill may still hold.
fn release(inner: &Arc<Inner>, worker_id: Option<String>, phase: Phase) {
    if let (Some(id), Phase::Done) = (worker_id, phase) {
        let inner = Arc::clone(inner);
        tokio::spawn(async move {
            let _ = inner.worker.end(&id, End::Finished).await;
        });
    }
}

/// Ends an open or waiting fill: the list says so at once, and then the worker closes the browser and its last picture
/// is kept.
pub(crate) fn finish(inner: &Arc<Inner>, session: u64, why: End) {
    finish_as(inner, session, why.as_str(), why);
}

/// As `finish`, where the list says `reason` and the worker is told `why`.
pub(crate) fn finish_as(inner: &Arc<Inner>, session: u64, reason: &'static str, why: End) {
    let (worker_id, taken) = {
        let mut list = inner.list();
        let Some(entry) = list.of_session(session) else {
            return;
        };
        if !entry.phase.is_active() {
            return;
        }
        entry.phase = Phase::Ended;
        entry.reason = Some(reason);
        entry.closing = entry.worker_id.is_some();
        let taken = entry.take.is_some().then_some(entry.job_id);
        if taken.is_some() {
            // The picture of what you typed goes with the browser.
            entry.picture = None;
        }
        (entry.worker_id.clone(), taken)
    };
    inner.wake.notify_one();
    let Some(id) = worker_id else { return };
    let inner = Arc::clone(inner);
    tokio::spawn(async move {
        let _ = inner.worker.end(&id, why).await;
        match taken {
            Some(job_id) => take_over::settle(&inner, job_id, &id).await,
            None => keep_picture(&inner, session, &id).await,
        }
        if let Some(entry) = inner.list().of_session(session) {
            entry.closing = false;
        }
        inner.wake.notify_one();
    });
}

/// Copies the fill's last picture, which the worker may drop later.
async fn keep_picture(inner: &Inner, session: u64, id: &str) {
    if let Ok(Some(picture)) = inner.worker.frame(id, 0).await
        && let Some(entry) = inner.list().of_session(session)
    {
        entry.picture = Some(picture);
    }
}

async fn stop_worker_fills(inner: &Inner) {
    for id in inner.worker.fills().await.unwrap_or_default() {
        let _ = inner.worker.end(&id, End::Stopped).await;
    }
}

/// Ends every fill that the worker holds open and the list does not follow: one whose end it did not take, one whose
/// start answer was lost, and one left from before a restart. One is ended when it is found so twice in a row, so that
/// an end already on its way is not overtaken.
async fn reap(inner: &Inner, seen: &mut HashSet<String>) {
    let Ok(ids) = inner.worker.fills().await else {
        return;
    };
    let orphans: Vec<(String, Option<u64>)> = {
        let list = inner.list();
        // A fill being started is not named in the list yet.
        if list.starting > 0 {
            return;
        }
        ids.into_iter()
            .filter_map(|id| {
                let held = list
                    .entries
                    .iter()
                    .find(|e| e.worker_id.as_deref() == Some(id.as_str()));
                match held {
                    Some(e) if e.phase.is_active() || e.phase == Phase::Done || e.closing => None,
                    held => Some((id, held.map(|e| e.session))),
                }
            })
            .collect()
    };
    for (id, session) in &orphans {
        if seen.contains(id)
            && inner.worker.end(id, End::Stopped).await.is_ok()
            && let Some(session) = session
        {
            keep_picture(inner, *session, id).await;
        }
    }
    *seen = orphans.into_iter().map(|(id, _)| id).collect();
}

/// Runs the waiting list: checks the worker, forgets old fills, drops jobs that were taken back and starts the next one
/// when a place is free.
async fn schedule(inner: Arc<Inner>) {
    let mut health_at: Option<tokio::time::Instant> = None;
    let mut jobs_at = tokio::time::Instant::now();
    let mut orphans = HashSet::new();
    // A take-over that was open when the server stopped may have sent something, so it asks.
    if inner.store.take_overs_unknown().await.is_err() {
        eprintln!("fill: the open take-overs could not be read");
    }
    if inner.store.delegated_restarts().await.is_err() {
        eprintln!("fill: a submit left by a restart could not be marked");
    }
    // What the worker has from before this start is stopped before anything starts. What this misses, `reap` ends.
    stop_worker_fills(&inner).await;
    while !inner.stopping.load(Ordering::SeqCst) {
        if health_at.is_none_or(|at| at.elapsed() >= inner.timing.health) {
            health_at = Some(tokio::time::Instant::now());
            if let Ok(health) = inner.worker.health().await {
                inner
                    .walls_missing
                    .store(health.walls_missing(), Ordering::SeqCst);
            }
        }
        forget_old(&inner);
        release_held(&inner);
        if jobs_at.elapsed() >= inner.timing.job_check {
            jobs_at = tokio::time::Instant::now();
            check_jobs(&inner).await;
            reap(&inner, &mut orphans).await;
        }
        start_next(&inner);
        tokio::select! {
            () = inner.wake.notified() => {}
            () = tokio::time::sleep(inner.timing.tick) => {}
        }
    }
}

fn forget_old(inner: &Inner) {
    let now = inner.now();
    let keep = inner.timing.keep;
    inner.list().entries.retain(|e| {
        e.phase.is_active() || e.holds_finished() || now.saturating_sub(e.pressed) < keep
    });
}

/// Closes a finished form's browser once it has been held long enough.
fn release_held(inner: &Arc<Inner>) {
    let now = inner.now();
    let due: Vec<Option<String>> = inner
        .list()
        .entries
        .iter_mut()
        .filter(|e| {
            e.holds_finished()
                && !e.taking
                && !e.answering
                && !e.sharing
                && !e.ask_hold
                && e.held_since
                    .is_some_and(|(since, _)| now.saturating_sub(since) >= inner.timing.parked)
        })
        .map(|e| e.worker_id.take())
        .collect();
    for worker_id in due {
        release(inner, worker_id, Phase::Done);
    }
    // A person fill can leave a finished form waiting on a CAPTCHA. Its follow loop has already returned,
    // so the parked hold is closed here.
    let parked: Vec<u64> = inner
        .list()
        .entries
        .iter()
        .filter(|e| {
            e.phase == Phase::NeedsYou
                && !e.taking
                && !e.answering
                && !e.sharing
                && !e.ask_hold
                && e.held_since
                    .is_some_and(|(since, _)| now.saturating_sub(since) >= inner.timing.parked)
        })
        .map(|e| e.session)
        .collect();
    for session in parked {
        finish(inner, session, End::Parked);
    }
}

/// Stops the fills whose job is no longer in the apply queue.
async fn check_jobs(inner: &Arc<Inner>) {
    let active: Vec<(u64, i64, i64, Phase)> = inner
        .list()
        .entries
        .iter()
        // A form you took over is not ended because its job changed.
        .filter(|e| (e.phase.is_active() && e.phase != Phase::TakenOver) || e.holds_finished())
        .filter(|e| !e.taking && !e.answering)
        .map(|e| (e.session, e.account_id, e.job_id, e.phase))
        .collect();
    for (session, account_id, job_id, phase) in active {
        let gone = match inner.store.fill_job(account_id, job_id).await {
            Ok(Some(job)) => job.apply_queue != ApplyQueue::Started,
            Ok(None) => true,
            // A read that failed says nothing about the job.
            Err(_) => false,
        };
        if gone {
            drop_or_end(inner, session, phase, End::JobChanged);
        }
    }
}

/// Starts the first waiting fill when fewer than five are open and the last start was long enough ago.
fn start_next(inner: &Arc<Inner>) {
    let now = inner.now();
    let mut list = inner.list();
    let spaced = list
        .last_start
        .is_none_or(|at| now.saturating_sub(at) >= inner.timing.spacing);
    if !spaced || list.open() >= MAX_OPEN_FILLS {
        return;
    }
    let Some(entry) = list.entries.iter_mut().find(|e| e.phase == Phase::Waiting) else {
        return;
    };
    entry.phase = Phase::Opening;
    let session = entry.session;
    list.last_start = Some(now);
    list.starting += 1;
    drop(list);
    tokio::spawn(run(Arc::clone(inner), session));
}

fn end_without_worker(inner: &Inner, session: u64, reason: &'static str) {
    if let Some(entry) = inner.list().of_session(session)
        && entry.phase.is_active()
    {
        entry.phase = Phase::Ended;
        entry.reason = Some(reason);
    }
    inner.wake.notify_one();
}

/// Opens one fill in the worker and follows it to its end. It waits for no other fill and changes none.
async fn run(inner: Arc<Inner>, session: u64) {
    let opened = open(&inner, session).await;
    inner.list().starting -= 1;
    if let Some((account_id, job_id, id)) = opened {
        follow(&inner, session, account_id, job_id, &id).await;
    }
}

/// The job waits for its turn again.
fn wait_again(inner: &Inner, session: u64) {
    if let Some(entry) = inner.list().of_session(session)
        && entry.phase == Phase::Opening
    {
        entry.phase = Phase::Waiting;
    }
}

/// Starts the fill in the worker and names it in the list. The account, the job and the worker's ID, or None when there
/// is nothing to follow.
async fn open(inner: &Inner, session: u64) -> Option<(i64, i64, String)> {
    let (account_id, job_id) = inner
        .list()
        .of_session(session)
        .map(|e| (e.account_id, e.job_id))?;
    let job = match inner.store.fill_job(account_id, job_id).await {
        Ok(job) => job,
        // A read that failed says nothing about the job.
        Err(_) => {
            wait_again(inner, session);
            return None;
        }
    };
    let Some(job) = job.filter(|job| job.apply_queue == ApplyQueue::Started) else {
        end_without_worker(inner, session, End::JobChanged.as_str());
        return None;
    };
    let address = job
        .board
        .as_deref()
        .zip(job.requisition_id.as_deref())
        .and_then(|(board, requisition)| form_address(board, requisition));
    // The board stopped listing it while it waited.
    let Some(address) = address else {
        end_without_worker(inner, session, "closed");
        return None;
    };
    let id = match inner.worker.start(&address).await {
        Ok(id) => id,
        // A browser is still closing.
        Err(WorkerError::Busy) => {
            wait_again(inner, session);
            return None;
        }
        Err(error) => {
            if error == WorkerError::NotReady {
                inner.walls_missing.store(true, Ordering::SeqCst);
            }
            eprintln!("fill: job {job_id} did not start: {error}");
            end_without_worker(inner, session, "browser_unavailable");
            return None;
        }
    };
    let stopped = {
        let mut list = inner.list();
        match list.of_session(session) {
            Some(entry) if entry.phase.is_active() => {
                entry.worker_id = Some(id.clone());
                false
            }
            _ => true,
        }
    };
    if stopped {
        // It was stopped while it was opening.
        let _ = inner.worker.end(&id, End::Stopped).await;
        return None;
    }
    Some((account_id, job_id, id))
}

fn phase_of(state: WorkerState) -> Phase {
    match state {
        WorkerState::Opening => Phase::Opening,
        WorkerState::Filling | WorkerState::Filled => Phase::Filling,
        WorkerState::Pausing => Phase::Pausing,
        WorkerState::Paused => Phase::Paused,
        WorkerState::NeedsYou => Phase::NeedsYou,
        WorkerState::Done => Phase::Done,
        WorkerState::TakenOver => Phase::TakenOver,
        WorkerState::Ended => Phase::Ended,
    }
}

/// Takes the worker's report into the list. False when the fill is no longer this one or has ended here.
fn take(inner: &Inner, session: u64, report: &Report) -> bool {
    let mut list = inner.list();
    let Some(entry) = list.of_session(session) else {
        return false;
    };
    if !entry.phase.is_active() {
        return false;
    }
    entry.fields.clone_from(&report.fields);
    entry.form_version = report.form_version;
    entry.form_read = report.form_read;
    entry.person_edits.clone_from(&report.person_edits);
    if !report.person_edits.is_empty() {
        entry.person_edited = true;
    }
    if let Some(share) = &report.share {
        entry.sharing = true;
        if let Some(held) = entry.share.as_mut() {
            let _ = share.connected;
            held.renewed = inner.now();
        }
    } else if entry.sharing && report.share.is_none() {
        entry.sharing = false;
    }
    let phase = phase_of(report.state);
    // Done is shown once its last picture is here.
    if phase != Phase::Done && phase != Phase::Ended && phase != Phase::TakenOver {
        entry.phase = phase;
        entry.reason = report.reason.map(|reason| reason.as_str());
    }
    true
}

/// The loop's view of its fill in the list.
struct Watched<'a> {
    inner: &'a Arc<Inner>,
    session: u64,
}

impl Watch for Watched<'_> {
    fn wanted(&self) -> bool {
        !self.inner.stopping.load(Ordering::SeqCst)
            && self
                .inner
                .list()
                .of_session(self.session)
                .is_some_and(|entry| {
                    entry.phase.is_active()
                        && entry.phase != Phase::TakenOver
                        && !entry.taking
                        && !entry.sharing
                        && !entry.ask_hold
                })
    }

    fn show(&self, shown: &Shown) {
        if let Some(entry) = self.inner.list().of_session(self.session)
            && entry.phase.is_active()
        {
            entry.shown = shown.clone();
        }
    }
}

/// Follows one open fill: answers each reading through the loop, keeps the limits, and takes the result.
async fn follow(inner: &Arc<Inner>, session: u64, account_id: i64, job_id: i64, id: &str) {
    let started = inner.now();
    let mut planned = 0;
    let mut looped = Loop::new(
        job_id,
        account_id,
        inner.timing.letter_wait,
        inner.timing.poll,
    );
    let watch = Watched { inner, session };
    let mut parked_since = None;
    let mut parked_for = Duration::ZERO;
    let mut heard = started;
    let mut pending: Option<(u32, Next)> = None;
    loop {
        tokio::time::sleep(inner.timing.poll).await;
        if inner.stopping.load(Ordering::SeqCst) {
            return;
        }
        let current = inner
            .list()
            .of_session(session)
            .map(|e| (e.phase, e.taking));
        let Some((phase, taking)) = current else {
            return;
        };
        // A take-over ends the loop for good.
        if !phase.is_active() || phase == Phase::TakenOver {
            return;
        }
        if taking {
            continue;
        }
        let sharing = inner
            .list()
            .of_session(session)
            .is_some_and(|entry| entry.sharing || entry.ask_hold);
        if sharing {
            continue;
        }
        let now = inner.now();
        // The time a fill waits for you is not time it works.
        let waited = parked_since.map_or(Duration::ZERO, |since| now.saturating_sub(since));
        if now
            .saturating_sub(started)
            .saturating_sub(parked_for + waited)
            >= inner.timing.limit
        {
            finish(inner, session, End::TimeLimit);
            return;
        }
        let report = match inner.worker.report(id).await {
            Ok(report) => report,
            Err(error) => {
                // A worker that restarted has forgotten the fill.
                if error == WorkerError::Missing {
                    end_without_worker(inner, session, "restarted");
                    return;
                }
                // A silent one may still be typing, so it is told to end the fill.
                if now.saturating_sub(heard) >= inner.timing.silent {
                    finish_as(inner, session, "restarted", End::Stopped);
                    return;
                }
                continue;
            }
        };
        heard = now;
        if !take(inner, session, &report) {
            return;
        }
        match report.state {
            WorkerState::Done | WorkerState::Ended => {
                keep_picture(inner, session, id).await;
                let mut list = inner.list();
                let Some(entry) = list.of_session(session) else {
                    return;
                };
                if !entry.phase.is_active() {
                    return;
                }
                entry.phase = phase_of(report.state);
                entry.reason = report.reason.map(|reason| reason.as_str());
                if entry.phase == Phase::Done {
                    entry.held_since = Some((inner.now(), now_ms()));
                } else {
                    entry.held_since = None;
                }
                drop(list);
                inner.wake.notify_one();
                return;
            }
            WorkerState::NeedsYou | WorkerState::Paused => {
                let since = *parked_since.get_or_insert(now);
                if let Some(entry) = inner.list().of_session(session) {
                    entry.held_since.get_or_insert((since, now_ms()));
                }
                if now.saturating_sub(since) >= inner.timing.parked {
                    finish(inner, session, End::Parked);
                    return;
                }
            }
            // Taken over while this report was read: the take-over follows it from here.
            WorkerState::TakenOver => return,
            _ => {
                if let Some(since) = parked_since.take() {
                    parked_for += now.saturating_sub(since);
                }
                if let Some(entry) = inner.list().of_session(session) {
                    entry.held_since = None;
                }
            }
        }
        let readable = matches!(report.state, WorkerState::Opening | WorkerState::Filled);
        if readable && report.form_version > planned {
            // A plan or finish that did not reach the worker is sent again for the same version, not read again: the
            // reading already took its values and checks, so a second one would plan nothing.
            let (version, next) = match pending.take() {
                Some((version, next)) if version == report.form_version => (version, next),
                _ => {
                    let first = report.state == WorkerState::Opening;
                    if let Some(entry) = inner.list().of_session(session) {
                        looped.keep_person_edits(&entry.person_edits);
                    }
                    let next = looped
                        .read(&inner.store, &inner.helpers, &watch, &report.fields, first)
                        .await;
                    // A model call may have taken long: the worker was not silent.
                    heard = inner.now();
                    let next = match next {
                        Ok(next) => next,
                        Err(_) => {
                            eprintln!("fill: job {job_id} could not be read from the store");
                            continue;
                        }
                    };
                    (report.form_version, next)
                }
            };
            if !watch.wanted() {
                // While a take-over is saved, the answer is thrown away; if it fails, the form is read again.
                let taking = inner.list().of_session(session).is_some_and(|e| e.taking);
                if taking {
                    continue;
                }
                return;
            }
            let sent = match &next {
                Next::Stopped => return,
                Next::Plan(plan) => inner.worker.plan(id, version, plan).await,
                Next::Finish => inner.worker.control(id, Action::Finish).await.map(|_| ()),
            };
            match sent {
                Ok(()) | Err(WorkerError::AlreadyPlanned) => planned = version,
                Err(error) => {
                    eprintln!("fill: job {job_id} was not planned: {error}");
                    pending = Some((version, next));
                }
            }
        }
    }
}

struct Shared {
    store: Store,
    access: Arc<Access>,
}

pub(crate) fn routes(store: Store, access: Arc<Access>) -> axum::Router {
    axum::Router::new()
        .route("/api/fills", get(list_fills))
        .route("/api/jobs/{id}/fill", get(read_fill).post(fill_again))
        .route("/api/jobs/{id}/fill/frame", get(frame))
        .route("/api/jobs/{id}/fill/control", post(control))
        .route("/api/jobs/{id}/fill/answers", post(fill_answers))
        .route("/api/jobs/{id}/fill/matches", post(fill_matches))
        .with_state(Arc::new(Shared { store, access }))
}

fn filling_of(extension: Option<Extension<Filling>>) -> Filling {
    extension
        .map(|Extension(filling)| filling)
        .unwrap_or_default()
}

fn job_id(path: Result<Path<String>, PathRejection>) -> Option<i64> {
    path.ok().and_then(|Path(text)| canonical_id(&text))
}

fn started(ms: i64) -> String {
    rfc3339(ms).unwrap_or_default()
}

fn label(text: &str) -> String {
    text.chars().take(MAX_LABEL_CHARS).collect()
}

fn kind_str(kind: Kind) -> &'static str {
    match kind {
        Kind::Text => "text",
        Kind::Email => "email",
        Kind::Tel => "tel",
        Kind::Url => "url",
        Kind::LongText => "long_text",
        Kind::Choice => "choice",
        Kind::File => "file",
        Kind::Other => "other",
    }
}

fn control_str(control: FieldControl) -> &'static str {
    match control {
        FieldControl::Input => "input",
        FieldControl::Textarea => "textarea",
        FieldControl::Select => "select",
        FieldControl::Radio => "radio",
        FieldControl::Checkbox => "checkbox",
        FieldControl::Combobox => "combobox",
        FieldControl::File => "file",
    }
}

fn search_note(note: Option<Note>) -> bool {
    matches!(
        note,
        Some(
            Note::NoMatch
                | Note::SeveralMatches
                | Note::NoResultInTime
                | Note::School
                | Note::SchoolSeveral
        )
    )
}

fn is_search(field: &Field) -> bool {
    search_note(field.note) || (field.control == FieldControl::Combobox && field.options.is_empty())
}

async fn list_fills(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    filling: Option<Extension<Filling>>,
) -> Response {
    let filling = filling_of(filling);
    let Ok(mut asked) = shared.store.asked_jobs(owner.account_id).await else {
        return internal("the fills");
    };
    let asking: HashSet<i64> = asked.iter().map(|job| job.id).collect();
    let mut fills = Vec::new();
    if let Some(inner) = &filling.0 {
        let now = inner.now();
        let list = inner.list();
        for entry in list.entries.iter().rev() {
            if entry.account_id != owner.account_id {
                continue;
            }
            let filled = entry
                .fields
                .iter()
                .filter(|f| matches!(f.status, Status::Filled | Status::AlreadyThere))
                .count();
            let total = entry
                .fields
                .iter()
                .filter(|f| f.status != Status::LeftForYou)
                .count();
            let failed: Vec<Value> = entry
                .fields
                .iter()
                .filter_map(|field| {
                    let reason = entry.shown.fields.get(&field.key)?.reason.as_ref()?;
                    Some(json!({ "label": label(&field.label), "reason": reason }))
                })
                .collect();
            asked.retain(|job| job.id != entry.job_id);
            fills.push(json!({
                "jobId": entry.job_id.to_string(),
                "question": asking.contains(&entry.job_id),
                "connected": entry.take.as_ref().is_some_and(|take| {
                    entry.phase == Phase::TakenOver && take.is_connected(now, inner.timing.connected)
                }),
                "company": entry.company,
                "title": entry.title,
                "state": entry.phase.as_str(),
                "reason": entry.reason,
                "position": list.position(entry.session),
                "filled": filled,
                "total": total,
                "startedAt": started(entry.started_at_ms),
                "step": step_of(entry),
                "round": entry.shown.round.max(1),
                "verdict": verdict_of(entry),
                "problem": problem_of(entry),
                "failed": failed,
            }));
        }
    }
    // A question whose fill the list no longer holds, after a restart or a day, is still asked.
    for job in asked {
        fills.push(json!({
            "jobId": job.id.to_string(),
            "question": true,
            "connected": false,
            "company": job.company,
            "title": job.title,
            "state": Phase::Ended.as_str(),
            "reason": "restarted",
            "position": null,
            "filled": 0,
            "total": 0,
            "startedAt": started(job.taken_over_at_ms),
            "step": null,
            "round": 1,
            "verdict": null,
            "problem": null,
            "failed": [],
        }));
    }
    json_response(StatusCode::OK, &json!({ "fills": fills }))
}

/// The loop's step, while the fill is open.
fn step_of(entry: &Entry) -> Option<&'static str> {
    entry
        .shown
        .step
        .filter(|_| entry.phase.is_active())
        .map(Step::as_str)
}

/// The verdict, once the fill is done.
fn verdict_of(entry: &Entry) -> Option<&'static str> {
    let approved = entry
        .shown
        .approved
        .filter(|_| entry.phase == Phase::Done)?;
    Some(if entry.person_edited && approved {
        "complete"
    } else if approved {
        "approved"
    } else {
        "needs_you"
    })
}

fn problem_of(entry: &Entry) -> Option<&'static str> {
    entry
        .shown
        .problem
        .filter(|_| verdict_of(entry).is_some())
        .map(|problem| problem.as_str())
}

/// The job page's view of its fill.
pub(crate) fn fill_json(
    filling: &Filling,
    offered: Offer,
    job: &FillJob,
    account_id: i64,
    job_id: i64,
) -> Value {
    let session = filling.0.as_ref().and_then(|inner| {
        let now = inner.now();
        let mut list = inner.list();
        list.of_job(account_id, job_id).map(|entry| {
            let shown = matches!(entry.phase, Phase::NeedsYou | Phase::Ended);
            let fields: Vec<Value> = entry
                .fields
                .iter()
                .map(|field| {
                    let info = entry.shown.fields.get(&field.key);
                    let note = info.and_then(|info| info.note).or(field.note);
                    json!({
                        "label": label(&field.label),
                        "required": field.required,
                        "status": field.status.as_str(),
                        "note": note.map(Note::as_str),
                        "source": if entry.person_edits.iter().any(|key| key == &field.key) {
                            Some("you")
                        } else {
                            info.map(|info| info.source.as_str())
                        },
                        "answer": if entry.person_edits.iter().any(|key| key == &field.key) {
                            None
                        } else {
                            info.and_then(|info| info.answer.as_deref())
                        },
                        "round": info.map(|info| info.round),
                        "reason": info.and_then(|info| info.reason.as_deref()),
                        "key": field.key,
                        "kind": kind_str(field.kind),
                        "control": control_str(field.control),
                        "options": field.options,
                        "maxLength": field.max_length,
                        "multiple": field.multiple,
                    })
                })
                .collect();
            json!({
                "id": format!("{}-{}", entry.started_at_ms, entry.session),
                "state": entry.phase.as_str(),
                "reason": entry.reason.filter(|_| shown),
                "startedAt": started(entry.started_at_ms),
                "step": step_of(entry),
                "round": entry.shown.round.max(1),
                "verdict": verdict_of(entry),
                "problem": problem_of(entry),
                "fields": fields,
                "canTakeOver": entry.can_be_taken(),
                "heldUntil": held_until(inner, entry, now),
                "takeOver": entry.take.as_ref().map(|take| take.json(now, &inner.timing)),
                "formVersion": entry.form_version,
                "formRead": entry.form_read,
                "canShare": entry.can_share(),
                "share": entry.share.as_ref().map(|share| share.json(now, &inner.timing)),
                "personEdited": entry.person_edited,
                "delegated": entry.delegated.as_ref().map(|hold| json!({
                    "asking": hold.asking,
                    "finish": hold.finish,
                    "unsent": hold.unsent,
                })),
            })
        })
    });
    let host = (job.platform == "greenhouse").then_some(FORM_HOST);
    json!({ "offer": offered.as_str(), "host": host, "session": session })
}

/// Until when the browser is held: from the moment it started waiting for you, or, once taken over, from the last
/// renewal of your page.
fn held_until(inner: &Inner, entry: &Entry, now: Duration) -> Option<String> {
    entry.worker_id.as_ref()?;
    if !entry.phase.is_active() && !entry.holds_finished() {
        return None;
    }
    let (from, limit) = match (&entry.take, entry.held_since) {
        (Some(take), _) => (take.renewed, inner.timing.away),
        (None, Some((since, _))) => (since, inner.timing.parked),
        (None, None) => return None,
    };
    let left = limit.saturating_sub(now.saturating_sub(from));
    rfc3339(now_ms().saturating_add(i64::try_from(left.as_millis()).unwrap_or(i64::MAX)))
}

/// The job's offer, or the answer that says why it cannot be read.
async fn offered(
    shared: &Shared,
    filling: &Filling,
    owner: &Owner,
    id: i64,
) -> Result<(Offer, FillJob), Response> {
    match filling.offer_for(&shared.store, owner, id).await {
        Ok(Some(found)) => Ok(found),
        Ok(None) => Err(not_found()),
        Err(_) => Err(internal("the fill")),
    }
}

async fn read_fill(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    filling: Option<Extension<Filling>>,
    path: Result<Path<String>, PathRejection>,
) -> Response {
    let filling = filling_of(filling);
    let Some(id) = job_id(path) else {
        return not_found();
    };
    match offered(&shared, &filling, &owner, id).await {
        Ok((offer, job)) => json_response(
            StatusCode::OK,
            &fill_json(&filling, offer, &job, owner.account_id, id),
        ),
        Err(answer) => answer,
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {}

fn unavailable() -> Response {
    refusal(
        StatusCode::SERVICE_UNAVAILABLE,
        "fill_unavailable",
        "Filling did not answer. Try again in a moment.",
    )
}

fn changed() -> Response {
    refusal(
        StatusCode::CONFLICT,
        "fill_changed",
        "This fill has moved on. The page shows where it is now.",
    )
}

/// Fill again: a new fill for a job that can be filled, or the one that is already waiting or open.
async fn fill_again(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    filling: Option<Extension<Filling>>,
    path: Result<Path<String>, PathRejection>,
    request: Request,
) -> Response {
    if let Err(refused) = accept::<Empty>(&shared.access, request, LIMIT).await {
        return refused;
    }
    let filling = filling_of(filling);
    let Some(id) = job_id(path) else {
        return not_found();
    };
    let (offer, job) = match offered(&shared, &filling, &owner, id).await {
        Ok(found) => found,
        Err(answer) => return answer,
    };
    if job.maybe_submitted
        || matches!(
            job.stage,
            axoflow_pipeline::stage::Stage::Submitting
                | axoflow_pipeline::stage::Stage::WaitingCode
                | axoflow_pipeline::stage::Stage::Submitted
                | axoflow_pipeline::stage::Stage::Confirmed
        )
    {
        return refusal(
            StatusCode::CONFLICT,
            "fill_not_offered",
            "This job can't be filled now.",
        );
    }
    let held = filling.0.as_ref().is_some_and(|inner| {
        inner
            .list()
            .of_job(owner.account_id, id)
            .is_some_and(|e| e.phase.is_active() || e.holds_finished())
    });
    if !held {
        let Some(inner) = filling.0.as_ref().filter(|_| offer == Offer::CanStart) else {
            return refusal(
                StatusCode::CONFLICT,
                "fill_not_offered",
                "This job can't be filled now.",
            );
        };
        if inner.worker.health().await.is_err() {
            return unavailable();
        }
        filling.add(owner.account_id, id, job.clone());
    }
    json_response(
        StatusCode::OK,
        &fill_json(&filling, offer, &job, owner.account_id, id),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Control {
    action: Wanted,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Wanted {
    Pause,
    Continue,
    CarryOn,
    Stop,
}

async fn control(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    filling: Option<Extension<Filling>>,
    path: Result<Path<String>, PathRejection>,
    request: Request,
) -> Response {
    let wanted = match accept::<Control>(&shared.access, request, LIMIT).await {
        Ok(body) => match body.action {
            Wanted::Pause => Action::Pause,
            Wanted::Continue => Action::Continue,
            Wanted::CarryOn => Action::CarryOn,
            Wanted::Stop => Action::Stop,
        },
        Err(refused) => return refused,
    };
    let filling = filling_of(filling);
    let Some(id) = job_id(path) else {
        return not_found();
    };
    let (offer, job) = match offered(&shared, &filling, &owner, id).await {
        Ok(found) => found,
        Err(answer) => return answer,
    };
    let Some(inner) = &filling.0 else {
        return changed();
    };
    let found = inner.list().of_job(owner.account_id, id).map(|e| {
        // There is nothing to pause while the form is read, written or checked.
        let waits = wanted == Action::Pause && step_of(e).is_some_and(|step| step != "filling");
        (e.session, e.phase, e.worker_id.clone(), waits)
    });
    let Some((session, phase, worker_id, _)) = found.filter(|(_, phase, _, waits)| {
        !waits && (phase.allows(wanted) || (wanted == Action::Stop && *phase == Phase::Done))
    }) else {
        return changed();
    };
    if wanted == Action::Stop {
        // A finished fill has no more work to stop, but Stop closes the browser it holds.
        if phase == Phase::Done {
            drop_or_end(inner, session, phase, End::Stopped);
        } else {
            finish(inner, session, End::Stopped);
        }
    } else {
        let Some(worker_id) = worker_id.filter(|_| phase != Phase::Waiting) else {
            return changed();
        };
        match inner.worker.control(&worker_id, wanted).await {
            Ok(report) => {
                take(inner, session, &report);
            }
            Err(WorkerError::State | WorkerError::Missing) => return changed(),
            Err(_) => return unavailable(),
        }
    }
    json_response(
        StatusCode::OK,
        &fill_json(&filling, offer, &job, owner.account_id, id),
    )
}

/// The number after `after=`, or zero.
fn after_of(uri: &Uri) -> Option<u64> {
    match uri.query() {
        None => Some(0),
        Some(query) => query
            .strip_prefix("after=")
            .filter(|text| text.bytes().all(|byte| byte.is_ascii_digit()))
            .and_then(|text| text.parse().ok()),
    }
}

fn picture_answer(picture: Option<Picture>) -> Response {
    let cache = (header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    let sniff = (
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    match picture {
        None => (StatusCode::NO_CONTENT, [cache, sniff]).into_response(),
        Some(picture) => (
            StatusCode::OK,
            [
                cache,
                sniff,
                (header::CONTENT_TYPE, HeaderValue::from_static("image/jpeg")),
                (
                    header::HeaderName::from_static("axoflow-frame"),
                    HeaderValue::from(picture.number),
                ),
            ],
            picture.jpeg,
        )
            .into_response(),
    }
}

async fn frame(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    filling: Option<Extension<Filling>>,
    path: Result<Path<String>, PathRejection>,
    uri: Uri,
) -> Response {
    let filling = filling_of(filling);
    let Some(id) = job_id(path) else {
        return not_found();
    };
    let Some(after) = after_of(&uri) else {
        return refusal(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "The request is not valid.",
        );
    };
    match shared.store.fill_job(owner.account_id, id).await {
        Ok(Some(_)) => {}
        Ok(None) => return not_found(),
        Err(_) => return internal("the picture"),
    }
    let found = filling.0.as_ref().and_then(|inner| {
        let mut list = inner.list();
        list.of_job(owner.account_id, id).map(|e| {
            let live = e.worker_id.clone().filter(|_| e.phase.is_active());
            let kept = e.picture.clone().filter(|picture| picture.number > after);
            (Arc::clone(inner), live, kept)
        })
    });
    let Some((inner, live, kept)) = found else {
        return not_found();
    };
    if let Some(worker_id) = live
        && let Ok(picture) = inner.worker.frame(&worker_id, after).await
    {
        return picture_answer(picture);
    }
    picture_answer(kept)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AnswersBody {
    #[serde(rename = "formVersion")]
    form_version: u32,
    answers: Vec<AnswerItem>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AnswerItem {
    key: String,
    value: Option<String>,
    choose: Option<Vec<String>>,
    picked: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MatchesBody {
    #[serde(rename = "formVersion")]
    form_version: u32,
    key: String,
    query: String,
}

/// The body of Show matches: a key and a query.
const MATCHES_LIMIT: usize = 4 * 1024;

fn person_may_fill(field: &Field, shown: &Shown) -> bool {
    if field.note == Some(Note::NotNeeded)
        || field.kind == Kind::File
        || field.control == FieldControl::File
        || is_search(field)
    {
        return false;
    }
    let failed = shown
        .fields
        .get(&field.key)
        .is_some_and(|info| info.reason.is_some());
    matches!(
        field.status,
        Status::LeftForYou | Status::CouldNotFill | Status::Waiting
    ) || (matches!(field.status, Status::Filled | Status::AlreadyThere) && failed)
}

fn words_of(item: &AnswerItem) -> Option<String> {
    if let Some(value) = &item.value {
        return Some(value.clone());
    }
    if let Some(picked) = &item.picked {
        return Some(picked.clone());
    }
    item.choose.as_ref().map(|choose| choose.join(", "))
}

fn person_may_pick(field: &Field, shown: &Shown) -> bool {
    is_search(field) && person_left(field, shown)
}

fn person_left(field: &Field, shown: &Shown) -> bool {
    if field.note == Some(Note::NotNeeded)
        || field.kind == Kind::File
        || field.control == FieldControl::File
    {
        return false;
    }
    let failed = shown
        .fields
        .get(&field.key)
        .is_some_and(|info| info.reason.is_some());
    matches!(
        field.status,
        Status::LeftForYou | Status::CouldNotFill | Status::Waiting
    ) || (matches!(field.status, Status::Filled | Status::AlreadyThere) && failed)
}

/// Puts the person's missing answers into a held finished form. Nothing typed is stored or logged.
async fn fill_answers(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    filling: Option<Extension<Filling>>,
    path: Result<Path<String>, PathRejection>,
    request: Request,
) -> Response {
    let body = match accept::<AnswersBody>(&shared.access, request, ANSWERS_LIMIT).await {
        Ok(body) => body,
        Err(refused) => return refused,
    };
    if body.answers.is_empty() {
        return refusal(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "The request is not valid.",
        );
    }
    let filling = filling_of(filling);
    let Some(id) = job_id(path) else {
        return not_found();
    };
    let (offer, job) = match offered(&shared, &filling, &owner, id).await {
        Ok(found) => found,
        Err(answer) => return answer,
    };
    let Some(inner) = &filling.0 else {
        return changed();
    };
    let prepared = {
        let mut list = inner.list();
        let Some(entry) = list.of_job(owner.account_id, id) else {
            return changed();
        };
        if entry.phase != Phase::Done
            || entry.take.is_some()
            || entry.taking
            || entry.answering
            || entry.sharing
            || entry.ask_hold
            || entry.worker_id.is_none()
            || entry.form_version != body.form_version
        {
            return changed();
        }
        let mut values = Vec::new();
        let mut seen = HashSet::new();
        for item in &body.answers {
            if !seen.insert(item.key.clone()) {
                return refusal(
                    StatusCode::BAD_REQUEST,
                    "invalid_request",
                    "The request is not valid.",
                );
            }
            let Some(field) = entry.fields.iter().find(|field| field.key == item.key) else {
                return refusal(
                    StatusCode::BAD_REQUEST,
                    "invalid_request",
                    "The request is not valid.",
                );
            };
            match (&item.value, &item.choose, &item.picked) {
                (Some(value), None, None) => {
                    if !person_may_fill(field, &entry.shown) {
                        return refusal(
                            StatusCode::BAD_REQUEST,
                            "invalid_request",
                            "The request is not valid.",
                        );
                    }
                    if field.kind == Kind::Choice
                        || field.control == FieldControl::Select
                        || field.control == FieldControl::Radio
                        || field.control == FieldControl::Checkbox
                        || (field.control == FieldControl::Combobox && !field.options.is_empty())
                    {
                        return refusal(
                            StatusCode::BAD_REQUEST,
                            "invalid_request",
                            "The request is not valid.",
                        );
                    }
                    if value.is_empty()
                        || field
                            .max_length
                            .is_some_and(|max| value.chars().count() > max)
                    {
                        return refusal(
                            StatusCode::BAD_REQUEST,
                            "invalid_request",
                            "The request is not valid.",
                        );
                    }
                    let compare = if field.kind == Kind::Tel {
                        Compare::Digits
                    } else {
                        Compare::Exact
                    };
                    values.push(PersonValue::Text {
                        key: item.key.clone(),
                        value: value.clone(),
                        compare,
                    });
                }
                (None, Some(choose), None) => {
                    if !person_may_fill(field, &entry.shown) {
                        return refusal(
                            StatusCode::BAD_REQUEST,
                            "invalid_request",
                            "The request is not valid.",
                        );
                    }
                    if choose.is_empty()
                        || choose
                            .iter()
                            .any(|text| !field.options.iter().any(|option| option == text))
                        || (!field.multiple && choose.len() != 1)
                    {
                        return refusal(
                            StatusCode::BAD_REQUEST,
                            "invalid_request",
                            "The request is not valid.",
                        );
                    }
                    values.push(PersonValue::Choose {
                        key: item.key.clone(),
                        choose: choose.clone(),
                    });
                }
                (None, None, Some(picked)) => {
                    if !person_may_pick(field, &entry.shown) || picked.is_empty() {
                        return refusal(
                            StatusCode::BAD_REQUEST,
                            "invalid_request",
                            "The request is not valid.",
                        );
                    }
                    let Some((query, options)) = entry.last_matches.get(&item.key) else {
                        return refusal(
                            StatusCode::BAD_REQUEST,
                            "invalid_request",
                            "The request is not valid.",
                        );
                    };
                    if !options.iter().any(|option| option == picked) {
                        return refusal(
                            StatusCode::BAD_REQUEST,
                            "invalid_request",
                            "The request is not valid.",
                        );
                    }
                    values.push(PersonValue::Pick {
                        key: item.key.clone(),
                        query: query.clone(),
                        text: picked.clone(),
                    });
                }
                _ => {
                    return refusal(
                        StatusCode::BAD_REQUEST,
                        "invalid_request",
                        "The request is not valid.",
                    );
                }
            }
        }
        entry.answering = true;
        (entry.session, entry.worker_id.clone(), values, body.answers)
    };
    let (session, worker_id, values, answers) = prepared;
    let Some(worker_id) = worker_id else {
        if let Some(entry) = inner.list().of_session(session) {
            entry.answering = false;
        }
        return changed();
    };
    let outcome = inner
        .worker
        .person_fill(&worker_id, body.form_version, &values)
        .await;
    match outcome {
        Ok(report) => {
            if let Some(entry) = inner.list().of_session(session) {
                entry.fields.clone_from(&report.fields);
                entry.form_version = report.form_version;
                entry.last_matches.clear();
                match report.state {
                    WorkerState::NeedsYou => {
                        entry.phase = Phase::NeedsYou;
                        entry.reason = report.reason.map(|reason| reason.as_str());
                    }
                    WorkerState::Ended => {
                        entry.phase = Phase::Ended;
                        entry.reason = report.reason.map(|reason| reason.as_str());
                        entry.held_since = None;
                        entry.worker_id = None;
                    }
                    _ => {}
                }
                let round = entry.shown.round.max(1);
                for item in &answers {
                    if let Some(field) = entry.fields.iter().find(|field| field.key == item.key)
                        && matches!(field.status, Status::Filled | Status::AlreadyThere)
                    {
                        entry.shown.fields.insert(
                            item.key.clone(),
                            Info {
                                source: Source::You,
                                answer: words_of(item),
                                round,
                                reason: None,
                                note: field.note,
                            },
                        );
                    } else if let Some(field) =
                        entry.fields.iter().find(|field| field.key == item.key)
                        && matches!(field.status, Status::Filled | Status::AlreadyThere)
                        && let Some(info) = entry.shown.fields.get_mut(&item.key)
                    {
                        info.reason = None;
                    }
                }
                for field in &entry.fields {
                    entry.shown.fields.entry(field.key.clone()).or_insert(Info {
                        source: Source::You,
                        answer: None,
                        round,
                        reason: None,
                        note: field.note,
                    });
                }
                entry.answering = false;
            }
            keep_picture(inner, session, &worker_id).await;
        }
        Err(
            WorkerError::FormChanged
            | WorkerError::Busy
            | WorkerError::State
            | WorkerError::Missing,
        ) => {
            if let Some(entry) = inner.list().of_session(session) {
                entry.answering = false;
            }
            return changed();
        }
        Err(_) => {
            if let Some(entry) = inner.list().of_session(session) {
                entry.answering = false;
            }
            return unavailable();
        }
    }
    json_response(
        StatusCode::OK,
        &fill_json(&filling, offer, &job, owner.account_id, id),
    )
}

/// Types a query into a held search box and returns the option texts. Nothing typed is stored or logged.
async fn fill_matches(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    filling: Option<Extension<Filling>>,
    path: Result<Path<String>, PathRejection>,
    request: Request,
) -> Response {
    let body = match accept::<MatchesBody>(&shared.access, request, MATCHES_LIMIT).await {
        Ok(body) => body,
        Err(refused) => return refused,
    };
    if body.key.is_empty() || body.query.is_empty() || body.query.chars().count() > 200 {
        return refusal(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "The request is not valid.",
        );
    }
    let filling = filling_of(filling);
    let Some(id) = job_id(path) else {
        return not_found();
    };
    match offered(&shared, &filling, &owner, id).await {
        Ok(_) => {}
        Err(answer) => return answer,
    }
    let Some(inner) = &filling.0 else {
        return changed();
    };
    let prepared = {
        let mut list = inner.list();
        let Some(entry) = list.of_job(owner.account_id, id) else {
            return changed();
        };
        if entry.phase != Phase::Done
            || entry.take.is_some()
            || entry.taking
            || entry.answering
            || entry.sharing
            || entry.ask_hold
            || entry.worker_id.is_none()
            || entry.form_version != body.form_version
        {
            return changed();
        }
        let Some(field) = entry.fields.iter().find(|field| field.key == body.key) else {
            return refusal(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                "The request is not valid.",
            );
        };
        if !person_may_pick(field, &entry.shown) {
            return refusal(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                "The request is not valid.",
            );
        }
        entry.answering = true;
        (entry.session, entry.worker_id.clone())
    };
    let (session, worker_id) = prepared;
    let Some(worker_id) = worker_id else {
        if let Some(entry) = inner.list().of_session(session) {
            entry.answering = false;
        }
        return changed();
    };
    let outcome = inner
        .worker
        .person_matches(&worker_id, body.form_version, &body.key, &body.query)
        .await;
    match outcome {
        Ok(listed) => {
            if let Some(entry) = inner.list().of_session(session) {
                entry.last_matches.insert(
                    body.key.clone(),
                    (body.query.clone(), listed.options.clone()),
                );
                entry.answering = false;
            }
            keep_picture(inner, session, &worker_id).await;
            json_response(
                StatusCode::OK,
                &json!({
                    "options": listed.options,
                    "reason": listed.reason,
                }),
            )
        }
        Err(
            WorkerError::FormChanged
            | WorkerError::Busy
            | WorkerError::State
            | WorkerError::Missing,
        ) => {
            if let Some(entry) = inner.list().of_session(session) {
                entry.answering = false;
            }
            changed()
        }
        Err(_) => {
            if let Some(entry) = inner.list().of_session(session) {
                entry.answering = false;
            }
            unavailable()
        }
    }
}
