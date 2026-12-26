//! The endpoint over HTTP: the token (AC16), the two tools (AC1), the apply queue (AC11's `cap_reached`, and the `no_apply_worker`
//! answer), bad parameters, and what the board returns (no description, untrusted text cut and cleaned).

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_backend::stations::Reply;
use axoflow_backend::stations::stand_in::StandIns;
use axoflow_pipeline::stage::{Stage, Step};
use serde_json::json;
use std::time::Duration;
use support::{
    Script, TOKEN, act, call, fresh, new_job, rpc, send_step_and_keep_socket, serve_with,
    serve_with_hosts, server_pool, station, to_awaiting, verdict, wait_for_stage,
    wait_until_claimed, you,
};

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

/// AC14 and the answers of `step` by job ID: each refusal is a normal result, not an error. A paused job, a job another
/// loop holds, an unknown ID and a job outside the queues each get their own answer.
#[tokio::test]
async fn step_by_job_id_answers_each_refusal_as_a_result() {
    let (store, _options) = fresh("step by id").await;
    let url = serve_with(store.clone(), StandIns, Duration::from_secs(240)).await;

    let missing = call(&url, "step", json!({"job_id": 999_999}))
        .await
        .unwrap();
    assert_eq!(missing["result"], "not_found");

    let paused = store
        .add(new_job("https://example.com/by-id-paused"))
        .await
        .unwrap();
    store.set_job_paused(paused.id, true).await.unwrap();
    let answer = call(&url, "step", json!({"job_id": paused.id}))
        .await
        .unwrap();
    assert_eq!(answer["result"], "paused");

    let held = store
        .add(new_job("https://example.com/by-id-held"))
        .await
        .unwrap();
    store.claim_job(held.id, "another-loop").await.unwrap();
    let answer = call(&url, "step", json!({"job_id": held.id}))
        .await
        .unwrap();
    assert_eq!(answer["result"], "already_claimed");

    let submitting = to_awaiting(&store, "https://example.com/by-id-submitting").await;
    store
        .act(submitting, &act(Step::Approve, you()))
        .await
        .unwrap();
    let claim = store.claim_job(submitting, "filler").await.unwrap();
    store
        .start_submitting(submitting, claim.number, station("filler"), "start")
        .await
        .unwrap();
    let answer = call(&url, "step", json!({"job_id": submitting}))
        .await
        .unwrap();
    assert_eq!(answer["result"], "not_in_a_queue");

    let moved = store
        .add(new_job("https://example.com/by-id-moved"))
        .await
        .unwrap();
    let answer = call(&url, "step", json!({"job_id": moved.id}))
        .await
        .unwrap();
    assert_eq!(answer["result"], "moved", "a job named by ID is worked");
    assert_eq!(answer["to_stage"], "shortlisted");

    store.set_pause_all(true).await.unwrap();
    let answer = call(&url, "step", json!({"queue": "prepare"}))
        .await
        .unwrap();
    assert_eq!(
        answer["result"], "paused",
        "pause all answers on the prepare queue too"
    );
}

/// A job you skip while a station works on it: the station's result is refused, and the step says `claim_lost`.
#[tokio::test]
async fn ac14_a_job_you_skip_during_a_step_answers_claim_lost_through_the_tool() {
    let (store, _options) = fresh("claim lost tool").await;
    let id = store
        .add(new_job("https://example.com/claim-lost-tool"))
        .await
        .unwrap()
        .id;
    let slow = Script::with(Stage::Found, Ok(verdict(4.5, &[]))).slow(Duration::from_millis(1500));
    let url = serve_with(store.clone(), slow, Duration::from_secs(10)).await;
    let step_url = url.clone();
    let running = tokio::spawn(async move { call(&step_url, "step", json!({"job_id": id})).await });
    tokio::time::sleep(Duration::from_millis(300)).await;
    store.act(id, &act(Step::Skip, you())).await.unwrap();
    let answer = running.await.unwrap().unwrap();
    assert_eq!(answer["result"], "claim_lost");
    assert_eq!(store.job(id).await.unwrap().state.stage(), Stage::Skipped);
}

/// The apply queue by job ID: a paused job says `paused` even when another job waits, and a job that is not paused
/// says `no_apply_worker`.
#[tokio::test]
async fn the_apply_gate_answers_for_the_job_asked_about() {
    let (store, _options) = fresh("apply by id").await;
    let paused = to_awaiting(&store, "https://example.com/apply-paused").await;
    store.act(paused, &act(Step::Approve, you())).await.unwrap();
    let other = to_awaiting(&store, "https://example.com/apply-other").await;
    store.act(other, &act(Step::Approve, you())).await.unwrap();
    store.set_job_paused(paused, true).await.unwrap();
    let url = serve_with(store.clone(), StandIns, Duration::from_secs(240)).await;

    let by_paused = call(&url, "step", json!({"job_id": paused})).await.unwrap();
    assert_eq!(by_paused["result"], "paused");
    let by_other = call(&url, "step", json!({"job_id": other})).await.unwrap();
    assert_eq!(by_other["result"], "no_apply_worker");
}

/// The returned text is cut at its limits: 200 characters for a company, 500 for a reason.
#[tokio::test]
async fn returned_text_is_cut_at_its_limits() {
    let (store, options) = fresh("cut limits").await;
    let company_job = store
        .add(new_job("https://example.com/cut-company"))
        .await
        .unwrap();
    // The store refuses a company longer than 200 characters, so the row is widened through SQL, with the check
    // dropped for this database only, to show what the board returns for a longer stored value.
    let pool = server_pool(options).await;
    sqlx::query("ALTER TABLE postings DROP CONSTRAINT postings_company_check")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE postings SET company = repeat('c', 250) WHERE id = (SELECT posting_id FROM jobs WHERE id = $1)")
        .bind(company_job.id)
        .execute(&pool)
        .await
        .unwrap();
    let job = store
        .add(new_job("https://example.com/cut-reason"))
        .await
        .unwrap();
    store
        .act(job.id, &act(Step::Shortlist, station("scout")))
        .await
        .unwrap();
    let writer = Script::with(
        Stage::Shortlisted,
        Ok(Reply::Written {
            reason: "r".repeat(600),
        }),
    );
    let url = serve_with(store.clone(), writer, Duration::from_secs(240)).await;

    let board = call(&url, "board", json!({"queue": "prepare"}))
        .await
        .unwrap();
    let company = board["first_waiting"]
        .as_array()
        .unwrap()
        .iter()
        .find(|waiting| waiting["job_id"] == company_job.id)
        .unwrap()["company"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(company.chars().count(), 200, "a company is cut at 200");

    let moved = call(&url, "step", json!({"job_id": job.id})).await.unwrap();
    assert_eq!(moved["result"], "moved");
    let reason = moved["reason"].as_str().unwrap();
    assert_eq!(
        reason.chars().count(),
        500,
        "a returned reason is cut at 500"
    );
}

/// A client that disconnects during a step: the step still finishes and its result is saved. The test waits until the
/// step has started, so the client leaves after the server has the whole request.
#[tokio::test]
async fn a_client_that_disconnects_during_a_step_still_gets_its_result_saved() {
    let (store, _options) = fresh("disconnect").await;
    let id = store
        .add(new_job("https://example.com/disconnect"))
        .await
        .unwrap()
        .id;
    let slow = Script::with(Stage::Found, Ok(verdict(4.5, &[]))).slow(Duration::from_millis(1500));
    let url = serve_with(store.clone(), slow, Duration::from_secs(10)).await;
    let socket = send_step_and_keep_socket(&url, id).await;
    wait_until_claimed(&store, id).await;
    drop(socket);
    wait_for_stage(&store, id, Stage::Shortlisted).await;
}

/// The apply queue's own answers: an empty queue says `nothing_waiting`, and a ready job named by ID says `cap_reached`
/// when the cap is reached, and `already_claimed` when another loop holds it.
#[tokio::test]
async fn the_apply_queue_says_nothing_waiting_and_a_ready_job_says_cap_reached_or_already_claimed()
{
    let (store, options) = fresh("apply answers").await;
    let url = serve_with(store.clone(), StandIns, Duration::from_secs(240)).await;
    let empty = call(&url, "step", json!({"queue": "apply"})).await.unwrap();
    assert_eq!(empty["result"], "nothing_waiting");

    let id = to_awaiting(&store, "https://example.com/apply-answers").await;
    store.act(id, &act(Step::Approve, you())).await.unwrap();
    store.set_daily_cap(0).await.unwrap();
    let capped = call(&url, "step", json!({"job_id": id})).await.unwrap();
    assert_eq!(capped["result"], "cap_reached");

    store.set_daily_cap(60).await.unwrap();
    store.claim_job(id, "another-loop").await.unwrap();
    let held = call(&url, "step", json!({"job_id": id})).await.unwrap();
    assert_eq!(held["result"], "already_claimed");

    // Once that lease has run out, the first call already answers for a free job.
    let pool = server_pool(options).await;
    sqlx::query("UPDATE job_work SET lease_until = clock_timestamp() - interval '1 second' WHERE job_id = $1")
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    let freed = call(&url, "step", json!({"job_id": id})).await.unwrap();
    assert_eq!(freed["result"], "no_apply_worker");
}

/// One raw POST to the endpoint with the `Host` header given, and the token if one is given. Returns the status. The
/// client sets no `Host` of its own, so the header is exactly the one the test names.
async fn status_with_host(url: &str, host: &str, token: Option<&str>) -> u16 {
    let address = url
        .trim_start_matches("http://")
        .trim_end_matches("/mcp")
        .to_string();
    let authorization = token
        .map(|token| format!("Authorization: Bearer {token}\r\n"))
        .unwrap_or_default();
    let body = INIT;
    let request = format!(
        "POST /mcp HTTP/1.1\r\nHost: {host}\r\n{authorization}Content-Type: application/json\r\nAccept: application/json, text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    tokio::task::spawn_blocking(move || {
        let mut stream = std::net::TcpStream::connect(address).unwrap();
        std::io::Write::write_all(&mut stream, request.as_bytes()).unwrap();
        let mut answer = String::new();
        std::io::Read::read_to_string(&mut stream, &mut answer).unwrap();
        let line = answer.lines().next().unwrap_or_default();
        line.split_whitespace()
            .nth(1)
            .and_then(|code| code.parse().ok())
            .unwrap_or(0)
    })
    .await
    .unwrap()
}

const TAILNET_HOST: &str = "cephilab.tail6bc98a.ts.net:8444";

#[tokio::test]
async fn ac1_the_tailnet_name_and_loopback_names_are_answered_and_other_hosts_are_refused() {
    let (store, _options) = fresh("ac1 hosts").await;
    let url = serve_with_hosts(
        store.clone(),
        StandIns,
        Duration::from_secs(240),
        vec![TAILNET_HOST.to_string()],
    )
    .await;

    assert_eq!(status_with_host(&url, TAILNET_HOST, Some(TOKEN)).await, 200);
    assert_eq!(
        status_with_host(&url, "127.0.0.1:8111", Some(TOKEN)).await,
        200
    );
    assert_eq!(status_with_host(&url, "localhost", Some(TOKEN)).await, 200);

    assert_eq!(
        status_with_host(&url, "evil.example.net:8444", Some(TOKEN)).await,
        403
    );
    assert_eq!(
        status_with_host(&url, "cephilab.tail6bc98a.ts.net:9443", Some(TOKEN)).await,
        403,
        "the name on another port is refused"
    );
    assert_eq!(
        status_with_host(&url, "cephilab.tail6bc98a.ts.net", Some(TOKEN)).await,
        403,
        "the name without a port does not match the port the entry names"
    );

    assert_eq!(status_with_host(&url, TAILNET_HOST, None).await, 401);
    assert_eq!(
        status_with_host(&url, "evil.example.net:8444", None).await,
        401,
        "the token check comes first for any host"
    );
}

#[tokio::test]
async fn ac2_with_no_extra_hosts_only_loopback_names_are_answered() {
    let (store, _options) = fresh("ac2 hosts").await;
    let url = serve_with(store, StandIns, Duration::from_secs(240)).await;

    assert_eq!(
        status_with_host(&url, "127.0.0.1:8787", Some(TOKEN)).await,
        200
    );
    assert_eq!(status_with_host(&url, TAILNET_HOST, Some(TOKEN)).await, 403);
}
