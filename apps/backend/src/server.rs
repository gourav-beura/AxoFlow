//! `serve`: migrates the database, starts the endpoint on loopback, and sweeps the leases that run out. When a stop
//! signal comes (Ctrl-C or SIGTERM), it takes no new steps and lets running ones finish for up to 10 seconds; what is
//! left is recovered by the lease.

use std::future::{Future, IntoFuture};
use std::time::Duration;

use axoflow_db::Store;
use axoflow_reporting::{Fault, Reporter};
use axoflow_resume::{ClaudeLetters, ClaudeReader, ClaudeScorer};
use axoflow_storage::Storage;
use tokio::sync::watch;

use crate::access::Access;
use crate::dashboard;
use crate::files::Files;
use crate::fill::{self, Filling};
use crate::http::router;
use crate::pull::{self, ReadFeed};
use crate::reports;
use crate::resume::ResumeParser;
use crate::runner::STATION_LIMIT;
use crate::scoring::{self, Scoring};
use crate::settings::{Config, WorkerSettings};
use crate::stations::stand_in::StandIns;
use crate::stations::{Letters, Live, Stations};
use crate::tools::Tools;
use crate::tracing::Tracer;
use crate::writing::{self, Writing};

/// How long running steps may finish after a stop signal.
pub const SHUTDOWN_GRACE: Duration = Duration::from_secs(10);

/// The dashboard's listener and what it checks and serves: the access check, the built files if any, what reads a
/// résumé, if anything does, and the store its files are kept in, if one is set up.
pub struct DashboardEndpoint<P = ClaudeReader> {
    pub listener: tokio::net::TcpListener,
    pub access: Access,
    pub files: Option<Files>,
    pub parser: Option<P>,
    pub storage: Option<Storage>,
    /// Whether this server reads the company boards, which the dashboard is told.
    pub pull_jobs: bool,
    /// Server master switch for a real delegated click. Ships off.
    pub delegated_submit_master: bool,
    /// Where the record of each model call goes.
    pub tracer: Tracer,
    /// Where errors and page views go.
    pub reporter: Reporter,
    /// Whether this server scores jobs, and what the scoring task last found.
    pub scoring: Scoring,
    /// Whether this server writes letters, and until when writing waits.
    pub writing: Writing,
}

/// Runs the server with the stand-ins until a stop signal, with the grace above, and fills forms when an apply worker
/// is set up.
pub async fn serve(config: Config) -> Result<(), String> {
    let worker = Config::worker_from_env().map_err(|error| error.to_string())?;
    serve_filling(
        config,
        StandIns,
        pull::live_reader(),
        worker,
        shutdown_signal(),
    )
    .await
}

/// As `serve_reading`, with the reader of the real job boards.
pub async fn serve_with<S, F>(config: Config, stations: S, shutdown: F) -> Result<(), String>
where
    S: Stations,
    F: Future<Output = ()> + Send + 'static,
{
    serve_reading(config, stations, pull::live_reader(), shutdown).await
}

/// Migrates the database named in `config`, then runs the tools endpoint and the dashboard until `shutdown` completes,
/// and the pull of the company boards beside them when it is on, and match scoring when it is on and there is a key. The built files are checked before anything else
/// starts, so a bad folder stops the start with nothing changed.
pub async fn serve_reading<S, F>(
    config: Config,
    stations: S,
    read: ReadFeed,
    shutdown: F,
) -> Result<(), String>
where
    S: Stations,
    F: Future<Output = ()> + Send + 'static,
{
    serve_filling(config, stations, read, None, shutdown).await
}

/// As `serve_reading`, and with the apply worker that fills forms, when one is given (docs/adr/0062-live-filling.md).
pub async fn serve_filling<S, F>(
    config: Config,
    stations: S,
    read: ReadFeed,
    worker: Option<WorkerSettings>,
    shutdown: F,
) -> Result<(), String>
where
    S: Stations,
    F: Future<Output = ()> + Send + 'static,
{
    let files = match &config.dashboard.files {
        Some(folder) => Some(
            Files::open(folder).map_err(|reason| format!("AXOFLOW_DASHBOARD_FILES {reason}"))?,
        ),
        None => None,
    };
    let parser = config.anthropic_api_key.as_ref().and_then(|key| {
        // A key the client cannot send turns reading off; the rest of the server still works.
        ClaudeReader::new(key.expose())
            .map_err(|_| eprintln!("ANTHROPIC_API_KEY cannot be used, so résumés are not read"))
            .ok()
    });
    let storage = match &config.storage {
        Some(settings) => Some(settings.open().map_err(|error| error.to_string())?),
        None => None,
    };
    let tracer = Tracer::start(config.tracing.as_ref())?;
    let reporter = reports::start(&config.reporting);
    reports::report_panics(reporter.clone());
    let store = Store::connect(&config.database_url)
        .await
        .map_err(|error| error.to_string())?;
    store.migrate().await.map_err(|error| error.to_string())?;
    let listener = tokio::net::TcpListener::bind(config.addr)
        .await
        .map_err(|_| format!("could not listen on {}", config.addr))?;
    let dashboard_listener = tokio::net::TcpListener::bind(config.dashboard.addr)
        .await
        .map_err(|_| format!("could not listen on {}", config.dashboard.addr))?;
    let scorer = scorer_for(
        config.anthropic_api_key.as_ref().map(|key| key.expose()),
        config.pull_jobs,
    );
    let scoring = Scoring::new(scorer.is_some());
    let (stop_scoring, scoring_stopped) = watch::channel(false);
    let claude = config
        .anthropic_api_key
        .as_ref()
        .and_then(|key| ClaudeLetters::new(key.expose()));
    let writing = Writing::new(claude.is_some());
    let stations = Live::new(
        stations,
        Letters {
            store: store.clone(),
            claude,
            writing: writing.clone(),
            tracer: tracer.clone(),
            reporter: reporter.clone(),
        },
    );
    let writing_task = writing.is_on().then(|| {
        tokio::spawn(writing::run(
            store.clone(),
            stations.clone(),
            writing::CHECK_EVERY,
            scoring_stopped.clone(),
        ))
    });
    let scoring_task = scorer.map(|scorer| {
        tokio::spawn(scoring::run(
            store.clone(),
            scorer,
            scoring.clone(),
            tracer.clone(),
            reporter.clone(),
            scoring::CHECK_EVERY,
            scoring_stopped,
        ))
    });
    // The stop signal also tells the scoring task, which finishes the call it is in.
    let (signalled, mut signal_time) = watch::channel(None);
    let shutdown = async move {
        shutdown.await;
        let _ = stop_scoring.send(true);
        let _ = signalled.send(Some(tokio::time::Instant::now()));
    };
    let fill_helpers = fill::Helpers {
        claude: config
            .anthropic_api_key
            .as_ref()
            .and_then(|key| ClaudeLetters::new(key.expose())),
        tracer: tracer.clone(),
        storage: storage.clone(),
        writing: writing.clone(),
    };
    let dashboard = DashboardEndpoint {
        listener: dashboard_listener,
        access: Access::new(&config.dashboard),
        files,
        parser,
        storage,
        pull_jobs: config.pull_jobs,
        delegated_submit_master: config.delegated_submit_master,
        tracer,
        reporter: reporter.clone(),
        scoring,
        writing,
    };
    let pulling = config.pull_jobs.then(|| {
        tokio::spawn(pull::run(
            store.clone(),
            pull::seed_boards(),
            read,
            pull::CHECK_EVERY,
            reporter,
        ))
    });
    let filling = worker.map_or_else(Filling::default, |settings| {
        Filling::start_with(
            store.clone(),
            settings.worker(),
            fill_helpers,
            fill::Timing::default(),
            fill::monotonic(),
        )
    });
    let outcome = run_filling(
        store,
        listener,
        config.token,
        config.hosts,
        Some(dashboard),
        filling.clone(),
        stations,
        shutdown,
        SHUTDOWN_GRACE,
    )
    .await;
    // No browser is left with a form open behind the server.
    if tokio::time::timeout(SHUTDOWN_GRACE, filling.stop_all())
        .await
        .is_err()
    {
        eprintln!("fill: the worker did not stop its fills in time");
    }
    if let Some(task) = scoring_task {
        let since = *signal_time.borrow_and_update();
        finish_scoring(task, since, SHUTDOWN_GRACE).await;
    }
    // A call under way is finished within the same grace. One that is cut off keeps its reservation.
    if let Some(task) = writing_task {
        let since = *signal_time.borrow();
        finish_scoring(task, since, SHUTDOWN_GRACE).await;
    }
    // What the pull has not saved is read again after a restart.
    if let Some(pulling) = pulling {
        pulling.abort();
    }
    outcome
}

/// What scores jobs, when this server does: it needs a key to call with and the pull, which gives it jobs to score.
pub fn scorer_for(api_key: Option<&str>, pull_jobs: bool) -> Option<ClaudeScorer> {
    api_key.filter(|_| pull_jobs).and_then(ClaudeScorer::new)
}

/// Gives the scoring task what is left of the grace since the stop signal, so that a create call under way finishes,
/// and then ends it. A batch that is not confirmed is counted as spent.
pub async fn finish_scoring(
    mut task: tokio::task::JoinHandle<()>,
    signalled: Option<tokio::time::Instant>,
    grace: Duration,
) {
    let left = signalled.map_or(Duration::ZERO, |at| grace.saturating_sub(at.elapsed()));
    if tokio::time::timeout(left, &mut task).await.is_err() {
        task.abort();
    }
}

/// Runs the endpoint on `listener` and the lease sweep on `store` until `shutdown` completes, then lets running steps
/// finish for `grace` before returning. No dashboard listener runs here.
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
    let no_dashboard: Option<DashboardEndpoint> = None;
    run_all(
        store,
        listener,
        token,
        hosts,
        no_dashboard,
        stations,
        shutdown,
        grace,
    )
    .await
}

/// As `run`, and with the dashboard's listener when one is given. Both listeners stop on the same signal.
#[expect(
    clippy::too_many_arguments,
    reason = "each argument is a separate setting of the server, and a struct would only carry them to this one call"
)]
pub async fn run_all<S, F, P>(
    store: Store,
    listener: tokio::net::TcpListener,
    token: String,
    hosts: Vec<String>,
    dashboard: Option<DashboardEndpoint<P>>,
    stations: S,
    shutdown: F,
    grace: Duration,
) -> Result<(), String>
where
    S: Stations,
    F: Future<Output = ()> + Send + 'static,
    P: ResumeParser,
{
    run_filling(
        store,
        listener,
        token,
        hosts,
        dashboard,
        Filling::default(),
        stations,
        shutdown,
        grace,
    )
    .await
}

/// As `run_all`, with the fill list the dashboard reads and Apply adds to.
#[expect(
    clippy::too_many_arguments,
    reason = "each argument is a separate setting of the server, and a struct would only carry them to this one call"
)]
async fn run_filling<S, F, P>(
    store: Store,
    listener: tokio::net::TcpListener,
    token: String,
    hosts: Vec<String>,
    dashboard: Option<DashboardEndpoint<P>>,
    filling: Filling,
    stations: S,
    shutdown: F,
    grace: Duration,
) -> Result<(), String>
where
    S: Stations,
    F: Future<Output = ()> + Send + 'static,
    P: ResumeParser,
{
    let addr = listener
        .local_addr()
        .map_err(|_| "the listener has no address".to_string())?;
    let tools = Tools::new(store.clone(), stations, STATION_LIMIT);
    let in_flight = tools.in_flight();
    let app = router(tools, token, hosts);
    let reporter = dashboard
        .as_ref()
        .map(|endpoint| endpoint.reporter.clone())
        .unwrap_or_default();
    let sweep = tokio::spawn(sweep_leases(store.clone(), reporter));

    // The stop signal is seen by the servers (which stop taking connections) and by the grace timer.
    let (stop, stopped) = watch::channel(false);
    let mut graced = stopped.clone();
    let mut serving = stopped.clone();
    let mut dashboard_serving = stopped;
    tokio::spawn(async move {
        shutdown.await;
        let _ = stop.send(true);
    });
    let server = axum::serve(listener, app).with_graceful_shutdown(async move {
        let _ = serving.wait_for(|stopping| *stopping).await;
    });
    let mut tracer = Tracer::off();
    let dashboard_server = match dashboard {
        Some(endpoint) => {
            let dashboard_addr = endpoint
                .listener
                .local_addr()
                .map_err(|_| "the dashboard listener has no address".to_string())?;
            let app = dashboard::router(
                store,
                endpoint.files,
                endpoint.access,
                endpoint.parser,
                endpoint.storage,
                endpoint.pull_jobs,
            )
            .layer(axum::Extension(endpoint.tracer.clone()))
            .layer(axum::Extension(endpoint.scoring))
            .layer(axum::Extension(endpoint.writing))
            .layer(axum::Extension(filling))
            .layer(axum::Extension(crate::delegated::Master(
                endpoint.delegated_submit_master,
            )));
            let app = reports::with_reporter(app, endpoint.reporter);
            tracer = endpoint.tracer;
            println!("dashboard listening on {dashboard_addr}");
            Some(
                axum::serve(endpoint.listener, app).with_graceful_shutdown(async move {
                    let _ = dashboard_serving.wait_for(|stopping| *stopping).await;
                }),
            )
        }
        None => None,
    };
    let grace_ends = async move {
        let _ = graced.wait_for(|stopping| *stopping).await;
        tokio::time::sleep(grace).await;
    };
    tokio::pin!(grace_ends);
    println!("tools server listening on {addr}");

    let tools_serving = async {
        server
            .into_future()
            .await
            .map_err(|error| format!("the server stopped: {error}"))
    };
    let dashboard_serving = async {
        match dashboard_server {
            Some(server) => server
                .into_future()
                .await
                .map_err(|error| format!("the dashboard stopped: {error}")),
            // No dashboard: nothing to wait for, so the join ends when the tools server does.
            None => Ok(()),
        }
    };
    let both = async { tokio::try_join!(tools_serving, dashboard_serving).map(|_| ()) };
    tokio::pin!(both);

    let outcome = tokio::select! {
        result = &mut both => match result {
            Err(error) => Err(error),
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
    // After the requests, so that their traces are among those sent.
    tracer.stop().await;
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
pub async fn sweep_leases(store: Store, reporter: Reporter) {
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
            Err(error) => {
                eprintln!("tools server: the lease sweep failed: {error}");
                reporter.error(Fault::LeaseSweep);
            }
        }
    }
}
