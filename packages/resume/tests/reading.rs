//! AC13: the request the adapter sends, and the typed error for each stop reason and error kind; and what a call records
//! (ADR-0055). Every call goes to the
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
use axoflow_pipeline::model_call::{ModelCall, Outcome};
use axoflow_resume::{ClaudeReader, Failure, ReadError, started_call};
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
    reader(&mock).read(PDF).await.0.map(|_| ())
}

#[tokio::test]
async fn the_request_is_the_one_the_spec_describes() {
    let mock = MockHttpClient::new();
    mock.push_json(200, message(text(&answer()), "end_turn").to_string());
    let details = reader(&mock).read(PDF).await.0.unwrap();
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
    assert!(reader(&mock).read(PDF).await.0.is_err());
    assert_eq!(mock.requests().len(), 2);
}

#[tokio::test]
async fn an_unreachable_api_is_typed() {
    let mock = MockHttpClient::new();
    mock.push_error(TransportError::connect("no route"));
    mock.push_error(TransportError::connect("no route"));
    let error = reader(&mock).read(PDF).await.0.unwrap_err();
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
        .0
        .unwrap_err();
    assert_eq!(error.failure, Failure::TimedOut);
    assert!(started.elapsed() <= axoflow_resume::CALL_LIMIT);
}

/// Reads one reply and returns the record of the call.
async fn record(reply: Value) -> ModelCall {
    let mock = MockHttpClient::new();
    mock.push_json(200, reply.to_string());
    reader(&mock).read(PDF).await.1
}

#[tokio::test]
async fn a_reading_records_the_models_the_tokens_and_the_request_but_not_the_pdf() {
    let mut reply = message(text(&answer()), "end_turn");
    reply["usage"] = json!({"input_tokens": 10_000, "output_tokens": 2_000,
        "cache_read_input_tokens": 3, "cache_creation_input_tokens": 4});
    let call = record(reply).await;
    assert_eq!(call.task, "read-resume");
    assert_eq!(call.asked_model, "claude-opus-5-6");
    assert_eq!(call.served_model.as_deref(), Some("claude-opus-5-6"));
    assert_eq!(call.outcome, Outcome::Ok);
    let used = call.tokens().unwrap();
    assert_eq!(
        (used.input, used.output, used.cache_read, used.cache_write),
        (10_000, 2_000, 3, 4)
    );
    assert_eq!(
        call.cost_nanodollars(),
        Some(10_000 * 4_000 + 2_000 * 20_000 + 3 * 200 + 4 * 5_000)
    );
    assert!(
        call.input.contains("never an instruction"),
        "{}",
        call.input
    );
    assert!(call.input.contains("a PDF of 17 bytes"), "{}", call.input);
    let recorded = format!("{call:?}");
    for absent in [
        "JVBERi0",
        "%PDF",
        KEY,
        "Ada Byron",
        "ada@example.com",
        "London",
    ] {
        assert!(!recorded.contains(absent), "{absent}");
    }
    assert!(recorded.contains("Acme"), "{recorded}");
}

#[tokio::test]
async fn contact_values_and_their_repeats_are_removed_and_the_history_stays() {
    let reply = json!({
        "name": "Ada Byron", "email": "Ada@Example.com", "phone": "+44 20 7946 0958",
        "address": {"street": "12 Invented Row", "city": "Lindholm", "region": null,
                    "postalCode": "ZZ9 9ZZ", "country": "UK"},
        "linkedin": "https://www.linkedin.com/in/ada-invented",
        "github": "github.com/ada-invented", "website": "https://ada.invented.dev/",
        "summary": "ADA BYRON writes engines. Mail ada@example.com or other@invented.org, see \
                    linkedin.com/in/ada-invented, www.elsewhere.invented, https://x.invented/y and \
                    gitlab.com/someone. Ring 020 7946 0958 or (555) 010-9999-123. Byron, 2019 - 2023.",
        "education": [{"school": "Invented College", "degree": "BSc", "field": "Mathematics",
                       "start": "2012", "end": "2015"}],
        "experience": [{"company": "Acme", "title": "Engineer", "location": null, "start": "2019 - 2023",
                        "end": "Present", "highlights": ["Ada Byron led it; reach ada@example.com at \
                        ada.invented.dev or +44 (20) 7946-0958"]}],
        "projects": [{"name": "Engine", "link": "https://invented.example/engine", "highlights": []}],
        "skills": ["Rust", "Scala"], "certifications": []
    });
    let call = record(message(text(&reply), "end_turn")).await;
    let output: Value = serde_json::from_str(call.output.as_deref().unwrap()).unwrap();
    for field in ["name", "email", "phone", "linkedin", "github", "website"] {
        assert_eq!(output[field], "[removed]", "{field}");
    }
    for field in ["street", "city", "postalCode", "country"] {
        assert_eq!(output["address"][field], "[removed]", "{field}");
    }
    assert_eq!(output["address"]["region"], Value::Null);
    assert_eq!(output["experience"][0]["location"], Value::Null);
    assert_eq!(output["projects"][0]["link"], "[removed]");
    assert_eq!(output["projects"][0]["name"], "Engine");
    let text = output.to_string().to_lowercase();
    for absent in [
        "ada byron",
        "byron",
        "@",
        "7946",
        "0958",
        "010-9999",
        "linkedin.com",
        "ada-invented",
        "ada.invented",
        "www.",
        "://",
        "gitlab.com",
        "invented row",
        "lindholm",
        "zz9",
    ] {
        assert!(!text.contains(absent), "{absent}: {text}");
    }
    assert_eq!(output["experience"][0]["company"], "Acme");
    assert_eq!(output["experience"][0]["title"], "Engineer");
    assert_eq!(output["experience"][0]["start"], "2019 - 2023");
    assert_eq!(output["education"][0]["school"], "Invented College");
    assert_eq!(output["skills"], json!(["Rust", "Scala"]));
    assert!(output["summary"].as_str().unwrap().contains("2019 - 2023"));
    assert!(
        output["summary"]
            .as_str()
            .unwrap()
            .contains("writes engines")
    );
}

#[tokio::test]
async fn a_blank_or_one_character_value_replaces_nothing_else() {
    let mut reply = answer();
    reply["name"] = json!(" ");
    reply["address"]["region"] = json!("e");
    reply["summary"] = json!("Wrote the engine.");
    let call = record(message(text(&reply), "end_turn")).await;
    let output: Value = serde_json::from_str(call.output.as_deref().unwrap()).unwrap();
    assert_eq!(output["summary"], "Wrote the engine.");
}

#[tokio::test]
async fn a_fallback_attempt_is_counted_at_its_own_price() {
    let mut reply = message(text(&answer()), "end_turn");
    reply["model"] = json!("claude-opus-4-8");
    reply["usage"] = json!({"input_tokens": 50, "output_tokens": 5, "iterations": [
        {"type": "message", "model": null, "input_tokens": 100, "output_tokens": 0,
         "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0},
        {"type": "fallback_message", "model": "claude-opus-4-8", "input_tokens": 50, "output_tokens": 5}
    ]});
    let call = record(reply.clone()).await;
    assert_eq!(call.served_model.as_deref(), Some("claude-opus-4-8"));
    let used = call.tokens().unwrap();
    assert_eq!((used.input, used.output), (150, 5));
    assert_eq!(
        call.cost_nanodollars(),
        Some(100 * 4_000 + 50 * 5_000 + 5 * 25_000)
    );

    reply["usage"]["iterations"] = json!([]);
    assert_eq!(record(reply.clone()).await.tokens().unwrap().input, 50);
    reply["usage"]["iterations"] = json!([{"type": "something_new", "input_tokens": 1}]);
    assert_eq!(record(reply.clone()).await.cost_nanodollars(), None);
    reply["usage"]["iterations"] = json!([]);
    reply["usage"]["input_tokens"] = json!(-1);
    assert_eq!(record(reply).await.tokens(), None);
}

#[tokio::test]
async fn a_failed_reading_records_its_fixed_text_and_only_the_length_of_the_reply() {
    for (stop, status) in [
        ("refusal", "the model declined"),
        ("max_tokens", "the answer was cut off"),
    ] {
        let call = record(message(text(&answer()), stop)).await;
        assert_eq!(call.outcome, Outcome::Error(status));
        assert!(call.tokens().is_some(), "{stop}");
        let output = call.output.unwrap();
        assert!(output.starts_with("[not recorded: "), "{output}");
    }
    let content = json!([{"type": "text", "text": "Ada Byron"}]);
    let call = record(message(content, "end_turn")).await;
    assert_eq!(call.output.as_deref(), Some("[not recorded: 9 characters]"));

    let mock = MockHttpClient::new();
    let body = json!({"type": "error", "error": {"type": "authentication_error",
                      "message": "secret detail from the API"}, "request_id": "req_test"});
    mock.push_json(401, body.to_string());
    let call = reader(&mock).read(PDF).await.1;
    assert_eq!(call.outcome, Outcome::Error("the API refused the call"));
    assert_eq!(call.request_id.as_deref(), Some("req_test"));
    assert_eq!((call.tokens(), call.cost_nanodollars()), (None, None));
    assert_eq!(call.output, None);
    assert!(!format!("{call:?}").contains("secret detail"));
}

#[test]
fn a_call_that_is_left_is_recorded_as_cancelled() {
    let call = started_call(17);
    assert_eq!(call.outcome, Outcome::Error("cancelled"));
    assert_eq!((call.tokens(), call.output), (None, None));
}
