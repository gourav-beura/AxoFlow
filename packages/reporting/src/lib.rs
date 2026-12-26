//! The adapter for error and usage reports: errors go to GlitchTip and page views to Umami
//! (docs/adr/0057-reporting-through-the-backend.md). Each service that is set up has its own sender thread and a queue
//! of 64, so one that is down does not delay the other. Queueing never waits, and what cannot be sent is lost.
//!
//! A message holds only closed values and checked names: never an error's text, an address a person opened, an account or
//! anything they typed. No log line or `Debug` output holds a key, an ID or an address.

mod address;
mod glitchtip;
mod umami;

use std::cell::Cell;
use std::collections::HashMap;
use std::sync::mpsc::{Receiver, SyncSender, sync_channel};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub use glitchtip::Dsn;
pub use umami::Umami;

/// The most reports that wait for one service.
pub const QUEUE_LIMIT: usize = 64;
/// How long one send may take in all.
pub const SEND_LIMIT: Duration = Duration::from_secs(5);
/// How long the same error is not sent again.
pub const REPEAT_AFTER: Duration = Duration::from_secs(600);
/// The most errors remembered.
pub const MEMORY_LIMIT: usize = 256;
/// The most of those that are browser errors. A signed-in browser can make up as many different errors as it likes, so
/// the rest of the memory is kept for the backend's own.
pub const BROWSER_LIMIT: usize = 128;
/// The most of an answer that is read.
const ANSWER_LIMIT: u64 = 64 * 1024;

thread_local! {
    /// Set while this thread is inside a report, so that a panic there is not reported again, without end.
    static REPORTING: Cell<bool> = const { Cell::new(false) };
}

/// Marks this thread as inside a report until it is dropped.
struct Inside;

impl Inside {
    /// None when the thread is inside one already.
    fn enter() -> Option<Inside> {
        if REPORTING.replace(true) {
            None
        } else {
            Some(Inside)
        }
    }
}

impl Drop for Inside {
    fn drop(&mut self) {
        REPORTING.set(false);
    }
}

/// A page of the dashboard. Nothing else about an address is reported.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Page {
    Home,
    Jobs,
    Job,
    Profile,
    Other,
}

impl Page {
    fn name(self) -> &'static str {
        match self {
            Page::Home => "home",
            Page::Jobs => "jobs",
            Page::Job => "job",
            Page::Profile => "profile",
            Page::Other => "other",
        }
    }

    fn path(self) -> &'static str {
        match self {
            Page::Home => "/",
            Page::Jobs => "/jobs",
            Page::Job => "/job",
            Page::Profile => "/profile",
            Page::Other => "/other",
        }
    }

    fn title(self) -> &'static str {
        match self {
            Page::Home => "Home",
            Page::Jobs => "Jobs",
            Page::Job => "Job",
            Page::Profile => "Profile",
            Page::Other => "Other",
        }
    }
}

/// The kind of a browser error. Its message is never taken.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
pub enum ErrorName {
    Error,
    TypeError,
    RangeError,
    ReferenceError,
    SyntaxError,
    URIError,
    EvalError,
    AggregateError,
    DOMException,
    Other,
}

impl ErrorName {
    fn name(self) -> &'static str {
        match self {
            ErrorName::Error => "Error",
            ErrorName::TypeError => "TypeError",
            ErrorName::RangeError => "RangeError",
            ErrorName::ReferenceError => "ReferenceError",
            ErrorName::SyntaxError => "SyntaxError",
            ErrorName::URIError => "URIError",
            ErrorName::EvalError => "EvalError",
            ErrorName::AggregateError => "AggregateError",
            ErrorName::DOMException => "DOMException",
            ErrorName::Other => "Other",
        }
    }
}

/// A request's method.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    Get,
    Head,
    Post,
    Put,
    Patch,
    Delete,
    Options,
    Other,
}

impl Method {
    fn name(self) -> &'static str {
        match self {
            Method::Get => "GET",
            Method::Head => "HEAD",
            Method::Post => "POST",
            Method::Put => "PUT",
            Method::Patch => "PATCH",
            Method::Delete => "DELETE",
            Method::Options => "OPTIONS",
            Method::Other => "OTHER",
        }
    }
}

/// One place in a script of the dashboard: the file's name, without a folder, the line and the position in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    file: String,
    line: u32,
    position: u32,
}

/// The largest line or position taken.
const MAX_PLACE: u32 = 10_000_000;

impl Frame {
    /// None unless the file is a script's name of letters, digits, `_`, `.` and `-`, and both numbers are 1 to
    /// 10,000,000.
    pub fn new(file: &str, line: u32, position: u32) -> Option<Frame> {
        let stem = file
            .strip_suffix(".js")
            .or_else(|| file.strip_suffix(".mjs"))?;
        let named = (1..=80).contains(&stem.len())
            && stem
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b'-'));
        let placed = [line, position]
            .iter()
            .all(|number| (1..=MAX_PLACE).contains(number));
        (named && placed).then(|| Frame {
            file: file.to_string(),
            line,
            position,
        })
    }
}

/// What failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Fault {
    /// A dashboard answer of 500 to 599. `route` is the route's pattern, never the real path.
    Answer {
        method: Method,
        status: u16,
        route: Option<String>,
    },
    /// The sweep of the leases that ran out failed.
    LeaseSweep,
    /// The pull of the company boards stopped.
    JobPull,
    /// Match scoring could not go on: the database, the API, a lost batch or its results. No text.
    JobScoring,
    /// Writing or checking a cover letter could not go on: the database or the API. No text.
    LetterWriting,
    /// A panic: the source file and line, never its text.
    Panic { file: String, line: u32 },
    /// An error in the browser, the throwing frame first.
    Browser {
        page: Page,
        name: ErrorName,
        frames: Vec<Frame>,
    },
}

/// One frame as GlitchTip gets it.
struct Place {
    file: String,
    line: u32,
    position: Option<u32>,
}

/// One error, ready to be written.
pub(crate) struct Event {
    id: String,
    timestamp: f64,
    platform: &'static str,
    release: Option<String>,
    transaction: String,
    kind: &'static str,
    sentence: &'static str,
    frames: Vec<Place>,
    fingerprint: [String; 3],
    source: &'static str,
}

/// The `source` of an error in the browser.
const BROWSER: &str = "dashboard";

/// A route's pattern as it may be sent: a short path of the characters a pattern holds, else `other`.
fn route_name(route: Option<&str>) -> &str {
    route
        .filter(|route| {
            route.len() <= 100
                && route.starts_with('/')
                && route.bytes().all(|byte| {
                    byte.is_ascii_alphanumeric()
                        || matches!(byte, b'/' | b'_' | b'-' | b'{' | b'}' | b'*' | b'.')
                })
        })
        .unwrap_or("other")
}

/// A source file's path as it may be sent, else `unknown`.
fn file_name(file: &str) -> &str {
    let plain = file.len() <= 200
        && file.bytes().all(|byte| {
            byte.is_ascii_alphanumeric() || matches!(byte, b'/' | b'_' | b'-' | b'.' | b'+')
        });
    if plain { file } else { "unknown" }
}

impl Event {
    fn of(fault: &Fault) -> Event {
        let mut frames = Vec::new();
        let (source, platform, kind, sentence, transaction, place) = match fault {
            Fault::Answer {
                method,
                status,
                route,
            } => {
                let transaction = format!(
                    "{} {} {status}",
                    method.name(),
                    route_name(route.as_deref())
                );
                (
                    "backend",
                    "rust",
                    "ServerError",
                    "A dashboard request failed on the server.",
                    transaction.clone(),
                    transaction,
                )
            }
            Fault::LeaseSweep => (
                "backend",
                "rust",
                "lease_sweep",
                "The lease sweep failed.",
                "lease_sweep".to_string(),
                "lease_sweep".to_string(),
            ),
            Fault::JobPull => (
                "backend",
                "rust",
                "job_pull",
                "The job pull stopped.",
                "job_pull".to_string(),
                "job_pull".to_string(),
            ),
            Fault::JobScoring => (
                "backend",
                "rust",
                "job_scoring",
                "Match scoring failed.",
                "job_scoring".to_string(),
                "job_scoring".to_string(),
            ),
            Fault::LetterWriting => (
                "backend",
                "rust",
                "letter_writing",
                "Writing a letter failed.",
                "letter_writing".to_string(),
                "letter_writing".to_string(),
            ),
            Fault::Panic { file, line } => {
                let file = file_name(file).to_string();
                let place = format!("{file}:{line}");
                frames.push(Place {
                    file,
                    line: *line,
                    position: None,
                });
                (
                    "backend",
                    "rust",
                    "panic",
                    "The backend panicked.",
                    "panic".to_string(),
                    place,
                )
            }
            Fault::Browser {
                page,
                name,
                frames: stack,
            } => {
                let place = stack.first().map_or_else(
                    || page.name().to_string(),
                    |frame| format!("{}:{}:{}", frame.file, frame.line, frame.position),
                );
                // GlitchTip wants the throwing frame last.
                frames.extend(stack.iter().rev().map(|frame| Place {
                    file: frame.file.clone(),
                    line: frame.line,
                    position: Some(frame.position),
                }));
                (
                    BROWSER,
                    "javascript",
                    name.name(),
                    "An error in the dashboard.",
                    page.name().to_string(),
                    place,
                )
            }
        };
        Event {
            id: String::new(),
            timestamp: 0.0,
            platform,
            release: None,
            transaction,
            kind,
            sentence,
            frames,
            fingerprint: [source.to_string(), kind.to_string(), place],
            source,
        }
    }

    /// The test event of the check.
    fn check() -> Event {
        Event {
            id: String::new(),
            timestamp: 0.0,
            platform: "rust",
            release: None,
            transaction: "check".to_string(),
            kind: "Check",
            sentence: "A test event from check-reporting.",
            frames: Vec::new(),
            fingerprint: [
                "check".to_string(),
                "Check".to_string(),
                "check".to_string(),
            ],
            source: "check",
        }
    }
}

/// One request that waits to be sent.
pub(crate) struct Outgoing {
    url: String,
    headers: Vec<(&'static str, String)>,
    body: String,
}

#[derive(Clone, Copy)]
enum Service {
    GlitchTip,
    Umami,
}

impl Service {
    fn name(self) -> &'static str {
        match self {
            Service::GlitchTip => "GlitchTip",
            Service::Umami => "Umami",
        }
    }
}

/// Why a send failed. It holds nothing of the request or the answer's text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    /// No answer: no connection, or none within the time limit.
    Unreachable,
    /// An answer with a status other than 2xx.
    Status(u16),
    /// Umami answered that it took the sender for a bot, and counted nothing.
    Ignored,
}

impl core::fmt::Display for Failure {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            Failure::Unreachable => f.write_str("unreachable"),
            Failure::Status(code) => write!(f, "HTTP {code}"),
            Failure::Ignored => f.write_str("ignored as a bot"),
        }
    }
}

/// What the check says of one service.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Sent,
    Off,
    Failed(Failure),
}

/// The check's answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Check {
    pub glitchtip: Outcome,
    pub umami: Outcome,
}

/// Where the lines about the sending go.
pub type Log = Arc<dyn Fn(&str) + Send + Sync>;

/// The time the memory of errors reads.
pub type Clock = Arc<dyn Fn() -> Instant + Send + Sync>;

struct Inner {
    glitchtip: Option<(Dsn, SyncSender<Outgoing>)>,
    umami: Option<(Umami, SyncSender<Outgoing>)>,
    release: Option<String>,
    /// The errors sent in the last 10 minutes, by fingerprint.
    recent: Mutex<HashMap<[String; 3], Instant>>,
    clock: Clock,
}

/// Takes reports. It is cheap to clone. A service that is not set up takes nothing. Its `Debug` output holds nothing.
#[derive(Clone, Default)]
pub struct Reporter(Option<Arc<Inner>>);

impl core::fmt::Debug for Reporter {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("Reporter(..)")
    }
}

impl Reporter {
    /// No reporting: nothing is sent and no thread is started.
    pub fn off() -> Reporter {
        Reporter(None)
    }

    /// Starts a sender thread for each service that is given. `release` names the deployed version, and is left out
    /// unless it is 1 to 100 letters, digits and `._:/-`. A thread that cannot start turns its service off.
    pub fn start(
        glitchtip: Option<Dsn>,
        umami: Option<Umami>,
        release: Option<&str>,
        log: Log,
    ) -> Reporter {
        Reporter::start_with_clock(glitchtip, umami, release, log, Arc::new(Instant::now))
    }

    /// As `start`, with the clock that times the memory of errors.
    pub fn start_with_clock(
        glitchtip: Option<Dsn>,
        umami: Option<Umami>,
        release: Option<&str>,
        log: Log,
        clock: Clock,
    ) -> Reporter {
        let glitchtip =
            glitchtip.and_then(|dsn| Some((dsn, sender(Service::GlitchTip, Arc::clone(&log))?)));
        let umami = umami.and_then(|umami| Some((umami, sender(Service::Umami, log)?)));
        if glitchtip.is_none() && umami.is_none() {
            return Reporter::off();
        }
        let release = release
            .filter(|text| {
                (1..=100).contains(&text.len())
                    && text.bytes().all(|byte| {
                        byte.is_ascii_alphanumeric()
                            || matches!(byte, b'.' | b'_' | b':' | b'/' | b'-')
                    })
            })
            .map(str::to_string);
        Reporter(Some(Arc::new(Inner {
            glitchtip,
            umami,
            release,
            recent: Mutex::new(HashMap::new()),
            clock,
        })))
    }

    /// True when errors are reported.
    pub fn takes_errors(&self) -> bool {
        self.0
            .as_ref()
            .is_some_and(|inner| inner.glitchtip.is_some())
    }

    /// Queues one error, unless the same one was sent in the last 10 minutes. It never waits.
    pub fn error(&self, fault: Fault) {
        let Some(inner) = &self.0 else {
            return;
        };
        let Some((dsn, queue)) = &inner.glitchtip else {
            return;
        };
        let Some(_inside) = Inside::enter() else {
            return;
        };
        let mut event = Event::of(&fault);
        let now = (inner.clock)();
        let mut recent = inner.recent.lock().unwrap_or_else(PoisonError::into_inner);
        let fresh = |sent: &Instant| now.saturating_duration_since(*sent) < REPEAT_AFTER;
        let repeated = recent.get(&event.fingerprint).is_some_and(fresh);
        let browser = matches!(fault, Fault::Browser { .. });
        let full = |recent: &HashMap<[String; 3], Instant>| {
            recent.len() >= MEMORY_LIMIT
                || (browser
                    && recent
                        .keys()
                        .filter(|[source, ..]| source == BROWSER)
                        .count()
                        >= BROWSER_LIMIT)
        };
        if !repeated && full(&recent) {
            recent.retain(|_, sent| fresh(sent));
        }
        let room = !full(&recent) || recent.contains_key(&event.fingerprint);
        if !repeated && room && stamp(&mut event, inner.release.as_deref()) {
            let fingerprint = event.fingerprint.clone();
            if queue.try_send(dsn.request(&event)).is_ok() {
                recent.insert(fingerprint, now);
            }
        }
    }

    /// Queues one page view. It never waits.
    pub fn page(&self, page: Page) {
        if let Some((umami, queue)) = self.0.as_ref().and_then(|inner| inner.umami.as_ref()) {
            // A full queue drops the view.
            let _ = queue.try_send(umami.page(page));
        }
    }

    /// Sends one test event and one view of `/check` now, and waits for both answers. It blocks the caller.
    pub fn check(&self) -> Check {
        let mut check = Check {
            glitchtip: Outcome::Off,
            umami: Outcome::Off,
        };
        let Some(inner) = &self.0 else {
            return check;
        };
        let agent = agent();
        let outcome = |result: Result<(), Failure>| match result {
            Ok(()) => Outcome::Sent,
            Err(failure) => Outcome::Failed(failure),
        };
        if let Some((dsn, _)) = &inner.glitchtip {
            let mut event = Event::check();
            check.glitchtip = if stamp(&mut event, inner.release.as_deref()) {
                outcome(send(&agent, Service::GlitchTip, &dsn.request(&event)))
            } else {
                Outcome::Failed(Failure::Unreachable)
            };
        }
        if let Some((umami, _)) = &inner.umami {
            check.umami = outcome(send(&agent, Service::Umami, &umami.view("/check", "Check")));
        }
        check
    }
}

/// Gives the event its ID, time and release. False when the operating system gives no random bytes.
fn stamp(event: &mut Event, release: Option<&str>) -> bool {
    let mut bytes = [0u8; 16];
    if getrandom::fill(&mut bytes).is_err() {
        return false;
    }
    event.id = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    event.timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |since| since.as_secs_f64());
    event.release = release.map(str::to_string);
    true
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(SEND_LIMIT))
        .max_redirects(0)
        .max_redirects_will_error(false)
        .http_status_as_error(false)
        .proxy(None)
        .build()
        .into()
}

/// One try. The transport's error holds the address, so it is dropped.
fn send(agent: &ureq::Agent, service: Service, outgoing: &Outgoing) -> Result<(), Failure> {
    let mut request = agent.post(&outgoing.url);
    for (name, value) in &outgoing.headers {
        request = request.header(*name, value);
    }
    let mut response = request
        .send(outgoing.body.as_str())
        .map_err(|_| Failure::Unreachable)?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(Failure::Status(status));
    }
    let answer = response
        .body_mut()
        .with_config()
        .limit(ANSWER_LIMIT)
        .read_to_string()
        .unwrap_or_default();
    let bot = matches!(service, Service::Umami)
        && serde_json::from_str::<serde_json::Value>(&answer)
            .is_ok_and(|answer| answer.get("beep").is_some());
    if bot { Err(Failure::Ignored) } else { Ok(()) }
}

/// Starts the sender thread of one service. It ends when every clone of the reporter is gone.
fn sender(service: Service, log: Log) -> Option<SyncSender<Outgoing>> {
    let (queue, waiting) = sync_channel(QUEUE_LIMIT);
    let started = std::thread::Builder::new()
        .name("reporting".to_string())
        .spawn(move || send_all(service, &waiting, &log));
    if started.is_err() {
        return None;
    }
    Some(queue)
}

/// Sends what waits, one at a time. One line is logged when the service starts failing, and none again until a send
/// has succeeded.
fn send_all(service: Service, waiting: &Receiver<Outgoing>, log: &Log) {
    // A panic on this thread is never reported, so it cannot loop.
    REPORTING.set(true);
    let agent = agent();
    let mut failing = false;
    while let Ok(outgoing) = waiting.recv() {
        match send(&agent, service, &outgoing) {
            Ok(()) => failing = false,
            Err(failure) => {
                if !failing {
                    log(&format!(
                        "reporting: {} is failing: {failure}",
                        service.name()
                    ));
                }
                failing = true;
            }
        }
    }
}
