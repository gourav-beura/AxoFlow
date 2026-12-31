//! The client against the samples in `apps/worker/samples/`, which the worker's own tests read too. A socket on
//! loopback answers; no worker runs.

#![allow(
    clippy::unwrap_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::mpsc::{Receiver, channel};

use axoflow_pipeline::fill::{Compare, LeftField, Note};
use axoflow_pipeline::formfill::Value as Entry;
use axoflow_worker_client::{
    Action, Attachment, Batch, ChosenFile, End, Error, FormPlan, Input, Planned, Reason, Size,
    State, Status, Worker,
};
use serde_json::Value;

const TOKEN: &str = "0123456789abcdef0123456789abcdef";

macro_rules! sample {
    ($name:literal) => {
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../apps/worker/samples/",
            $name,
            ".json"
        ))
    };
}

fn json(text: &str) -> Value {
    serde_json::from_str(text).unwrap()
}

/// Answers one request with this status line and body, and hands the request to the test.
fn answering(
    status: &'static str,
    extra: &'static str,
    body: &'static str,
) -> (Worker, Receiver<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let (sent, received) = channel();
    std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut bytes = Vec::new();
        loop {
            let mut chunk = [0u8; 4096];
            let read = stream.read(&mut chunk).unwrap();
            bytes.extend_from_slice(&chunk[..read]);
            let text = String::from_utf8_lossy(&bytes).into_owned();
            let whole = text.split_once("\r\n\r\n").is_some_and(|(head, body)| {
                let length = head
                    .lines()
                    .filter_map(|line| line.split_once(':'))
                    .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
                    .map_or(0, |(_, length)| length.trim().parse().unwrap());
                body.len() >= length
            });
            if whole || read == 0 {
                // A test that does not read the request has dropped the other end.
                let _ = sent.send(text);
                break;
            }
        }
        write!(
            stream,
            "HTTP/1.1 {status}\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
    });
    (Worker::new(&address, TOKEN).unwrap(), received)
}

fn sent_body(received: &Receiver<String>) -> (String, Value) {
    let request = received.recv().unwrap();
    assert!(
        request
            .to_ascii_lowercase()
            .contains(&format!("authorization: bearer {TOKEN}"))
    );
    let (head, body) = request.split_once("\r\n\r\n").unwrap();
    let line = head.lines().next().unwrap().to_string();
    (
        line,
        if body.is_empty() {
            Value::Null
        } else {
            json(body)
        },
    )
}

#[test]
fn only_a_loopback_address_and_a_long_token_name_a_worker() {
    assert!(Worker::new("http://127.0.0.1:8161", TOKEN).is_ok());
    for address in [
        "https://127.0.0.1:8161",
        "http://localhost:8161",
        "http://10.0.0.1:8161",
        "http://127.0.0.1:8161/x",
        "http://user@127.0.0.1:8161",
    ] {
        assert_eq!(
            Worker::new(address, TOKEN).unwrap_err(),
            Error::Settings,
            "{address}"
        );
    }
    assert_eq!(
        Worker::new("http://127.0.0.1:8161", "short").unwrap_err(),
        Error::Settings
    );
}

#[tokio::test]
async fn each_answer_of_the_samples_is_read() {
    let (worker, _) = answering("200 OK", "", sample!("health"));
    let health = worker.health().await.unwrap();
    assert!(health.ready && !health.walls_missing());

    let (worker, _) = answering("200 OK", "", sample!("fills"));
    assert_eq!(worker.fills().await.unwrap().len(), 1);

    let (worker, received) = answering("201 Created", "", sample!("started"));
    let url = json(sample!("request-start"))["url"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(
        worker.start(&url).await.unwrap(),
        "0f0e0d0c0b0a09080706050403020100"
    );
    assert_eq!(sent_body(&received).1, json(sample!("request-start")));

    let (worker, _) = answering("200 OK", "", sample!("report"));
    let report = worker.report("a1").await.unwrap();
    assert_eq!(report.state, State::NeedsYou);
    assert_eq!(report.reason, Some(Reason::Captcha));
    assert_eq!(report.fields[1].status, Status::LeftForYou);
    assert_eq!(report.fields[1].note, Some(Note::File));
}

#[tokio::test]
async fn each_request_is_the_samples() {
    let (worker, received) = answering("204 No Content", "", "");
    let text = |key: &str, value: &str, compare| Planned {
        key: key.into(),
        value: Entry::Text {
            text: value.into(),
            compare,
        },
    };
    let plan = FormPlan {
        values: vec![
            text("f1", "Ada", Compare::Exact),
            text("f5", "5550100199", Compare::Digits),
            Planned {
                key: "f6".into(),
                value: Entry::Choose(vec!["Yes".into()]),
            },
            Planned {
                key: "f7".into(),
                value: Entry::Search {
                    query: "Chicago".into(),
                    retry: Some("Chicago IL".into()),
                    matches: vec![vec!["Chicago".into()], vec!["IL".into(), "Illinois".into()]],
                },
            },
            Planned {
                key: "f8".into(),
                value: Entry::Resume,
            },
            Planned {
                key: "f9".into(),
                value: Entry::Exact {
                    query: "University of Michigan - Ann Arbor".into(),
                    name: "University of Michigan - Ann Arbor".into(),
                },
            },
        ],
        left: vec![
            LeftField {
                key: "f2".into(),
                note: Note::File,
            },
            LeftField {
                key: "f10".into(),
                note: Note::NotNeeded,
            },
        ],
        file: Some(Attachment {
            name: "invented.pdf".into(),
            bytes: b"%PDF-".to_vec(),
        }),
        hold: true,
    };
    worker.plan("a1", 1, &plan).await.unwrap();
    let (line, body) = sent_body(&received);
    assert_eq!(line, "PUT /fills/a1/plan HTTP/1.1");
    assert_eq!(body, json(sample!("request-plan")));

    let (worker, received) = answering("200 OK", "", sample!("report"));
    worker.control("a1", Action::CarryOn).await.unwrap();
    assert_eq!(sent_body(&received).1, json(sample!("request-control")));

    let (worker, received) = answering("204 No Content", "", "");
    worker.end("a1", End::Parked).await.unwrap();
    let (line, body) = sent_body(&received);
    assert_eq!(line, "DELETE /fills/a1 HTTP/1.1");
    assert_eq!(body, json(sample!("request-end")));
}

#[tokio::test]
async fn refusals_and_pictures_are_typed() {
    let (worker, _) = answering("409 Conflict", "", sample!("error"));
    assert_eq!(worker.report("a1").await.unwrap_err(), Error::FormChanged);
    let (worker, _) = answering("404 Not Found", "", "{\"error\":\"not_found\"}");
    assert_eq!(worker.report("a1").await.unwrap_err(), Error::Missing);
    let (worker, received) = answering("200 OK", "AxoFlow-Frame: 7\r\n", "jpeg");
    let picture = worker.frame("a1", 3).await.unwrap().unwrap();
    assert_eq!(
        (picture.number, picture.jpeg.as_slice()),
        (7, b"jpeg".as_slice())
    );
    assert_eq!(
        sent_body(&received).0,
        "GET /fills/a1/frame?after=3 HTTP/1.1"
    );
    let (worker, _) = answering("204 No Content", "", "");
    assert_eq!(worker.frame("a1", 7).await.unwrap(), None);
    // An ID that is not the worker's own never reaches a path.
    assert_eq!(
        worker.report("../health").await.unwrap_err(),
        Error::Missing
    );
}

#[tokio::test]
async fn a_take_over_is_taken_renewed_and_sent_input_and_a_file() {
    let claimed = r#"{"control":"c0ffee","boxes":[{"x":1,"y":2,"width":30,"height":4}],"menu":null,"file":null}"#;
    let (worker, sent) = answering("200 OK", "", claimed);
    let size = Size {
        width: 390,
        height: 700,
    };
    let (control, feedback) = worker.take_over("abc", size).await.unwrap();
    assert_eq!(control, "c0ffee");
    assert_eq!(feedback.boxes.len(), 1);
    let request = sent.recv().unwrap();
    assert!(
        request.starts_with("POST /fills/abc/hands HTTP/1.1"),
        "{request}"
    );
    assert_eq!(
        body_of(&request),
        serde_json::json!({ "width": 390, "height": 700 })
    );

    let empty = r#"{"boxes":[],"menu":{"id":"m","label":"Pick","multiple":false,"options":[{"label":"One","selected":true}]},"file":{"id":"f","accept":".pdf"}}"#;
    let (worker, sent) = answering("200 OK", "", empty);
    let batch = Batch {
        seq: 3,
        seen: size,
        events: vec![
            Input::Down { x: 5, y: 6 },
            Input::Key {
                key: "Enter".into(),
                shift: false,
                ctrl: false,
            },
        ],
    };
    let feedback = worker.input("abc", "c0ffee", &batch).await.unwrap();
    assert_eq!(feedback.menu.unwrap().options[0].label, "One");
    assert_eq!(feedback.file.unwrap().accept, ".pdf");
    let request = sent.recv().unwrap();
    assert!(
        request.starts_with("POST /fills/abc/hands/input "),
        "{request}"
    );
    assert_eq!(
        body_of(&request),
        serde_json::json!({ "control": "c0ffee", "seq": 3, "seen": { "width": 390, "height": 700 },
            "events": [{ "kind": "down", "x": 5, "y": 6 }, { "kind": "key", "key": "Enter", "shift": false, "ctrl": false }] })
    );

    let (worker, sent) = answering("200 OK", "", r#"{"boxes":[],"menu":null,"file":null}"#);
    let file = ChosenFile {
        field: "f".into(),
        name: "cv.pdf".into(),
        media: "application/pdf".into(),
        data: "JVBERg==".into(),
    };
    worker.attach("abc", "c0ffee", &file).await.unwrap();
    let request = sent.recv().unwrap();
    assert!(
        request.starts_with("POST /fills/abc/hands/file "),
        "{request}"
    );
    assert_eq!(body_of(&request)["box"], "f");
    assert!(!format!("{file:?} {batch:?}").contains("cv.pdf"));

    let (worker, sent) = answering("200 OK", "", r#"{"boxes":[],"menu":null,"file":null}"#);
    worker.renew("abc", "c0ffee").await.unwrap();
    assert!(
        sent.recv()
            .unwrap()
            .starts_with("POST /fills/abc/hands/renew ")
    );
}

#[tokio::test]
async fn each_refusal_of_a_take_over_has_its_own_error() {
    for (status, body, error) in [
        ("409 Conflict", r#"{"error":"state"}"#, Error::State),
        ("409 Conflict", r#"{"error":"control"}"#, Error::Control),
        ("409 Conflict", r#"{"error":"lapsed"}"#, Error::Lapsed),
        ("409 Conflict", r#"{"error":"gone"}"#, Error::Gone),
        (
            "422 Unprocessable Entity",
            r#"{"error":"kind"}"#,
            Error::Kind,
        ),
        ("400 Bad Request", r#"{"error":"invalid"}"#, Error::Invalid),
    ] {
        let (worker, _sent) = answering(status, "", body);
        assert_eq!(worker.renew("abc", "c").await.unwrap_err(), error, "{body}");
    }
}

/// The body of a request as received.
fn body_of(request: &str) -> Value {
    json(request.split_once("\r\n\r\n").unwrap().1)
}
