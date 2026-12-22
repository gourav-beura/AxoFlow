use axoflow_pipeline::stage::{Refusal, StateError};
use sqlx::migrate::MigrateError;

/// Why a store operation failed. No message holds the connection string or the password.
#[derive(Debug)]
pub enum Error {
    /// No job has this ID.
    NotFound { id: i64 },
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
