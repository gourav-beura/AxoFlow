//! The endpoint over HTTP: the token (AC16), the two tools (AC1), the apply queue (AC11's `cap_reached`, and the `no_apply_worker`
//! answer), bad parameters, and what the board returns (no description, untrusted text cut and cleaned).

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_backend::stations::stand_in::StandIns;
use axoflow_pipeline::stage::{Stage, Step};
use serde_json::json;
use std::time::Duration;
use support::{TOKEN, act, call, fresh, new_job, rpc, serve_with, to_awaiting, you};

const INIT: &str = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"test","version":"1.0"}}}"#;

#[tokio::test]
async fn ac16_a_request_without_the_token_or_with_another_gets_401_and_no_tool_runs() {
    let (store, _options) = fresh("ac16 token").await;
    let job = store
        .add(new_job("https://example.com/ac16"))
        .await
        .unwrap();
    let url = serve_with(store.clone(), StandIns, Duration::from_secs(240)).await;
    let body: serde_json::Value = serde_json::from_str(INIT).unwrap();

    let (none, _) = rpc(&url, None, body.clone()).await;
    let (wrong, _) = rpc(&url, Some("ffffffffffffffffffffffffffffffff"), body.clone()).await;
    assert_eq!(none, 401);
    assert_eq!(wrong, 401);

    let (with, _) = rpc(&url, Some(TOKEN), body).await;
    assert_eq!(with, 200);
    let still = store.job(job.id).await.unwrap();
    assert_eq!(
        still.state.stage(),
        Stage::Found,
        "no tool ran without the token"
    );
}

#[tokio::test]
async fn ac16_the_tool_list_is_exactly_board_and_step() {
    let (store, _options) = fresh("ac16 tools").await;
    let url = serve_with(store, StandIns, Duration::from_secs(240)).await;
    let (status, list) = rpc(
        &url,
        Some(TOKEN),
        json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
    )
    .await;
    assert_eq!(status, 200);
    let mut names: Vec<String> = list["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap().to_string())
        .collect();
    names.sort();
    assert_eq!(names, vec!["board".to_string(), "step".to_string()]);
}

#[tokio::test]
async fn ac1_a_found_job_reaches_awaiting_approval_in_three_steps_over_mcp() {
    let (store, options) = fresh("ac1 mcp").await;
    let job = store.add(new_job("https://example.com/ac1")).await.unwrap();
    let url = serve_with(store.clone(), StandIns, Duration::from_secs(240)).await;

    let mut stages = Vec::new();
    for _ in 0..3 {
        let reply = call(&url, "step", json!({"queue": "prepare"}))
            .await
            .unwrap();
        assert_eq!(reply["result"], "moved");
        assert_eq!(reply["job_id"], job.id);
        stages.push(reply["to_stage"].as_str().unwrap().to_string());
    }
    assert_eq!(stages, vec!["shortlisted", "drafted", "awaiting_approval"]);
    let fourth = call(&url, "step", json!({"queue": "prepare"}))
        .await
        .unwrap();
    assert_eq!(fourth["result"], "nothing_waiting");

    let pool = support::server_pool(options).await;
    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT action, who FROM job_history WHERE job_id = $1 ORDER BY id")
            .bind(job.id)
            .fetch_all(&pool)
            .await
            .unwrap();
    let moves: Vec<(String, String)> = rows.into_iter().skip(1).collect();
    assert_eq!(
        moves,
        vec![
            ("shortlist".to_string(), "stand-in-scout".to_string()),
            ("draft_written".to_string(), "stand-in-writer".to_string()),
            ("review_passed".to_string(), "stand-in-reviewer".to_string()),
        ]
    );
}

#[tokio::test]
async fn the_apply_queue_claims_nothing_and_says_no_apply_worker_or_cap_reached() {
    let (store, _options) = fresh("apply queue").await;
    let id = to_awaiting(&store, "https://example.com/apply-queue").await;
    store.act(id, &act(Step::Approve, you())).await.unwrap();
    let url = serve_with(store.clone(), StandIns, Duration::from_secs(240)).await;

    let answer = call(&url, "step", json!({"queue": "apply"})).await.unwrap();
    assert_eq!(answer["result"], "no_apply_worker");
    let by_id = call(&url, "step", json!({"job_id": id})).await.unwrap();
    assert_eq!(by_id["result"], "no_apply_worker");
    let board = call(&url, "board", json!({"queue": "apply"}))
        .await
        .unwrap();
    assert_eq!(board["waiting"], 1, "the job is still waiting");
    assert_eq!(board["being_worked"], 0, "nothing was claimed");

    store.set_daily_cap(0).await.unwrap();
    let capped = call(&url, "step", json!({"queue": "apply"})).await.unwrap();
    assert_eq!(capped["result"], "cap_reached");
    store.set_pause_all(true).await.unwrap();
    let paused = call(&url, "step", json!({"queue": "apply"})).await.unwrap();
    assert_eq!(
        paused["result"], "paused",
        "pause is checked before the cap"
    );
}

#[tokio::test]
async fn bad_parameters_are_invalid_params_and_claim_nothing() {
    let (store, _options) = fresh("params").await;
    let job = store
        .add(new_job("https://example.com/params"))
        .await
        .unwrap();
    let url = serve_with(store.clone(), StandIns, Duration::from_secs(240)).await;

    let both = call(&url, "step", json!({"queue": "prepare", "job_id": job.id})).await;
    let neither = call(&url, "step", json!({})).await;
    let zero = call(&url, "step", json!({"job_id": 0})).await;
    let unknown = call(&url, "step", json!({"queue": "later"})).await;
    let board_unknown = call(&url, "board", json!({"queue": "later"})).await;
    for result in [both, neither, zero, unknown, board_unknown] {
        let error = result.unwrap_err();
        assert_eq!(error["code"], -32602, "invalid params: {error}");
    }
    let untouched = store.job(job.id).await.unwrap();
    assert_eq!(untouched.state.stage(), Stage::Found);
}

#[tokio::test]
async fn the_board_returns_no_description_and_cleans_untrusted_text() {
    let (store, _options) = fresh("board text").await;
    let mut posting = new_job("https://example.com/board-text");
    posting.posting.company = Some(format!("Acme\u{0007}\n{}", "c".repeat(190)));
    posting.posting.title = Some("Engineer".to_string());
    posting.posting.description = Some("SECRET-DESCRIPTION-TEXT".to_string());
    store.add(posting).await.unwrap();
    let url = serve_with(store, StandIns, Duration::from_secs(240)).await;

    let board = call(&url, "board", json!({"queue": "prepare"}))
        .await
        .unwrap();
    let text = board.to_string();
    assert!(
        !text.contains("SECRET-DESCRIPTION-TEXT"),
        "the description is never returned"
    );
    let company = board["first_waiting"][0]["company"].as_str().unwrap();
    assert_eq!(
        company,
        format!("Acme{}", "c".repeat(190)),
        "control characters are removed"
    );
    assert!(!company.chars().any(char::is_control));
    assert_eq!(board["daily_cap"], 60);
    assert_eq!(board["time_zone"], "America/Chicago");
}

#[tokio::test]
async fn the_board_lists_every_stage_total() {
    let (store, _options) = fresh("stage totals").await;
    store
        .add(new_job("https://example.com/totals"))
        .await
        .unwrap();
    let url = serve_with(store, StandIns, Duration::from_secs(240)).await;
    let board = call(&url, "board", json!({"queue": "prepare"}))
        .await
        .unwrap();
    let stages = board["stages"].as_array().unwrap();
    assert_eq!(stages.len(), 15, "every stage is listed");
    let found = stages
        .iter()
        .find(|stage| stage["stage"] == "found")
        .unwrap();
    assert_eq!(found["count"], 1);
}
