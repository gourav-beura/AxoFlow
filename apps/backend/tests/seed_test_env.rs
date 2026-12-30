//! Isolation of `seed-test-env` (AC8, AC9): it writes only with `AXOFLOW_TEST_ENV=1`, stand-in stations and loopback
//! addresses, never reads Claude, and production `serve` still builds Claude clients with `Client::new`.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

use axoflow_backend::access::Access;
use axoflow_backend::dashboard::router;
use axoflow_backend::password::Hasher;
use axoflow_backend::resume::ResumeParser;
use axoflow_backend::seed_test_env::{self, EMAIL, PASSWORD, invented_pdf};
use axoflow_backend::session::hash_secret;
use axoflow_backend::settings::{self, ConfigError, Dashboard};
use axoflow_db::Store;
use axoflow_pipeline::model_call::ModelCall;
use axoflow_pipeline::profile::Details;
use axoflow_resume::ReadError;
use axoflow_storage::Storage;
use support::{SESSION_COOKIE, fresh, test_storage};
use tokio::net::TcpListener;

#[derive(Clone)]
struct NoClaude;

impl ResumeParser for NoClaude {
    async fn read(&self, pdf: Vec<u8>) -> (Result<Details, ReadError>, ModelCall) {
        panic!(
            "seed-test-env must not read a résumé through Claude: {} bytes",
            pdf.len()
        );
    }
}

fn env(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
    let owned: Vec<(String, String)> = pairs
        .iter()
        .map(|(key, value)| ((*key).to_string(), (*value).to_string()))
        .collect();
    move |name: &str| {
        owned
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.clone())
    }
}

#[test]
fn production_serve_uses_client_new_and_does_not_take_a_loopback_claude_url() {
    let server = include_str!("../src/server.rs");
    assert!(
        server.contains("ClaudeReader::new"),
        "serve must still build the résumé reader with ClaudeReader::new"
    );
    assert!(
        server.contains("ClaudeLetters::new"),
        "serve must still build letter clients with ClaudeLetters::new"
    );
    assert!(
        !server.contains("with_client"),
        "production serve must not take a test client"
    );
    for line in server.lines() {
        if line.contains("ClaudeReader")
            || line.contains("ClaudeLetters")
            || line.contains("ClaudeScorer")
        {
            assert!(
                !line.contains("127.0.0.1")
                    && !line.contains("localhost")
                    && !line.contains("http://"),
                "serve must not take a loopback Claude URL: {line}"
            );
        }
    }
    let seed = include_str!("../src/seed_test_env.rs");
    assert!(
        !seed.contains("ANTHROPIC"),
        "the seed command must never name ANTHROPIC_*"
    );
}

#[test]
fn seed_test_env_settings_refuse_a_host_that_is_not_a_loopback_ip() {
    assert!(matches!(
        settings::require_loopback_database("postgres://u:p@127.0.0.1:5432/axoflow"),
        Ok(())
    ));
    let remote = settings::require_loopback_database("postgres://u:p@203.0.113.7:5432/axoflow");
    assert!(
        matches!(
            remote,
            Err(ConfigError::Invalid {
                name: "DATABASE_URL",
                ..
            })
        ),
        "{remote:?}"
    );
    assert!(settings::require_loopback_storage("http://127.0.0.1:9000").is_ok());
    assert!(settings::require_loopback_storage("http://[::1]:9000").is_ok());
    let remote = settings::require_loopback_storage("http://203.0.113.7:9000");
    assert!(
        matches!(
            remote,
            Err(ConfigError::Invalid {
                name: "AXOFLOW_STORAGE_ENDPOINT",
                ..
            })
        ),
        "{remote:?}"
    );
    let named = settings::require_loopback_storage("http://localhost:9000");
    assert!(named.is_err(), "{named:?}");
}

#[tokio::test]
async fn seed_test_env_creates_the_invented_account_profile_resume_answers_and_jobs() {
    let (store, _options) = fresh("seed env happy").await;
    let storage = test_storage();
    let line = seed_test_env::run(&store, &storage).await.unwrap();
    assert_eq!(line, format!("seeded {EMAIL}"));
    assert!(!line.to_lowercase().contains("password"));
    assert!(!line.contains(PASSWORD));

    let creds = store.credentials(EMAIL).await.unwrap().unwrap();
    let hasher = Hasher::default();
    assert!(
        hasher
            .verify(PASSWORD.to_string(), creds.password_hash.clone())
            .await
            .unwrap()
    );
    assert!(PASSWORD.chars().count() >= 15);

    let profile = store.profile(creds.account_id).await.unwrap().unwrap();
    assert_eq!(profile.details.name.as_deref(), Some("Casey Example"));
    assert_eq!(profile.details.email.as_deref(), Some(EMAIL));
    assert!(profile.resume.is_some());

    let file = store.resume_file(creds.account_id).await.unwrap().unwrap();
    let axoflow_db::ResumePlace::Store(stored) = file.place else {
        panic!("the résumé must be in MinIO, not Postgres");
    };
    let pdf = storage.get(&stored.key).await.unwrap();
    assert_eq!(pdf, invented_pdf());
    assert!(pdf.starts_with(b"%PDF"));

    let answers = store.answers(creds.account_id).await.unwrap();
    assert!(
        answers
            .iter()
            .any(|answer| answer.key.question.id == "target_titles"),
        "{answers:?}"
    );

    let me = store
        .start_session(
            &creds,
            hash_secret(SESSION_COOKIE.split_once('=').unwrap().1),
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(store.list_jobs(me.account_id).await.unwrap().jobs.len(), 8);

    let addr = serve(store, Some(storage)).await;
    let answer = download(addr, SESSION_COOKIE).await;
    assert_eq!(answer.status, 200, "{}", answer.head);
    assert_eq!(answer.body, invented_pdf());
}

#[tokio::test]
async fn the_command_writes_nothing_unless_stand_in_and_loopback() {
    let (store, options) = fresh("seed env refuse").await;
    let db = support::db::url_of(&options);
    let run = |stations: Option<&str>, database: &str, storage: Option<&str>| {
        let mut command = std::process::Command::new(env!("CARGO_BIN_EXE_axoflow-backend"));
        command
            .arg("seed-test-env")
            .env_clear()
            .env("DATABASE_URL", database)
            .env("AXOFLOW_TEST_ENV", "1");
        if let Some(value) = stations {
            command.env("AXOFLOW_STATIONS", value);
        }
        if let Some(endpoint) = storage {
            command
                .env("AXOFLOW_STORAGE_ENDPOINT", endpoint)
                .env("AXOFLOW_STORAGE_BUCKET", "seed-refuse")
                .env("AXOFLOW_STORAGE_ACCESS_KEY", "testkey")
                .env("AXOFLOW_STORAGE_SECRET_KEY", "testsecret");
        }
        command
            .env("ANTHROPIC_API_KEY", "sk-ant-must-not-be-read")
            .output()
            .unwrap()
    };

    for stations in [Some("real"), Some(""), None] {
        let output = run(stations, &db, Some("http://127.0.0.1:9"));
        assert!(!output.status.success(), "{stations:?} {:?}", output);
        let message = String::from_utf8_lossy(&output.stderr);
        assert!(message.starts_with("AXOFLOW_STATIONS "), "{message}");
        assert!(store.credentials(EMAIL).await.unwrap().is_none());
    }

    let output = run(
        Some("stand-in"),
        "postgres://u:p@203.0.113.7:5432/axoflow",
        Some("http://127.0.0.1:9"),
    );
    assert!(!output.status.success());
    let message = String::from_utf8_lossy(&output.stderr);
    assert!(message.starts_with("DATABASE_URL "), "{message}");
    assert!(store.credentials(EMAIL).await.unwrap().is_none());

    let output = run(Some("stand-in"), &db, Some("http://203.0.113.7:9000"));
    assert!(!output.status.success());
    let message = String::from_utf8_lossy(&output.stderr);
    assert!(
        message.starts_with("AXOFLOW_STORAGE_ENDPOINT "),
        "{message}"
    );
    assert!(store.credentials(EMAIL).await.unwrap().is_none());
}

async fn serve(store: Store, storage: Option<Storage>) -> SocketAddr {
    let access = Access::new(&Dashboard {
        login: EMAIL.to_string(),
        addr: "127.0.0.1:8131".parse().unwrap(),
        hosts: Vec::new(),
        files: None,
    });
    let app = router(store, None, access, Some(NoClaude), storage, false);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    addr
}

struct Answer {
    status: u16,
    head: String,
    body: Vec<u8>,
}

async fn download(addr: SocketAddr, cookie: &str) -> Answer {
    let host = addr.to_string();
    let request = format!(
        "GET /api/profile/resume HTTP/1.1\r\nHost: {host}\r\nTailscale-User-Login: {EMAIL}\r\nCookie: {cookie}\r\nConnection: close\r\n\r\n"
    );
    tokio::task::spawn_blocking(move || {
        let mut stream = TcpStream::connect(addr).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(40)))
            .unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        let mut bytes = Vec::new();
        stream.read_to_end(&mut bytes).unwrap();
        let end = bytes.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
        let head = String::from_utf8(bytes[..end].to_vec()).unwrap();
        Answer {
            status: head.split_whitespace().nth(1).unwrap().parse().unwrap(),
            head,
            body: bytes[end + 4..].to_vec(),
        }
    })
    .await
    .unwrap()
}

#[test]
fn seed_lookup_refuses_stand_in_and_loopback_without_test_env() {
    let lookup = env(&[
        (
            "DATABASE_URL",
            "postgres://axoflow:secret-password@127.0.0.1:5432/axoflow",
        ),
        ("AXOFLOW_STATIONS", "stand-in"),
        ("AXOFLOW_STORAGE_ENDPOINT", "http://127.0.0.1:9000"),
        ("AXOFLOW_STORAGE_BUCKET", "seed"),
        ("AXOFLOW_STORAGE_ACCESS_KEY", "keykeykey"),
        ("AXOFLOW_STORAGE_SECRET_KEY", "secretsecret"),
    ]);
    let result = settings::seed_test_env_from_lookup(&lookup);
    assert!(
        matches!(result, Err(ConfigError::Missing("AXOFLOW_TEST_ENV"))),
        "stand-in stations and loopback addresses are the server backend.env; seed-test-env must still refuse: {result:?}"
    );
}

#[tokio::test]
async fn the_command_writes_nothing_without_axoflow_test_env() {
    let (store, options) = fresh("seed env test-env flag").await;
    let db = support::db::url_of(&options);
    let output = std::process::Command::new(env!("CARGO_BIN_EXE_axoflow-backend"))
        .arg("seed-test-env")
        .env_clear()
        .env("DATABASE_URL", db)
        .env("AXOFLOW_STATIONS", "stand-in")
        .env("AXOFLOW_STORAGE_ENDPOINT", "http://127.0.0.1:9")
        .env("AXOFLOW_STORAGE_BUCKET", "seed-refuse")
        .env("AXOFLOW_STORAGE_ACCESS_KEY", "testkey")
        .env("AXOFLOW_STORAGE_SECRET_KEY", "testsecret")
        .output()
        .unwrap();
    assert!(!output.status.success(), "{output:?}");
    let message = String::from_utf8_lossy(&output.stderr);
    assert!(message.starts_with("AXOFLOW_TEST_ENV "), "{message}");
    assert!(store.credentials(EMAIL).await.unwrap().is_none());
}

#[test]
fn seed_lookup_does_not_read_anthropic() {
    let inner = env(&[
        (
            "DATABASE_URL",
            "postgres://axoflow:secret-password@127.0.0.1:5432/axoflow",
        ),
        ("AXOFLOW_STATIONS", "stand-in"),
        ("AXOFLOW_TEST_ENV", "1"),
        ("AXOFLOW_STORAGE_ENDPOINT", "http://127.0.0.1:9000"),
        ("AXOFLOW_STORAGE_BUCKET", "seed"),
        ("AXOFLOW_STORAGE_ACCESS_KEY", "keykeykey"),
        ("AXOFLOW_STORAGE_SECRET_KEY", "secretsecret"),
        ("ANTHROPIC_API_KEY", "sk-ant-must-not-be-read"),
    ]);
    let lookup = |name: &str| {
        assert!(
            !name.starts_with("ANTHROPIC"),
            "seed-test-env must not read {name}"
        );
        inner(name)
    };
    let settings = settings::seed_test_env_from_lookup(&lookup).unwrap();
    assert!(settings.database_url.contains("127.0.0.1"));
}
