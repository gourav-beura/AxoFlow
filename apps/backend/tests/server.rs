//! The server's run: the lease sweep on its timer with no tool call (AC9), the grace after a stop signal (SIGINT and
//! SIGTERM), and the step that finishes or is cut at the grace.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use std::time::Duration;

use axoflow_backend::access::Access;
use axoflow_backend::server::{
    DashboardEndpoint, SHUTDOWN_GRACE, run, run_all, serve_with, shutdown_signal,
};
use axoflow_backend::settings::{Config, Dashboard};
use axoflow_backend::stations::stand_in::StandIns;
use axoflow_backend::tracing::Tracer;
use axoflow_pipeline::stage::{Stage, Step};
use axoflow_reporting::Reporter;
use axoflow_resume::ClaudeReader;
use serde_json::json;
use support::{
    Script, TOKEN, act, call, fresh, new_job, send_step_and_keep_socket, station, to_awaiting,
    verdict, wait_until_claimed, you,
};
use tokio::net::TcpListener;

async fn listener() -> TcpListener {
    TcpListener::bind("127.0.0.1:0").await.unwrap()
}

fn url_of(listener: &TcpListener) -> String {
    format!("http://{}/mcp", listener.local_addr().unwrap())
}

/// AC9: a claim in `submitting` whose lease runs out is moved to `needs_you` by the server's timer, within one renewal
/// interval, with no tool call.
#[tokio::test]
async fn ac9_an_expired_submit_is_swept_by_the_running_server_with_no_tool_call() {
    let (store, _options) = fresh("sweep timer").await;
    store.set_lease_timing(2, 1).await.unwrap();
    let id = to_awaiting(&store, "https://example.com/sweep").await;
    store.act(id, &act(Step::Approve, you())).await.unwrap();
    let claim = store.claim_job(id, "filler").await.unwrap();
    store
        .start_submitting(id, claim.number, station("filler"), "start")
        .await
        .unwrap();

    let listener = listener().await;
    let server = tokio::spawn(run(
        store.clone(),
        listener,
        TOKEN.to_string(),
        Vec::new(),
        StandIns,
        std::future::pending::<()>(),
        Duration::from_secs(5),
    ));
    let started = std::time::Instant::now();
    loop {
        if store.job(id).await.unwrap().state.stage() == Stage::NeedsYou {
            break;
        }
        assert!(
            started.elapsed() < Duration::from_secs(8),
            "the sweep did not move the job to you in time"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let history: Vec<String> = sqlx::query_scalar(
        "SELECT who FROM job_history WHERE job_id = $1 ORDER BY id DESC LIMIT 1",
    )
    .bind(id)
    .fetch_all(&support::db::server_pool(_options.clone()).await)
    .await
    .unwrap();
    assert_eq!(history, vec!["lease-sweeper".to_string()]);
    server.abort();
}

/// The grace: a step that is running when the stop signal comes finishes and is saved, and the server then stops.
#[tokio::test]
async fn a_step_running_at_the_stop_signal_finishes_within_the_grace() {
    let (store, _options) = fresh("grace finish").await;
    let id = store
        .add(new_job("https://example.com/grace-finish"))
        .await
        .unwrap()
        .id;
    let slow = Script::with(Stage::Found, Ok(verdict(4.5, &[]))).slow(Duration::from_millis(1500));
    let listener = listener().await;
    let url = url_of(&listener);
    let (stop, stopping) = tokio::sync::oneshot::channel::<()>();
    let server = tokio::spawn(run(
        store.clone(),
        listener,
        TOKEN.to_string(),
        Vec::new(),
        slow,
        async move {
            let _ = stopping.await;
        },
        Duration::from_secs(10),
    ));
    let step_url = url.clone();
    let step = tokio::spawn(async move { call(&step_url, "step", json!({"job_id": id})).await });
    tokio::time::sleep(Duration::from_millis(300)).await;
    stop.send(()).unwrap();

    let answer = step.await.unwrap().unwrap();
    assert_eq!(
        answer["result"], "moved",
        "the running step gets its answer"
    );
    tokio::time::timeout(Duration::from_secs(5), server)
        .await
        .expect("the server stops when the step is done, not at the end of the grace")
        .unwrap()
        .unwrap();
    assert_eq!(
        store.job(id).await.unwrap().state.stage(),
        Stage::Shortlisted
    );
}

/// The grace with a client gone: a step whose client left before the stop still finishes within the grace, and the server
/// does not stop until its result is saved.
#[tokio::test]
async fn a_step_whose_client_left_before_the_stop_finishes_within_the_grace() {
    let (store, _options) = fresh("grace client gone").await;
    let id = store
        .add(new_job("https://example.com/grace-client-gone"))
        .await
        .unwrap()
        .id;
    let slow = Script::with(Stage::Found, Ok(verdict(4.5, &[]))).slow(Duration::from_millis(2000));
    let listener = listener().await;
    let url = url_of(&listener);
    let (stop, stopping) = tokio::sync::oneshot::channel::<()>();
    let server = tokio::spawn(run(
        store.clone(),
        listener,
        TOKEN.to_string(),
        Vec::new(),
        slow,
        async move {
            let _ = stopping.await;
        },
        Duration::from_secs(10),
    ));
    let socket = send_step_and_keep_socket(&url, id).await;
    wait_until_claimed(&store, id).await;
    drop(socket);
    tokio::time::sleep(Duration::from_millis(100)).await;
    let stopped = std::time::Instant::now();
    stop.send(()).unwrap();

    server.await.unwrap().unwrap();
    assert!(
        stopped.elapsed() < Duration::from_secs(6),
        "the server stopped when the step was done, not at the end of the grace"
    );
    assert_eq!(
        store.job(id).await.unwrap().state.stage(),
        Stage::Shortlisted,
        "the server waited for the step that its client had left"
    );
}

/// The same on the path `serve` takes, with the dashboard's listener running: a running step gets the 10 seconds, and the
/// server stops as soon as the step is saved.
#[tokio::test]
async fn serve_waits_for_a_running_step_and_stops_when_it_is_saved() {
    assert_eq!(SHUTDOWN_GRACE, Duration::from_secs(10));
    let (store, options) = fresh("serve grace").await;
    let id = store
        .add(new_job("https://example.com/serve-grace"))
        .await
        .unwrap()
        .id;
    let slow = Script::with(Stage::Found, Ok(verdict(4.5, &[]))).slow(Duration::from_millis(3000));
    // `serve_with` binds the address itself, so a free port is picked here and released for it.
    let mut config = config(&options);
    config.addr = listener().await.local_addr().unwrap();
    let url = format!("http://{}/mcp", config.addr);
    let address = config.addr;
    let (stop, stopping) = tokio::sync::oneshot::channel::<()>();
    let server = tokio::spawn(serve_with(config, slow, async move {
        let _ = stopping.await;
    }));
    let started = std::time::Instant::now();
    while tokio::net::TcpStream::connect(address).await.is_err() {
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "serve did not start listening"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let socket = send_step_and_keep_socket(&url, id).await;
    wait_until_claimed(&store, id).await;
    drop(socket);
    tokio::time::sleep(Duration::from_millis(100)).await;
    let stopped = std::time::Instant::now();
    stop.send(()).unwrap();

    server.await.unwrap().unwrap();
    assert!(
        stopped.elapsed() < Duration::from_secs(8),
        "the server stopped when the step was done, not at the end of the grace"
    );
    assert_eq!(
        store.job(id).await.unwrap().state.stage(),
        Stage::Shortlisted,
        "the server waited for the step"
    );
}

/// The grace ends: a step still running when it runs out is not waited for, so the server stops first and the step's
/// result is not saved. The lease recovers the claim later.
#[tokio::test]
async fn a_step_still_running_when_the_grace_ends_is_not_waited_for() {
    let (store, _options) = fresh("grace cut").await;
    let id = store
        .add(new_job("https://example.com/grace-cut"))
        .await
        .unwrap()
        .id;
    let slow = Script::with(Stage::Found, Ok(verdict(4.5, &[]))).slow(Duration::from_secs(4));
    let listener = listener().await;
    let url = url_of(&listener);
    let (stop, stopping) = tokio::sync::oneshot::channel::<()>();
    let server = tokio::spawn(run(
        store.clone(),
        listener,
        TOKEN.to_string(),
        Vec::new(),
        slow,
        async move {
            let _ = stopping.await;
        },
        Duration::from_millis(500),
    ));
    let step_url = url.clone();
    tokio::spawn(async move { call(&step_url, "step", json!({"job_id": id})).await });
    tokio::time::sleep(Duration::from_millis(300)).await;
    let stopped = std::time::Instant::now();
    stop.send(()).unwrap();
    server.await.unwrap().unwrap();
    assert!(
        stopped.elapsed() < Duration::from_secs(2),
        "the server stopped at the grace, not when the step ended"
    );
    assert_eq!(store.job(id).await.unwrap().state.stage(), Stage::Found);
}

/// Both stop signals start the same shutdown: SIGTERM from a service manager or Docker, and Ctrl-C (SIGINT).
#[tokio::test]
async fn sigterm_and_sigint_both_start_the_shutdown() {
    for signal in ["TERM", "INT"] {
        let waiting = tokio::spawn(shutdown_signal());
        tokio::time::sleep(Duration::from_millis(300)).await;
        let status = std::process::Command::new("kill")
            .args([format!("-{signal}"), std::process::id().to_string()])
            .status()
            .unwrap();
        assert!(status.success(), "could not send SIG{signal}");
        tokio::time::timeout(Duration::from_secs(5), waiting)
            .await
            .unwrap_or_else(|_| panic!("SIG{signal} did not start the shutdown"))
            .unwrap();
    }
}

/// The server's routing check: a listener made here answers the endpoint with the token.
#[tokio::test]
async fn the_listener_answers_with_the_token() {
    let (store, _options) = fresh("listener").await;
    let listener = listener().await;
    let url = url_of(&listener);
    let server = tokio::spawn(run(
        store,
        listener,
        TOKEN.to_string(),
        Vec::new(),
        StandIns,
        std::future::pending::<()>(),
        Duration::from_secs(1),
    ));
    let answer = call(&url, "board", json!({"queue": "prepare"}))
        .await
        .unwrap();
    assert_eq!(answer["queue"], "prepare");
    server.abort();
}

/// The settings `serve` takes, for a test database. Both addresses are free loopback ports the system picks.
fn config(options: &sqlx::postgres::PgConnectOptions) -> Config {
    let url = support::db::url_of(options);
    Config {
        database_url: url,
        addr: "127.0.0.1:0".parse().unwrap(),
        token: TOKEN.to_string(),
        hosts: Vec::new(),
        dashboard: Dashboard {
            login: "dev@example.com".to_string(),
            addr: "127.0.0.1:0".parse().unwrap(),
            hosts: Vec::new(),
            files: None,
        },
        anthropic_api_key: None,
        storage: None,
        tracing: None,
        reporting: Default::default(),
        pull_jobs: false,
    }
}

/// A dashboard address that another program holds stops `serve`, and the message names the address.
#[tokio::test]
async fn serve_fails_and_names_a_dashboard_address_it_cannot_bind() {
    let (_store, options) = fresh("serve bind").await;
    let taken = listener().await;
    let mut config = config(&options);
    config.dashboard.addr = taken.local_addr().unwrap();
    let error = serve_with(config.clone(), StandIns, std::future::ready(()))
        .await
        .unwrap_err();
    assert_eq!(
        error,
        format!("could not listen on {}", config.dashboard.addr)
    );
}

/// A files folder with no `index.html` stops `serve`, and the message names the setting.
#[tokio::test]
async fn serve_names_the_files_setting_for_a_folder_with_no_index_page() {
    let (_store, options) = fresh("serve files").await;
    let folder = std::env::temp_dir().join(format!("axoflow-serve-files-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    let mut config = config(&options);
    config.dashboard.files = Some(folder.clone());
    let error = serve_with(config, StandIns, std::future::ready(()))
        .await
        .unwrap_err();
    assert!(error.starts_with("AXOFLOW_DASHBOARD_FILES "), "{error}");
    let _ = std::fs::remove_dir(folder);
}

/// One stop signal closes both listeners.
#[tokio::test]
async fn the_stop_signal_stops_both_listeners() {
    let (store, _options) = fresh("both stop").await;
    let tools = listener().await;
    let dashboard = listener().await;
    let addresses = [tools.local_addr().unwrap(), dashboard.local_addr().unwrap()];
    let access = Access::new(&Dashboard {
        login: "dev@example.com".to_string(),
        addr: addresses[1],
        hosts: Vec::new(),
        files: None,
    });
    let (stop, stopping) = tokio::sync::oneshot::channel::<()>();
    let server = tokio::spawn(run_all(
        store,
        tools,
        TOKEN.to_string(),
        Vec::new(),
        Some(DashboardEndpoint {
            listener: dashboard,
            access,
            files: None,
            parser: None::<ClaudeReader>,
            storage: None,
            pull_jobs: false,
            tracer: Tracer::off(),
            reporter: Reporter::off(),
        }),
        StandIns,
        async move {
            let _ = stopping.await;
        },
        // Far longer than the wait below, so a listener that ignores the signal cannot be ended by the grace.
        Duration::from_secs(60),
    ));
    for address in addresses {
        assert!(tokio::net::TcpStream::connect(address).await.is_ok());
    }
    stop.send(()).unwrap();
    tokio::time::timeout(Duration::from_secs(5), server)
        .await
        .expect("both listeners stop on the signal, well before the grace ends")
        .unwrap()
        .unwrap();
    for address in addresses {
        assert!(
            tokio::net::TcpStream::connect(address).await.is_err(),
            "{address} still listens"
        );
    }
}
