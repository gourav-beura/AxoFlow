use axoflow_pipeline::Rule;
use axoflow_pipeline::stage::{JobState, Stage, Stored};
use sqlx::postgres::PgRow;
use sqlx::query::Query;
use sqlx::{Postgres, Row, postgres::PgArguments};

use crate::error::{Error, StoredProblem};
use crate::job::{Job, Posting};

/// The columns of one job and its posting, as `job_from_row` reads them.
pub(crate) const SELECT_JOB: &str = "SELECT j.id, p.platform, p.source, p.requisition_id, p.company, p.company_name, \
    p.title, p.url, \
    p.url_key, p.location, p.description, p.posted_at_ms, p.salary_min, p.salary_max, p.salary_currency, j.reason, \
    j.stage, j.guided, j.sent_by_you, j.left_for_needs_you, j.left_for_saved, j.left_for_skipped, j.maybe_submitted, \
    j.review_rounds, j.stopped_by, j.overruled, j.approved, j.entered_at_ms \
    FROM jobs j JOIN postings p ON p.id = j.posting_id WHERE j.id = $1";

/// Binds the reason and the stage state, in the order the INSERT and the UPDATE number them: the reason first.
pub(crate) fn bind_state(
    query: Query<'static, Postgres, PgArguments>,
    state: &JobState,
    reason: &str,
) -> Query<'static, Postgres, PgArguments> {
    let stored = state.stored();
    query
        .bind(reason.to_string())
        .bind(stored.stage.as_str())
        .bind(stored.guided)
        .bind(stored.sent_by_you)
        .bind(stored.left_for_needs_you.map(Stage::as_str))
        .bind(stored.left_for_saved.map(Stage::as_str))
        .bind(stored.left_for_skipped.map(Stage::as_str))
        .bind(stored.maybe_submitted)
        .bind(i32::from(stored.review_rounds))
        .bind(stored.stopped_by.map(Rule::as_str))
        .bind(
            stored
                .overruled
                .iter()
                .map(|rule| rule.as_str().to_string())
                .collect::<Vec<String>>(),
        )
        .bind(stored.approved)
        .bind(stored.entered_at)
}

/// Reads one job. A stored row the rules do not accept gives a typed error that names the job.
pub(crate) fn job_from_row(row: &PgRow) -> Result<Job, Error> {
    let id: i64 = row.try_get("id")?;
    let stored_state = |problem: StoredProblem| Error::StoredState { id, problem };
    let stage_name: String = row.try_get("stage")?;
    let stage = Stage::from_name(&stage_name)
        .ok_or_else(|| stored_state(StoredProblem::Stage(stage_name)))?;
    let stage_left = |column: &str| -> Result<Option<Stage>, Error> {
        let name: Option<String> = row.try_get(column)?;
        match name {
            None => Ok(None),
            Some(name) => Stage::from_name(&name)
                .map(Some)
                .ok_or_else(|| stored_state(StoredProblem::Stage(name))),
        }
    };
    let stopped_by = match row.try_get::<Option<String>, _>("stopped_by")? {
        None => None,
        Some(name) => {
            Some(Rule::from_name(&name).ok_or_else(|| stored_state(StoredProblem::Rule(name)))?)
        }
    };
    let overruled_names: Vec<String> = row.try_get("overruled")?;
    let mut overruled = Vec::with_capacity(overruled_names.len());
    for name in overruled_names {
        overruled
            .push(Rule::from_name(&name).ok_or_else(|| stored_state(StoredProblem::Rule(name)))?);
    }
    let rounds: i32 = row.try_get("review_rounds")?;
    let stored = Stored {
        stage,
        guided: row.try_get("guided")?,
        sent_by_you: row.try_get("sent_by_you")?,
        left_for_needs_you: stage_left("left_for_needs_you")?,
        left_for_saved: stage_left("left_for_saved")?,
        left_for_skipped: stage_left("left_for_skipped")?,
        maybe_submitted: row.try_get("maybe_submitted")?,
        review_rounds: u8::try_from(rounds).unwrap_or(u8::MAX),
        stopped_by,
        overruled,
        approved: row.try_get("approved")?,
        entered_at: row.try_get("entered_at_ms")?,
    };
    let state =
        JobState::restore(stored).map_err(|error| stored_state(StoredProblem::State(error)))?;

    let salary_min: Option<f64> = row.try_get("salary_min")?;
    let salary_max: Option<f64> = row.try_get("salary_max")?;
    let salary_currency: Option<String> = row.try_get("salary_currency")?;
    let posted_ms: Option<i64> = row.try_get("posted_at_ms")?;
    let salary = if salary_min.is_none() && salary_max.is_none() && salary_currency.is_none() {
        None
    } else {
        Some(axoflow_pipeline::Salary {
            min: salary_min,
            max: salary_max,
            currency: salary_currency,
        })
    };
    let posting = Posting {
        platform: row.try_get("platform")?,
        source: row.try_get("source")?,
        requisition_id: row.try_get("requisition_id")?,
        company: row.try_get("company")?,
        company_name: row.try_get("company_name")?,
        title: row.try_get("title")?,
        url: row.try_get("url")?,
        location: row.try_get("location")?,
        description: row.try_get("description")?,
        posted_at: posted_ms.map(|ms| ms as f64),
        salary,
    };
    Ok(Job {
        id,
        posting,
        url_key: row.try_get("url_key")?,
        reason: row.try_get("reason")?,
        state,
    })
}
