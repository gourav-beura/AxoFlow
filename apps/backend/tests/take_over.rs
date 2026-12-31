//! Taking over a filling form through the dashboard API (docs/adr/0065-take-over.md), against a stand-in worker on
//! loopback and a clock the test moves. No browser runs and no value here is real.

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
use axoflow_backend::settings::Dashboard;
use axoflow_db::Store;
use axoflow_pipeline::profile::Details;
use axoflow_resume::ClaudeReader;
use axoflow_worker_client::Worker;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde_json::{Value, json};
use sqlx::PgPool;
use support::{SESSION_ACCOUNT, SESSION_COOKIE, TOKEN, fresh, new_job, server_pool, sign_in};
use tokio::net::TcpListener;

const LOGIN: &str = "dev@example.com";
/// What you type and the name of the file you attach: none of it may be stored.
const TYPED: &str = "Marker-typed-7Q4X";
const FILE_NAME: &str = "marker-file-7Q4X.pdf";

#[derive(Clone)]
struct FakeFill {
    id: String,
    url: String,
    state: &'static str,
    sends: &'static str,
    control: u32,
    /// The reason it was deleted with.
    ended: Option<String>,
}

#[derive(Default)]
struct Fake {
    fills: Vec<FakeFill>,
    started: usize,
    /// What the take-over routes were asked, in order.
    calls: Vec<String>,
}

#[derive(Clone, Default)]
struct StandIn(Arc<Mutex<Fake>>);

impl StandIn {
    fn lock(&self) -> MutexGuard<'_, Fake> {
        self.0.lock().unwrap()
    }

    fn of(&self, requisition: &str) -> FakeFill {
        self.lock()
            .fills
            .iter()
            .rev()
            .find(|fill| fill.url.ends_with(&format!("token={requisition}")))
            .cloned()
            .unwrap()
    }

    fn change(&self, requisition: &str, change: impl FnOnce(&mut FakeFill)) {
        let id = self.of(requisition).id;
        let mut fake = self.lock();
        change(fake.fills.iter_mut().find(|fill| fill.id == id).unwrap());
    }

    fn forget(&self, requisition: &str) {
        let id = self.of(requisition).id;
        self.lock().fills.retain(|fill| fill.id != id);
    }
}

fn report(fill: &FakeFill) -> Value {
    let taken = fill.control > 0;
    json!({
        "id": fill.id,
        "state": if taken { "taken_over" } else { fill.state },
        "reason": (!taken && fill.state == "needs_you").then_some("captcha"),
        "formVersion": 1,
        "fields": [],
        "takeOver": taken.then(|| json!({ "connected": true, "sends": fill.sends, "blocked": null })),
        "formRead": true,
        "share": null,
        "personEdits": [],
    })
}

fn answer(status: StatusCode, value: Value) -> Response {
    (status, value.to_string()).into_response()
}

fn feedback() -> Value {
    json!({ "boxes": [{ "x": 1, "y": 2, "width": 300, "height": 40 }], "menu": null, "file": null })
}

/// Runs `change` on the fill, or answers that there is none.
fn on(worker: &StandIn, id: &str, change: impl FnOnce(&mut FakeFill) -> Response) -> Response {
    let mut fake = worker.lock();
    match fake.fills.iter_mut().find(|fill| fill.id == id) {
        Some(fill) => change(fill),
        None => answer(StatusCode::NOT_FOUND, json!({ "error": "not_found" })),
    }
}

async fn health() -> Response {
    answer(
        StatusCode::OK,
        json!({ "version": "1", "browser": "test", "ready": true, "problem": null }),
    )
}

async fn list(State(worker): State<StandIn>) -> Response {
    let ids: Vec<String> = worker
        .lock()
        .fills
        .iter()
        .filter(|fill| fill.ended.is_none())
        .map(|fill| fill.id.clone())
        .collect();
    answer(StatusCode::OK, json!({ "ids": ids }))
}

async fn start(State(worker): State<StandIn>, body: Bytes) -> Response {
    let body: Value = serde_json::from_slice(&body).unwrap();
    let mut fake = worker.lock();
    fake.started += 1;
    let id = format!("fill{}", fake.started);
    fake.fills.push(FakeFill {
        id: id.clone(),
        url: body["url"].as_str().unwrap().to_string(),
        state: "needs_you",
        sends: "none",
        control: 0,
        ended: None,
    });
    answer(StatusCode::CREATED, json!({ "id": id }))
}

async fn read(State(worker): State<StandIn>, Path(id): Path<String>) -> Response {
    on(&worker, &id, |fill| answer(StatusCode::OK, report(fill)))
}

async fn end(State(worker): State<StandIn>, Path(id): Path<String>, body: Bytes) -> Response {
    let body: Value = serde_json::from_slice(&body).unwrap();
    on(&worker, &id, |fill| {
        fill.ended
            .get_or_insert_with(|| body["reason"].as_str().unwrap().to_string());
        StatusCode::NO_CONTENT.into_response()
    })
}

async fn frame(State(worker): State<StandIn>, Path(id): Path<String>) -> Response {
    on(&worker, &id, |_| {
        (StatusCode::OK, [("AxoFlow-Frame", "1")], "jpeg-bytes").into_response()
    })
}

async fn hands(State(worker): State<StandIn>, Path(id): Path<String>) -> Response {
    worker.lock().calls.push("take".to_string());
    on(&worker, &id, |fill| {
        fill.control += 1;
        let mut value = feedback();
        value["control"] = json!(format!("control-{}", fill.control));
        answer(StatusCode::OK, value)
    })
}

async fn used(
    State(worker): State<StandIn>,
    Path((id, what)): Path<(String, String)>,
    body: Bytes,
) -> Response {
    let body: Value = serde_json::from_slice(&body).unwrap();
    worker.lock().calls.push(what);
    on(&worker, &id, |fill| {
        if body["control"] == json!(format!("control-{}", fill.control)) {
            answer(StatusCode::OK, feedback())
        } else {
            answer(StatusCode::CONFLICT, json!({ "error": "control" }))
        }
    })
}

async fn stand_in_worker() -> (StandIn, Worker) {
    let worker = StandIn::default();
    let app = axum::Router::new()
        .route("/health", get(health))
        .route("/fills", get(list).post(start))
        .route("/fills/{id}", get(read).delete(end))
        .route("/fills/{id}/frame", get(frame))
        .route("/fills/{id}/hands", post(hands))
        .route("/fills/{id}/hands/{what}", post(used))
        .with_state(worker.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let client = Worker::new(&format!("http://{addr}"), TOKEN).unwrap();
    (worker, client)
}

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
                email: Some("zoe.private@example.com".to_string()),
                phone: Some("5550100199".to_string()),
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
    exchange(addr, request).await
}

async fn exchange(addr: SocketAddr, request: String) -> Answer {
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

/// A job whose form stopped and needs you.
async fn held(app: &App, requisition: &str) -> i64 {
    let id = pulled(app, requisition).await;
    assert_eq!(press(app, id, "queue").await.status, 200);
    reaches(app, id, "needs_you", Some("captcha")).await;
    id
}

async fn post_to(app: &App, id: i64, path: &str, body: &Value) -> Answer {
    send(
        app.addr,
        "POST",
        &format!("/api/jobs/{id}/{path}"),
        &body.to_string(),
    )
    .await
}

async fn take_over(app: &App, id: i64) -> String {
    let answer = post_to(
        app,
        id,
        "fill/take-over",
        &json!({ "width": 390, "height": 700 }),
    )
    .await;
    assert_eq!(answer.status, 200, "{}", answer.body);
    validates("TakeOverResponse", &answer.body);
    answer.json()["control"].as_str().unwrap().to_string()
}

fn typing(control: &str) -> Value {
    json!({ "control": control, "seq": 1, "seen": { "width": 390, "height": 700 },
            "events": [{ "kind": "text", "text": TYPED }] })
}

async fn job_of(app: &App, id: i64) -> Value {
    get_path(app, &format!("/api/jobs/{id}")).await.json()["job"].clone()
}

async fn saved(app: &App, id: i64) -> Option<String> {
    sqlx::query_scalar("SELECT take_over FROM job_work WHERE job_id = $1")
        .bind(id)
        .fetch_one(&app.pool)
        .await
        .unwrap()
}

async fn asks(app: &App, id: i64) -> bool {
    fills(app)
        .await
        .iter()
        .any(|row| row["jobId"] == json!(id.to_string()) && row["question"] == true)
}

#[tokio::test]
async fn fill_again_does_not_close_a_held_finished_form() {
    let app = app("take over held done").await;
    let id = pulled(&app, "9061").await;
    assert_eq!(press(&app, id, "queue").await.status, 200);
    reaches(&app, id, "needs_you", Some("captcha")).await;
    app.worker.change("9061", |fill| fill.state = "done");
    reaches(&app, id, "done", None).await;
    let before = fill_of(&app, id).await;
    assert_eq!(before["session"]["canTakeOver"], true);
    let started = app.worker.lock().started;
    let again = post_to(&app, id, "fill", &json!({})).await;
    assert_eq!(again.status, 200, "{}", again.body);
    assert_eq!(app.worker.lock().started, started);
    assert_eq!(app.worker.of("9061").ended, None);
    assert_eq!(fill_of(&app, id).await["session"]["canTakeOver"], true);
}

#[tokio::test]
async fn taking_over_keeps_a_shortlisted_job_started_and_the_fill_offer() {
    let app = app("take over stays started").await;
    let id = held(&app, "9051").await;
    assert_eq!(job_of(&app, id).await["applyQueue"], "started");
    take_over(&app, id).await;
    let job = job_of(&app, id).await;
    assert_eq!(job["stage"], "submitting");
    assert_eq!(job["applyQueue"], "started");
    assert_eq!(job["takeOver"], "open");
    let fill = fill_of(&app, id).await;
    assert_eq!(fill["session"]["state"], "taken_over");
    assert_ne!(
        fill["offer"], "not_applied",
        "the Live tab's fill offer stays; taking over does not un-release"
    );
}

#[tokio::test]
async fn ac1_ac2_ac16_a_held_form_is_taken_over_and_one_device_has_it() {
    let app = app("take over").await;
    let id = held(&app, "9001").await;
    assert_eq!(fill_of(&app, id).await["session"]["canTakeOver"], true);
    assert!(fill_of(&app, id).await["session"]["heldUntil"].is_string());

    let first = take_over(&app, id).await;
    assert_eq!(saved(&app, id).await.as_deref(), Some("open"));
    let fill = fill_of(&app, id).await;
    assert_eq!(fill["session"]["state"], "taken_over");
    assert_eq!(fill["session"]["takeOver"]["connected"], true);
    validates("Fill", &fill.to_string());
    let list = get_path(&app, "/api/fills").await;
    validates("FillList", &list.body);
    assert_eq!(list.json()["fills"][0]["connected"], true);

    // AC2: the plan is over, and only Stop is taken.
    for action in ["pause", "continue", "carry_on"] {
        let answer = post_to(&app, id, "fill/control", &json!({ "action": action })).await;
        assert_eq!(answer.status, 409, "{action}: {}", answer.body);
    }
    // The limits that end a fill no longer apply while you are connected.
    for _ in 0..4 {
        app.clock.advance(10 * 60);
        let renewed = post_to(&app, id, "fill/renew", &json!({ "control": first })).await;
        assert_eq!(renewed.status, 200, "{}", renewed.body);
        validates("FormInputResponse", &renewed.body);
        assert_eq!(
            post_to(&app, id, "fill/input", &typing(&first))
                .await
                .status,
            200
        );
    }
    assert_eq!(fill_of(&app, id).await["session"]["state"], "taken_over");

    // AC16: another device takes control, and the first one's input is refused.
    let second = take_over(&app, id).await;
    assert_ne!(first, second);
    let refused = post_to(&app, id, "fill/input", &typing(&first)).await;
    assert_eq!(
        (refused.status, refused.json()["code"].clone()),
        (409, json!("control_moved"))
    );
    assert_eq!(
        post_to(&app, id, "fill/input", &typing(&second))
            .await
            .status,
        200
    );
}

#[tokio::test]
async fn ac8_no_one_else_reaches_the_form() {
    let app = app("take over others").await;
    let id = held(&app, "9101").await;
    let control = take_over(&app, id).await;
    let calls = app.worker.lock().calls.len();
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
    let them = (cookie.as_str(), "c2Vjb25kQGV4YW1wbGUuY29t");
    let nobody = ("none=1", SESSION_ACCOUNT.1);
    let screen = json!({ "width": 390, "height": 700 });
    let file = json!({ "control": control, "box": "f", "name": "a.pdf", "type": "application/pdf", "data": "JVBERi0=" });
    for (path, body) in [
        ("fill/take-over", screen),
        ("fill/renew", json!({ "control": control })),
        ("fill/input", typing(&control)),
        ("fill/file", file),
        (
            "submit-outcome",
            json!({ "answer": "submitted", "control": control }),
        ),
    ] {
        let path = format!("/api/jobs/{id}/{path}");
        let body = body.to_string();
        let unsigned = send_as(nobody, app.addr, "POST", &path, &body).await;
        assert_eq!(unsigned.status, 401, "{path}: {}", unsigned.body);
        let other = send_as(them, app.addr, "POST", &path, &body).await;
        assert_eq!(other.status, 404, "{path}: {}", other.body);
        let foreign = send_from("https://evil.example", app.addr, &path, &body).await;
        assert_eq!(foreign.status, 403, "{path}: {}", foreign.body);
    }
    for path in ["fill/renew", "fill/input"] {
        let body = if path == "fill/renew" {
            json!({ "control": "guessed" })
        } else {
            typing("guessed")
        };
        assert_eq!(post_to(&app, id, path, &body).await.status, 409, "{path}");
    }
    assert_eq!(
        app.worker.lock().calls.len(),
        calls,
        "nothing reached the worker"
    );
    assert_eq!(saved(&app, id).await.as_deref(), Some("open"));
    let framed = get_path(&app, "/api/fills").await;
    assert!(
        framed
            .head
            .contains("content-security-policy: frame-ancestors 'none'"),
        "{}",
        framed.head
    );
}

#[tokio::test]
async fn ac11_a_form_left_for_30_minutes_with_nothing_sent_is_released() {
    let app = app("take over away").await;
    let id = held(&app, "9201").await;
    take_over(&app, id).await;
    app.clock.advance(29 * 60);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(app.worker.of("9201").ended, None);
    app.clock.advance(61);
    reaches(&app, id, "ended", Some("parked")).await;
    until("released", async || {
        saved(&app, id).await.as_deref() == Some("not_submitted")
    })
    .await;
    assert_eq!(app.worker.of("9201").ended.as_deref(), Some("parked"));
    let fill = fill_of(&app, id).await;
    assert!(fill["session"]["takeOver"].is_object(), "{fill}");
    assert_eq!(post_to(&app, id, "fill", &json!({})).await.status, 409);
    assert!(!asks(&app, id).await);
    let job = job_of(&app, id).await;
    assert_eq!(job["takeOver"], "not_submitted");
    assert_eq!(job["stage"], "needs_you");
    let maybe: bool = sqlx::query_scalar("SELECT maybe_submitted FROM jobs WHERE id = $1")
        .bind(id)
        .fetch_one(&app.pool)
        .await
        .unwrap();
    assert!(maybe);
}

#[tokio::test]
async fn ac12_a_form_that_was_sent_and_closed_stays_asked() {
    let app = app("take over sent").await;
    let id = held(&app, "9301").await;
    let control = take_over(&app, id).await;
    app.worker.change("9301", |fill| fill.sends = "sent");
    until("asked", async || asks(&app, id).await).await;
    assert_eq!(saved(&app, id).await.as_deref(), Some("asked"));
    app.clock.advance(30 * 60 + 1);
    reaches(&app, id, "ended", Some("parked")).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(saved(&app, id).await.as_deref(), Some("asked"));
    assert!(asks(&app, id).await);

    // Apply, Fill again and Take back change nothing while it asks.
    for (path, body) in [
        ("queue", json!({})),
        ("take-back", json!({})),
        ("fill", json!({})),
    ] {
        post_to(&app, id, path, &body).await;
    }
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(app.worker.lock().started, 1);
    assert_eq!(fill_of(&app, id).await["offer"], "answer_first");
    assert_eq!(saved(&app, id).await.as_deref(), Some("asked"));
    assert_ne!(job_of(&app, id).await["stage"], "submitted");
    // A connected control ID is not needed once the form is closed.
    let _ = control;
}

#[tokio::test]
async fn ac12_a_browser_lost_by_the_worker_or_by_a_restart_asks() {
    let app = app("take over lost").await;
    let lost = held(&app, "9401").await;
    take_over(&app, lost).await;
    app.worker.forget("9401");
    reaches(&app, lost, "ended", Some("restarted")).await;
    until("asked", async || asks(&app, lost).await).await;

    let open = held(&app, "9402").await;
    take_over(&app, open).await;
    // A backend that starts again knows only the database.
    let (_, client) = stand_in_worker().await;
    let _again = Filling::start(app.store.clone(), client, quick(), app.clock.clock());
    until("read as asked", async || {
        saved(&app, open).await.as_deref() == Some("asked")
    })
    .await;
}

#[tokio::test]
async fn ac13_yes_records_it_as_submitted_by_you() {
    let app = app("take over yes").await;
    let id = held(&app, "9501").await;
    let control = take_over(&app, id).await;
    app.worker.change("9501", |fill| fill.sends = "sent");
    until("asked", async || asks(&app, id).await).await;
    // While a device is connected, the answer names its control ID.
    let without = post_to(
        &app,
        id,
        "submit-outcome",
        &json!({ "answer": "submitted" }),
    )
    .await;
    assert_eq!(without.status, 409, "{}", without.body);
    let answer = post_to(
        &app,
        id,
        "submit-outcome",
        &json!({ "answer": "submitted", "control": control }),
    )
    .await;
    assert_eq!(answer.status, 200, "{}", answer.body);
    validates("Job", &answer.body);
    let job = job_of(&app, id).await;
    assert_eq!(job["stage"], "submitted");
    assert_eq!(job["takeOver"], "submitted");
    assert!(job["submittedAt"].is_string());
    let actor: String = sqlx::query_scalar(
        "SELECT who FROM job_history WHERE job_id = $1 ORDER BY id DESC LIMIT 1",
    )
    .bind(id)
    .fetch_one(&app.pool)
    .await
    .unwrap();
    assert_eq!(actor, "you");
    until("closed", async || app.worker.of("9501").ended.is_some()).await;
    assert!(!asks(&app, id).await);
    for path in ["queue", "take-back"] {
        let answer = post_to(&app, id, path, &json!({})).await;
        assert_eq!(answer.status, 409, "{path}: {}", answer.body);
    }
    let again = post_to(&app, id, "fill", &json!({})).await;
    assert_eq!(again.status, 409, "{}", again.body);
}

#[tokio::test]
async fn ac14_no_closes_the_form_and_offers_it_again() {
    let app = app("take over no").await;
    let id = held(&app, "9601").await;
    let control = take_over(&app, id).await;
    app.worker.change("9601", |fill| fill.sends = "sent");
    until("asked", async || asks(&app, id).await).await;
    let rows = history_rows(&app, id).await;
    let answer = post_to(
        &app,
        id,
        "submit-outcome",
        &json!({ "answer": "not_submitted", "control": control }),
    )
    .await;
    assert_eq!(answer.status, 200, "{}", answer.body);
    until("closed", async || app.worker.of("9601").ended.is_some()).await;
    assert_eq!(history_rows(&app, id).await, rows + 1);
    let job = job_of(&app, id).await;
    assert_eq!(job["takeOver"], "not_submitted");
    assert_ne!(job["stage"], "submitted");
    let maybe: bool = sqlx::query_scalar("SELECT maybe_submitted FROM jobs WHERE id = $1")
        .bind(id)
        .fetch_one(&app.pool)
        .await
        .unwrap();
    assert!(maybe);
    assert_eq!(post_to(&app, id, "fill", &json!({})).await.status, 409);
}

#[tokio::test]
async fn ac15_without_the_record_nothing_is_lifted() {
    let app = app("take over refused write").await;
    let id = held(&app, "9701").await;
    sqlx::query("ALTER TABLE job_work ADD CONSTRAINT refuse_take_over CHECK (take_over IS NULL)")
        .execute(&app.pool)
        .await
        .unwrap();
    let answer = post_to(
        &app,
        id,
        "fill/take-over",
        &json!({ "width": 390, "height": 700 }),
    )
    .await;
    assert_eq!(answer.status, 500, "{}", answer.body);
    assert_eq!(app.worker.lock().calls, Vec::<String>::new());
    assert_eq!(fill_of(&app, id).await["session"]["state"], "needs_you");
    let input = post_to(&app, id, "fill/input", &typing("control-1")).await;
    assert_eq!(input.status, 409, "{}", input.body);
}

#[tokio::test]
async fn ac18_nothing_you_type_or_attach_is_stored() {
    let app = app("take over private").await;
    let id = held(&app, "9801").await;
    let control = take_over(&app, id).await;
    assert_eq!(
        post_to(&app, id, "fill/input", &typing(&control))
            .await
            .status,
        200
    );
    let file = json!({ "control": control, "box": "f", "name": FILE_NAME, "type": "application/pdf", "data": "TWFya2VyLWJ5dGVzLTdRNFg=" });
    let attached = post_to(&app, id, "fill/file", &file).await;
    assert_eq!(attached.status, 200, "{}", attached.body);
    assert!(app.worker.lock().calls.contains(&"file".to_string()));
    let tables: Vec<String> =
        sqlx::query_scalar("SELECT tablename::text FROM pg_tables WHERE schemaname = 'public'")
            .fetch_all(&app.pool)
            .await
            .unwrap();
    assert!(tables.len() > 5);
    for table in tables {
        let rows: Vec<String> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            "SELECT row_to_json(t)::text FROM \"{table}\" t"
        )))
        .fetch_all(&app.pool)
        .await
        .unwrap();
        for row in rows {
            for marker in [
                TYPED,
                "marker-file-7Q4X",
                "TWFya2VyLWJ5dGVz",
                "Marker-bytes",
            ] {
                assert!(!row.contains(marker), "{table} holds {marker}");
            }
        }
    }
    // What goes to logs, traces and error reports: the take-over module names none of the last two, and no line it
    // prints takes a request's body.
    let source = include_str!("../src/take_over.rs");
    for word in [
        "tracing",
        "reporting",
        "langfuse",
        "dbg!",
        "println!(\"{body",
    ] {
        assert!(!source.contains(word), "{word}");
    }
    for line in source.lines().filter(|line| line.contains("eprintln!")) {
        assert!(!line.contains("body"), "{line}");
    }
}

#[test]
fn ac9_the_loop_and_the_stations_have_no_way_to_take_over_or_to_send_input() {
    let sources = [
        include_str!("../src/form_loop.rs"),
        include_str!("../src/writing.rs"),
        include_str!("../src/runner.rs"),
        include_str!("../src/tools.rs"),
        include_str!("../src/stations/mod.rs"),
        include_str!("../src/stations/reviewer.rs"),
        include_str!("../src/stations/stand_in.rs"),
        include_str!("../src/stations/writer.rs"),
    ];
    for source in sources {
        for word in [
            "take_over",
            "takeover",
            "TakeOver",
            "ChosenFile",
            "Batch {",
            "worker.input(",
            "worker.attach(",
            "worker.renew(",
        ] {
            assert!(!source.contains(word), "{word}");
        }
    }
}

/// A write from another site's page.
async fn send_from(origin: &str, addr: SocketAddr, path: &str, body: &str) -> Answer {
    let request = format!(
        "POST {path} HTTP/1.1\r\nHost: {addr}\r\nTailscale-User-Login: {LOGIN}\r\nCookie: {SESSION_COOKIE}\r\n\
         {}: {}\r\nOrigin: {origin}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\
         Connection: close\r\n\r\n{body}",
        SESSION_ACCOUNT.0,
        SESSION_ACCOUNT.1,
        body.len()
    );
    exchange(addr, request).await
}
