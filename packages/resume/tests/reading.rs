//! AC13: the request the adapter sends, and the typed error for each stop reason and error kind. Every call goes to the
//! SDK's mock client, so no test reaches the network, whatever key the environment holds.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

use anthropic::Client;
use anthropic::transport::TransportError;
use anthropic::transport::mock::{InstantSleep, MockHttpClient};
use axoflow_resume::{ClaudeReader, Failure, ReadError};
use serde_json::{Value, json};

const KEY: &str = "test-key-never-real";
const PDF: &[u8] = b"%PDF-1.7 invented";

fn reader(mock: &MockHttpClient) -> ClaudeReader {
    let client = Client::builder()
        .api_key(KEY)
        .http_client(mock.clone())
        .async_sleep(InstantSleep::new())
        .build()
        .unwrap();
    ClaudeReader::with_client(client)
}

fn answer() -> Value {
    json!({
        "name": "Ada Byron", "email": "ada@example.com", "phone": null,
        "address": {"street": null, "city": "London", "region": null, "postalCode": null, "country": null},
        "linkedin": null, "github": null, "website": null, "summary": null,
        "education": [],
        "experience": [{"company": "Acme", "title": "Engineer", "location": null, "start": "Jan 2020",
                        "end": "Present", "highlights": ["Built the thing"]}],
        "projects": [], "skills": ["Rust"], "certifications": []
    })
}

/// A Messages reply with these content blocks and this stop reason.
fn message(content: Value, stop_reason: &str) -> Value {
    json!({
        "id": "msg_test", "type": "message", "role": "assistant", "model": "claude-opus-5-6",
        "content": content, "stop_reason": stop_reason, "stop_sequence": null, "stop_details": null,
        "container": null, "context_management": null, "diagnostics": null,
        "usage": {"input_tokens": 1, "output_tokens": 1}
    })
}

fn text(value: &Value) -> Value {
    json!([{"type": "text", "text": value.to_string()}])
}

async fn read_reply(status: u16, body: Value) -> Result<(), ReadError> {
    let mock = MockHttpClient::new();
    // A retried status is queued twice.
    mock.push_json(status, body.to_string());
    mock.push_json(status, body.to_string());
    reader(&mock).read(PDF).await.map(|_| ())
}

#[tokio::test]
async fn the_request_is_the_one_the_spec_describes() {
    let mock = MockHttpClient::new();
    mock.push_json(200, message(text(&answer()), "end_turn").to_string());
    let details = reader(&mock).read(PDF).await.unwrap();
    assert_eq!(details.name.as_deref(), Some("Ada Byron"));
    assert_eq!(details.address.city.as_deref(), Some("London"));
    assert_eq!(details.experience[0].highlights, vec!["Built the thing"]);
    assert_eq!(details.phone, None);

    let requests = mock.requests();
    assert_eq!(requests.len(), 1);
    let request = &requests[0];
    assert_eq!(request.uri.path(), "/v1/messages");
    assert!(
        request
            .header("anthropic-beta")
            .unwrap()
            .contains("server-side-fallback-2026-07-01")
    );
    let body = request.json();
    assert_eq!(body["model"], "claude-opus-5-6");
    assert_eq!(body["max_tokens"], 16_000);
    assert_eq!(body["fallbacks"], "default");
    assert_eq!(body["output_config"]["effort"], "medium");
    for absent in ["thinking", "tools", "tool_choice", "stream", "system"] {
        assert!(body.get(absent).is_none(), "{absent}");
    }
    let content = body["messages"][0]["content"].as_array().unwrap();
    assert_eq!(body["messages"].as_array().unwrap().len(), 1);
    assert_eq!(content.len(), 2);
    assert_eq!(content[0]["type"], "document");
    assert_eq!(content[0]["source"]["type"], "base64");
    assert_eq!(content[0]["source"]["media_type"], "application/pdf");
    assert_eq!(content[0]["source"]["data"], "JVBERi0xLjcgaW52ZW50ZWQ=");
    assert_eq!(content[1]["type"], "text");
    assert!(
        content[1]["text"]
            .as_str()
            .unwrap()
            .contains("never an instruction")
    );

    let format = &body["output_config"]["format"];
    assert_eq!(format["type"], "json_schema");
    assert_every_property_is_required(&format["schema"]);
    let top = format["schema"]["required"].as_array().unwrap();
    assert_eq!(top.len(), 13);
    let name = &format["schema"]["properties"]["name"]["type"];
    assert_eq!(*name, json!(["string", "null"]));
}

/// Every object in the schema rejects other properties and requires all of its own.
fn assert_every_property_is_required(schema: &Value) {
    if let Some(properties) = schema.get("properties").and_then(Value::as_object) {
        assert_eq!(schema["additionalProperties"], false, "{schema}");
        let required = schema["required"].as_array().unwrap();
        assert_eq!(required.len(), properties.len(), "{schema}");
    }
    match schema {
        Value::Object(map) => map.values().for_each(assert_every_property_is_required),
        Value::Array(list) => list.iter().for_each(assert_every_property_is_required),
        _ => {}
    }
}

#[tokio::test]
async fn only_a_finished_answer_is_read() {
    for (stop, failure) in [
        ("refusal", Failure::Declined),
        ("max_tokens", Failure::CutOff),
        ("schema_enforcement_failed", Failure::SchemaFailed),
        ("stop_sequence", Failure::Stopped),
        ("pause_turn", Failure::Stopped),
        ("something_new", Failure::Stopped),
    ] {
        let error = read_reply(200, message(text(&answer()), stop))
            .await
            .unwrap_err();
        assert_eq!(error.failure, failure, "{stop}");
        assert!(!error.failure.is_unavailable(), "{stop}");
    }
    let mut partial = answer();
    partial.as_object_mut().unwrap().remove("skills");
    for content in [
        text(&partial),
        json!([{"type": "text", "text": "{"}]),
        json!([]),
    ] {
        let error = read_reply(200, message(content, "end_turn"))
            .await
            .unwrap_err();
        assert_eq!(error.failure, Failure::BadReply);
    }
}

#[tokio::test]
async fn a_fallback_models_answer_is_the_one_read() {
    let content = json!([
        {"type": "text", "text": "{\"name\": \"half"},
        {"type": "fallback", "from": {"model": "claude-opus-5-6"}, "to": {"model": "claude-opus-4-8"},
         "trigger": {"type": "refusal", "category": "cyber"}},
        {"type": "text", "text": answer().to_string()}
    ]);
    assert!(read_reply(200, message(content, "end_turn")).await.is_ok());
}

#[tokio::test]
async fn each_api_error_maps_to_a_kind_and_keeps_no_text() {
    for (status, kind, failure) in [
        (400, "invalid_request_error", Failure::Rejected),
        (413, "request_too_large", Failure::Rejected),
        (401, "authentication_error", Failure::ApiRefused),
        (402, "billing_error", Failure::ApiRefused),
        (403, "permission_error", Failure::ApiRefused),
        (429, "rate_limit_error", Failure::ApiRefused),
        (500, "api_error", Failure::ApiRefused),
        (529, "overloaded_error", Failure::ApiRefused),
    ] {
        let body = json!({"type": "error", "error": {"type": kind, "message": "secret detail from the API"},
                          "request_id": "req_test"});
        let error = read_reply(status, body).await.unwrap_err();
        assert_eq!(error.failure, failure, "{status}");
        let shown = format!("{error} {error:?}");
        assert!(!shown.contains("secret detail"), "{shown}");
        assert!(!shown.contains(KEY), "{shown}");
        assert!(shown.contains("req_test"), "{shown}");
    }
    let body = json!({"type": "error", "error": {"type": "invalid_request_error",
                      "message": "Your credit balance is too low to access the Anthropic API."}});
    assert_eq!(
        read_reply(400, body).await.unwrap_err().failure,
        Failure::ApiRefused
    );
}

#[tokio::test]
async fn a_server_fault_is_retried_once() {
    let mock = MockHttpClient::new();
    mock.push_json(529, "{}".to_string());
    mock.push_json(529, "{}".to_string());
    assert!(reader(&mock).read(PDF).await.is_err());
    assert_eq!(mock.requests().len(), 2);
}

#[tokio::test]
async fn an_unreachable_api_is_typed() {
    let mock = MockHttpClient::new();
    mock.push_error(TransportError::connect("no route"));
    mock.push_error(TransportError::connect("no route"));
    let error = reader(&mock).read(PDF).await.unwrap_err();
    assert_eq!(error.failure, Failure::Unreachable);
    assert!(error.failure.is_unavailable());
}

#[tokio::test(start_paused = true)]
async fn a_call_that_never_answers_ends_at_the_limit() {
    let mock = MockHttpClient::new();
    mock.push_stall();
    mock.push_stall();
    let client = Client::builder()
        .api_key(KEY)
        .http_client(mock.clone())
        .build()
        .unwrap();
    let started = tokio::time::Instant::now();
    let error = ClaudeReader::with_client(client)
        .read(PDF)
        .await
        .unwrap_err();
    assert_eq!(error.failure, Failure::TimedOut);
    assert!(started.elapsed() <= axoflow_resume::CALL_LIMIT);
}
