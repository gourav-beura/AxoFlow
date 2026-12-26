//! Company job feeds (Greenhouse, Lever, Ashby, Workday) read into the core's `Job` type.
//!
//! This is an adapter: it talks to the job boards over HTTPS and parses their replies here, so the core never sees
//! raw JSON ([docs/engineering-rules.md](../../../docs/engineering-rules.md)). It depends on `axoflow-pipeline` only.
//! The HTTP choice is in [ADR-0031](../../../docs/adr/0031-feed-reader.md).

mod ashby;
mod criteria;
mod dates;
mod error;
mod feed;
mod greenhouse;
mod http;
mod lever;
mod locate;
mod platform;
mod workday;

pub use criteria::{CriteriaError, Expected, Found, Input, Problem, load_criteria, parse_criteria};
pub use error::FeedError;
pub use feed::{Feed, read_feed, read_feed_at, skipped_note};
pub use platform::Platform;
