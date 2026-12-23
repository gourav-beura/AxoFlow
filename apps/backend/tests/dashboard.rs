//! The dashboard listener (AC1 to AC10, and the settings of AC8): the two endpoints in the contract's shape, the login and
//! host check in front of every request, the built files on the same origin, the listeners kept apart, and a database
//! fault that carries no detail. The requests are plain HTTP over a socket, so each test controls every header.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use axoflow_backend::access::Access;
use axoflow_backend::dashboard::router;
use axoflow_backend::files::Files;
use axoflow_backend::server::{DashboardEndpoint, run_all};
use axoflow_backend::settings::{Config, ConfigError, Dashboard, check_stand_in, valid_login};
use axoflow_backend::stations::stand_in::StandIns;
use axoflow_db::Store;
use axoflow_pipeline::stage::Step;
use support::{TOKEN, act, fresh, new_job, server_pool, to_awaiting, you};
use tokio::net::TcpListener;

const LOGIN: &str = "dev@example.com";

/// One HTTP answer: the status, the header lines in lower case, and the body.
struct Answer {
    status: u16,
    headers: String,
    body: String,
}

impl Answer {
    fn header(&self, name: &str) -> Option<String> {
        self.headers.lines().find_map(|line| {
            line.strip_prefix(&format!("{name}:"))
                .map(|value| value.trim().to_string())
        })
    }
}

/// Sends one request on a fresh socket and reads the whole answer. `headers` are sent as given; the request is HTTP/1.1
/// with `Connection: close`.
async fn raw(addr: SocketAddr, method: &str, path: &str, headers: &[(&str, &str)]) -> Answer {
    let mut request = format!("{method} {path} HTTP/1.1\r\n");
    let mut has_host = false;
    for (name, value) in headers {
        has_host |= name.eq_ignore_ascii_case("host");
        request.push_str(&format!("{name}: {value}\r\n"));
    }
    if !has_host {
        request.push_str(&format!("Host: {addr}\r\n"));
    }
    request.push_str("Connection: close\r\n\r\n");
    tokio::task::spawn_blocking(move || {
        let mut stream = TcpStream::connect(addr).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        let mut bytes = Vec::new();
        stream.read_to_end(&mut bytes).unwrap();
        let split = bytes
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
            .unwrap();
        let head = String::from_utf8_lossy(&bytes[..split]).to_string();
        let body = String::from_utf8_lossy(&bytes[split + 4..]).to_string();
        let status = head
            .split_whitespace()
            .nth(1)
            .and_then(|code| code.parse::<u16>().ok())
            .unwrap();
        Answer {
            status,
            headers: head
                .lines()
                .skip(1)
                .map(str::to_ascii_lowercase)
                .collect::<Vec<_>>()
                .join("\n"),
            body,
        }
    })
    .await
    .unwrap()
}

/// A request with the one allowed login and the dashboard's loopback host.
async fn as_owner(addr: SocketAddr, method: &str, path: &str) -> Answer {
    raw(addr, method, path, &[("Tailscale-User-Login", LOGIN)]).await
}

fn access_for(hosts: Vec<String>) -> Access {
    Access::new(&Dashboard {
        login: LOGIN.to_string(),
        addr: "127.0.0.1:8131".parse().unwrap(),
        hosts,
        files: None,
    })
}

/// Serves the dashboard router on a loopback port and returns its address.
async fn serve_dashboard(store: Store, files: Option<Files>, hosts: Vec<String>) -> SocketAddr {
    let app = router(store, files, access_for(hosts));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    addr
}

/// Checks a JSON body against a named schema in openapi.json, with the package's own validator.
fn validates(schema: &str, body: &str) {
    let script = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../packages/api/scripts/validate-response.mjs"
    );
    let mut child = Command::new("node")
        .arg(script)
        .arg(schema)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .expect("node runs the contract validator");
    child
        .stdin
        .take()
        .unwrap()
        .write_all(body.as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{schema} rejected the body: {}\n{body}",
        String::from_utf8_lossy(&output.stderr)
    );
}

static COUNTER: AtomicU64 = AtomicU64::new(0);

/// A folder of built files: an index page, one script, and a file outside the folder that no path may reach.
fn built_folder() -> (PathBuf, PathBuf) {
    let base = std::env::temp_dir().join(format!(
        "axoflow-dashboard-{}-{}",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed)
    ));
    let root = base.join("dist");
    std::fs::create_dir_all(root.join("assets")).unwrap();
    std::fs::write(
        root.join("index.html"),
        "<!doctype html><title>board</title>",
    )
    .unwrap();
    std::fs::write(root.join("assets").join("app.js"), "console.log(1);").unwrap();
    let secret = base.join("secret.txt");
    std::fs::write(&secret, "outside the folder").unwrap();
    (root, base)
}

#[tokio::test]
async fn ac1_the_list_is_the_contract_newest_first_with_the_empty_fields() {
    let (store, _) = fresh("ac1 list").await;
    let first = store
        .add(new_job("https://example.com/ac1-first"))
        .await
        .unwrap();
    let second = store
        .add(new_job("https://example.com/ac1-second"))
        .await
        .unwrap();
    store.set_job_paused(second.id, true).await.unwrap();
    let addr = serve_dashboard(store.clone(), None, Vec::new()).await;

    let answer = as_owner(addr, "GET", "/api/jobs").await;
    assert_eq!(answer.status, 200, "{}", answer.body);
    assert_eq!(
        answer.header("content-type").as_deref(),
        Some("application/json")
    );
    assert_eq!(answer.header("cache-control").as_deref(), Some("no-store"));
    assert_eq!(
        answer.header("x-content-type-options").as_deref(),
        Some("nosniff")
    );
    validates("JobsResponse", &answer.body);
    let body: serde_json::Value = serde_json::from_str(&answer.body).unwrap();
    let jobs = body["jobs"].as_array().unwrap();
    let ids: Vec<&str> = jobs.iter().map(|job| job["id"].as_str().unwrap()).collect();
    assert_eq!(ids, vec![second.id.to_string(), first.id.to_string()]);
    assert_eq!(jobs[0]["paused"], true);
    assert_eq!(jobs[1]["paused"], false);
    assert_eq!(jobs[0]["platform"], "greenhouse");
    assert_eq!(jobs[0]["source"], "test");
    assert!(jobs[0]["remote"].is_null());
    assert_eq!(jobs[0]["flags"], serde_json::json!([]));
    assert!(jobs[0]["foundAt"].as_str().unwrap().ends_with('Z'));

    let empty_store = fresh("ac1 empty").await.0;
    let empty = serve_dashboard(empty_store, None, Vec::new()).await;
    let answer = as_owner(empty, "GET", "/api/jobs").await;
    assert_eq!(answer.body, "{\"jobs\":[]}");
}

#[tokio::test]
async fn ac2_one_application_validates_with_its_history_and_the_posting() {
    let (store, _) = fresh("ac2 application").await;
    let id = to_awaiting(&store, "https://example.com/ac2-application").await;
    store.act(id, &act(Step::Approve, you())).await.unwrap();
    let addr = serve_dashboard(store, None, Vec::new()).await;

    let answer = as_owner(addr, "GET", &format!("/api/jobs/{id}")).await;
    assert_eq!(answer.status, 200, "{}", answer.body);
    assert_eq!(answer.header("cache-control").as_deref(), Some("no-store"));
    validates("Application", &answer.body);
    let body: serde_json::Value = serde_json::from_str(&answer.body).unwrap();
    assert_eq!(body["job"]["stage"], "ready");
    assert_eq!(
        body["posting"]["url"],
        "https://example.com/ac2-application"
    );
    assert_eq!(body["history"][0]["text"], "found by the feed");
    assert_eq!(body["history"][0]["by"], "scout");
    let last = body["history"].as_array().unwrap().last().unwrap();
    assert_eq!(last["by"], "you");
    assert_eq!(last["verdict"], serde_json::Value::Null);
    assert_eq!(body["replies"], serde_json::json!([]));
    assert!(body["brief"].is_null() && body["proof"].is_null());
}

#[tokio::test]
async fn ac3_an_unknown_or_non_canonical_id_is_a_contract_404() {
    let (store, _) = fresh("ac3 ids").await;
    let id = store
        .add(new_job("https://example.com/ac3"))
        .await
        .unwrap()
        .id;
    let addr = serve_dashboard(store, None, Vec::new()).await;

    let missing = as_owner(addr, "GET", "/api/jobs/999999").await;
    assert_eq!(missing.status, 404);
    validates("Error", &missing.body);
    assert_eq!(
        missing.body,
        "{\"code\":\"not_found\",\"message\":\"No job has this id.\"}"
    );
    for text in ["j_001", "0", "-1", "007", "9223372036854775808"] {
        let answer = as_owner(addr, "GET", &format!("/api/jobs/{text}")).await;
        assert_eq!(answer.status, 404, "{text}: {}", answer.body);
        assert!(answer.body.contains("not_found"), "{text}");
    }
    let stored = as_owner(addr, "GET", &format!("/api/jobs/{id}")).await;
    assert_eq!(stored.status, 200);
}

/// The refusals (AC4): every path and method, with no login, an empty one, another one, two, and a Tailscale-encoded
/// value. Each gets 403 with the contract's `forbidden` error, and no login is in the answer.
#[tokio::test]
async fn ac4_only_the_one_login_is_answered_on_every_path_and_method() {
    let (store, _) = fresh("ac4 login").await;
    let (root, base) = built_folder();
    let files = Files::open(&root).unwrap();
    let addr = serve_dashboard(store.clone(), Some(files), Vec::new()).await;

    let bad_logins: Vec<Vec<(&str, &str)>> = vec![
        vec![],
        vec![("Tailscale-User-Login", "")],
        vec![("Tailscale-User-Login", "other@example.com")],
        vec![
            ("Tailscale-User-Login", LOGIN),
            ("Tailscale-User-Login", LOGIN),
        ],
        vec![("Tailscale-User-Login", "=?utf-8?q?dev=40example.com?=")],
    ];
    let paths = [
        "/",
        "/index.html",
        "/assets/app.js",
        "/api/jobs",
        "/api/jobs/1",
        "/api/unknown",
        "/mcp",
    ];
    for headers in &bad_logins {
        for path in paths {
            for method in ["GET", "POST"] {
                let answer = raw(addr, method, path, headers).await;
                assert_eq!(
                    answer.status, 403,
                    "{method} {path} {headers:?}: {}",
                    answer.body
                );
                assert_eq!(answer.body, axoflow_backend::access::FORBIDDEN_BODY);
                assert!(!answer.body.contains("example.com"), "{}", answer.body);
            }
        }
    }
    let forbidden: serde_json::Value =
        serde_json::from_str(axoflow_backend::access::FORBIDDEN_BODY).unwrap();
    assert_eq!(forbidden["code"], "forbidden");
    validates("Error", axoflow_backend::access::FORBIDDEN_BODY);

    // The same request with the one login, in capitals, is answered.
    let upper = raw(
        addr,
        "GET",
        "/api/jobs",
        &[("Tailscale-User-Login", "DEV@EXAMPLE.COM")],
    )
    .await;
    assert_eq!(upper.status, 200);
    let _ = std::fs::remove_dir_all(base);
}

#[tokio::test]
async fn ac5_only_a_dashboard_host_name_or_a_loopback_name_is_accepted() {
    let (store, _) = fresh("ac5 host").await;
    let addr = serve_dashboard(
        store,
        None,
        vec!["cephilab.tail6bc98a.ts.net:8446".to_string()],
    )
    .await;
    let login = ("Tailscale-User-Login", LOGIN);

    let tailnet = raw(
        addr,
        "GET",
        "/api/jobs",
        &[login, ("Host", "cephilab.tail6bc98a.ts.net:8446")],
    )
    .await;
    assert_eq!(tailnet.status, 200, "{}", tailnet.body);
    let loopback = raw(addr, "GET", "/api/jobs", &[login, ("Host", "localhost")]).await;
    assert_eq!(loopback.status, 200);
    let ipv4 = raw(
        addr,
        "GET",
        "/api/jobs",
        &[login, ("Host", "127.0.0.1:9999")],
    )
    .await;
    assert_eq!(ipv4.status, 200);
    let ipv6 = raw(addr, "GET", "/api/jobs", &[login, ("Host", "[::1]:8131")]).await;
    assert_eq!(ipv6.status, 200);

    for host in [
        "cephilab.tail6bc98a.ts.net",
        "cephilab.tail6bc98a.ts.net:8447",
        "evil.example.net:8446",
        "",
    ] {
        let answer = raw(addr, "GET", "/api/jobs", &[login, ("Host", host)]).await;
        assert_eq!(answer.status, 403, "host {host:?}");
        assert_eq!(answer.body, axoflow_backend::access::FORBIDDEN_BODY);
    }
    let twice = raw(
        addr,
        "GET",
        "/api/jobs",
        &[login, ("Host", "localhost"), ("Host", "localhost")],
    )
    .await;
    assert_eq!(twice.status, 403);
}

#[tokio::test]
async fn ac7_a_write_is_405_and_changes_nothing() {
    let (store, options) = fresh("ac7 writes").await;
    store.add(new_job("https://example.com/ac7")).await.unwrap();
    let addr = serve_dashboard(store.clone(), None, Vec::new()).await;
    let before = store.list_jobs().await.unwrap().jobs.len();

    for path in ["/api/jobs", "/api/jobs/1", "/api/approvals"] {
        let answer = as_owner(addr, "POST", path).await;
        assert_eq!(answer.status, 405, "{path}");
    }
    let pool = server_pool(options).await;
    let rows: i64 = sqlx::query_scalar("SELECT count(*) FROM jobs")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(rows as usize, before);
    assert_eq!(before, 1);
}

#[tokio::test]
async fn ac9_the_built_files_are_on_the_same_origin_and_stay_inside_the_folder() {
    let (store, _) = fresh("ac9 files").await;
    let (root, base) = built_folder();
    let files = Files::open(&root).unwrap();
    let addr = serve_dashboard(store, Some(files), Vec::new()).await;
    let owner = |path: &'static str| as_owner(addr, "GET", path);

    let page = owner("/").await;
    assert_eq!(page.status, 200);
    assert!(page.body.contains("board"));
    assert_eq!(
        page.header("content-type").as_deref(),
        Some("text/html; charset=utf-8")
    );

    let asset = owner("/assets/app.js").await;
    assert_eq!(asset.status, 200);
    assert_eq!(
        asset.header("content-type").as_deref(),
        Some("text/javascript; charset=utf-8")
    );

    let client_route = owner("/jobs/12").await;
    assert_eq!(client_route.status, 200);
    assert!(client_route.body.contains("board"));

    let missing = owner("/assets/missing.js").await;
    assert_eq!(missing.status, 404);

    let unknown_api = owner("/api/unknown").await;
    assert_eq!(unknown_api.status, 404);
    assert_eq!(
        unknown_api.body,
        "{\"code\":\"not_found\",\"message\":\"No job has this id.\"}"
    );

    for path in [
        "/../secret.txt",
        "/%2e%2e/secret.txt",
        "/..%2fsecret.txt",
        "/assets/../../secret.txt",
        "/assets/%2e%2e/%2e%2e/secret.txt",
        "/%2e%2e%5csecret.txt",
    ] {
        let answer = as_owner(addr, "GET", path).await;
        assert!(
            !answer.body.contains("outside the folder"),
            "{path} reached a file outside the folder"
        );
        assert_ne!(answer.status, 200, "{path}");
    }
    let _ = std::fs::remove_dir_all(base);
}

#[tokio::test]
async fn ac9_a_folder_without_an_index_page_is_refused_by_name() {
    let base = std::env::temp_dir().join(format!("axoflow-no-index-{}", std::process::id()));
    std::fs::create_dir_all(&base).unwrap();
    let error = Files::open(&base).unwrap_err();
    assert!(error.contains("index.html"), "{error}");
    let _ = std::fs::remove_dir_all(base);
}

/// AC10: a database fault gives the contract's `internal` error with no SQL, address or stored text, and the next
/// request works again without a restart.
#[tokio::test]
async fn ac10_a_database_fault_is_internal_with_no_detail_and_recovers() {
    let (store, options) = fresh("ac10 fault").await;
    store
        .add(new_job("https://example.com/ac10"))
        .await
        .unwrap();
    let addr = serve_dashboard(store, None, Vec::new()).await;
    let pool = server_pool(options).await;

    sqlx::query("ALTER TABLE jobs RENAME TO jobs_away")
        .execute(&pool)
        .await
        .unwrap();
    let broken = as_owner(addr, "GET", "/api/jobs").await;
    assert_eq!(broken.status, 500, "{}", broken.body);
    assert_eq!(
        broken.body,
        "{\"code\":\"internal\",\"message\":\"Something went wrong on the server. Try again in a moment.\"}"
    );
    for word in ["jobs", "SELECT", "postgres", "password", "127.0.0.1"] {
        assert!(!broken.body.contains(word), "{word} in {}", broken.body);
    }
    let broken_job = as_owner(addr, "GET", "/api/jobs/1").await;
    assert_eq!(broken_job.status, 500);

    sqlx::query("ALTER TABLE jobs_away RENAME TO jobs")
        .execute(&pool)
        .await
        .unwrap();
    let recovered = as_owner(addr, "GET", "/api/jobs").await;
    assert_eq!(recovered.status, 200, "{}", recovered.body);
    validates("JobsResponse", &recovered.body);
}

/// AC6: the two listeners keep apart. The dashboard never reaches a tool, and the tools endpoint never returns jobs.
#[tokio::test]
async fn ac6_the_dashboard_and_the_tools_listener_stay_apart() {
    let (store, _) = fresh("ac6 listeners").await;
    store.add(new_job("https://example.com/ac6")).await.unwrap();
    let tools = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let tools_addr = tools.local_addr().unwrap();
    let dashboard_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let dashboard_addr = dashboard_listener.local_addr().unwrap();
    let endpoint = DashboardEndpoint {
        listener: dashboard_listener,
        access: access_for(Vec::new()),
        files: None,
    };
    let server = tokio::spawn(run_all(
        store,
        tools,
        TOKEN.to_string(),
        Vec::new(),
        Some(endpoint),
        StandIns,
        std::future::pending::<()>(),
        Duration::from_secs(1),
    ));
    tokio::time::sleep(Duration::from_millis(50)).await;

    let mcp_on_dashboard = raw(
        dashboard_addr,
        "POST",
        "/mcp",
        &[
            ("Tailscale-User-Login", LOGIN),
            ("Authorization", &format!("Bearer {TOKEN}")),
            ("Content-Type", "application/json"),
        ],
    )
    .await;
    assert_ne!(
        mcp_on_dashboard.status, 200,
        "the dashboard must not run a tool"
    );
    let jobs_on_tools = raw(
        tools_addr,
        "GET",
        "/api/jobs",
        &[("Authorization", &format!("Bearer {TOKEN}"))],
    )
    .await;
    assert_eq!(jobs_on_tools.status, 404);
    assert!(!jobs_on_tools.body.contains("example.com"));
    let jobs_on_dashboard = as_owner(dashboard_addr, "GET", "/api/jobs").await;
    assert_eq!(jobs_on_dashboard.status, 200);
    server.abort();
}

/// AC8: `serve` refuses a missing, blank or malformed dashboard setting and names it without its value. Nothing turns the
/// login check off.
#[test]
fn ac8_the_dashboard_settings_fail_closed_and_name_only_the_setting() {
    let base = [
        (
            "DATABASE_URL",
            "postgres://axoflow:secret-password@127.0.0.1:5432/axoflow",
        ),
        ("AXOFLOW_TOOLS_TOKEN", TOKEN),
        ("AXOFLOW_STATIONS", "stand-in"),
    ];
    let with = |extra: &[(&'static str, &'static str)]| -> Vec<(&'static str, &'static str)> {
        let mut pairs: Vec<(&str, &str)> = base.to_vec();
        pairs.extend_from_slice(extra);
        pairs
    };
    let read = |pairs: Vec<(&'static str, &'static str)>| {
        let owned: Vec<(String, String)> = pairs
            .into_iter()
            .map(|(key, value)| (key.to_string(), value.to_string()))
            .collect();
        Config::from_lookup(move |name| {
            owned
                .iter()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.clone())
        })
    };

    let good = read(with(&[("AXOFLOW_DASHBOARD_LOGIN", "dev@example.com")])).unwrap();
    assert_eq!(good.dashboard.addr.to_string(), "127.0.0.1:8131");
    assert_eq!(good.dashboard.login, LOGIN);

    assert_eq!(
        read(with(&[])),
        Err(ConfigError::Missing("AXOFLOW_DASHBOARD_LOGIN"))
    );
    let blank = read(with(&[("AXOFLOW_DASHBOARD_LOGIN", "  ")])).unwrap_err();
    assert_eq!(blank, ConfigError::Missing("AXOFLOW_DASHBOARD_LOGIN"));
    for login in [
        "dev",
        "a@b@c",
        "dev @example.com",
        "dev\"@example.com",
        "dev$@example.com",
        "@example.com",
    ] {
        assert!(!valid_login(login), "{login}");
    }
    let bad_login = read(with(&[("AXOFLOW_DASHBOARD_LOGIN", "dev=x@example.com")])).unwrap_err();
    let text = bad_login.to_string();
    assert!(text.starts_with("AXOFLOW_DASHBOARD_LOGIN "), "{text}");
    assert!(!text.contains("dev=x"), "{text}");

    let public = read(with(&[
        ("AXOFLOW_DASHBOARD_LOGIN", "dev@example.com"),
        ("AXOFLOW_DASHBOARD_ADDR", "0.0.0.0:8131"),
    ]))
    .unwrap_err();
    assert!(
        public.to_string().starts_with("AXOFLOW_DASHBOARD_ADDR "),
        "{public}"
    );
    let bad_hosts = read(with(&[
        ("AXOFLOW_DASHBOARD_LOGIN", "dev@example.com"),
        ("AXOFLOW_DASHBOARD_HOSTS", "https://evil.example.net"),
    ]))
    .unwrap_err();
    assert!(
        bad_hosts
            .to_string()
            .starts_with("AXOFLOW_DASHBOARD_HOSTS "),
        "{bad_hosts}"
    );
    let with_files = read(with(&[
        ("AXOFLOW_DASHBOARD_LOGIN", "dev@example.com"),
        ("AXOFLOW_DASHBOARD_FILES", "/app/dashboard"),
    ]))
    .unwrap();
    assert_eq!(
        with_files.dashboard.files,
        Some(PathBuf::from("/app/dashboard"))
    );
}

#[test]
fn the_add_test_jobs_command_runs_only_with_the_stand_in_stations() {
    assert!(check_stand_in(Some("stand-in")).is_ok());
    for value in [Some("real"), Some(""), None] {
        assert!(check_stand_in(value).is_err(), "{value:?}");
    }
    let message = check_stand_in(Some("real")).unwrap_err().to_string();
    assert!(message.starts_with("AXOFLOW_STATIONS "), "{message}");
}
