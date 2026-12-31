//! The tools server's program: `serve`, and the commands for trying the system.

use std::process::ExitCode;

use axoflow_backend::commands::{self, Command};
use axoflow_backend::move_resumes::{check_storage, move_resumes};
use axoflow_backend::reports::check_reporting;
use axoflow_backend::seed_test_env;
use axoflow_backend::server;
use axoflow_backend::settings::{self, Config};
use axoflow_backend::tracing::check_tracing;
use axoflow_db::Store;

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let command = match commands::parse(&args) {
        Ok(command) => command,
        Err(message) => {
            eprintln!("{message}");
            return ExitCode::from(2);
        }
    };
    let outcome = match command {
        Command::Serve => match Config::from_env() {
            Ok(config) => server::serve(config).await,
            Err(error) => Err(error.to_string()),
        },
        Command::CheckStorage => match Config::storage_from_env() {
            Ok(storage) => check_storage(&storage).await.map(|line| println!("{line}")),
            Err(error) => Err(error.to_string()),
        },
        Command::CheckTracing => match Config::tracing_from_env() {
            Ok(settings) => check_tracing(&settings)
                .await
                .map(|line| println!("{line}")),
            Err(error) => Err(error.to_string()),
        },
        Command::CheckReporting => check_reporting(Config::reporting_from_env()).await,
        Command::SeedTestEnv => seed_command().await,
        other => run_command(other).await,
    };
    match outcome {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}

async fn seed_command() -> Result<(), String> {
    // AXOFLOW_TEST_ENV, stand-in stations and loopback addresses are checked before any connection, so a production
    // process whose backend.env already has stand-in stations and loopback stores still writes nothing.
    let seed = settings::seed_test_env_from_env().map_err(|error| error.to_string())?;
    let store = Store::connect(&seed.database_url)
        .await
        .map_err(|error| error.to_string())?;
    store.migrate().await.map_err(|error| error.to_string())?;
    let storage = seed.open_storage().map_err(|error| error.to_string())?;
    let line = seed_test_env::run(&store, &storage).await?;
    println!("{line}");
    Ok(())
}

async fn run_command(command: Command) -> Result<(), String> {
    if command == Command::AddTestJobs {
        // Refused before any connection, so a machine with other stations writes nothing.
        settings::stand_in_from_env().map_err(|error| error.to_string())?;
    }
    // Refused before any connection when the file store is not set up.
    let storage = match command {
        Command::MoveResumes => {
            Some(Config::storage_from_env().map_err(|error| error.to_string())?)
        }
        _ => None,
    };
    let url = Config::database_from_env().map_err(|error| error.to_string())?;
    let store = Store::connect(&url)
        .await
        .map_err(|error| error.to_string())?;
    store.migrate().await.map_err(|error| error.to_string())?;
    let line = match storage {
        Some(storage) => move_resumes(&store, &storage).await?.line()?,
        None => commands::execute(&store, command).await?,
    };
    println!("{line}");
    Ok(())
}
