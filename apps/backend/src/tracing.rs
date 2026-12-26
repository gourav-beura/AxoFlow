//! The record of each model call, sent to Langfuse (docs/adr/0055-langfuse-traces.md). A record is started before the
//! call and finished after it. One that is dropped unfinished, because the browser left, is sent as cancelled. The times
//! are taken here. Tracing is off unless its three settings are there, and it never slows or fails a request.

use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use axoflow_langfuse::{Account, Error, Exporter, Langfuse, Trace};
use axoflow_pipeline::model_call::{ModelCall, Outcome};

use crate::settings::TracingSettings;

/// How long a stop waits for the traces that are still waiting.
pub const STOP_LIMIT: Duration = Duration::from_secs(3);

/// The mark on each trace. Only dev is set up.
const ENVIRONMENT: &str = "dev";

/// Where the records go, if anywhere.
#[derive(Debug, Clone, Default)]
pub struct Tracer(Option<Exporter>);

impl Tracer {
    /// No tracing: nothing is sent.
    pub fn off() -> Tracer {
        Tracer(None)
    }

    /// The tracer these settings name, or one that is off when there are none. Call it inside a Tokio runtime.
    pub fn start(settings: Option<&TracingSettings>) -> Result<Tracer, String> {
        let Some(settings) = settings else {
            return Ok(Tracer::off());
        };
        let langfuse = open(settings).map_err(|error| error.to_string())?;
        let log = Arc::new(|line: &str| eprintln!("{line}"));
        Ok(Tracer(Some(Exporter::start(langfuse, log))))
    }

    /// Starts the record of a call. `call` stands for it until it is finished, and `account` is who makes it.
    pub fn record(&self, call: ModelCall, account: Option<Account>) -> Record {
        Record {
            open: self.0.clone().map(|exporter| (exporter, call, account)),
            start: SystemTime::now(),
            clock: Instant::now(),
        }
    }

    /// Sends the record of a call that ran outside a request, such as one of a batch, with the times it ran in.
    pub fn send(
        &self,
        call: ModelCall,
        account: Option<Account>,
        start: SystemTime,
        duration: Duration,
    ) {
        if let Some(exporter) = &self.0 {
            exporter.send(Trace {
                call,
                account,
                start,
                duration,
            });
        }
    }

    /// Sends what is waiting, for up to `STOP_LIMIT`.
    pub async fn stop(&self) {
        if let Some(exporter) = &self.0 {
            exporter.stop(STOP_LIMIT).await;
        }
    }
}

/// One call that is being made.
#[derive(Debug)]
pub struct Record {
    open: Option<(Exporter, ModelCall, Option<Account>)>,
    start: SystemTime,
    clock: Instant,
}

impl Record {
    /// Sends the record of the call as it ended.
    pub fn finish(mut self, call: ModelCall) {
        if let Some((exporter, _, account)) = self.open.take() {
            exporter.send(Trace {
                call,
                account,
                start: self.start,
                duration: self.clock.elapsed(),
            });
        }
    }
}

impl Drop for Record {
    fn drop(&mut self) {
        if let Some((exporter, call, account)) = self.open.take() {
            exporter.send(Trace {
                call,
                account,
                start: self.start,
                duration: self.clock.elapsed(),
            });
        }
    }
}

fn open(settings: &TracingSettings) -> Result<Langfuse, Error> {
    Langfuse::new(
        settings.url(),
        settings.project_id(),
        settings.secret_key(),
        ENVIRONMENT,
        settings.release(),
    )
}

/// The `check-tracing` command: one invented trace, with no model call and no cost, sent now.
pub async fn check_tracing(settings: &TracingSettings) -> Result<String, String> {
    let trace = Trace {
        call: ModelCall {
            task: "check-tracing",
            asked_model: String::new(),
            served_model: None,
            attempts: Vec::new(),
            input: "An invented trace that checks the connection. No model was called.".to_string(),
            output: None,
            outcome: Outcome::Ok,
            batch: false,
            request_id: None,
            instruction_version: None,
            tags: &["check"],
        },
        account: None,
        start: SystemTime::now(),
        duration: Duration::ZERO,
    };
    let sent = match open(settings) {
        Ok(langfuse) => langfuse.deliver(&trace).await,
        Err(error) => Err(error),
    };
    match sent {
        Ok(()) => Ok("Langfuse accepted the trace check-tracing".to_string()),
        Err(error) => Err(format!("tracing does not work: {error}")),
    }
}
