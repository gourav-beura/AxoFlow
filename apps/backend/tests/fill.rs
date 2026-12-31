//! Filling forms through the dashboard API (docs/adr/0062-live-filling.md), against a stand-in worker on loopback and a
//! clock the test moves. No browser runs and no value here is real.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use axoflow_backend::access::Access;
use axoflow_backend::dashboard::router;
use axoflow_backend::fill::{Clock, Filling, Timing};
use axoflow_backend::reports;
use axoflow_backend::settings::{Dashboard, ReportingSettings, TracingSettings};
use axoflow_backend::tracing::Tracer;
use axoflow_db::Store;
use axoflow_pipeline::profile::Details;
use axoflow_resume::ClaudeReader;
use axoflow_worker_client::Worker;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use serde_json::{Value, json};
use sqlx::PgPool;
use support::{SESSION_ACCOUNT, SESSION_COOKIE, TOKEN, fresh, new_job, server_pool, sign_in};
use tokio::net::TcpListener;

const LOGIN: &str = "dev@example.com";
const EMAIL: &str = "zoe.private@example.com";
const PHONE: &str = "5550100199";

// The stand-in worker.

#[derive(Clone)]
struct FakeFill {
    id: String,
    url: String,
    state: &'static str,
    reason: Option<&'static str>,
    plan: Option<Value>,
    /// The person's missing answers, once Fill these ran.
    answers: Option<Value>,
    /// The last Show matches request.
    matches: Option<Value>,
    form_version: u32,
    /// The reason it was deleted with.
    ended: Option<String>,
}

#[derive(Default)]
struct Fake {
    fills: Vec<FakeFill>,
    started: usize,
    down: bool,
    walls: bool,
    /// Reports are not answered.
    mute: bool,
    /// Requests to end a fill are not carried out.
    deaf: bool,
    /// A fill is started, and the answer that names it is lost.
    loses_starts: bool,
    /// The list of open fills is not answered.
    list_down: bool,
}

impl Fake {
    fn live(&self) -> impl Iterator<Item = &FakeFill> {
        self.fills.iter().filter(|fill| fill.ended.is_none())
    }
}

#[derive(Clone, Default)]
struct StandIn(Arc<Mutex<Fake>>);

impl StandIn {
    fn lock(&self) -> MutexGuard<'_, Fake> {
        self.0.lock().unwrap()
    }

    /// The newest fill of the job whose requisition ID this is.
    fn of(&self, requisition: &str) -> Option<FakeFill> {
        self.lock()
            .fills
            .iter()
            .rev()
            .find(|fill| fill.url.ends_with(&format!("token={requisition}")))
            .cloned()
    }

    fn set(&self, requisition: &str, state: &'static str, reason: Option<&'static str>) {
        let id = self.of(requisition).unwrap().id;
        let mut fake = self.lock();
        let fill = fake.fills.iter_mut().find(|fill| fill.id == id).unwrap();
        fill.state = state;
        fill.reason = reason;
    }
}

fn report(fill: &FakeFill) -> Value {
    let planned = fill.plan.is_some();
    let field = |key: &str, id: Value, label: &str, kind: &str| {
        let typed = (planned
            && fill.plan.as_ref().unwrap()["values"]
                .as_array()
                .unwrap()
                .iter()
                .any(|value| value["key"] == key))
            || fill.answers.as_ref().is_some_and(|answers| {
                answers["values"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|value| value["key"] == key)
            });
        let _ = fill.matches.as_ref();
        let status = match (planned, typed) {
            (false, _) => "waiting",
            (true, false) => "left_for_you",
            (true, true) if fill.state == "done" => "filled",
            (true, true) => "waiting",
        };
        let note = (status == "left_for_you").then_some("question");
        json!({ "key": key, "domId": id, "label": label, "kind": kind, "required": true, "status": status, "note": note,
                "control": if kind == "long_text" { "textarea" } else { "input" }, "options": [], "maxLength": null,
                "multiple": false, "acceptsPdf": false })
    };
    let mut report = json!({
        "id": fill.id,
        "state": fill.state,
        "reason": fill.reason,
        "formVersion": fill.form_version,
        "fields": [
            field("f1", json!("first_name"), "First Name*", "text"),
            field("f2", json!("last_name"), "Last Name*", "text"),
            field("f3", json!("email"), "Email*", "email"),
            field("f4", json!("phone"), "Phone*", "tel"),
            field("f5", Value::Null, &"Why us? ".repeat(60), "long_text"),
        ],
        "takeOver": null,
        "formRead": fill.form_version > 0,
        "share": null,
        "personEdits": [],
    });
    if fill.url.ends_with("token=4113") || fill.url.ends_with("token=4114") {
        let planned = fill.plan.is_some();
        let filled = fill.answers.as_ref().is_some_and(|answers| {
            answers["values"]
                .as_array()
                .unwrap()
                .iter()
                .any(|value| value["key"] == "f6")
        });
        let fields = report["fields"].as_array_mut().unwrap();
        fields.push(json!({
            "key": "f6", "domId": "city", "label": "City*", "kind": "choice", "required": true,
            "status": if filled && fill.state == "done" { "filled" } else if planned { "left_for_you" } else { "waiting" },
            "note": if filled { Value::Null } else if planned { json!("no_match") } else { Value::Null },
            "control": "combobox", "options": [], "maxLength": null, "multiple": false, "acceptsPdf": false
        }));
    }
    report
}

fn answer(status: StatusCode, value: Value) -> Response {
    (status, value.to_string()).into_response()
}

fn refused(status: StatusCode, word: &str) -> Response {
    answer(status, json!({ "error": word }))
}

async fn health(State(worker): State<StandIn>, headers: HeaderMap) -> Response {
    assert_eq!(headers["authorization"], format!("Bearer {TOKEN}"));
    let fake = worker.lock();
    if fake.down {
        return refused(StatusCode::INTERNAL_SERVER_ERROR, "internal");
    }
    let problem = fake.walls.then_some("walls");
    answer(
        StatusCode::OK,
        json!({ "version": "1", "browser": "test", "ready": problem.is_none(), "problem": problem }),
    )
}

async fn list(State(worker): State<StandIn>) -> Response {
    let fake = worker.lock();
    if fake.down || fake.list_down {
        return refused(StatusCode::INTERNAL_SERVER_ERROR, "internal");
    }
    let ids: Vec<&str> = fake.live().map(|fill| fill.id.as_str()).collect();
    answer(StatusCode::OK, json!({ "ids": ids }))
}

async fn start(State(worker): State<StandIn>, body: Bytes) -> Response {
    let body: Value = serde_json::from_slice(&body).unwrap();
    let mut fake = worker.lock();
    if fake.down {
        return refused(StatusCode::INTERNAL_SERVER_ERROR, "internal");
    }
    if fake.live().filter(|fill| fill.state != "done").count() >= 5 {
        return refused(StatusCode::CONFLICT, "busy");
    }
    fake.started += 1;
    let id = format!("fill{}", fake.started);
    fake.fills.push(FakeFill {
        id: id.clone(),
        url: body["url"].as_str().unwrap().to_string(),
        state: "opening",
        reason: None,
        plan: None,
        answers: None,
        matches: None,
        form_version: 1,
        ended: None,
    });
    if fake.loses_starts {
        return refused(StatusCode::INTERNAL_SERVER_ERROR, "internal");
    }
    answer(StatusCode::CREATED, json!({ "id": id }))
}

/// Runs `change` on the fill, or answers that there is none.
fn on(worker: &StandIn, id: &str, change: impl FnOnce(&mut FakeFill) -> Response) -> Response {
    let mut fake = worker.lock();
    if fake.down {
        return refused(StatusCode::INTERNAL_SERVER_ERROR, "internal");
    }
    match fake.fills.iter_mut().find(|fill| fill.id == id) {
        Some(fill) => change(fill),
        None => refused(StatusCode::NOT_FOUND, "not_found"),
    }
}

async fn read(State(worker): State<StandIn>, Path(id): Path<String>) -> Response {
    if worker.lock().mute {
        return refused(StatusCode::INTERNAL_SERVER_ERROR, "internal");
    }
    on(&worker, &id, |fill| answer(StatusCode::OK, report(fill)))
}

async fn end(State(worker): State<StandIn>, Path(id): Path<String>, body: Bytes) -> Response {
    let body: Value = serde_json::from_slice(&body).unwrap();
    if worker.lock().deaf {
        return refused(StatusCode::INTERNAL_SERVER_ERROR, "internal");
    }
    on(&worker, &id, |fill| {
        fill.ended
            .get_or_insert_with(|| body["reason"].as_str().unwrap().to_string());
        StatusCode::NO_CONTENT.into_response()
    })
}

async fn plan(State(worker): State<StandIn>, Path(id): Path<String>, body: Bytes) -> Response {
    let body: Value = serde_json::from_slice(&body).unwrap();
    on(&worker, &id, |fill| {
        fill.plan = Some(body);
        fill.state = "filling";
        StatusCode::NO_CONTENT.into_response()
    })
}

async fn matches(State(worker): State<StandIn>, Path(id): Path<String>, body: Bytes) -> Response {
    let body: Value = serde_json::from_slice(&body).unwrap();
    on(&worker, &id, |fill| {
        if fill.state != "done" {
            return refused(StatusCode::CONFLICT, "form_changed");
        }
        fill.matches = Some(body);
        answer(
            StatusCode::OK,
            json!({
                "options": ["Chicago, Illinois, United States", "Chicago Heights, Illinois, United States"],
                "reason": null
            }),
        )
    })
}

async fn answers(State(worker): State<StandIn>, Path(id): Path<String>, body: Bytes) -> Response {
    let body: Value = serde_json::from_slice(&body).unwrap();
    on(&worker, &id, |fill| {
        if fill.state != "done" {
            return refused(StatusCode::CONFLICT, "form_changed");
        }
        fill.answers = Some(body);
        fill.form_version = fill.form_version.saturating_add(1);
        if fill.url.ends_with("token=4112") {
            fill.state = "needs_you";
            fill.reason = Some("captcha");
        }
        answer(StatusCode::OK, report(fill))
    })
}

async fn control(State(worker): State<StandIn>, Path(id): Path<String>, body: Bytes) -> Response {
    let body: Value = serde_json::from_slice(&body).unwrap();
    on(&worker, &id, |fill| {
        fill.state = match body["action"].as_str().unwrap() {
            "pause" => "paused",
            _ => "filling",
        };
        fill.reason = None;
        answer(StatusCode::OK, report(fill))
    })
}

async fn frame(State(worker): State<StandIn>, Path(id): Path<String>) -> Response {
    on(&worker, &id, |_| {
        (StatusCode::OK, [("AxoFlow-Frame", "1")], "jpeg-bytes").into_response()
    })
}

async fn stand_in_worker() -> (StandIn, Worker) {
    let worker = StandIn::default();
    let app = axum::Router::new()
        .route("/health", get(health))
        .route("/fills", get(list).post(start))
        .route("/fills/{id}", get(read).delete(end))
        .route("/fills/{id}/plan", put(plan))
        .route("/fills/{id}/answers", put(answers))
        .route("/fills/{id}/matches", put(matches))
        .route("/fills/{id}/control", post(control))
        .route("/fills/{id}/frame", get(frame))
        .with_state(worker.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let client = Worker::new(&format!("http://{addr}"), TOKEN).unwrap();
    (worker, client)
}

// The backend under test.

#[derive(Clone, Default)]
struct TestClock(Arc<AtomicU64>);

impl TestClock {
    fn clock(&self) -> Clock {
        let millis = Arc::clone(&self.0);
        Arc::new(move || Duration::from_millis(millis.load(Ordering::SeqCst)))
    }

    fn advance(&self, seconds: u64) {
        self.0.fetch_add(seconds * 1000, Ordering::SeqCst);
    }
}

fn quick() -> Timing {
    Timing {
        tick: Duration::from_millis(10),
        poll: Duration::from_millis(20),
        job_check: Duration::from_millis(50),
        health: Duration::from_millis(50),
        spacing: Duration::ZERO,
        ..Timing::default()
    }
}

struct App {
    addr: SocketAddr,
    store: Store,
    pool: PgPool,
    worker: StandIn,
    clock: TestClock,
}

async fn serve(store: Store, filling: Option<Filling>) -> SocketAddr {
    let access = Access::new(&Dashboard {
        login: LOGIN.to_string(),
        addr: "127.0.0.1:8131".parse().unwrap(),
        hosts: Vec::new(),
        files: None,
    });
    let mut app = router(store, None, access, None::<ClaudeReader>, None, false);
    if let Some(filling) = filling {
        app = app.layer(axum::Extension(filling));
    }
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    addr
}

async fn app_with(name: &str, timing: Timing) -> App {
    let (store, options) = fresh(name).await;
    let pool = server_pool(options).await;
    let me = sign_in(&store).await;
    store
        .save_profile(
            &me,
            None,
            None,
            Details {
                name: Some("Zoe Private".to_string()),
                email: Some(EMAIL.to_string()),
                phone: Some(PHONE.to_string()),
                ..Details::default()
            },
        )
        .await
        .unwrap();
    let (worker, client) = stand_in_worker().await;
    let clock = TestClock::default();
    let filling = Filling::start(store.clone(), client, timing, clock.clock());
    let addr = serve(store.clone(), Some(filling)).await;
    App {
        addr,
        store,
        pool,
        worker,
        clock,
    }
}

async fn app(name: &str) -> App {
    app_with(name, quick()).await
}

/// A job as a pull leaves it: found, held, listed, with its board and a numeric requisition ID.
async fn pulled(app: &App, requisition: &str) -> i64 {
    let id = app
        .store
        .add(new_job(&format!("https://example.com/fill-{requisition}")))
        .await
        .unwrap()
        .id;
    sqlx::query("UPDATE job_work SET held = true, listed = true WHERE job_id = $1")
        .bind(id)
        .execute(&app.pool)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE postings SET board = 'greenhouse/acme', requisition_id = $2 \
         WHERE id = (SELECT posting_id FROM jobs WHERE id = $1)",
    )
    .bind(id)
    .bind(requisition)
    .execute(&app.pool)
    .await
    .unwrap();
    id
}

struct Answer {
    status: u16,
    head: String,
    body: String,
}

impl Answer {
    fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap()
    }
}

async fn send(addr: SocketAddr, method: &str, path: &str, body: &str) -> Answer {
    send_as(
        (SESSION_COOKIE, SESSION_ACCOUNT.1),
        addr,
        method,
        path,
        body,
    )
    .await
}

/// A request with the session cookie and the account header given.
async fn send_as(
    (cookie, account): (&str, &str),
    addr: SocketAddr,
    method: &str,
    path: &str,
    body: &str,
) -> Answer {
    let mut request = format!("{method} {path} HTTP/1.1\r\n");
    for (name, value) in [
        ("Host", addr.to_string()),
        ("Tailscale-User-Login", LOGIN.to_string()),
        ("Cookie", cookie.to_string()),
        (SESSION_ACCOUNT.0, account.to_string()),
        ("Origin", format!("http://{addr}")),
        ("Content-Type", "application/json".to_string()),
    ] {
        request.push_str(&format!("{name}: {value}\r\n"));
    }
    request.push_str(&format!(
        "Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    ));
    tokio::task::spawn_blocking(move || {
        let mut stream = TcpStream::connect(addr).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(20)))
            .unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        let mut bytes = Vec::new();
        stream.read_to_end(&mut bytes).unwrap();
        let text = String::from_utf8_lossy(&bytes).to_string();
        let (head, body) = text.split_once("\r\n\r\n").unwrap();
        Answer {
            status: head.split_whitespace().nth(1).unwrap().parse().unwrap(),
            head: head.to_ascii_lowercase(),
            body: body.to_string(),
        }
    })
    .await
    .unwrap()
}

async fn get_path(app: &App, path: &str) -> Answer {
    send(app.addr, "GET", path, "").await
}

async fn press(app: &App, id: i64, action: &str) -> Answer {
    send(app.addr, "POST", &format!("/api/jobs/{id}/{action}"), "{}").await
}

async fn fill_of(app: &App, id: i64) -> Value {
    get_path(app, &format!("/api/jobs/{id}/fill")).await.json()
}

async fn fills(app: &App) -> Vec<Value> {
    get_path(app, "/api/fills").await.json()["fills"]
        .as_array()
        .unwrap()
        .clone()
}

async fn wanted(app: &App, id: i64, action: &str) -> Answer {
    let body = json!({ "action": action }).to_string();
    send(
        app.addr,
        "POST",
        &format!("/api/jobs/{id}/fill/control"),
        &body,
    )
    .await
}

/// Waits up to ten seconds for `check` to hold.
async fn until(what: &str, mut check: impl AsyncFnMut() -> bool) {
    for _ in 0..500 {
        if check().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("timed out waiting for {what}");
}

async fn reaches(app: &App, id: i64, state: &str, reason: Option<&str>) {
    until(&format!("job {id} {state}"), async || {
        let fill = fill_of(app, id).await;
        fill["session"]["state"] == state && fill["session"]["reason"] == json!(reason)
    })
    .await;
}

/// Presses Apply on a new job and waits for the worker to have its plan.
async fn filling_job(app: &App, requisition: &str) -> i64 {
    let id = pulled(app, requisition).await;
    assert_eq!(press(app, id, "queue").await.status, 200);
    reaches(app, id, "filling", None).await;
    id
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

async fn history_rows(app: &App, id: i64) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM job_history WHERE job_id = $1")
        .bind(id)
        .fetch_one(&app.pool)
        .await
        .unwrap()
}

#[tokio::test]
async fn ac1_ac15_apply_starts_the_fill_and_only_the_fill_holds_the_answers() {
    let app = app("fill apply").await;
    let id = pulled(&app, "4001").await;
    let before = fill_of(&app, id).await;
    assert_eq!(before["offer"], "not_applied");
    assert_eq!(before["session"], Value::Null);
    assert_eq!(before["host"], "job-boards.greenhouse.io");

    assert_eq!(press(&app, id, "queue").await.status, 200);
    reaches(&app, id, "filling", None).await;
    let fill = app.worker.of("4001").unwrap();
    assert_eq!(
        fill.url,
        "https://job-boards.greenhouse.io/embed/job_app?for=acme&token=4001"
    );
    let plan = fill.plan.unwrap();
    assert_eq!(plan["formVersion"], 1);
    assert_eq!(
        plan["values"],
        json!([
            { "key": "f1", "value": "Zoe", "compare": "exact" },
            { "key": "f2", "value": "Private", "compare": "exact" },
            { "key": "f3", "value": EMAIL, "compare": "exact" },
            { "key": "f4", "value": PHONE, "compare": "digits" },
        ])
    );
    assert_eq!(plan["left"], json!([{ "key": "f5", "note": "question" }]));
    let rows = history_rows(&app, id).await;

    app.worker.set("4001", "done", None);
    reaches(&app, id, "done", None).await;
    let answer = get_path(&app, &format!("/api/jobs/{id}/fill")).await;
    validates("Fill", &answer.body);
    assert_eq!(answer.json()["offer"], "can_start");
    let label = answer.json()["session"]["fields"][4]["label"].clone();
    assert_eq!(label.as_str().unwrap().chars().count(), 200);
    let listed = get_path(&app, "/api/fills").await;
    validates("FillList", &listed.body);
    let row = listed.json()["fills"][0].clone();
    assert_eq!(row["jobId"], id.to_string());
    assert_eq!(
        (row["filled"].clone(), row["total"].clone()),
        (json!(4), json!(4))
    );
    // The answers are in the job's own fill, for its owner, and in no list.
    assert_eq!(answer.json()["session"]["fields"][2]["answer"], EMAIL);
    let body = &listed.body;
    assert!(!body.contains(EMAIL) && !body.contains(PHONE), "{body}");

    // The last picture is the backend's own once the fill is done.
    app.worker.lock().down = true;
    let picture = get_path(&app, &format!("/api/jobs/{id}/fill/frame?after=0")).await;
    assert_eq!(picture.status, 200, "{}", picture.head);
    assert!(picture.head.contains("axoflow-frame: 1"));
    assert!(picture.head.contains("content-type: image/jpeg"));
    assert_eq!(picture.body, "jpeg-bytes");
    let same = get_path(&app, &format!("/api/jobs/{id}/fill/frame?after=1")).await;
    assert_eq!(same.status, 204);
    assert_eq!(
        history_rows(&app, id).await,
        rows,
        "a fill writes no history"
    );
}

#[tokio::test]
async fn ac2_five_fill_at_once_and_the_rest_wait_their_turn() {
    let app = app("fill seven").await;
    let mut ids = Vec::new();
    for n in 0..7 {
        let id = pulled(&app, &format!("50{n}")).await;
        assert_eq!(press(&app, id, "queue").await.status, 200);
        // A second press moves nothing and starts nothing.
        assert_eq!(press(&app, id, "queue").await.status, 200);
        ids.push(id);
    }
    until("five open", async || app.worker.lock().live().count() == 5).await;
    let rows = fills(&app).await;
    assert_eq!(rows.len(), 7, "one fill for each job");
    let of = |rows: &[Value], id: i64| {
        rows.iter()
            .find(|row| row["jobId"].as_str() == Some(id.to_string().as_str()))
            .unwrap()
            .clone()
    };
    for (n, id) in ids.iter().enumerate() {
        let row = of(&rows, *id);
        if n < 5 {
            assert_eq!(row["position"], Value::Null, "{row}");
        } else {
            assert_eq!(row["state"], "waiting");
            assert_eq!(row["position"], n - 4);
        }
    }
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(app.worker.lock().started, 5);

    app.worker.set("500", "done", None);
    reaches(&app, ids[0], "done", None).await;
    // The finished form is held for you, so its browser keeps its place.
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(app.worker.of("505").is_none());
    assert_eq!(app.worker.of("500").unwrap().ended, None);
    // After 30 minutes it is closed, and the place goes to the sixth.
    app.clock.advance(30 * 60);
    until("the sixth", async || app.worker.of("505").is_some()).await;
    assert_eq!(
        app.worker.of("500").unwrap().ended.as_deref(),
        Some("finished")
    );
}

#[tokio::test]
async fn ac4_only_a_job_that_can_be_filled_is_filled() {
    let app = app("fill offers").await;
    let again = async |id: i64| {
        let answer = send(app.addr, "POST", &format!("/api/jobs/{id}/fill"), "{}").await;
        (answer.status, answer.json()["code"].clone())
    };
    let refused = (409, json!("fill_not_offered"));
    let change = async |sql: &'static str, id: i64| {
        sqlx::query(sql).bind(id).execute(&app.pool).await.unwrap();
    };

    let other_platform = pulled(&app, "1").await;
    change(
        "UPDATE postings SET platform = 'lever' WHERE id = (SELECT posting_id FROM jobs WHERE id = $1)",
        other_platform,
    )
    .await;
    let unlisted = pulled(&app, "2").await;
    change(
        "UPDATE postings SET board = NULL WHERE id = (SELECT posting_id FROM jobs WHERE id = $1)",
        unlisted,
    )
    .await;
    let not_pressed = pulled(&app, "3").await;
    for (id, offer) in [(other_platform, "not_supported"), (unlisted, "not_listed")] {
        assert_eq!(
            press(&app, id, "queue").await.status,
            200,
            "Apply still works"
        );
        assert_eq!(fill_of(&app, id).await["offer"], offer);
        assert_eq!(again(id).await, refused, "{offer}");
    }
    assert_eq!(fill_of(&app, not_pressed).await["offer"], "not_applied");
    assert_eq!(again(not_pressed).await, refused);
    assert_eq!(get_path(&app, "/api/jobs/999999/fill").await.status, 404);
    assert_eq!(
        get_path(&app, "/api/jobs/999999/fill/frame?after=0")
            .await
            .status,
        404
    );
    assert!(fills(&app).await.is_empty());

    sqlx::query("DELETE FROM profile")
        .execute(&app.pool)
        .await
        .unwrap();
    let no_profile = pulled(&app, "4").await;
    press(&app, no_profile, "queue").await;
    assert_eq!(fill_of(&app, no_profile).await["offer"], "no_profile");
    assert_eq!(again(no_profile).await, refused);

    // No worker settings: nothing is set up, and Apply works.
    let bare = serve(app.store.clone(), None).await;
    let job = pulled(&app, "5").await;
    let answer = send(bare, "POST", &format!("/api/jobs/{job}/queue"), "{}").await;
    assert_eq!(answer.status, 200);
    let answer = send(bare, "GET", &format!("/api/jobs/{job}/fill"), "").await;
    assert_eq!(answer.json()["offer"], "not_set_up");

    app.worker.lock().walls = true;
    until("the walls", async || {
        fill_of(&app, job).await["offer"] == "not_set_up"
    })
    .await;
}

#[tokio::test]
async fn ac4_another_account_and_a_full_list_are_not_offered_a_fill() {
    let app = app("fill accounts").await;
    let again = async |who: (&str, &str), id: i64| {
        let answer = send_as(who, app.addr, "POST", &format!("/api/jobs/{id}/fill"), "{}").await;
        (answer.status, answer.json()["code"].clone())
    };
    let me = (SESSION_COOKIE, SESSION_ACCOUNT.1);
    let refused = (409, json!("fill_not_offered"));

    // Another account's job: it is theirs to read, not mine, and theirs is not filled.
    let token = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE";
    let cookie = format!("__Host-axoflow_session={token}");
    let second = app
        .store
        .create_account(
            "second@example.com",
            support::db::NO_PASSWORD,
            false,
            axoflow_backend::session::hash_secret(token),
        )
        .await
        .unwrap();
    assert!(!second.first);
    let them = (cookie.as_str(), "c2Vjb25kQGV4YW1wbGUuY29t");
    let theirs = pulled(&app, "4101").await;
    sqlx::query("UPDATE jobs SET account_id = $1 WHERE id = $2")
        .bind(second.account_id)
        .bind(theirs)
        .execute(&app.pool)
        .await
        .unwrap();
    let path = format!("/api/jobs/{theirs}/fill");
    assert_eq!(get_path(&app, &path).await.status, 404);
    assert_eq!(
        get_path(&app, &format!("{path}/frame?after=0"))
            .await
            .status,
        404
    );
    assert_eq!(again(me, theirs).await.0, 404);
    let answer = send_as(them, app.addr, "GET", &path, "").await;
    assert_eq!(answer.json()["offer"], "not_yours", "{}", answer.body);
    assert_eq!(again(them, theirs).await, refused);
    let queued = send_as(
        them,
        app.addr,
        "POST",
        &format!("/api/jobs/{theirs}/queue"),
        "{}",
    )
    .await;
    assert_eq!(queued.status, 200, "Apply still works: {}", queued.body);

    // 100 jobs already wait, behind the five that are open.
    for n in 0..105 {
        let id = pulled(&app, &format!("42{n:03}")).await;
        assert_eq!(press(&app, id, "queue").await.status, 200);
    }
    until("five open", async || app.worker.lock().live().count() == 5).await;
    let last = pulled(&app, "4300").await;
    assert_eq!(
        press(&app, last, "queue").await.status,
        200,
        "Apply still works"
    );
    assert_eq!(fill_of(&app, last).await["offer"], "full");
    assert_eq!(again(me, last).await, refused);
    assert_eq!(fill_of(&app, last).await["session"], Value::Null);
}

#[tokio::test]
async fn a_worker_that_stops_answering_is_told_to_end_the_fill() {
    let app = app("fill silent").await;
    let id = filling_job(&app, "2001").await;
    app.worker.lock().mute = true;
    tokio::time::sleep(Duration::from_millis(100)).await;
    app.clock.advance(31);
    reaches(&app, id, "ended", Some("restarted")).await;
    until("the browser to close", async || {
        app.worker.of("2001").unwrap().ended.is_some()
    })
    .await;
}

#[tokio::test]
async fn an_end_that_the_worker_did_not_take_is_sent_again() {
    let app = app("fill deaf").await;
    let id = filling_job(&app, "2002").await;
    app.worker.lock().deaf = true;
    assert_eq!(wanted(&app, id, "stop").await.status, 200);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(app.worker.of("2002").unwrap().ended.is_none());
    app.worker.lock().deaf = false;
    until("the browser to close", async || {
        app.worker.of("2002").unwrap().ended.is_some()
    })
    .await;
}

#[tokio::test]
async fn a_start_whose_answer_was_lost_leaves_no_browser_open() {
    let app = app("fill lost start").await;
    app.worker.lock().loses_starts = true;
    let id = pulled(&app, "2003").await;
    press(&app, id, "queue").await;
    reaches(&app, id, "ended", Some("browser_unavailable")).await;
    until("the browser to close", async || {
        app.worker.of("2003").unwrap().ended.is_some()
    })
    .await;
}

#[tokio::test]
async fn a_late_clean_up_ends_no_fill_that_this_backend_started() {
    let app = app("fill late clean up").await;
    // The worker does not list its fills yet when a new one starts.
    let (worker, client) = stand_in_worker().await;
    worker.lock().list_down = true;
    let filling = Filling::start(app.store.clone(), client, quick(), app.clock.clock());
    let other = serve(app.store.clone(), Some(filling)).await;
    let id = pulled(&app, "2004").await;
    let queued = send(other, "POST", &format!("/api/jobs/{id}/queue"), "{}").await;
    assert_eq!(queued.status, 200);
    until("the start", async || worker.of("2004").is_some()).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    worker.lock().list_down = false;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(worker.of("2004").unwrap().ended, None);
}

#[tokio::test]
async fn a_waiting_job_is_not_said_to_be_taken_back_when_it_was_not() {
    let timing = Timing {
        spacing: Duration::from_secs(2),
        ..quick()
    };
    let app = app_with("fill not taken back", timing).await;
    let row = async |id: i64| {
        fills(&app)
            .await
            .into_iter()
            .find(|row| row["jobId"].as_str() == Some(id.to_string().as_str()))
            .unwrap()
    };
    let change = async |sql: &'static str| {
        sqlx::query(sql).execute(&app.pool).await.unwrap();
    };
    let first = pulled(&app, "3001").await;
    press(&app, first, "queue").await;
    until("the first", async || app.worker.of("3001").is_some()).await;

    // The job cannot be read when its turn comes: it keeps waiting.
    let unread = pulled(&app, "3002").await;
    press(&app, unread, "queue").await;
    change("ALTER TABLE postings RENAME COLUMN board TO board_away").await;
    app.clock.advance(2);
    tokio::time::sleep(Duration::from_millis(200)).await;
    change("ALTER TABLE postings RENAME COLUMN board_away TO board").await;
    assert_eq!(row(unread).await["state"], "waiting");
    app.clock.advance(2);
    until("the second", async || app.worker.of("3002").is_some()).await;

    // The board stopped listing it while it waited: the posting is gone.
    let gone = pulled(&app, "3003").await;
    press(&app, gone, "queue").await;
    sqlx::query(
        "UPDATE postings SET board = NULL WHERE id = (SELECT posting_id FROM jobs WHERE id = $1)",
    )
    .bind(gone)
    .execute(&app.pool)
    .await
    .unwrap();
    app.clock.advance(2);
    until("closed", async || row(gone).await["state"] == "ended").await;
    assert_eq!(row(gone).await["reason"], "closed");
}

#[tokio::test]
async fn ac6_a_button_outside_its_states_is_refused() {
    let app = app("fill buttons").await;
    let id = filling_job(&app, "6001").await;
    let refused = async |action: &str| {
        let answer = wanted(&app, id, action).await;
        assert_eq!(
            (answer.status, answer.json()["code"].clone()),
            (409, json!("fill_changed")),
            "{action}"
        );
    };
    refused("continue").await;
    refused("carry_on").await;
    let paused = wanted(&app, id, "pause").await;
    assert_eq!(paused.status, 200, "{}", paused.body);
    assert_eq!(paused.json()["session"]["state"], "paused");
    refused("pause").await;
    assert_eq!(wanted(&app, id, "continue").await.status, 200);
    app.worker.set("6001", "needs_you", Some("captcha"));
    reaches(&app, id, "needs_you", Some("captcha")).await;
    refused("pause").await;
    refused("continue").await;
    assert_eq!(wanted(&app, id, "carry_on").await.status, 200);
    reaches(&app, id, "filling", None).await;
    assert_eq!(
        wanted(&app, id, "stop").await.json()["session"]["reason"],
        "stopped"
    );
    until("the browser to close", async || {
        app.worker.of("6001").unwrap().ended.as_deref() == Some("stopped")
    })
    .await;
    for action in ["pause", "continue", "carry_on", "stop"] {
        refused(action).await;
    }
    assert_eq!(wanted(&app, id, "submit").await.status, 400);
}

#[tokio::test]
async fn ac11_take_back_and_the_limits_end_only_that_fill() {
    let app = app("fill limits").await;
    let taken = filling_job(&app, "7001").await;
    let idle = filling_job(&app, "7002").await;
    let busy = filling_job(&app, "7003").await;

    assert_eq!(press(&app, taken, "take-back").await.status, 200);
    until("job_changed", async || {
        app.worker.of("7001").unwrap().ended.as_deref() == Some("job_changed")
    })
    .await;
    assert_eq!(fill_of(&app, taken).await["offer"], "not_applied");
    // Apply again while the old browser may still be closing: a new fill starts.
    assert_eq!(press(&app, taken, "queue").await.status, 200);
    reaches(&app, taken, "filling", None).await;

    app.worker.set("7002", "needs_you", Some("unknown_page"));
    reaches(&app, idle, "needs_you", Some("unknown_page")).await;
    // The 20 minutes are the time a fill works, not the time it waits for you.
    app.clock.advance(20 * 60 + 1);
    reaches(&app, busy, "ended", Some("time_limit")).await;
    assert_eq!(fill_of(&app, idle).await["session"]["state"], "needs_you");
    app.clock.advance(10 * 60);
    reaches(&app, idle, "ended", Some("parked")).await;
    assert_eq!(
        app.worker.of("7002").unwrap().ended.as_deref(),
        Some("parked")
    );
}

#[tokio::test]
async fn ac11_a_held_form_is_not_closed_to_make_room_for_a_waiting_job() {
    let app = app("fill held").await;
    let mut ids = Vec::new();
    for n in 0..5 {
        ids.push(filling_job(&app, &format!("80{n}")).await);
    }
    let sixth = pulled(&app, "805").await;
    press(&app, sixth, "queue").await;
    reaches(&app, sixth, "waiting", None).await;
    app.worker.set("800", "paused", None);
    reaches(&app, ids[0], "paused", None).await;
    app.clock.advance(10 * 60);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(fill_of(&app, ids[0]).await["session"]["state"], "paused");
    assert_eq!(fill_of(&app, sixth).await["session"]["state"], "waiting");
    // Stop takes a waiting job off the list, and takes no place.
    let seventh = pulled(&app, "806").await;
    press(&app, seventh, "queue").await;
    reaches(&app, seventh, "waiting", None).await;
    assert_eq!(
        wanted(&app, seventh, "stop").await.json()["session"]["reason"],
        "stopped"
    );
    assert!(app.worker.of("806").is_none());
    app.clock.advance(20 * 60);
    reaches(&app, ids[0], "ended", Some("parked")).await;
    reaches(&app, sixth, "filling", None).await;
}

#[tokio::test]
async fn starts_are_spaced_on_the_clock() {
    let timing = Timing {
        spacing: Duration::from_secs(2),
        ..quick()
    };
    let app = app_with("fill spacing", timing).await;
    for requisition in ["901", "902"] {
        let id = pulled(&app, requisition).await;
        press(&app, id, "queue").await;
    }
    until("the first", async || app.worker.of("901").is_some()).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(app.worker.of("902").is_none());
    app.clock.advance(2);
    until("the second", async || app.worker.of("902").is_some()).await;
}

#[tokio::test]
async fn ac12_ac13_a_lost_or_absent_worker_is_said_and_fill_again_works() {
    let app = app("fill lost").await;
    let id = filling_job(&app, "1001").await;
    let rows = history_rows(&app, id).await;
    // The worker restarted: it has forgotten the fill.
    app.worker.lock().fills.clear();
    reaches(&app, id, "ended", Some("restarted")).await;
    let again = send(app.addr, "POST", &format!("/api/jobs/{id}/fill"), "{}").await;
    assert_eq!(again.status, 200, "{}", again.body);
    reaches(&app, id, "filling", None).await;
    assert_eq!(history_rows(&app, id).await, rows);

    app.worker.set("1001", "ended", Some("browser_crashed"));
    reaches(&app, id, "ended", Some("browser_crashed")).await;

    app.worker.lock().down = true;
    let down = pulled(&app, "1002").await;
    assert_eq!(
        press(&app, down, "queue").await.status,
        200,
        "Apply succeeds"
    );
    reaches(&app, down, "ended", Some("browser_unavailable")).await;
    let again = send(app.addr, "POST", &format!("/api/jobs/{down}/fill"), "{}").await;
    assert_eq!(
        (again.status, again.json()["code"].clone()),
        (503, json!("fill_unavailable"))
    );
}

#[tokio::test]
async fn ac12_a_started_backend_stops_the_fills_the_worker_has_and_starts_none() {
    let (store, _) = fresh("fill restart").await;
    let me = sign_in(&store).await;
    let (worker, client) = stand_in_worker().await;
    worker.lock().fills.push(FakeFill {
        id: "left".to_string(),
        url: String::new(),
        state: "filling",
        reason: None,
        plan: None,
        answers: None,
        matches: None,
        form_version: 1,
        ended: None,
    });
    let filling = Filling::start(store.clone(), client, quick(), TestClock::default().clock());
    until("the clean up", async || {
        worker.lock().fills[0].ended.as_deref() == Some("stopped")
    })
    .await;
    assert_eq!(worker.lock().started, 0);
    assert!(me.first);
    filling.stop_all().await;
}

#[tokio::test]
async fn fill_these_puts_only_the_answered_keys_into_the_held_form() {
    let app = app("fill answers").await;
    let id = filling_job(&app, "4108").await;
    app.worker.set("4108", "done", None);
    reaches(&app, id, "done", None).await;
    let before = fill_of(&app, id).await;
    validates(
        "Fill",
        &get_path(&app, &format!("/api/jobs/{id}/fill")).await.body,
    );
    assert_eq!(before["session"]["fields"][4]["key"], "f5");
    assert_eq!(before["session"]["formVersion"], 1);
    let body = json!({
        "formVersion": 1,
        "answers": [{ "key": "f5", "value": "I want to work on reliable payment services." }]
    })
    .to_string();
    let answer = send(
        app.addr,
        "POST",
        &format!("/api/jobs/{id}/fill/answers"),
        &body,
    )
    .await;
    assert_eq!(answer.status, 200, "{}", answer.body);
    validates("Fill", &answer.body);
    let sent = app.worker.of("4108").unwrap().answers.unwrap();
    assert_eq!(sent["values"][0]["key"], "f5");
    assert_eq!(
        sent["values"][0]["value"],
        "I want to work on reliable payment services."
    );
    let answers = get_path(&app, "/api/answers").await;
    assert!(
        !answers.body.contains("reliable payment"),
        "{}",
        answers.body
    );
    let profile = get_path(&app, "/api/profile").await;
    assert!(
        !profile.body.contains("reliable payment"),
        "{}",
        profile.body
    );
    let migrations = std::fs::read_dir("packages/db/migrations")
        .or_else(|_| std::fs::read_dir("../../packages/db/migrations"))
        .unwrap()
        .count();
    assert_eq!(migrations, 12);
    let job = get_path(&app, &format!("/api/jobs/{id}")).await;
    assert!(!job.body.contains("reliable payment"), "{}", job.body);
    let too_big = format!(
        "{{\"formVersion\":1,\"answers\":[{{\"key\":\"f5\",\"value\":\"{}\"}}]}}",
        "a".repeat(300_000)
    );
    let refused = send(
        app.addr,
        "POST",
        &format!("/api/jobs/{id}/fill/answers"),
        &too_big,
    )
    .await;
    assert_eq!(refused.status, 413);
    let stored: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM application_answers WHERE array_to_string(answer, ' ') ILIKE '%reliable payment%'",
    )
    .fetch_one(&app.pool)
    .await
    .unwrap();
    assert_eq!(stored, 0);
}

/// Records every request a stand-in service receives.
async fn recorder() -> (SocketAddr, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let kept = Arc::clone(&seen);
    tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let mut bytes = vec![0; 16384];
            let read = tokio::io::AsyncReadExt::read(&mut stream, &mut bytes)
                .await
                .unwrap_or(0);
            kept.lock()
                .unwrap()
                .push(String::from_utf8_lossy(&bytes[..read]).into_owned());
            let _ = tokio::io::AsyncWriteExt::write_all(
                &mut stream,
                b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            )
            .await;
        }
    });
    (addr, seen)
}

/// AC10: Fill these writes no typed value to the test output, and Langfuse, GlitchTip and Umami, turned on for this
/// server, receive no request that holds it.
#[tokio::test]
async fn fill_these_logs_no_typed_value() {
    let (langfuse, langfuse_seen) = recorder().await;
    let (glitchtip, glitchtip_seen) = recorder().await;
    let (umami, umami_seen) = recorder().await;
    let tracing = TracingSettings::from_lookup(&|name: &str| match name {
        "AXOFLOW_LANGFUSE_URL" => Some(format!("http://{langfuse}/llmops")),
        "AXOFLOW_LANGFUSE_PROJECT_ID" => Some("invented-project".to_string()),
        "AXOFLOW_LANGFUSE_SECRET_KEY" => Some("sk-lf-invented-never-real".to_string()),
        _ => None,
    })
    .unwrap();
    let dsn = format!("http://abc123@{glitchtip}/errors/2");
    let umami_url = format!("http://{umami}");
    let reporting = ReportingSettings::from_lookup(&|name: &str| match name {
        "GLITCHTIP_DSN" => Some(dsn.clone()),
        "UMAMI_URL" => Some(umami_url.clone()),
        "UMAMI_WEBSITE_ID" => Some("01234567-89ab-cdef-0123-456789abcdef".to_string()),
        _ => None,
    });
    let tracer = Tracer::start(tracing.as_ref()).unwrap();
    let reporter = reports::start(&reporting);

    let (store, options) = fresh("fill answers logs").await;
    let pool = server_pool(options).await;
    let me = sign_in(&store).await;
    store
        .save_profile(
            &me,
            None,
            None,
            Details {
                name: Some("Zoe Private".to_string()),
                email: Some(EMAIL.to_string()),
                phone: Some(PHONE.to_string()),
                ..Details::default()
            },
        )
        .await
        .unwrap();
    let (worker, client) = stand_in_worker().await;
    let clock = TestClock::default();
    let filling = Filling::start(store.clone(), client, quick(), clock.clock());
    let access = Access::new(&Dashboard {
        login: LOGIN.to_string(),
        addr: "127.0.0.1:8131".parse().unwrap(),
        hosts: Vec::new(),
        files: None,
    });
    let app_router = reports::with_reporter(
        router(
            store.clone(),
            None,
            access,
            None::<ClaudeReader>,
            None,
            false,
        )
        .layer(axum::Extension(filling.clone()))
        .layer(axum::Extension(tracer)),
        reporter,
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app_router).await.unwrap();
    });
    let app = App {
        addr,
        store,
        pool,
        worker,
        clock,
    };
    let id = filling_job(&app, "4111").await;
    app.worker.set("4111", "done", None);
    reaches(&app, id, "done", None).await;
    let answer = send(
        app.addr,
        "POST",
        &format!("/api/jobs/{id}/fill/answers"),
        &json!({
            "formVersion": 1,
            "answers": [{ "key": "f5", "value": "I want to work on reliable payment services." }]
        })
        .to_string(),
    )
    .await;
    assert_eq!(answer.status, 200, "{}", answer.body);
    tokio::time::sleep(Duration::from_millis(200)).await;
    for (name, seen) in [
        ("Langfuse", langfuse_seen),
        ("GlitchTip", glitchtip_seen),
        ("Umami", umami_seen),
    ] {
        let received = seen.lock().unwrap().join("\n");
        assert!(
            !received.contains("reliable payment"),
            "{name} received {received}"
        );
    }

    let this = std::env::current_exe().unwrap();
    let output = Command::new(this)
        .args([
            "fill_these_puts_only_the_answered_keys_into_the_held_form",
            "--exact",
            "--nocapture",
        ])
        .output()
        .unwrap();
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(output.status.success(), "{text}");
    assert!(!text.contains("reliable payment"), "{text}");
}

#[tokio::test]
async fn fill_these_is_refused_for_another_account_and_when_the_fill_is_not_held() {
    let app = app("fill answers refuse").await;
    let id = filling_job(&app, "4109").await;
    let body = json!({
        "formVersion": 1,
        "answers": [{ "key": "f5", "value": "Hello." }]
    })
    .to_string();
    let early = send(
        app.addr,
        "POST",
        &format!("/api/jobs/{id}/fill/answers"),
        &body,
    )
    .await;
    assert_eq!(early.status, 409);
    app.worker.set("4109", "done", None);
    reaches(&app, id, "done", None).await;
    let token = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE";
    let cookie = format!("__Host-axoflow_session={token}");
    app.store
        .create_account(
            "second@example.com",
            support::db::NO_PASSWORD,
            false,
            axoflow_backend::session::hash_secret(token),
        )
        .await
        .unwrap();
    let other = send_as(
        (cookie.as_str(), "c2Vjb25kQGV4YW1wbGUuY29t"),
        app.addr,
        "POST",
        &format!("/api/jobs/{id}/fill/answers"),
        &body,
    )
    .await;
    assert_eq!(other.status, 404);
}

#[tokio::test]
async fn fill_these_is_refused_after_the_hold_closes() {
    let app = app("fill answers hold").await;
    let id = filling_job(&app, "4110").await;
    app.worker.set("4110", "done", None);
    reaches(&app, id, "done", None).await;
    app.clock.advance(30 * 60);
    until("the hold to close", async || {
        app.worker.of("4110").unwrap().ended.is_some()
    })
    .await;
    let refused = send(
        app.addr,
        "POST",
        &format!("/api/jobs/{id}/fill/answers"),
        &json!({
            "formVersion": 1,
            "answers": [{ "key": "f5", "value": "Too late." }]
        })
        .to_string(),
    )
    .await;
    assert_eq!(refused.status, 409);
}

#[tokio::test]
async fn fill_these_that_meets_a_captcha_leaves_the_form_needing_you() {
    let app = app("fill answers captcha").await;
    let id = filling_job(&app, "4112").await;
    app.worker.set("4112", "done", None);
    reaches(&app, id, "done", None).await;
    let answer = send(
        app.addr,
        "POST",
        &format!("/api/jobs/{id}/fill/answers"),
        &json!({
            "formVersion": 1,
            "answers": [{ "key": "f5", "value": "I want to work on reliable payment services." }]
        })
        .to_string(),
    )
    .await;
    assert_eq!(answer.status, 200, "{}", answer.body);
    let fill = fill_of(&app, id).await;
    assert_eq!(fill["session"]["state"], "needs_you");
    assert_eq!(fill["session"]["reason"], "captcha");
    assert_eq!(fill["session"]["verdict"], Value::Null);
}

#[tokio::test]
async fn show_matches_returns_the_live_option_texts_and_a_guessed_pick_is_refused() {
    let app = app("fill matches").await;
    let id = filling_job(&app, "4113").await;
    app.worker.set("4113", "done", None);
    reaches(&app, id, "done", None).await;
    let listed = send(
        app.addr,
        "POST",
        &format!("/api/jobs/{id}/fill/matches"),
        &json!({ "formVersion": 1, "key": "f6", "query": "Chicago" }).to_string(),
    )
    .await;
    assert_eq!(listed.status, 200, "{}", listed.body);
    validates("FillMatches", &listed.body);
    assert!(
        listed.body.contains("Chicago, Illinois, United States"),
        "{}",
        listed.body
    );
    let sent = app.worker.of("4113").unwrap().matches.unwrap();
    assert_eq!(sent["query"], "Chicago");
    assert_eq!(sent["key"], "f6");
    let guessed = send(
        app.addr,
        "POST",
        &format!("/api/jobs/{id}/fill/answers"),
        &json!({
            "formVersion": 1,
            "answers": [{ "key": "f6", "picked": "A guessed city" }]
        })
        .to_string(),
    )
    .await;
    assert_eq!(guessed.status, 400, "{}", guessed.body);
    let picked = send(
        app.addr,
        "POST",
        &format!("/api/jobs/{id}/fill/answers"),
        &json!({
            "formVersion": 1,
            "answers": [{ "key": "f6", "picked": "Chicago, Illinois, United States" }]
        })
        .to_string(),
    )
    .await;
    assert_eq!(picked.status, 200, "{}", picked.body);
    let answers = app.worker.of("4113").unwrap().answers.unwrap();
    assert_eq!(
        answers["values"][0]["pick"]["text"],
        "Chicago, Illinois, United States"
    );
    assert_eq!(answers["values"][0]["pick"]["query"], "Chicago");
    let stored = get_path(&app, "/api/answers").await;
    assert!(!stored.body.contains("Chicago"), "{}", stored.body);
}

#[tokio::test]
async fn show_matches_is_refused_for_another_account_and_when_the_fill_is_not_held() {
    let app = app("fill matches refuse").await;
    let id = filling_job(&app, "4114").await;
    let body = json!({ "formVersion": 1, "key": "f6", "query": "Chicago" }).to_string();
    let early = send(
        app.addr,
        "POST",
        &format!("/api/jobs/{id}/fill/matches"),
        &body,
    )
    .await;
    assert_eq!(early.status, 409);
    app.worker.set("4114", "done", None);
    reaches(&app, id, "done", None).await;
    let token = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE";
    let cookie = format!("__Host-axoflow_session={token}");
    app.store
        .create_account(
            "second-matches@example.com",
            support::db::NO_PASSWORD,
            false,
            axoflow_backend::session::hash_secret(token),
        )
        .await
        .unwrap();
    let other = send_as(
        (cookie.as_str(), "c2Vjb25kLW1hdGNoZXNAZXhhbXBsZS5jb20"),
        app.addr,
        "POST",
        &format!("/api/jobs/{id}/fill/matches"),
        &body,
    )
    .await;
    assert_eq!(other.status, 404);
}
