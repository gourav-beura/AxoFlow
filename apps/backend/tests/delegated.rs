//! Ask and the dry-run check (docs/adr/0078-delegated-submit-gate.md). No browser runs and nothing is submitted.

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
use axoflow_backend::settings::Dashboard;
use axoflow_db::Store;
use serde_json::{Value, json};
use support::{SESSION_ACCOUNT, SESSION_COOKIE, fresh, sign_in};
use tokio::net::TcpListener;

const LOGIN: &str = "dev@example.com";

async fn serve(store: Store) -> SocketAddr {
    sign_in(&store).await;
    let access = Access::new(&Dashboard {
        login: LOGIN.to_string(),
        addr: "127.0.0.1:8131".parse().unwrap(),
        hosts: Vec::new(),
        files: None,
    });
    let app = router(
        store,
        None,
        access,
        None::<axoflow_resume::ClaudeReader>,
        None,
        false,
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    addr
}

struct Answer {
    status: u16,
    body: String,
}

impl Answer {
    fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap()
    }
}

async fn send(
    addr: SocketAddr,
    method: &str,
    path: &str,
    headers: &[(&str, String)],
    body: &str,
) -> Answer {
    let mut request = format!("{method} {path} HTTP/1.1\r\n");
    for (name, value) in headers {
        request.push_str(&format!("{name}: {value}\r\n"));
    }
    request.push_str(&format!("Content-Length: {}\r\n", body.len()));
    request.push_str("Connection: close\r\n\r\n");
    request.push_str(body);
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
            body: body.to_string(),
        }
    })
    .await
    .unwrap()
}

fn own(addr: SocketAddr) -> Vec<(&'static str, String)> {
    vec![
        ("Host", addr.to_string()),
        ("Tailscale-User-Login", LOGIN.to_string()),
        ("Cookie", SESSION_COOKIE.to_string()),
        (SESSION_ACCOUNT.0, SESSION_ACCOUNT.1.to_string()),
        ("Origin", format!("http://{addr}")),
        ("Content-Type", "application/json".to_string()),
    ]
}

#[tokio::test]
async fn the_setting_defaults_off_and_the_master_switch_is_off() {
    let (store, _) = fresh("delegated setting").await;
    let addr = serve(store).await;
    let read = send(addr, "GET", "/api/delegated-submit", &own(addr), "").await;
    assert_eq!(read.status, 200, "{}", read.body);
    assert_eq!(read.json(), json!({ "mode": "off", "masterOn": false }));
    let written = send(
        addr,
        "POST",
        "/api/delegated-submit",
        &own(addr),
        &json!({ "mode": "dry_run" }).to_string(),
    )
    .await;
    assert_eq!(written.status, 200, "{}", written.body);
    assert_eq!(written.json()["mode"], "dry_run");
    assert_eq!(written.json()["masterOn"], false);
}

#[tokio::test]
async fn another_account_header_cannot_change_the_setting() {
    let (store, _) = fresh("delegated other").await;
    let addr = serve(store).await;
    let mut headers = own(addr);
    headers[3] = (SESSION_ACCOUNT.0, "b3RoZXJAZXhhbXBsZS5jb20".to_string());
    let refused = send(
        addr,
        "POST",
        "/api/delegated-submit",
        &headers,
        &json!({ "mode": "on" }).to_string(),
    )
    .await;
    assert_eq!(refused.status, 401, "{}", refused.body);
}
