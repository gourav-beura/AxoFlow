//! Reads one company feed and screens its postings. Used by `packages/pipeline/scripts/try-feed.ts`.
//!
//! Usage: `try-feed <greenhouse|lever|ashby|workday> <board> <criteria.json>`. The criteria file is read first, so a
//! wrong file stops the run before any job board is contacted. Writes one result per posting as a JSON array on stdout,
//! in the order the board sent them. Notes (postings left out, a Workday list that was cut short) go to stderr.
//! A failure prints its message on stderr and exits 1.

use std::path::Path;
use std::process::ExitCode;
use std::time::{SystemTime, UNIX_EPOCH};

use axoflow_feeds::{Platform, load_criteria, read_feed};
use axoflow_pipeline::{screen, url_key};
use serde::Serialize;

const USAGE: &str = "usage: try-feed <greenhouse|lever|ashby|workday> <board> <criteria.json>";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    title: String,
    location: Option<String>,
    url_key: String,
    pass: bool,
    by: &'static str,
    reason: String,
    score: Option<f64>,
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> Result<(), String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [platform_name, board, criteria_path] = args.as_slice() else {
        return Err(USAGE.to_string());
    };
    let platform = Platform::from_name(platform_name)
        .ok_or_else(|| format!("unknown platform \"{platform_name}\". {USAGE}"))?;
    let input = load_criteria(Path::new(criteria_path)).map_err(|error| error.to_string())?;

    let now = now_ms()?;
    let feed = read_feed(platform, board, now).map_err(|error| error.to_string())?;
    if feed.skipped > 0 {
        eprintln!(
            "{} {} postings had no usable title or URL and were skipped.",
            feed.skipped,
            platform.name()
        );
    }
    if feed.truncated {
        eprintln!(
            "{} stopped after 2,000 postings, so the list may be incomplete. Only the first 2,000 were screened.",
            platform.name()
        );
    }

    let rows: Vec<Row> = feed
        .postings
        .iter()
        .map(|job| {
            let result = screen(job, &input.criteria, &input.profile, now);
            Row {
                title: job.title.clone(),
                location: job.location.clone(),
                url_key: url_key(&job.url),
                pass: result.pass,
                by: result.by.as_str(),
                reason: result.reason,
                score: result.score,
            }
        })
        .collect();

    let stdout = std::io::stdout().lock();
    serde_json::to_writer(stdout, &rows)
        .map_err(|error| format!("could not write the results: {error}"))?;
    println!();
    Ok(())
}

fn now_ms() -> Result<f64, String> {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| format!("the clock is before 1970: {error}"))?;
    Ok(elapsed.as_millis() as f64)
}
