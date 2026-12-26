//! The adapter for Langfuse, the trace viewer: it takes the record of one model call and sends it as one OpenTelemetry
//! span (docs/adr/0055-langfuse-traces.md). Traces wait in memory, at most 100, each is tried twice at most, and what
//! cannot be sent is lost. Sending never slows or fails the caller.
//!
//! No error, log line or `Debug` output holds the key, the address, an input, an output, a user's email or a session ID.

mod body;

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, SystemTime};

use axoflow_pipeline::model_call::ModelCall;
use reqwest::header::{AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderName, HeaderValue};
use reqwest::{Client, StatusCode, Url, redirect};
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;

/// The most traces that wait to be sent.
pub const QUEUE_LIMIT: usize = 100;
/// How long one try may take, connecting included.
pub const SEND_LIMIT: Duration = Duration::from_secs(5);
/// The path of the traces endpoint, after Langfuse's base path.
const TRACES_PATH: &str = "/api/public/otel/v1/traces";
/// The most of an answer that is read.
const ANSWER_LIMIT: usize = 64 * 1024;

/// Who a call was made for: the account and, when one of its sign-ins made the call, that sign-in. Its `Debug` output holds neither.
#[derive(Clone, PartialEq, Eq)]
pub struct Account {
    /// The account's email, which Langfuse shows as the user.
    pub user_id: String,
    /// The same for every call of one sign-in. None when no sign-in made the call, such as a scoring run.
    pub session_id: Option<String>,
}

impl core::fmt::Debug for Account {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("Account(..)")
    }
}

/// One call and when it was made.
#[derive(Debug, Clone)]
pub struct Trace {
    pub call: ModelCall,
    /// None when no account made the call.
    pub account: Option<Account>,
    pub start: SystemTime,
    /// From a clock that never goes back.
    pub duration: Duration,
}

/// Why a trace was not accepted, or why the settings name no Langfuse.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    /// The settings cannot name a Langfuse.
    Settings,
    /// No connection could be made.
    Unreachable,
    /// No answer within the time limit.
    TimedOut,
    /// An answer with this status.
    Status(u16),
    /// The answer said that spans were rejected.
    Rejected,
    /// The request failed in another way.
    Failed,
    /// The queue was full.
    Full,
    /// The operating system gave no random bytes.
    NoRandom,
}

impl Error {
    fn worth_another_try(self) -> bool {
        matches!(
            self,
            Error::Unreachable | Error::TimedOut | Error::Status(408 | 429 | 502 | 503 | 504)
        )
    }
}

impl core::fmt::Display for Error {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            Error::Settings => f.write_str("the Langfuse settings are not valid"),
            Error::Unreachable => f.write_str("Langfuse could not be reached"),
            Error::TimedOut => f.write_str("Langfuse did not answer in time"),
            Error::Status(401) => f.write_str("Langfuse refused the key (HTTP 401)"),
            Error::Status(code) => write!(f, "Langfuse answered HTTP {code}"),
            Error::Rejected => f.write_str("Langfuse rejected the trace"),
            Error::Failed => f.write_str("the request to Langfuse failed"),
            Error::Full => f.write_str("the queue of traces is full"),
            Error::NoRandom => f.write_str("no random bytes"),
        }
    }
}

impl core::error::Error for Error {}

/// Where the lines about the sending go.
pub type Log = Arc<dyn Fn(&str) + Send + Sync>;

/// The client, the address and the headers. Its `Debug` output holds none of them.
#[derive(Clone)]
pub struct Langfuse {
    client: Client,
    url: Url,
    headers: HeaderMap,
    environment: &'static str,
    release: Option<String>,
}

impl core::fmt::Debug for Langfuse {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("Langfuse(..)")
    }
}

/// The address of the traces endpoint, when `base` is `http://` on a loopback IP address with a port, an optional base
/// path such as `/llmops`, and nothing else.
fn endpoint(base: &str) -> Option<Url> {
    let rest = base.strip_prefix("http://")?;
    let (authority, path) = match rest.split_once('/') {
        Some((authority, path)) => (authority, path.strip_suffix('/').unwrap_or(path)),
        None => (rest, ""),
    };
    // Read by hand, so that a port is required and nothing is normalised away.
    let address: std::net::SocketAddr = authority.parse().ok()?;
    let plain = |segment: &str| {
        !segment.is_empty()
            && segment
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    };
    if !address.ip().is_loopback() || address.port() == 0 {
        return None;
    }
    let base_path = if path.is_empty() {
        String::new()
    } else if path.split('/').all(plain) {
        format!("/{path}")
    } else {
        return None;
    };
    Url::parse(&format!("http://{authority}{base_path}{TRACES_PATH}")).ok()
}

/// True when `base` can name a Langfuse.
pub fn valid_url(base: &str) -> bool {
    endpoint(base).is_some()
}

impl Langfuse {
    /// The Langfuse at `base`, with the project's ID and secret key. `environment` marks each trace, and so does
    /// `release`, the deployed commit, when it is known. Nothing is sent.
    pub fn new(
        base: &str,
        project_id: &str,
        secret_key: &str,
        environment: &'static str,
        release: Option<&str>,
    ) -> Result<Langfuse, Error> {
        let url = endpoint(base).ok_or(Error::Settings)?;
        let mut authorization =
            HeaderValue::from_str(&format!("Bearer {secret_key}")).map_err(|_| Error::Settings)?;
        authorization.set_sensitive(true);
        let mut headers = HeaderMap::new();
        headers.insert(AUTHORIZATION, authorization);
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
        headers.insert(
            HeaderName::from_static("langfuse-project-id"),
            HeaderValue::from_str(project_id).map_err(|_| Error::Settings)?,
        );
        headers.insert(
            HeaderName::from_static("x-langfuse-ingestion-version"),
            HeaderValue::from_static("4"),
        );
        let client = Client::builder()
            .no_proxy()
            .redirect(redirect::Policy::none())
            .timeout(SEND_LIMIT)
            .build()
            .map_err(|_| Error::Settings)?;
        Ok(Langfuse {
            client,
            url,
            headers,
            environment,
            release: release.map(str::to_string),
        })
    }

    /// Sends one trace now and waits for the answer: tried a second time only when that could help.
    pub async fn deliver(&self, trace: &Trace) -> Result<(), Error> {
        let ids = body::Ids::random().ok_or(Error::NoRandom)?;
        let body = body::body(trace, &ids, self.environment, self.release.as_deref());
        match self.post(body.clone()).await {
            Err(error) if error.worth_another_try() => self.post(body).await,
            outcome => outcome,
        }
    }

    async fn post(&self, body: String) -> Result<(), Error> {
        let kind = |error: reqwest::Error| {
            // The error holds the address, so only its kind is kept.
            if error.is_timeout() {
                Error::TimedOut
            } else if error.is_connect() {
                Error::Unreachable
            } else {
                Error::Failed
            }
        };
        let mut response = self
            .client
            .post(self.url.clone())
            .headers(self.headers.clone())
            .body(body)
            .send()
            .await
            .map_err(kind)?;
        let status = response.status();
        if status != StatusCode::OK {
            return Err(Error::Status(status.as_u16()));
        }
        let mut answer = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(kind)? {
            if answer.len() + chunk.len() > ANSWER_LIMIT {
                break;
            }
            answer.extend_from_slice(&chunk);
        }
        if rejected_spans(&answer) {
            return Err(Error::Rejected);
        }
        Ok(())
    }
}

/// True when the answer's `partialSuccess` counts rejected spans. OTLP writes the count as a string or a number.
fn rejected_spans(answer: &[u8]) -> bool {
    let Ok(answer) = serde_json::from_slice::<serde_json::Value>(answer) else {
        return false;
    };
    match answer.pointer("/partialSuccess/rejectedSpans") {
        Some(serde_json::Value::Number(count)) => count.as_u64() != Some(0),
        Some(serde_json::Value::String(count)) => count != "0",
        _ => false,
    }
}

/// Whether sending works, and how many traces have been lost since it stopped working.
struct Health {
    failing: AtomicBool,
    lost: AtomicU64,
    log: Log,
}

impl Health {
    fn lose(&self, error: Error) {
        self.lost.fetch_add(1, Ordering::SeqCst);
        if !self.failing.swap(true, Ordering::SeqCst) {
            (self.log)(&format!("langfuse: sending traces is failing: {error}"));
        }
    }

    fn sent(&self) {
        if self.failing.swap(false, Ordering::SeqCst) {
            let lost = self.lost.swap(0, Ordering::SeqCst);
            (self.log)(&format!(
                "langfuse: sending traces works again; {lost} were lost"
            ));
        }
    }
}

/// The queue in front of a Langfuse and the task that empties it.
#[derive(Clone)]
pub struct Exporter {
    queue: mpsc::Sender<Trace>,
    stopping: Arc<watch::Sender<bool>>,
    worker: Arc<Mutex<Option<JoinHandle<()>>>>,
    health: Arc<Health>,
}

impl core::fmt::Debug for Exporter {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("Exporter(..)")
    }
}

impl Exporter {
    /// Starts the task that sends. It writes its two lines, when sending starts to fail and when it works again, to
    /// `log`. Call it inside a Tokio runtime.
    pub fn start(langfuse: Langfuse, log: Log) -> Exporter {
        let (queue, waiting) = mpsc::channel(QUEUE_LIMIT);
        let (stopping, stop) = watch::channel(false);
        let health = Arc::new(Health {
            failing: AtomicBool::new(false),
            lost: AtomicU64::new(0),
            log,
        });
        let worker = tokio::spawn(send_waiting(langfuse, waiting, stop, Arc::clone(&health)));
        Exporter {
            queue,
            stopping: Arc::new(stopping),
            worker: Arc::new(Mutex::new(Some(worker))),
            health,
        }
    }

    /// Puts a trace in the queue and returns at once. A full queue drops it.
    pub fn send(&self, trace: Trace) {
        if self.queue.try_send(trace).is_err() {
            self.health.lose(Error::Full);
        }
    }

    /// Sends what is waiting for up to `limit`, then stops, whether or not Langfuse answers.
    pub async fn stop(&self, limit: Duration) {
        let _ = self.stopping.send(true);
        let worker = self
            .worker
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some(mut worker) = worker
            && tokio::time::timeout(limit, &mut worker).await.is_err()
        {
            worker.abort();
        }
    }
}

async fn send_waiting(
    langfuse: Langfuse,
    mut waiting: mpsc::Receiver<Trace>,
    mut stop: watch::Receiver<bool>,
    health: Arc<Health>,
) {
    loop {
        let trace = tokio::select! {
            biased;
            trace = waiting.recv() => trace,
            // Nothing is waiting, and no more is wanted.
            _ = stop.wait_for(|stopping| *stopping) => None,
        };
        let Some(trace) = trace else { break };
        match langfuse.deliver(&trace).await {
            Ok(()) => health.sent(),
            Err(error) => health.lose(error),
        }
    }
}
