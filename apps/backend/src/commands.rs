//! The commands: `add`, `pause`, `resume`, `cap`, `add-test-jobs`, `remove-test-jobs`, `seed-test-env`, `reset-code`, `move-resumes`, `check-storage`, `check-tracing` and `check-reporting`. The first five are how you try the
//! system until the dashboard's controls exist. Each one changes the database and prints one line; bad input names what
//! to fix. `reset-code` is how the owner lets a candidate set a new password (docs/adr/0047-accounts.md). The deploy runs
//! `check-storage` and `move-resumes` (docs/adr/0049-resume-files-in-minio.md).

use axoflow_db::{NewJob, Posting, Store};
use axoflow_pipeline::account::check_email;
use axoflow_pipeline::stage::Actor;

use crate::session::{new_reset_code, reset_code_hash};
use crate::test_jobs;

/// One command, parsed from the arguments.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    Serve,
    Add {
        platform: String,
        company: String,
        title: String,
        url: String,
    },
    Pause(Target),
    Resume(Target),
    Cap(i64),
    /// Adds the fixed set of invented jobs. Refused unless the stand-in stations are set (checked by the caller).
    AddTestJobs,
    /// Seeds the invented first account, résumé, profile, answers and test jobs. The caller checks `AXOFLOW_TEST_ENV`,
    /// stand-in stations and loopback addresses before it connects.
    SeedTestEnv,
    /// Deletes the invented jobs that `add-test-jobs` added, and nothing else.
    RemoveTestJobs,
    /// Prints a one-use code with which the account of this email sets a new password.
    ResetCode {
        email: String,
    },
    /// Moves every résumé PDF still in Postgres to the object store. Run by the caller, which has the store.
    MoveResumes,
    /// Puts, reads back and matches a small fixed file in the object store. Run by the caller; needs no database.
    CheckStorage,
    /// Sends one invented trace to Langfuse (docs/adr/0055-langfuse-traces.md). Run by the caller; needs no database.
    CheckTracing,
    /// Sends one test error and one view of `/check` (docs/adr/0057-reporting-through-the-backend.md). Run by the
    /// caller; needs no database.
    CheckReporting,
}

/// What a pause or resume applies to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Target {
    Job(i64),
    All,
}

/// Reads the arguments after the program name. A usage error says what to type.
pub fn parse(args: &[String]) -> Result<Command, String> {
    let usage = "usage: axoflow-backend serve | add --platform P --company C --title T --url U | pause <job-id>|--all | resume <job-id>|--all | cap <number> | add-test-jobs | remove-test-jobs | seed-test-env | reset-code <email> | move-resumes | check-storage | check-tracing | check-reporting";
    let (name, rest) = args.split_first().ok_or_else(|| usage.to_string())?;
    match name.as_str() {
        "serve" if rest.is_empty() => Ok(Command::Serve),
        "add-test-jobs" if rest.is_empty() => Ok(Command::AddTestJobs),
        "remove-test-jobs" if rest.is_empty() => Ok(Command::RemoveTestJobs),
        "seed-test-env" if rest.is_empty() => Ok(Command::SeedTestEnv),
        "move-resumes" if rest.is_empty() => Ok(Command::MoveResumes),
        "check-storage" if rest.is_empty() => Ok(Command::CheckStorage),
        "check-tracing" if rest.is_empty() => Ok(Command::CheckTracing),
        "check-reporting" if rest.is_empty() => Ok(Command::CheckReporting),
        "add" => add(rest),
        "reset-code" => match rest {
            [email] => Ok(Command::ResetCode {
                email: email.clone(),
            }),
            _ => {
                Err("reset-code takes one email, such as: reset-code name@example.com".to_string())
            }
        },
        "pause" => Ok(Command::Pause(target(rest)?)),
        "resume" => Ok(Command::Resume(target(rest)?)),
        "cap" => match rest {
            [value] => value
                .parse::<i64>()
                .map(Command::Cap)
                .map_err(|_| "cap must be a whole number, 0 or more".to_string()),
            _ => Err("cap takes one number, such as: cap 60".to_string()),
        },
        _ => Err(usage.to_string()),
    }
}

/// The `add` arguments: each of the four flags once, each followed by its value. A flag's value cannot start with `--`,
/// and any other word is refused, so an unquoted value with spaces is never cut short without a message.
fn add(rest: &[String]) -> Result<Command, String> {
    const FLAGS: [(&str, &str); 4] = [
        ("--platform", "greenhouse"),
        ("--company", "\"Acme\""),
        ("--title", "\"Senior Engineer\""),
        ("--url", "https://boards.greenhouse.io/acme/jobs/1"),
    ];
    let mut values: [Option<String>; 4] = [None, None, None, None];
    let mut words = rest.iter();
    while let Some(word) = words.next() {
        let Some(index) = FLAGS.iter().position(|(name, _)| name == word) else {
            return Err(format!(
                "unexpected {word:?}: add takes --platform, --company, --title and --url, each followed by one value. Quote a value that has spaces, such as --title \"Senior Engineer\""
            ));
        };
        let (name, example) = FLAGS[index];
        let value = match words.next() {
            Some(value) if !value.starts_with("--") && !value.trim().is_empty() => value.trim(),
            _ => return Err(format!("{name} needs a value, such as: {name} {example}")),
        };
        if values[index].is_some() {
            return Err(format!("{name} is given more than once: give it once"));
        }
        values[index] = Some(value.to_string());
    }
    let [platform, company, title, url] = values;
    let missing = |index: usize| {
        let (name, example) = FLAGS[index];
        format!("{name} is missing: add {name} {example}")
    };
    Ok(Command::Add {
        platform: platform.ok_or_else(|| missing(0))?,
        company: company.ok_or_else(|| missing(1))?,
        title: title.ok_or_else(|| missing(2))?,
        url: url.ok_or_else(|| missing(3))?,
    })
}

fn target(rest: &[String]) -> Result<Target, String> {
    match rest {
        [flag] if flag == "--all" => Ok(Target::All),
        [id] => match id.parse::<i64>() {
            Ok(id) if id >= 1 => Ok(Target::Job(id)),
            _ => Err("the job ID must be a whole number, 1 or more".to_string()),
        },
        _ => Err("give one job ID, or --all".to_string()),
    }
}

/// Runs a command against the store, except `serve`, which the caller runs. Returns the line to print.
pub async fn execute(store: &Store, command: Command) -> Result<String, String> {
    match command {
        Command::Serve => Err("serve is started by the caller".to_string()),
        Command::SeedTestEnv => {
            Err("the caller runs this command, with the file store".to_string())
        }
        Command::MoveResumes | Command::CheckStorage => {
            Err("the caller runs this command, with the file store".to_string())
        }
        Command::CheckTracing => Err("the caller runs this command, with tracing".to_string()),
        Command::CheckReporting => Err("the caller runs this command, with reporting".to_string()),
        Command::AddTestJobs => {
            let outcome = test_jobs::add_test_jobs(store).await?;
            Ok(format!(
                "added {} test jobs; {} were already there",
                outcome.added, outcome.already_there
            ))
        }
        Command::RemoveTestJobs => {
            let removed = test_jobs::remove_test_jobs(store).await?;
            Ok(format!("removed {removed} test jobs"))
        }
        Command::Add {
            platform,
            company,
            title,
            url,
        } => {
            let (job, created) = store
                .add_and_report(NewJob {
                    posting: Posting {
                        platform,
                        source: "manual".to_string(),
                        requisition_id: None,
                        company: Some(company),
                        title: Some(title),
                        url,
                        location: None,
                        description: None,
                        posted_at: None,
                        salary: None,
                    },
                    guided: false,
                    sent_by_you: true,
                    by: Actor::You,
                    reason: "added by you".to_string(),
                })
                .await
                .map_err(|error| error.to_string())?;
            if !created {
                return Err(format!(
                    "job {} is already stored, as {}, so nothing was added. To act on it, use its ID with pause or resume",
                    job.id,
                    job.state.stage().as_str()
                ));
            }
            Ok(format!("job {} is {}", job.id, job.state.stage().as_str()))
        }
        Command::ResetCode { email } => {
            let email = check_email(&email).map_err(|refused| refused.to_string())?;
            let code = new_reset_code().map_err(|_| "no random bytes".to_string())?;
            let hash = reset_code_hash(&code).ok_or_else(|| "no code was made".to_string())?;
            let stored = store
                .set_reset_code(&email, hash)
                .await
                .map_err(|error| error.to_string())?;
            if !stored {
                return Err("no account has that email, so nothing was made".to_string());
            }
            Ok(format!("reset code: {code} (works once, for 1 hour)"))
        }
        Command::Pause(Target::Job(id)) => {
            store
                .set_job_paused(id, true)
                .await
                .map_err(|error| error.to_string())?;
            Ok(format!("job {id} is paused"))
        }
        Command::Resume(Target::Job(id)) => {
            store
                .set_job_paused(id, false)
                .await
                .map_err(|error| error.to_string())?;
            Ok(format!("job {id} is resumed"))
        }
        Command::Pause(Target::All) => {
            store
                .set_pause_all(true)
                .await
                .map_err(|error| error.to_string())?;
            Ok("pause all is on".to_string())
        }
        Command::Resume(Target::All) => {
            store
                .set_pause_all(false)
                .await
                .map_err(|error| error.to_string())?;
            Ok("pause all is off".to_string())
        }
        Command::Cap(cap) => {
            store
                .set_daily_cap(cap)
                .await
                .map_err(|error| error.to_string())?;
            Ok(format!("the daily cap is {cap}"))
        }
    }
}
