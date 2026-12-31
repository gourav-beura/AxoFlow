//! The Postgres adapter: stores jobs and the history of their stages, the accounts and their sessions, and each
//! account's profile and application answers, the postings and what each pull of the company boards keeps, and the
//! match scores with what each day has committed to them. It makes your two apply-queue moves, stores the cover letters and keeps
//! the daily writing limit, which form calls share. The stage rules are in `axoflow_pipeline`; this
//! crate asks them for each move and writes the result, the history row and the time in one transaction.
//!
//! The schema is in `migrations/`, embedded with `sqlx::migrate!`. The adapter's own code reads no environment variable.
//! sqlx reads `PG*` variables for the parts a connection URL leaves out and for the settings it cannot take from a URL,
//! so `Store::connect_options` checks the URL's shape, refuses session options and sets the TLS mode and the
//! application name itself (see its documentation).

mod account;
mod answers;
mod apply_queue;
mod board;
mod claim;
mod delegated;
mod error;
mod fill;
mod form_calls;
mod ingest;
mod job;
mod letters;
mod listing;
mod profile;
mod row;
mod scores;
mod settings;
mod store;
mod take_over;
mod writing;

pub use account::{Credentials, Owner};
pub use answers::StoredAnswer;
pub use board::{BOARD_LIST_LIMIT, Board, WaitingJob};
pub use claim::{Claim, JobWork, Pickup};
pub use delegated::DelegatedAnswer;
pub use error::{Error, InvalidJob, StoredProblem};
pub use fill::FillJob;
pub use form_calls::FormStation;
pub use ingest::{
    BoardResult, BoardSave, BoardTry, LeftOut, PullStatus, PullTimes, SavedCounts, SeenPosting,
    StartedPull,
};
pub use job::{Job, Posting};
pub use letters::{Letter, LetterRefusal, LetterReview, NewLetter};
pub use listing::{HistoryRow, JobDetail, JobView, Listing, PULLED_LIMIT};
pub use profile::{ResumeFile, ResumePlace, StoredFile, StoredProfile, StoredResume};
pub use scores::{
    COMMIT_TO_DAY, NewScoreRequest, OpenBatch, OpenRequest, Reserved, ScoreDay, ScoreJob,
    ScoreResult, Settled, StoredRequest, StoredScore,
};
pub use settings::Settings;
pub use store::{MIGRATOR, NewJob, Store};
pub use take_over::{AskedJob, note_share};
pub use writing::{COMMIT_TO_WRITING_DAY, CallOutcome, WritingDay, WritingStation};
