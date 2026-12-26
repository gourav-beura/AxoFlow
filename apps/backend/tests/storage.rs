//! Résumé files (AC1 to AC5 and AC13): the download, the move out of Postgres, and what a store that fails leaves
//! behind. The happy paths run against the pinned MinIO image; the failures against a small store in this file that can
//! be told to fail. Every value here is invented.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axoflow_backend::access::Access;
use axoflow_backend::commands::{Command, parse};
use axoflow_backend::dashboard::router;
use axoflow_backend::move_resumes::{Moved, check_storage, move_resumes};
use axoflow_backend::resume::ResumeParser;
use axoflow_backend::settings::{Config, ConfigError, Dashboard};
use axoflow_db::Store;
use axoflow_pipeline::model_call::ModelCall;
use axoflow_pipeline::profile::Details;
use axoflow_resume::{ReadError, started_call};
use axoflow_storage::{Storage, sha256_hex};
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use sqlx::PgPool;
use support::{SESSION_ACCOUNT, SESSION_COOKIE, TOKEN, fresh, server_pool, sign_in, test_storage};
use tokio::net::TcpListener;

const LOGIN: &str = "dev@example.com";
const PDF: &[u8] = b"%PDF-1.7 invented resume bytes \x00\xff\x0d\x0a";
/// The session of a second account, B: a token of 32 one bytes.
const B_COOKIE: &str = "__Host-axoflow_session=AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE";

#[derive(Clone)]
struct Reads;

impl ResumeParser for Reads {
    async fn read(&self, pdf: Vec<u8>) -> (Result<Details, ReadError>, ModelCall) {
        (Ok(Details::default()), started_call(pdf.len()))
    }
}

/// What the store in this file does wrong, and what it holds.
#[derive(Default)]
struct Faults {
    down: bool,
    /// A put of the file with this SHA-256 is refused.
    refuse: Option<String>,
    /// The file with this SHA-256 is given back changed.
    corrupt: Option<String>,
    /// Statements run on the database when the file with this SHA-256 is put.
    meanwhile: Vec<(String, &'static str)>,
    files: HashMap<String, Vec<u8>>,
}

#[derive(Clone)]
struct Faulty {
    faults: Arc<Mutex<Faults>>,
    pool: PgPool,
}

async fn answer(State(store): State<Faulty>, method: Method, uri: Uri, body: Bytes) -> Response {
    let path = uri.path().to_string();
    let statement = {
        let faults = store.faults.lock().unwrap();
        if faults.down {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
        faults
            .meanwhile
            .iter()
            .find(|(sha, _)| method == Method::PUT && path.ends_with(sha.as_str()))
            .map(|(_, statement)| *statement)
    };
    if let Some(statement) = statement {
        sqlx::query(statement).execute(&store.pool).await.unwrap();
    }
    let mut faults = store.faults.lock().unwrap();
    // The path of a bucket has one part, of a file more.
    if path.trim_matches('/').split('/').count() < 2 {
        return StatusCode::OK.into_response();
    }
    let ends = |sha: &Option<String>| sha.as_ref().is_some_and(|sha| path.ends_with(sha.as_str()));
    match method {
        Method::PUT if ends(&faults.refuse) => StatusCode::FORBIDDEN.into_response(),
        Method::PUT => {
            faults.files.insert(path, body.to_vec());
            StatusCode::OK.into_response()
        }
        _ => match faults.files.get(&path) {
            Some(bytes) => {
                let mut bytes = bytes.clone();
                if ends(&faults.corrupt) {
                    bytes[0] ^= 1;
                }
                bytes.into_response()
            }
            None => StatusCode::NOT_FOUND.into_response(),
        },
    }
}

async fn faulty(pool: PgPool) -> (Storage, Arc<Mutex<Faults>>) {
    let faults = Arc::new(Mutex::new(Faults::default()));
    let app = axum::Router::new().fallback(answer).with_state(Faulty {
        faults: Arc::clone(&faults),
        pool,
    });
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let storage = Storage::new(&format!("http://{addr}"), "faulty", "key", "secret").unwrap();
    (storage, faults)
}

async fn serve(store: Store, storage: Option<Storage>) -> SocketAddr {
    let access = Access::new(&Dashboard {
        login: LOGIN.to_string(),
        addr: "127.0.0.1:8131".parse().unwrap(),
        hosts: Vec::new(),
        files: None,
    });
    let app = router(store, None, access, Some(Reads), storage, false);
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

impl Answer {
    fn code(&self) -> String {
        let value: Value = serde_json::from_slice(&self.body).unwrap();
        value["code"].as_str().unwrap().to_string()
    }

    fn header(&self, name: &str) -> Option<&str> {
        self.head.lines().find_map(|line| {
            let (found, value) = line.split_once(':')?;
            found.eq_ignore_ascii_case(name).then(|| value.trim())
        })
    }
}

/// One request, with the headers of the dashboard's own page for the account of `cookie`. A name in `without` is left
/// out, and `extra` is added.
async fn send(
    addr: SocketAddr,
    method: &str,
    path: &str,
    cookie: &str,
    without: &str,
    extra: &[(&str, &str)],
    body: &str,
) -> Answer {
    let origin = format!("http://{addr}");
    let host = addr.to_string();
    let mut request = format!("{method} {path} HTTP/1.1\r\n");
    let own = [
        ("Host", host.as_str()),
        ("Tailscale-User-Login", LOGIN),
        ("Cookie", cookie),
        ("Origin", origin.as_str()),
        ("Content-Type", "application/json"),
    ];
    for (name, value) in own.iter().chain(extra) {
        if *name != without {
            request.push_str(&format!("{name}: {value}\r\n"));
        }
    }
    request.push_str(&format!(
        "Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    ));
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

async fn download(addr: SocketAddr, cookie: &str) -> Answer {
    send(addr, "GET", "/api/profile/resume", cookie, "", &[], "").await
}

async fn upload(addr: SocketAddr) -> Answer {
    let body = json!({ "fileName": "ada-cv.pdf", "contentBase64": STANDARD.encode(PDF) });
    send(
        addr,
        "POST",
        "/api/profile/resume",
        SESSION_COOKIE,
        "",
        &[SESSION_ACCOUNT],
        &body.to_string(),
    )
    .await
}

async fn save(addr: SocketAddr, version: Value, resume_id: Value) -> Answer {
    let details = Details {
        name: Some("Ada Byron".to_string()),
        email: Some("ada@example.com".to_string()),
        ..Details::default()
    };
    let body = json!({ "version": version, "resumeId": resume_id, "details": details });
    send(
        addr,
        "POST",
        "/api/profile",
        SESSION_COOKIE,
        "",
        &[SESSION_ACCOUNT],
        &body.to_string(),
    )
    .await
}

async fn uploaded_and_saved(addr: SocketAddr) {
    let read = upload(addr).await;
    assert_eq!(read.status, 200);
    let read: Value = serde_json::from_slice(&read.body).unwrap();
    assert_eq!(
        save(addr, Value::Null, read["resumeId"].clone())
            .await
            .status,
        200
    );
}

/// A résumé row with its PDF still in Postgres, as before the move.
async fn old_row(pool: &PgPool, name: &str, pdf: &[u8], account: Option<i64>) -> i64 {
    sqlx::query_scalar(
        "INSERT INTO resumes (file_name, pdf, uploaded_at_ms, account_id) VALUES ($1, $2, 1000, $3) RETURNING id",
    )
    .bind(name.to_string())
    .bind(pdf.to_vec())
    .bind(account)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn link(pool: &PgPool, resume: i64, account: i64) {
    sqlx::query(
        "INSERT INTO profile (version, details, resume_id, saved_at_ms, account_id) \
         VALUES (1, '{\"name\": \"Ada\", \"email\": \"ada@example.com\"}', $1, 2000, $2)",
    )
    .bind(resume)
    .bind(account)
    .execute(pool)
    .await
    .unwrap();
}

/// Every résumé row as text without the columns the move changes, and the profile links.
async fn kept_columns(pool: &PgPool) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT concat_ws('|', r.id, r.file_name, r.uploaded_at_ms, r.account_id, p.account_id) \
         FROM resumes r LEFT JOIN profile p ON p.resume_id = r.id ORDER BY r.id",
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

fn assert_file(answer: &Answer, pdf: &[u8]) {
    assert_eq!(answer.status, 200, "{}", answer.head);
    assert_eq!(answer.body, pdf);
    assert_eq!(answer.header("content-type"), Some("application/pdf"));
    assert_eq!(answer.header("content-disposition"), Some("attachment"));
    assert_eq!(answer.header("x-content-type-options"), Some("nosniff"));
    assert_eq!(answer.header("cache-control"), Some("no-store"));
}

#[tokio::test]
async fn an_upload_that_reads_back_changed_leaves_no_row() {
    let (store, options) = fresh("files read back").await;
    let pool = server_pool(options).await;
    sign_in(&store).await;
    let (storage, faults) = faulty(pool.clone()).await;
    // The store takes the file and gives back other bytes, so only reading it back can tell.
    faults.lock().unwrap().corrupt = Some(sha256_hex(PDF));
    let addr = serve(store, Some(storage)).await;

    let answer = upload(addr).await;
    assert_eq!(answer.status, 500);
    assert_eq!(answer.code(), "internal");
    let rows: i64 = sqlx::query_scalar("SELECT count(*) FROM resumes")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(rows, 0);
}

#[tokio::test]
async fn an_account_downloads_its_own_resume_and_nobody_else_s() {
    let (store, options) = fresh("files download").await;
    let pool = server_pool(options).await;
    sign_in(&store).await;
    support::db::account(
        &store,
        "b@example.com",
        axoflow_backend::session::hash_secret(B_COOKIE.split_once('=').unwrap().1),
    )
    .await;
    let addr = serve(store, Some(test_storage())).await;
    uploaded_and_saved(addr).await;

    assert_file(&download(addr, SESSION_COOKIE).await, PDF);
    let key: String = sqlx::query_scalar("SELECT storage_key FROM resumes")
        .fetch_one(&pool)
        .await
        .unwrap();

    let none = download(addr, B_COOKIE).await;
    assert_eq!((none.status, none.code().as_str()), (404, "not_found"));
    let path = "/api/profile/resume";
    let signed_out = send(addr, "GET", path, "", "", &[], "").await;
    assert_eq!(
        (signed_out.status, signed_out.code().as_str()),
        (401, "signed_out")
    );
    let outside = send(
        addr,
        "GET",
        path,
        SESSION_COOKIE,
        "Tailscale-User-Login",
        &[],
        "",
    )
    .await;
    assert_eq!(
        (outside.status, outside.code().as_str()),
        (403, "forbidden")
    );
    let other_page = send(addr, "GET", path, B_COOKIE, "", &[SESSION_ACCOUNT], "").await;
    assert_eq!(
        (other_page.status, other_page.code().as_str()),
        (401, "signed_out")
    );
    // The route takes no ID or key.
    let by_id = send(
        addr,
        "GET",
        "/api/profile/resume/1",
        SESSION_COOKIE,
        "",
        &[],
        "",
    )
    .await;
    assert_eq!(by_id.status, 404);
    for answer in [none, signed_out, outside, other_page, by_id] {
        let text = String::from_utf8_lossy(&answer.body).to_string() + &answer.head;
        assert!(!text.contains(&key) && !text.contains("resumes/"), "{text}");
    }
}

/// AC4: the move keeps every file, name, date, owner and link, and a second run moves nothing.
#[tokio::test]
async fn the_move_puts_every_pdf_in_the_store_and_loses_nothing() {
    let (store, options) = fresh("files move").await;
    let pool = server_pool(options).await;
    let me = sign_in(&store).await;
    let owned = old_row(&pool, "owned.pdf", PDF, Some(me.account_id)).await;
    link(&pool, owned, me.account_id).await;
    old_row(&pool, "unlinked.pdf", b"%PDF-unlinked", Some(me.account_id)).await;
    old_row(&pool, "unclaimed.pdf", b"%PDF-unclaimed", None).await;
    let before = kept_columns(&pool).await;
    let storage = test_storage();
    let addr = serve(store.clone(), Some(storage.clone())).await;
    assert_file(&download(addr, SESSION_COOKIE).await, PDF);

    let outcome = move_resumes(&store, &storage).await.unwrap();
    assert_eq!(
        outcome,
        Moved {
            moved: 3,
            failed: Vec::new()
        }
    );
    assert_eq!(outcome.line(), Ok("moved 3 résumés".to_string()));
    assert_eq!(kept_columns(&pool).await, before);
    let rows: Vec<(Option<Vec<u8>>, String, i64, String)> =
        sqlx::query_as("SELECT pdf, storage_key, size_bytes, sha256 FROM resumes ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
    let originals: [&[u8]; 3] = [PDF, b"%PDF-unlinked", b"%PDF-unclaimed"];
    for ((pdf, key, size, sha), original) in rows.into_iter().zip(originals) {
        assert_eq!(pdf, None);
        assert_eq!(storage.get(&key).await.unwrap(), original);
        assert_eq!((size, sha), (original.len() as i64, sha256_hex(original)));
    }
    assert_file(&download(addr, SESSION_COOKIE).await, PDF);
    assert_eq!(
        move_resumes(&store, &storage).await.unwrap(),
        Moved {
            moved: 0,
            failed: Vec::new()
        }
    );
}

/// AC5: a failed row keeps its PDF, the others move, only IDs are named, and a later run finishes.
#[tokio::test]
async fn a_failed_move_removes_nothing() {
    let (store, options) = fresh("files move failures").await;
    let pool = server_pool(options).await;
    let refused = old_row(&pool, "a.pdf", b"%PDF-refused", None).await;
    let corrupt = old_row(&pool, "b.pdf", b"%PDF-corrupt", None).await;
    old_row(&pool, "c.pdf", b"%PDF-fine", None).await;
    let (storage, faults) = faulty(pool.clone()).await;

    faults.lock().unwrap().down = true;
    let outcome = move_resumes(&store, &storage).await.unwrap();
    assert_eq!((outcome.moved, outcome.failed.len()), (0, 3));
    assert_eq!(store.unmoved_resumes().await.unwrap().len(), 3);

    {
        let mut faults = faults.lock().unwrap();
        faults.down = false;
        faults.refuse = Some(sha256_hex(b"%PDF-refused"));
        faults.corrupt = Some(sha256_hex(b"%PDF-corrupt"));
    }
    let outcome = move_resumes(&store, &storage).await.unwrap();
    assert_eq!(
        outcome,
        Moved {
            moved: 1,
            failed: vec![refused, corrupt]
        }
    );
    let message = outcome.line().unwrap_err();
    assert!(
        message.ends_with(&format!("rows: {refused}, {corrupt}")),
        "{message}"
    );
    for secret in ["resumes/", "%PDF", "a.pdf", "http"] {
        assert!(!message.contains(secret), "{message}");
    }
    assert_eq!(
        store.unmoved_resume(refused).await.unwrap(),
        Some(b"%PDF-refused".to_vec())
    );
    assert_eq!(
        store.unmoved_resume(corrupt).await.unwrap(),
        Some(b"%PDF-corrupt".to_vec())
    );

    *faults.lock().unwrap() = Faults::default();
    assert_eq!(
        move_resumes(&store, &storage).await.unwrap(),
        Moved {
            moved: 2,
            failed: Vec::new()
        }
    );
}

/// AC5: a row removed or replaced while its file was stored is left as the person left it.
#[tokio::test]
async fn a_row_changed_during_the_move_is_left_as_it_is() {
    let (store, options) = fresh("files move meanwhile").await;
    let pool = server_pool(options).await;
    let removed = old_row(&pool, "removed.pdf", b"%PDF-removed", None).await;
    let replaced = old_row(&pool, "replaced.pdf", b"%PDF-replaced", None).await;
    let (storage, faults) = faulty(pool.clone()).await;
    faults.lock().unwrap().meanwhile = vec![
        (
            sha256_hex(b"%PDF-removed"),
            "DELETE FROM resumes WHERE file_name = 'removed.pdf'",
        ),
        (
            sha256_hex(b"%PDF-replaced"),
            "UPDATE resumes SET pdf = '%PDF-newer'::bytea WHERE file_name = 'replaced.pdf'",
        ),
    ];
    assert_eq!(
        move_resumes(&store, &storage).await.unwrap(),
        Moved {
            moved: 0,
            failed: Vec::new()
        }
    );
    assert_eq!(store.unmoved_resume(removed).await.unwrap(), None);
    assert_eq!(
        store.unmoved_resume(replaced).await.unwrap(),
        Some(b"%PDF-newer".to_vec())
    );
}

/// AC13: a store that is down is said plainly, nothing is written, the rest works, and files work again without a
/// restart. A file that does not match is a 500 that sends nothing of it.
#[tokio::test]
async fn a_store_that_is_down_is_said_plainly_and_comes_back() {
    let (store, options) = fresh("files down").await;
    let pool = server_pool(options).await;
    sign_in(&store).await;
    let (storage, faults) = faulty(pool.clone()).await;
    let addr = serve(store, Some(storage)).await;
    uploaded_and_saved(addr).await;

    faults.lock().unwrap().down = true;
    let started = Instant::now();
    for answer in [download(addr, SESSION_COOKIE).await, upload(addr).await] {
        assert_eq!(answer.status, 503);
        assert_eq!(answer.code(), "storage_unavailable");
    }
    assert!(started.elapsed() < Duration::from_secs(30));
    let rows: i64 = sqlx::query_scalar("SELECT count(*) FROM resumes")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(rows, 1, "nothing was written");
    let profile = send(addr, "GET", "/api/profile", SESSION_COOKIE, "", &[], "").await;
    assert_eq!(profile.status, 200);
    assert_eq!(save(addr, json!(1), Value::Null).await.status, 200);

    faults.lock().unwrap().down = false;
    assert_file(&download(addr, SESSION_COOKIE).await, PDF);
    assert_eq!(upload(addr).await.status, 200);

    faults.lock().unwrap().corrupt = Some(sha256_hex(PDF));
    let wrong = download(addr, SESSION_COOKIE).await;
    assert_eq!((wrong.status, wrong.code().as_str()), (500, "internal"));
    faults.lock().unwrap().files.clear();
    let missing = download(addr, SESSION_COOKIE).await;
    assert_eq!((missing.status, missing.code().as_str()), (500, "internal"));
}

/// Without a store, as in local development, reading is not set up and an upload says so.
#[tokio::test]
async fn without_a_store_reading_is_not_set_up() {
    let (store, _) = fresh("files none").await;
    sign_in(&store).await;
    let addr = serve(store, None).await;
    let profile = send(addr, "GET", "/api/profile", SESSION_COOKIE, "", &[], "").await;
    let profile: Value = serde_json::from_slice(&profile.body).unwrap();
    assert_eq!(profile["resumeReading"], "not_set_up");
    let answer = upload(addr).await;
    assert_eq!(
        (answer.status, answer.code().as_str()),
        (503, "parser_unavailable")
    );
}

#[tokio::test]
async fn the_store_check_puts_and_reads_a_file_and_fails_when_it_cannot() {
    let (_, options) = fresh("files check").await;
    assert_eq!(
        check_storage(&test_storage()).await,
        Ok("the file store works".to_string())
    );
    let (storage, faults) = faulty(server_pool(options).await).await;
    faults.lock().unwrap().down = true;
    assert!(check_storage(&storage).await.is_err());
}

#[test]
fn the_commands_of_the_deploy_parse() {
    let args = |text: &str| vec![text.to_string()];
    assert_eq!(parse(&args("move-resumes")), Ok(Command::MoveResumes));
    assert_eq!(parse(&args("check-storage")), Ok(Command::CheckStorage));
}

/// The edge case of the settings: all four or none, and a refusal names the variable, never a value.
#[test]
fn only_some_storage_settings_stop_the_start_and_name_the_missing_one() {
    let all = [
        ("AXOFLOW_STORAGE_ENDPOINT", "http://127.0.0.1:8141"),
        ("AXOFLOW_STORAGE_BUCKET", "axoflow"),
        ("AXOFLOW_STORAGE_ACCESS_KEY", "invented-access"),
        ("AXOFLOW_STORAGE_SECRET_KEY", "invented-secret"),
    ];
    let config = |given: Vec<(&'static str, &'static str)>| {
        Config::from_lookup(move |name| match name {
            "DATABASE_URL" => Some("postgres://axoflow:pw@127.0.0.1:5432/axoflow".to_string()),
            "AXOFLOW_TOOLS_TOKEN" => Some(TOKEN.to_string()),
            "AXOFLOW_STATIONS" => Some("stand-in".to_string()),
            "AXOFLOW_DASHBOARD_LOGIN" => Some(LOGIN.to_string()),
            _ => given
                .iter()
                .find(|(listed, _)| *listed == name)
                .map(|(_, value)| (*value).to_string()),
        })
    };
    assert_eq!(config(Vec::new()).unwrap().storage, None);
    let whole = config(all.to_vec()).unwrap();
    assert!(whole.storage.is_some());
    for secret in ["invented-access", "invented-secret"] {
        assert!(!format!("{whole:?}").contains(secret));
    }
    for (index, (missing, _)) in all.iter().enumerate() {
        let mut some = all.to_vec();
        some.remove(index);
        assert_eq!(config(some), Err(ConfigError::Missing(missing)));
    }
    let mut wrong = all.to_vec();
    wrong[0].1 = "https://files.example.com";
    let message = config(wrong).unwrap_err().to_string();
    assert!(message.starts_with("AXOFLOW_STORAGE_ENDPOINT"), "{message}");
    assert!(!message.contains("example.com"), "{message}");
}
