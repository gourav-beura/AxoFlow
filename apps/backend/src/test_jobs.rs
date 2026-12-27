//! `add-test-jobs`: a fixed set of invented jobs, one or more in each stage the board shows, so the board and the API can
//! be tried. Every stage is reached through the core's rules, as a real job would reach it, so no stage is written by
//! hand. The companies end in `(test)`, the links are on `example.com`, and each history row names `test-data` or `you`.
//! A job whose link is already stored is left as it is, so a second run adds and changes nothing.

use axoflow_db::{Error, NewJob, Posting, Store};
use axoflow_pipeline::Salary;
use axoflow_pipeline::stage::{Action, Actor, Step};

/// The station name the invented history rows carry.
pub const TEST_STATION: &str = "test-data";

/// The source every test job's posting carries.
const TEST_SOURCE: &str = "test-data feed";

/// The links of the test jobs.
const TEST_URLS: [&str; 8] = [
    "https://example.com/test-found-bare",
    "https://example.com/test-found-full",
    "https://example.com/test-shortlisted",
    "https://example.com/test-awaiting",
    "https://example.com/test-needs-you",
    "https://example.com/test-saved",
    "https://example.com/test-skipped",
    "https://example.com/test-submitted",
];

/// Deletes the test jobs with their history, work rows and postings, and returns how many jobs went.
pub async fn remove_test_jobs(store: &Store) -> Result<u64, String> {
    store
        .remove_jobs_of(&TEST_URLS, TEST_SOURCE)
        .await
        .map_err(|error| error.to_string())
}

/// What the command did: the jobs added, and the jobs whose links were already stored.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Outcome {
    pub added: usize,
    pub already_there: usize,
}

/// Adds the test set to the store, one job at a time, and returns how many were added and how many were there.
pub async fn add_test_jobs(store: &Store) -> Result<Outcome, String> {
    let created = [
        found_bare(store).await.map_err(|error| error.to_string())?,
        found_full(store).await.map_err(|error| error.to_string())?,
        shortlisted_paused(store)
            .await
            .map_err(|error| error.to_string())?,
        awaiting(store).await.map_err(|error| error.to_string())?,
        needs_you(store).await.map_err(|error| error.to_string())?,
        saved(store).await.map_err(|error| error.to_string())?,
        skipped(store).await.map_err(|error| error.to_string())?,
        submitted_guided(store)
            .await
            .map_err(|error| error.to_string())?,
    ];
    let mut outcome = Outcome {
        added: 0,
        already_there: 0,
    };
    for created in created {
        if created {
            outcome.added += 1;
        } else {
            outcome.already_there += 1;
        }
    }
    Ok(outcome)
}

fn tester() -> Result<Actor, Error> {
    Actor::station(TEST_STATION).ok_or(Error::BadSetting {
        setting: "station",
        reason: "the test station name is not a station",
    })
}

fn posting(url: &str, company: Option<&str>, title: Option<&str>) -> Posting {
    Posting {
        platform: "greenhouse".to_string(),
        source: TEST_SOURCE.to_string(),
        requisition_id: None,
        company: company.map(str::to_string),
        company_name: None,
        title: title.map(str::to_string),
        url: url.to_string(),
        location: None,
        description: None,
        posted_at: None,
        salary: None,
    }
}

fn new_job(posting: Posting, guided: bool) -> Result<NewJob, Error> {
    Ok(NewJob {
        posting,
        guided,
        sent_by_you: false,
        by: tester()?,
        reason: "invented by add-test-jobs".to_string(),
    })
}

async fn step(store: &Store, id: i64, step: Step, by: Actor, reason: &str) -> Result<(), Error> {
    store
        .act(id, &Action::new(step, by, reason))
        .await
        .map(|_| ())
}

/// A job at awaiting approval, reached by the usual three steps.
async fn to_awaiting(store: &Store, id: i64) -> Result<(), Error> {
    let by = tester()?;
    step(store, id, Step::Shortlist, by.clone(), "invented shortlist").await?;
    step(store, id, Step::DraftWritten, by.clone(), "invented draft").await?;
    step(store, id, Step::ReviewPassed, by, "invented review").await
}

async fn found_bare(store: &Store) -> Result<bool, Error> {
    let (_, created) = store
        .add_and_report(new_job(
            posting("https://example.com/test-found-bare", None, None),
            false,
        )?)
        .await?;
    Ok(created)
}

async fn found_full(store: &Store) -> Result<bool, Error> {
    let mut full = posting(
        "https://example.com/test-found-full",
        Some("Harbor Logistics (test)"),
        Some("Platform Engineer"),
    );
    full.location = Some("Remote, Europe".to_string());
    full.description =
        Some("An invented posting for the test board. Nothing here is a real job.".to_string());
    // 2026-12-10T00:00:00Z
    full.posted_at = Some(1_796_860_800_000.0);
    full.salary = Some(Salary {
        min: Some(90_000.0),
        max: Some(120_000.0),
        currency: Some("EUR".to_string()),
    });
    let (_, created) = store.add_and_report(new_job(full, false)?).await?;
    Ok(created)
}

async fn shortlisted_paused(store: &Store) -> Result<bool, Error> {
    let (job, created) = store
        .add_and_report(new_job(
            posting(
                "https://example.com/test-shortlisted",
                Some("Lumen Health (test)"),
                Some("Backend Engineer"),
            ),
            false,
        )?)
        .await?;
    if created {
        step(
            store,
            job.id,
            Step::Shortlist,
            tester()?,
            "invented shortlist",
        )
        .await?;
        store.set_job_paused(job.id, true).await?;
    }
    Ok(created)
}

async fn awaiting(store: &Store) -> Result<bool, Error> {
    let (job, created) = store
        .add_and_report(new_job(
            posting(
                "https://example.com/test-awaiting",
                Some("Northgate Labs (test)"),
                Some("Data Engineer"),
            ),
            false,
        )?)
        .await?;
    if created {
        to_awaiting(store, job.id).await?;
    }
    Ok(created)
}

async fn needs_you(store: &Store) -> Result<bool, Error> {
    let (job, created) = store
        .add_and_report(new_job(
            posting(
                "https://example.com/test-needs-you",
                Some("Kestrel Bank (test)"),
                Some("Risk Analyst"),
            ),
            false,
        )?)
        .await?;
    if created {
        to_awaiting(store, job.id).await?;
        step(
            store,
            job.id,
            Step::NeedsYou,
            tester()?,
            "invented question for you",
        )
        .await?;
    }
    Ok(created)
}

async fn saved(store: &Store) -> Result<bool, Error> {
    let (job, created) = store
        .add_and_report(new_job(
            posting(
                "https://example.com/test-saved",
                Some("Orchid Games (test)"),
                Some("Designer"),
            ),
            false,
        )?)
        .await?;
    if created {
        to_awaiting(store, job.id).await?;
        step(
            store,
            job.id,
            Step::Save,
            Actor::You,
            "invented save by you",
        )
        .await?;
    }
    Ok(created)
}

async fn skipped(store: &Store) -> Result<bool, Error> {
    let (job, created) = store
        .add_and_report(new_job(
            posting(
                "https://example.com/test-skipped",
                Some("Pioneer Media (test)"),
                Some("Editor"),
            ),
            false,
        )?)
        .await?;
    if created {
        to_awaiting(store, job.id).await?;
        step(
            store,
            job.id,
            Step::Skip,
            Actor::You,
            "invented skip by you",
        )
        .await?;
    }
    Ok(created)
}

/// A guided job, which you submit yourself: it is never sent by the agent, so it does not count toward the cap.
async fn submitted_guided(store: &Store) -> Result<bool, Error> {
    let (job, created) = store
        .add_and_report(new_job(
            posting(
                "https://example.com/test-submitted",
                Some("Summit Energy (test)"),
                Some("Grid Engineer"),
            ),
            true,
        )?)
        .await?;
    if created {
        to_awaiting(store, job.id).await?;
        step(
            store,
            job.id,
            Step::Approve,
            Actor::You,
            "invented approval by you",
        )
        .await?;
        step(
            store,
            job.id,
            Step::YouSubmitted,
            Actor::You,
            "invented submit by you",
        )
        .await?;
    }
    Ok(created)
}
