use axoflow_pipeline::answers;
use axoflow_pipeline::profile::Refused;
use axoflow_pipeline::stage::{Refusal, Stage, StateError};
use sqlx::migrate::MigrateError;

/// Why a store operation failed. No message holds the connection string or the password.
#[derive(Debug)]
pub enum Error {
    /// No job has this ID.
    NotFound { id: i64 },
    /// The job is not one the apply queue can move that way. Nothing was written.
    NotInApplyQueue { id: i64, stage: Stage },
    /// The stage rules refused the move, and nothing was written.
    Refused { id: i64, refusal: Refusal },
    /// The posting cannot be saved as it is.
    InvalidJob(InvalidJob),
    /// A stored row the rules cannot accept.
    StoredState { id: i64, problem: StoredProblem },
    /// The migrations could not be applied, or an applied one has changed.
    Migration(MigrateError),
    /// The database cannot be reached, or the connection settings are not valid. The details are not kept, because
    /// they can hold the password.
    Connect,
    /// A query failed.
    Database(sqlx::Error),
    /// The claim is not held: the number is old, the claim has ended, or its lease has run out. Nothing was written.
    ClaimLost { id: i64 },
    /// The job is claimed by a loop, or another request is taking it now. Nothing was written.
    AlreadyClaimed { id: i64 },
    /// The job is in a stage no queue hands out.
    NotInQueue { id: i64, stage: Stage },
    /// Pause all is on, so no job is handed out and nothing starts submitting.
    PausedAll,
    /// This job is paused.
    Paused { id: i64 },
    /// The job is in a submit stage, which cannot be paused or released.
    CannotChangeWhileSubmitting { id: i64, stage: Stage },
    /// Today's starts have reached the daily cap.
    CapReached { cap: i64, sent_today: i64 },
    /// A move to submitting needs a current claim and the start check. `act` and `report` refuse it.
    StartNeedsClaim { id: i64 },
    /// Your action would move the job into a submit stage. Only the claim holder's report may do that, so `act` refuses
    /// it and the job stays where it is.
    SubmitStageNeedsClaim { id: i64, stage: Stage },
    /// A setting cannot take the value it was given.
    BadSetting {
        setting: &'static str,
        reason: &'static str,
    },
    /// No account exists, and this caller may not create the first one.
    FirstAccountNeeded,
    /// Another account has this email.
    EmailTaken,
    /// The session ended before the write. Nothing was written.
    SignedOut,
    /// The profile was saved, or the upload replaced, since it was loaded. Nothing was written.
    ProfileChanged,
    /// The details cannot be saved as they are. The reason names the field and holds no value.
    InvalidProfile(Refused),
    /// The stored profile is one the rules refuse. Nothing is shown from it.
    StoredProfile,
    /// An answer was saved since it was loaded. Nothing was written.
    AnswersChanged,
    /// The answers cannot be saved as they are. The reason names the question and holds no value.
    InvalidAnswers(answers::Refused),
    /// A stored answer is one the rules refuse. Nothing is shown from it.
    StoredAnswers,
    /// A stored letter cannot be read, or a letter move does not fit it. Nothing was written.
    StoredLetter,
    /// "Run now" cannot start a search: the owner has no saved job titles, a search finished within 30 minutes, or a
    /// scheduled search is within 20 minutes. Nothing was written.
    SearchNotStarted,
}

/// A posting field that cannot be saved.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InvalidJob {
    pub field: &'static str,
    pub reason: &'static str,
}

/// What is wrong with a stored row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StoredProblem {
    /// The stage name is not one of the 15.
    Stage(String),
    /// The rule name is not one of the eight.
    Rule(String),
    /// The stage-left values or the marks do not fit the stage, or the review rounds or the overruled list do not fit.
    State(StateError),
}

impl core::fmt::Display for InvalidJob {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        write!(f, "invalid job: {} {}", self.field, self.reason)
    }
}

impl core::fmt::Display for StoredProblem {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            StoredProblem::Stage(name) => write!(f, "the stage {name:?} is not one of the 15"),
            StoredProblem::Rule(name) => write!(f, "the rule {name:?} is not one of the eight"),
            StoredProblem::State(error) => write!(f, "the state is refused: {error}"),
        }
    }
}

impl core::fmt::Display for Error {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            Error::NotFound { id } => write!(f, "job {id} was not found"),
            Error::NotInApplyQueue { id, stage } => write!(
                f,
                "job {id} is in {}, so the apply queue cannot move it that way",
                stage.as_str()
            ),
            Error::Refused { id, refusal } => write!(f, "job {id}: {refusal}"),
            Error::InvalidJob(invalid) => write!(f, "{invalid}"),
            Error::StoredState { id, problem } => {
                write!(f, "job {id} is stored with a bad state: {problem}")
            }
            Error::Migration(_) => write!(f, "the migrations could not be applied"),
            Error::Connect => write!(
                f,
                "the database cannot be reached, or its connection settings are not valid"
            ),
            Error::Database(_) => write!(f, "a database query failed"),
            Error::ClaimLost { id } => write!(
                f,
                "job {id}: the claim is not held (its number is old, it has ended, or its lease ran out)"
            ),
            Error::AlreadyClaimed { id } => write!(f, "job {id} is already claimed by a loop"),
            Error::NotInQueue { id, stage } => write!(
                f,
                "job {id} is in {}, which no queue hands out",
                stage.as_str()
            ),
            Error::PausedAll => write!(f, "pause all is on"),
            Error::Paused { id } => write!(f, "job {id} is paused"),
            Error::CannotChangeWhileSubmitting { id, stage } => write!(
                f,
                "job {id} is in {}, so it cannot be paused or released",
                stage.as_str()
            ),
            Error::CapReached { cap, sent_today } => write!(
                f,
                "the daily cap of {cap} is reached ({sent_today} started today)"
            ),
            Error::StartNeedsClaim { id } => write!(
                f,
                "job {id}: start submitting needs the current claim and goes through start_submitting"
            ),
            Error::SubmitStageNeedsClaim { id, stage } => write!(
                f,
                "job {id}: a move into {} is made only by the claim holder, not by an action of yours",
                stage.as_str()
            ),
            Error::BadSetting { setting, reason } => write!(f, "{setting} {reason}"),
            Error::FirstAccountNeeded => write!(f, "the first account does not exist yet"),
            Error::EmailTaken => write!(f, "an account already has this email"),
            Error::SignedOut => write!(f, "the session has ended"),
            Error::SearchNotStarted => write!(f, "the search cannot start now"),
            Error::ProfileChanged => write!(f, "the profile changed since it was loaded"),
            Error::InvalidProfile(refused) => write!(f, "{refused}"),
            Error::StoredProfile => write!(f, "the stored profile is not one the rules accept"),
            Error::AnswersChanged => write!(f, "the answers changed since they were loaded"),
            Error::InvalidAnswers(refused) => write!(f, "{refused}"),
            Error::StoredAnswers => write!(f, "a stored answer is not one the rules accept"),
            Error::StoredLetter => write!(f, "a stored letter cannot be used"),
        }
    }
}

impl std::error::Error for Error {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Error::Migration(error) => Some(error),
            Error::Database(error) => Some(error),
            _ => None,
        }
    }
}

impl From<sqlx::Error> for Error {
    fn from(error: sqlx::Error) -> Self {
        Error::Database(error)
    }
}
