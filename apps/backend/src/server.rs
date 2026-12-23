//! `serve`: migrates the database, starts the endpoint on loopback, and sweeps the leases that run out. When a stop
//! signal comes (Ctrl-C or SIGTERM), it takes no new steps and lets running ones finish for up to 10 seconds; what is
//! left is recovered by the lease.

use std::future::Future;
use std::time::Duration;

use axoflow_db::Store;
use tokio::sync::watch;

use crate::http::router;
use crate::runner::STATION_LIMIT;
use crate::settings::Config;
use crate::stations::Stations;
use crate::stations::stand_in::StandIns;
use crate::tools::Tools;

/// How long running steps may finish after a stop signal.
pub const SHUTDOWN_GRACE: Duration = Duration::from_secs(10);

/// Runs the server with the stand-ins until a stop signal, with the grace above.
pub async fn serve(config: Config) -> Result<(), String> {
    serve_with(config, StandIns, shutdown_signal()).await
}

/// Migrates the database named in `config`, then runs the server until `shutdown` completes.
pub async fn serve_with<S, F>(config: Config, stations: S, shutdown: F) -> Result<(), String>
where
    S: Stations,
    F: Future<Output = ()> + Send + 'static,
{
    let store = Store::connect(&config.database_url)
        .await
        .map_err(|error| error.to_string())?;
    store.migrate().await.map_err(|error| error.to_string())?;
    let listener = tokio::net::TcpListener::bind(config.addr)
        .await
        .map_err(|_| format!("could not listen on {}", config.addr))?;
    run(
        store,
        listener,
        config.token,
        config.hosts,
        stations,
        shutdown,
        SHUTDOWN_GRACE,
    )
    .await
}

/// Runs the endpoint on `listener` and the lease sweep on `store` until `shutdown` completes, then lets running steps
/// finish for `grace` before returning.
pub async fn run<S, F>(
    store: Store,
    listener: tokio::net::TcpListener,
    token: String,
    hosts: Vec<String>,
    stations: S,
    shutdown: F,
    grace: Duration,
) -> Result<(), String>
where
    S: Stations,
    F: Future<Output = ()> + Send + 'static,
{
    let addr = listener
        .local_addr()
        .map_err(|_| "the listener has no address".to_string())?;
    let tools = Tools::new(store.clone(), stations, STATION_LIMIT);
    let in_flight = tools.in_flight();
    let app = router(tools, token, hosts);
    let sweep = tokio::spawn(sweep_leases(store));

    // The stop signal is seen by the server (which stops taking connections) and by the grace timer.
    let (stop, stopped) = watch::channel(false);
    let mut graced = stopped.clone();
    let mut serving = stopped;
    tokio::spawn(async move {
        shutdown.await;
        let _ = stop.send(true);
    });
    let server = axum::serve(listener, app).with_graceful_shutdown(async move {
        let _ = serving.wait_for(|stopping| *stopping).await;
    });
    let grace_ends = async move {
        let _ = graced.wait_for(|stopping| *stopping).await;
        tokio::time::sleep(grace).await;
    };
    tokio::pin!(grace_ends);
    println!("tools server listening on {addr}");

    let outcome = tokio::select! {
        result = server.into_future() => match result {
            Err(error) => Err(format!("the server stopped: {error}")),
            Ok(()) => {
                // The connections have closed, but a step whose client left is still running and its result is not
                // saved yet. Wait for it until the grace ends.
                tokio::select! {
                    () = in_flight.idle() => {}
                    () = &mut grace_ends => {}
                }
                Ok(())
            }
        },
        () = &mut grace_ends => Ok(()),
    };
    sweep.abort();
    outcome
}

/// Completes when the process is asked to stop: Ctrl-C (SIGINT), or SIGTERM from a service manager or Docker.
pub async fn shutdown_signal() {
    use tokio::signal::unix::{SignalKind, signal};
    match signal(SignalKind::terminate()) {
        Ok(mut terminate) => {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {}
                _ = terminate.recv() => {}
            }
        }
        Err(_) => {
            let _ = tokio::signal::ctrl_c().await;
        }
    }
}

/// Processes the leases that have run out, once per renewal interval, so a dead loop's job is recovered without a call.
/// A job whose stored state the rules refuse is logged by its ID and left for a person to look at.
pub async fn sweep_leases(store: Store) {
    loop {
        let renew = match store.settings().await {
            Ok(settings) => u64::try_from(settings.renew_seconds).unwrap_or(60),
            Err(_) => 60,
        };
        tokio::time::sleep(Duration::from_secs(renew.max(1))).await;
        match store.expire_leases().await {
            Ok(unreadable) => {
                for id in unreadable {
                    eprintln!(
                        "tools server: skipped stored job {id} in the lease sweep: its state is not one the rules accept"
                    );
                }
            }
            Err(error) => eprintln!("tools server: the lease sweep failed: {error}"),
        }
    }
}
