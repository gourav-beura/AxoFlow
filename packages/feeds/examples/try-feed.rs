//! Reads one company feed and screens its postings. Used by `packages/pipeline/scripts/try-feed.ts`.
//!
//! Usage: `try-feed <greenhouse|lever|ashby|workday> <board> <criteria.json>`. The criteria file is read first, so a
//! wrong file stops the run before any job board is contacted. Writes one result per posting as a JSON array on stdout,
//! in the order the board sent them. Notes (postings left out, a Workday list that was cut short) go to stderr.
//! A failure prints its message on stderr and exits 1.

use std::io::{self, Write};
use std::path::Path;
use std::process::ExitCode;
use std::time::{SystemTime, UNIX_EPOCH};

use axoflow_feeds::{Feed, Platform, load_criteria, read_feed, skipped_note};
use axoflow_pipeline::{hard_filter, screen, url_key};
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
    // Workday's details are asked for only for the postings the hard filters let through.
    let feed = read_feed(platform, board, now, &|job| {
        hard_filter(job, &input.criteria, &input.profile, now).is_none()
    })
    .map_err(|error| error.to_string())?;
    write_notes(platform, &feed, &mut io::stderr().lock())
        .map_err(|error| format!("could not write the notes: {error}"))?;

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

    let stdout = io::stdout().lock();
    serde_json::to_writer(stdout, &rows)
        .map_err(|error| format!("could not write the results: {error}"))?;
    println!();
    Ok(())
}

/// Says what the results leave out, so a partial list is never shown as the full one.
fn write_notes(platform: Platform, feed: &Feed, out: &mut impl Write) -> io::Result<()> {
    if let Some(note) = skipped_note(platform, feed.skipped) {
        writeln!(out, "{note}")?;
    }
    if feed.truncated {
        writeln!(
            out,
            "{} stopped after 2,000 postings, so the list may be incomplete. Only the first 2,000 were screened.",
            platform.name()
        )?;
    }
    Ok(())
}

fn now_ms() -> Result<f64, String> {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| format!("the clock is before 1970: {error}"))?;
    Ok(elapsed.as_millis() as f64)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn notes(skipped: usize, truncated: bool) -> String {
        let feed = Feed {
            postings: Vec::new(),
            skipped,
            truncated,
        };
        let mut out = Vec::new();
        write_notes(Platform::Workday, &feed, &mut out).expect("write to memory");
        String::from_utf8(out).expect("UTF-8")
    }

    #[test]
    fn a_cut_short_list_and_skipped_postings_are_both_said() {
        let text = notes(2, true);
        assert!(
            text.contains("2 workday postings had no usable title or URL"),
            "{text}"
        );
        assert!(text.contains("the list may be incomplete"), "{text}");
    }

    #[test]
    fn a_complete_list_has_no_notes() {
        assert_eq!(notes(0, false), "");
    }
}
