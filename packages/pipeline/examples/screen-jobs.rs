//! Screens postings for scripts. Reads `{"criteria", "profile", "jobs"}` as JSON on stdin and writes one
//! result per job, in order, as a JSON array on stdout. Used by `scripts/try-feed.ts`.

#![allow(
    clippy::disallowed_methods,
    reason = "this example is the stdin and stdout bridge for try-feed.ts, so it reads input, writes output and reads the clock"
)]

use std::io::{self, Read, Write};
use std::time::{SystemTime, UNIX_EPOCH};

use axoflow_pipeline::{Criteria, Job, Profile, screen, url_key};
use serde::{Deserialize, Serialize};
use serde_json::Value;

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

/// Reads each section on its own, so an error names the section it came from. A whole-document parse
/// would report a line and column inside the generated stdin, which the user never wrote.
fn read_input(stdin: &str) -> Result<Input, String> {
    let value: Value =
        serde_json::from_str(stdin).map_err(|error| format!("stdin is not JSON: {error}"))?;
    let section = |name: &str| value.get(name).cloned().unwrap_or(Value::Null);
    Ok(Input {
        criteria: serde_json::from_value(section("criteria"))
            .map_err(|error| format!("criteria: {error}"))?,
        profile: serde_json::from_value(section("profile"))
            .map_err(|error| format!("profile: {error}"))?,
        jobs: serde_json::from_value(section("jobs")).map_err(|error| format!("jobs: {error}"))?,
    })
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut stdin = String::new();
    io::stdin().read_to_string(&mut stdin)?;
    let input = read_input(&stdin)?;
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
