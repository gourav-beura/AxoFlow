//! The commands: `add`, `pause`, `resume` and `cap`. They are how you try the system until the dashboard API and its
//! controls exist. Each one changes the database and prints one line; bad input names what to fix.

use axoflow_db::{NewJob, Posting, Store};
use axoflow_pipeline::stage::Actor;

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
}

/// What a pause or resume applies to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Target {
    Job(i64),
    All,
}

/// Reads the arguments after the program name. A usage error says what to type.
pub fn parse(args: &[String]) -> Result<Command, String> {
    let usage = "usage: axoflow-backend serve | add --platform P --company C --title T --url U | pause <job-id>|--all | resume <job-id>|--all | cap <number>";
    let (name, rest) = args.split_first().ok_or_else(|| usage.to_string())?;
    match name.as_str() {
        "serve" if rest.is_empty() => Ok(Command::Serve),
        "add" => {
            let platform = flag(rest, "--platform")?;
            let company = flag(rest, "--company")?;
            let title = flag(rest, "--title")?;
            let url = flag(rest, "--url")?;
            Ok(Command::Add {
                platform,
                company,
                title,
                url,
            })
        }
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

fn flag(rest: &[String], name: &str) -> Result<String, String> {
    let value = rest
        .windows(2)
        .find(|pair| pair[0] == name)
        .map(|pair| pair[1].trim().to_string())
        .filter(|value| !value.is_empty());
    value.ok_or_else(|| format!("{name} needs a value, such as: {name} greenhouse"))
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
        Command::Add {
            platform,
            company,
            title,
            url,
        } => {
            let job = store
                .add(NewJob {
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
            Ok(format!("job {} is {}", job.id, job.state.stage().as_str()))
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
