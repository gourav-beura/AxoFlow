//! The Postgres adapter: stores jobs and the history of their stages. The stage rules are in `axoflow_pipeline`; this
//! crate asks them for each move and writes the result, the history row and the time in one transaction.
//!
//! The schema is in `migrations/`, embedded with `sqlx::migrate!`. The adapter's own code reads no environment variable.
//! sqlx reads the `PG*` variables only for a part a connection URL leaves out, so `Store::connect_options` requires the
//! URL to give every part.

mod error;
mod job;
mod row;
mod store;

pub use error::{Error, InvalidJob, StoredProblem};
pub use job::{Job, Posting};
pub use store::{NewJob, Store};
