//! Screens postings for scripts. Reads `{"criteria", "profile", "jobs"}` as JSON on stdin and writes one
//! result per job, in order, as a JSON array on stdout. Used by `scripts/try-feed.ts`.

use std::io::{self, Read, Write};
use std::time::{SystemTime, UNIX_EPOCH};

use axoflow_pipeline::{Criteria, Job, Profile, screen, url_key};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Input {
    criteria: Criteria,
    profile: Profile,
    jobs: Vec<Job>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Output {
    url_key: String,
    pass: bool,
    by: &'static str,
    reason: String,
    score: Option<f64>,
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut stdin = String::new();
    io::stdin().read_to_string(&mut stdin)?;
    let input: Input = serde_json::from_str(&stdin)?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as f64;

    let results: Vec<Output> = input
        .jobs
        .iter()
        .map(|job| {
            let result = screen(job, &input.criteria, &input.profile, now);
            Output {
                url_key: url_key(&job.url),
                pass: result.pass,
                by: result.by.as_str(),
                reason: result.reason,
                score: result.score,
            }
        })
        .collect();

    let mut stdout = io::stdout().lock();
    serde_json::to_writer(&mut stdout, &results)?;
    writeln!(stdout)?;
    Ok(())
}
