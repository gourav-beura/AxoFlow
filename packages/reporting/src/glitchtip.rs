//! GlitchTip: the address from a DSN, and one error as a Sentry envelope.

use serde_json::{Value, json};

use crate::address::{self, Address};
use crate::{Event, Outgoing};

/// Where errors go, from a DSN. Its `Debug` output holds neither the key nor the address.
#[derive(Clone, PartialEq, Eq)]
pub struct Dsn {
    url: String,
    key: String,
}

impl core::fmt::Debug for Dsn {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("Dsn(..)")
    }
}

impl Dsn {
    /// Reads `<scheme>://<key>@<host><prefix>/<project>`. The project is a whole number above 0, so an address of 32
    /// hex characters, which the shared nginx gives to another app, is refused.
    pub fn parse(text: &str) -> Option<Dsn> {
        let (scheme, rest) = text.split_once("://")?;
        let (key, rest) = rest.split_once('@')?;
        if key.is_empty() || !key.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
            return None;
        }
        let without_key = format!("{scheme}://{rest}");
        let address = address::parse(&without_key)?;
        let (prefix, project) = address.path.rsplit_once('/').unwrap_or(("", address.path));
        if !project.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        let project = project.parse::<u64>().ok().filter(|number| *number > 0)?;
        let base = Address::base(address.scheme, address.authority, prefix);
        Some(Dsn {
            url: format!("{base}/api/{project}/envelope/"),
            key: key.to_string(),
        })
    }

    /// The request that sends `event`.
    pub(crate) fn request(&self, event: &Event) -> Outgoing {
        let body = envelope(event);
        Outgoing {
            url: self.url.clone(),
            headers: vec![
                ("Content-Type", "application/x-sentry-envelope".to_string()),
                (
                    "X-Sentry-Auth",
                    format!(
                        "Sentry sentry_version=7, sentry_client=axoflow/1.0, sentry_key={}",
                        self.key
                    ),
                ),
            ],
            body,
        }
    }
}

/// The header line, the item's header with the event's length in bytes, and the event.
fn envelope(event: &Event) -> String {
    let mut exception = json!({ "type": event.kind, "value": event.sentence });
    if !event.frames.is_empty() {
        let frames: Vec<Value> = event
            .frames
            .iter()
            .map(|frame| {
                let mut value = json!({ "filename": frame.file, "lineno": frame.line });
                if let Some(position) = frame.position {
                    value["colno"] = json!(position);
                }
                value
            })
            .collect();
        exception["stacktrace"] = json!({ "frames": frames });
    }
    let mut body = json!({
        "event_id": event.id,
        "timestamp": event.timestamp,
        "platform": event.platform,
        "level": "error",
        "transaction": event.transaction,
        "exception": { "values": [exception] },
        "fingerprint": event.fingerprint,
        "tags": { "source": event.source },
    });
    if let Some(release) = &event.release {
        body["release"] = json!(release);
    }
    let body = body.to_string();
    format!(
        "{}\n{}\n{body}\n",
        json!({ "event_id": event.id }),
        json!({ "type": "event", "length": body.len() })
    )
}
