//! The OTLP JSON of one call: one span, with the attribute names Langfuse reads
//! (<https://langfuse.com/integrations/native/opentelemetry>). In OTLP's JSON, IDs are hex, times and 64-bit integers
//! are strings, and enums are numbers.

use std::time::{SystemTime, UNIX_EPOCH};

use axoflow_pipeline::model_call::Outcome;
use serde_json::{Value, json};

use crate::Trace;

/// The most bytes of an input or an output that are recorded.
const MAX_TEXT_BYTES: usize = 64 * 1024;
const CUT: &str = " [cut: the text was longer than 64 KiB]";

/// OTLP's span kind "client" and status code "error".
const KIND_CLIENT: u8 = 3;
const STATUS_ERROR: u8 = 2;

/// The IDs of one trace: its own and its span's. A second try sends the same ones.
pub(crate) struct Ids {
    trace: String,
    span: String,
}

impl Ids {
    /// None when the operating system gives no random bytes.
    pub(crate) fn random() -> Option<Ids> {
        let mut bytes = [0u8; 24];
        getrandom::fill(&mut bytes).ok()?;
        let (trace, span) = bytes.split_at(16);
        Some(Ids {
            trace: hex(trace),
            span: hex(span),
        })
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn cut(text: &str) -> String {
    if text.len() <= MAX_TEXT_BYTES {
        return text.to_string();
    }
    let mut end = MAX_TEXT_BYTES;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{CUT}", text.get(..end).unwrap_or_default())
}

/// Nanoseconds since 1970, as OTLP's JSON writes them.
fn nanoseconds(time: SystemTime) -> String {
    time.duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
        .to_string()
}

fn text(key: &str, value: impl Into<String>) -> Value {
    json!({ "key": key, "value": { "stringValue": value.into() } })
}

fn texts(key: &str, values: &[&str]) -> Value {
    let values: Vec<Value> = values
        .iter()
        .map(|value| json!({ "stringValue": value }))
        .collect();
    json!({ "key": key, "value": { "arrayValue": { "values": values } } })
}

fn attributes(trace: &Trace, environment: &str, release: Option<&str>) -> Vec<Value> {
    let call = &trace.call;
    // A record with no model, such as the check of the connection, is no generation.
    let kind = if call.asked_model.is_empty() {
        "span"
    } else {
        "generation"
    };
    let mut list = vec![
        text("langfuse.observation.type", kind),
        text("langfuse.trace.name", call.task),
        text("langfuse.environment", environment),
        text("langfuse.observation.input", cut(&call.input)),
        texts("langfuse.trace.tags", call.tags),
    ];
    if let Some(account) = &trace.account {
        list.push(text("langfuse.user.id", &account.user_id));
        if let Some(session_id) = &account.session_id {
            list.push(text("langfuse.session.id", session_id));
        }
    }
    if let Some(release) = release {
        list.push(text("langfuse.release", release));
    }
    if let Some(version) = call.instruction_version {
        list.push(text("langfuse.version", version.to_string()));
    }
    if !call.asked_model.is_empty() {
        let served = call.served_model.as_ref().unwrap_or(&call.asked_model);
        list.push(text("langfuse.observation.model.name", served));
        list.push(text("gen_ai.request.model", &call.asked_model));
        if let Some(served) = &call.served_model {
            list.push(text("gen_ai.response.model", served));
        }
    }
    if let Some(output) = &call.output {
        list.push(text("langfuse.observation.output", cut(output)));
    }
    if let Some(tokens) = call.tokens() {
        let usage = json!({
            "input": tokens.input,
            "output": tokens.output,
            "cache_read_input_tokens": tokens.cache_read,
            "cache_creation_input_tokens": tokens.cache_write,
        });
        list.push(text(
            "langfuse.observation.usage_details",
            usage.to_string(),
        ));
    }
    if let Some(cost) = call.cost_nanodollars() {
        // Written from the whole number, so no floating point rounds it.
        let dollars = format!(
            "{{\"total\":{}.{:09}}}",
            cost / 1_000_000_000,
            cost % 1_000_000_000
        );
        list.push(text("langfuse.observation.cost_details", dollars));
    }
    if let Outcome::Error(status) = call.outcome {
        list.push(text("langfuse.observation.level", "ERROR"));
        list.push(text("langfuse.observation.status_message", status));
    }
    if let Some(id) = &call.request_id {
        list.push(text("langfuse.observation.metadata.request_id", id));
    }
    list
}

pub(crate) fn body(trace: &Trace, ids: &Ids, environment: &str, release: Option<&str>) -> String {
    let call = &trace.call;
    // The end is the start and a duration from a clock that never goes back.
    let end = trace
        .start
        .checked_add(trace.duration)
        .unwrap_or(trace.start);
    let mut span = json!({
        "traceId": ids.trace,
        "spanId": ids.span,
        "name": call.task,
        "kind": KIND_CLIENT,
        "startTimeUnixNano": nanoseconds(trace.start),
        "endTimeUnixNano": nanoseconds(end),
        "attributes": attributes(trace, environment, release),
    });
    if let (Outcome::Error(status), Some(object)) = (call.outcome, span.as_object_mut()) {
        object.insert(
            "status".to_string(),
            json!({ "code": STATUS_ERROR, "message": status }),
        );
    }
    json!({
        "resourceSpans": [{
            "resource": { "attributes": [text("service.name", "axoflow-backend")] },
            "scopeSpans": [{ "scope": { "name": "axoflow" }, "spans": [span] }],
        }]
    })
    .to_string()
}
