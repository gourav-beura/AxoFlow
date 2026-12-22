//! `serve`: migrates the database, starts the endpoint on loopback, and sweeps the leases that run out. On Ctrl-C it
//! takes no new steps and lets running ones finish for up to 10 seconds; what is left is recovered by the lease.

use std::time::Duration;

use axoflow_db::Store;

use crate::http::router;
use crate::runner::STATION_LIMIT;
use crate::settings::Config;
use crate::stations::stand_in::StandIns;
use crate::tools::Tools;

/// How long running steps may finish after Ctrl-C.
pub const SHUTDOWN_GRACE: Duration = Duration::from_secs(10);

/// Runs the server until Ctrl-C. Returns an error message that names what failed and holds no secret.
pub async fn serve(config: Config) -> Result<(), String> {
    let store = Store::connect(&config.database_url)
        .await
        .map_err(|error| error.to_string())?;
    store.migrate().await.map_err(|error| error.to_string())?;
    let listener = tokio::net::TcpListener::bind(config.addr)
        .await
        .map_err(|_| format!("could not listen on {}", config.addr))?;
    let tools = Tools::new(store.clone(), StandIns, STATION_LIMIT);
    let app = router(tools, config.token);
    tokio::spawn(sweep_leases(store));
    println!("tools server listening on {}", config.addr);

    tokio::select! {
        result = axum::serve(listener, app).with_graceful_shutdown(ctrl_c()) => {
            result.map_err(|error| format!("the server stopped: {error}"))
        }
        () = async {
            ctrl_c().await;
            tokio::time::sleep(SHUTDOWN_GRACE).await;
        } => Ok(()),
    }
}

async fn ctrl_c() {
    let _ = tokio::signal::ctrl_c().await;
}

/// Processes the leases that have run out, once per renewal interval, so a dead loop's job is recovered without a call.
async fn sweep_leases(store: Store) {
    loop {
        let renew = match store.settings().await {
            Ok(settings) => u64::try_from(settings.renew_seconds).unwrap_or(60),
            Err(_) => 60,
        };
        tokio::time::sleep(Duration::from_secs(renew.max(1))).await;
        if let Err(error) = store.expire_leases().await {
            eprintln!("tools server: the lease sweep failed: {error}");
        }
    }
}
