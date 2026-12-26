//! A local HTTP server for the feed tests. It answers on 127.0.0.1 only, so no test reaches a real job board.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    dead_code,
    reason = "the test helper unwraps setup failures so a broken setup fails the test; each test file uses part of it"
)]

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use axoflow_feeds::{Feed, FeedError, Platform, read_feed_at};
use axoflow_pipeline::Job;

/// A fixed "now", 2027-01-15T08:00:00Z, as epoch milliseconds.
pub const NOW: f64 = 1_800_000_000_000.0;
pub const DAY_MS: f64 = 86_400_000.0;

/// One request the server received.
#[derive(Clone, Debug)]
pub struct Seen {
    pub method: String,
    pub target: String,
    pub body: String,
}

/// What the server sends back.
pub struct Reply {
    pub status: u16,
    pub body: Vec<u8>,
    pub delay: Duration,
    /// Sent as a `Location` header, for a redirect.
    pub location: Option<String>,
}

impl Reply {
    pub fn json(status: u16, body: &str) -> Reply {
        Reply {
            status,
            body: body.as_bytes().to_vec(),
            delay: Duration::ZERO,
            location: None,
        }
    }

    /// A 302 redirect to `to`, with no body.
    pub fn redirect(to: &str) -> Reply {
        Reply {
            status: 302,
            body: Vec::new(),
            delay: Duration::ZERO,
            location: Some(to.to_string()),
        }
    }

    pub fn delayed(mut self, delay: Duration) -> Reply {
        self.delay = delay;
        self
    }
}

pub struct Server {
    pub origin: String,
    seen: Arc<Mutex<Vec<Seen>>>,
}

impl Server {
    /// Starts a server that answers each request with what `route` returns for it.
    pub fn start<F>(route: F) -> Server
    where
        F: Fn(&Seen) -> Reply + Send + Sync + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind a local port");
        let origin = format!("http://{}", listener.local_addr().expect("local address"));
        let seen = Arc::new(Mutex::new(Vec::new()));
        let route = Arc::new(route);
        let log = Arc::clone(&seen);
        thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let route = Arc::clone(&route);
                let log = Arc::clone(&log);
                thread::spawn(move || {
                    let Some(request) = read_request(&mut stream) else {
                        return;
                    };
                    let reply = route(&request);
                    log.lock().expect("log lock").push(request);
                    thread::sleep(reply.delay);
                    let location = reply
                        .location
                        .as_deref()
                        .map(|to| format!("Location: {to}\r\n"))
                        .unwrap_or_default();
                    let head = format!(
                        "HTTP/1.1 {} Test\r\nContent-Type: application/json\r\n{location}Content-Length: {}\r\nConnection: close\r\n\r\n",
                        reply.status,
                        reply.body.len()
                    );
                    let _ = stream.write_all(head.as_bytes());
                    let _ = stream.write_all(&reply.body);
                });
            }
        });
        Server { origin, seen }
    }

    /// Every request received so far, in order.
    pub fn requests(&self) -> Vec<Seen> {
        self.seen.lock().expect("log lock").clone()
    }
}

/// A port with nothing listening on it, for the "cannot be reached" case.
pub fn closed_origin() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind a local port");
    let origin = format!("http://{}", listener.local_addr().expect("local address"));
    drop(listener);
    origin
}

/// Reads one request: its request line, and the body when a Content-Length says there is one.
fn read_request(stream: &mut TcpStream) -> Option<Seen> {
    let mut data = Vec::new();
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        if let Some(position) = data.windows(4).position(|window| window == b"\r\n\r\n") {
            break position;
        }
        let read = stream.read(&mut chunk).ok()?;
        if read == 0 {
            return None;
        }
        data.extend_from_slice(&chunk[..read]);
    };
    let head = String::from_utf8_lossy(&data[..header_end]).to_string();
    let mut lines = head.split("\r\n");
    let mut parts = lines.next()?.split(' ');
    let method = parts.next()?.to_string();
    let target = parts.next()?.to_string();
    let length = lines
        .filter_map(|line| line.split_once(':'))
        .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
        .and_then(|(_, value)| value.trim().parse::<usize>().ok())
        .unwrap_or(0);
    let body_start = header_end + 4;
    while data.len() < body_start + length {
        let read = stream.read(&mut chunk).ok()?;
        if read == 0 {
            break;
        }
        data.extend_from_slice(&chunk[..read]);
    }
    let end = (body_start + length).min(data.len());
    let body = String::from_utf8_lossy(&data[body_start..end]).to_string();
    Some(Seen {
        method,
        target,
        body,
    })
}

/// Reads a feed from the local server, with the test's fixed "now".
pub fn read_from(origin: &str, platform: Platform, board: &str) -> Result<Feed, FeedError> {
    read_wanting(origin, platform, board, &|_| false)
}

/// The same read, with the postings whose details are asked for.
pub fn read_wanting(
    origin: &str,
    platform: Platform,
    board: &str,
    wants: &dyn Fn(&Job) -> bool,
) -> Result<Feed, FeedError> {
    read_feed_at(
        Some(origin),
        Duration::from_secs(10),
        platform,
        board,
        NOW,
        wants,
    )
}
