//! The pull of the company boards (job ingest): when it runs, what it reads and saves, and how it asks the platforms.
//! Every reader here is a stand-in, so no test reaches a real job board.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axoflow_backend::pull::{Board, ReadFeed, boards_of, check, seed_boards};
use axoflow_backend::server::serve_reading;
use axoflow_backend::settings::{Config, Dashboard};
use axoflow_backend::stations::stand_in::StandIns;
use axoflow_db::{Owner, Store};
use axoflow_feeds::{Feed, FeedError, Platform};
use axoflow_pipeline::Job;
use axoflow_pipeline::answers::{Change, Reply};
use support::{TOKEN, call, fresh, serve_with, server_pool, sign_in};

/// Signs in the first account and saves one job title for it.
async fn candidate(store: &Store) -> Owner {
    let me = sign_in(store).await;
    store
        .save_answers(
            &me,
            vec![Change {
                question: "target_titles".into(),
                country: None,
                from: None,
                to: Some(Reply::Answered {
                    values: vec!["Engineer".into()],
                }),
            }],
        )
        .await
        .unwrap();
    me
}

fn board(platform: Platform, name: &str) -> Board {
    Board {
        platform,
        board: name.to_string(),
    }
}

fn job(board: &str, title: &str) -> Job {
    Job {
        title: title.to_string(),
        company: board.to_string(),
        url: format!("https://example.com/{board}/{}", title.replace(' ', "-")),
        description: Some("<p>Build <b>things</b></p>".to_string()),
        ..Job::default()
    }
}

fn one_engineer(board: &str) -> Feed {
    Feed {
        postings: vec![job(board, "Engineer")],
        skipped: 0,
        truncated: false,
    }
}

/// One call of a reader: the board, and when the read began and ended.
#[derive(Debug, Clone)]
struct Call {
    platform: Platform,
    board: String,
    began: Instant,
    ended: Instant,
}

type Calls = Arc<Mutex<Vec<Call>>>;

/// A reader that records its calls, takes `takes` for each, and answers with `answer`.
fn recording(
    takes: Duration,
    answer: impl Fn(Platform, &str) -> Result<Feed, FeedError> + Send + Sync + 'static,
) -> (ReadFeed, Calls) {
    let calls = Calls::default();
    let kept = Arc::clone(&calls);
    let read: ReadFeed = Arc::new(move |platform, board: &str, _now| {
        let began = Instant::now();
        std::thread::sleep(takes);
        let result = answer(platform, board);
        kept.lock().unwrap().push(Call {
            platform,
            board: board.to_string(),
            began,
            ended: Instant::now(),
        });
        result
    });
    (read, calls)
}

fn called(calls: &Calls) -> Vec<String> {
    let mut names: Vec<String> = calls
        .lock()
        .unwrap()
        .iter()
        .map(|call| call.board.clone())
        .collect();
    names.sort();
    names
}

#[test]
fn the_built_in_list_holds_each_board_once_in_any_letter_case() {
    let boards = seed_boards();
    assert_eq!(boards.len(), 1_068);
    let twice = "platform,board,careers_url\nworkday,a.wd1.myworkdayjobs.com/Jobs,x\n\
        workday,a.wd1.myworkdayjobs.com/JOBS,x\nlever,acme,x\n";
    assert_eq!(
        boards_of(twice),
        vec![
            board(Platform::Workday, "a.wd1.myworkdayjobs.com/Jobs"),
            board(Platform::Lever, "acme"),
        ]
    );
}

/// Job ingest AC5: with no saved title no board is read.
#[tokio::test]
async fn no_board_is_read_while_no_candidate_has_a_title() {
    let (store, _) = fresh("pull no titles").await;
    sign_in(&store).await;
    let (read, calls) = recording(Duration::ZERO, |_, name| Ok(one_engineer(name)));
    let boards = [board(Platform::Greenhouse, "acme")];

    assert!(!check(&store, &boards, &read).await.unwrap());
    assert!(calls.lock().unwrap().is_empty());
}

/// Job ingest AC5: a pull that one candidate's titles start gives nothing to a candidate with no saved title.
#[tokio::test]
async fn only_a_candidate_with_titles_gets_jobs() {
    let (store, _) = fresh("pull one of two").await;
    let ada = candidate(&store).await;
    let bob = support::db::account(&store, "bob@example.com", [2; 32]).await;
    let (read, _) = recording(Duration::ZERO, |_, name| Ok(one_engineer(name)));
    let boards = [board(Platform::Greenhouse, "acme")];

    assert!(check(&store, &boards, &read).await.unwrap());

    assert_eq!(store.list_jobs(ada.account_id).await.unwrap().jobs.len(), 1);
    assert!(
        store
            .list_jobs(bob.account_id)
            .await
            .unwrap()
            .jobs
            .is_empty()
    );
    let status = store.pull_status(bob.account_id).await.unwrap();
    assert!(!status.titles_saved);
}

#[tokio::test]
async fn a_due_pull_saves_the_matches_once_and_a_finished_time_does_not_run_again() {
    let (store, _) = fresh("pull once").await;
    let me = candidate(&store).await;
    let (read, calls) = recording(Duration::ZERO, |_, name| {
        let mut feed = one_engineer(name);
        feed.postings.push(job(name, "Chef"));
        Ok(feed)
    });
    let boards = [board(Platform::Greenhouse, "acme")];

    assert!(check(&store, &boards, &read).await.unwrap());
    assert!(!check(&store, &boards, &read).await.unwrap());

    assert_eq!(called(&calls), ["acme"]);
    let jobs = store.list_jobs(me.account_id).await.unwrap().jobs;
    assert_eq!(jobs.len(), 1);
    let detail = store
        .job_detail(me.account_id, jobs[0].job.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(detail.view.job.reason, "matches target role \"Engineer\"");
    assert_eq!(detail.view.job.posting.source, "company board");
    assert_eq!(
        detail
            .view
            .job
            .posting
            .description
            .as_deref()
            .map(str::trim),
        Some("Build things")
    );
    let status = store.pull_status(me.account_id).await.unwrap();
    assert_eq!(
        status.last_finished.map(|(_, read, all)| (read, all)),
        Some((1, 1))
    );

    // Job ingest AC12: no station may work on a pulled job, and a refused step changes nothing.
    let url = serve_with(store.clone(), StandIns, Duration::from_secs(5)).await;
    let answer = call(&url, "board", serde_json::json!({"queue": "prepare"}))
        .await
        .unwrap();
    assert_eq!(answer["waiting"], 0);
    let refused = call(&url, "step", serde_json::json!({"job_id": jobs[0].job.id}))
        .await
        .unwrap();
    assert!(refused.to_string().contains("not_in_a_queue"), "{refused}");
    let after = store
        .job_detail(me.account_id, jobs[0].job.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(after.history.len(), 1);
    assert_eq!(after.view.job.state.stage(), detail.view.job.state.stage());
    assert!(!TOKEN.is_empty());
}

/// Job ingest AC8: a bad board stops no other, and each result is recorded.
#[tokio::test]
async fn a_board_that_fails_stops_no_other_and_each_result_is_recorded() {
    let (store, options) = fresh("pull bad boards").await;
    let me = candidate(&store).await;
    let (read, _) = recording(Duration::ZERO, |platform, name| {
        let named = |board: &str| (platform, board.to_string());
        match name {
            "gone" => {
                let (platform, board) = named(name);
                Err(FeedError::NotFound { platform, board })
            }
            "slow" => {
                let (platform, board) = named(name);
                Err(FeedError::Timeout { platform, board })
            }
            "broken" => {
                let (platform, board) = named(name);
                Err(FeedError::Unexpected { platform, board })
            }
            "empty" => Ok(Feed {
                postings: Vec::new(),
                skipped: 0,
                truncated: false,
            }),
            "long" => {
                let mut feed = one_engineer(name);
                let mut long = job(name, "Engineer two");
                long.title = format!("Engineer {}", "x".repeat(600));
                feed.postings.push(long);
                Ok(feed)
            }
            _ => Ok(one_engineer(name)),
        }
    });
    let boards: Vec<Board> = ["gone", "slow", "broken", "empty", "long", "good"]
        .iter()
        .map(|name| board(Platform::Lever, name))
        .collect();

    assert!(check(&store, &boards, &read).await.unwrap());

    let pool = server_pool(options).await;
    let results: Vec<(String, String)> =
        sqlx::query_as("SELECT board, result FROM feed_boards ORDER BY board")
            .fetch_all(&pool)
            .await
            .unwrap();
    let expected = [
        ("broken", "unexpected"),
        ("empty", "empty"),
        ("gone", "not_found"),
        ("good", "read"),
        ("long", "read"),
        ("slow", "timeout"),
    ];
    assert_eq!(
        results,
        expected.map(|(board, result)| (board.to_string(), result.to_string()))
    );
    let status = store.pull_status(me.account_id).await.unwrap();
    assert_eq!(
        status.last_finished.map(|(_, read, all)| (read, all)),
        Some((3, 6))
    );
    assert_eq!(store.list_jobs(me.account_id).await.unwrap().jobs.len(), 2);
}

/// Job ingest AC9: a refusal for too many requests ends a platform's reads, and for Workday only that site's. The next
/// pull starts with the boards tried longest ago.
#[tokio::test]
async fn a_429_stops_the_platform_and_the_next_pull_starts_with_the_boards_left() {
    let (store, options) = fresh("pull limited").await;
    candidate(&store).await;
    let limit = |platform, name: &str| {
        Err(FeedError::Status {
            platform,
            board: name.to_string(),
            status: 429,
        })
    };
    let (read, calls) = recording(Duration::ZERO, move |platform, name| {
        if name == "g1" || name == "a.wd1.myworkdayjobs.com/One" {
            limit(platform, name)
        } else {
            Ok(one_engineer(name))
        }
    });
    let boards = [
        board(Platform::Greenhouse, "g1"),
        board(Platform::Greenhouse, "g2"),
        board(Platform::Lever, "l1"),
        board(Platform::Lever, "l2"),
        board(Platform::Workday, "a.wd1.myworkdayjobs.com/One"),
        board(Platform::Workday, "a.wd1.myworkdayjobs.com/Two"),
    ];

    assert!(check(&store, &boards, &read).await.unwrap());
    assert_eq!(
        called(&calls),
        [
            "a.wd1.myworkdayjobs.com/One",
            "a.wd1.myworkdayjobs.com/Two",
            "g1",
            "l1",
            "l2"
        ]
    );

    // The next scheduled time: the tries are old and no pull is on record for it.
    let pool = server_pool(options).await;
    for statement in [
        "UPDATE feed_boards SET tried_at_ms = tried_at_ms - 172800000",
        "DELETE FROM pulls",
    ] {
        sqlx::query(statement).execute(&pool).await.unwrap();
    }
    let (read, calls) = recording(Duration::ZERO, |_, name| Ok(one_engineer(name)));
    assert!(check(&store, &boards, &read).await.unwrap());
    let order: Vec<String> = calls
        .lock()
        .unwrap()
        .iter()
        .filter(|call| call.platform == Platform::Greenhouse)
        .map(|call| call.board.clone())
        .collect();
    assert_eq!(order, ["g2", "g1"], "the board never tried comes first");
}

/// Job ingest AC10: one request at a time to each of the three platforms with a pause between boards, four Workday
/// sites at most, and one at a time for a company.
#[tokio::test]
async fn the_platforms_are_asked_politely() {
    let (store, _) = fresh("pull polite").await;
    candidate(&store).await;
    let running = Arc::new(AtomicUsize::new(0));
    let most = Arc::new(AtomicUsize::new(0));
    let (now, high) = (Arc::clone(&running), Arc::clone(&most));
    let (read, calls) = recording(Duration::ZERO, move |platform, name| {
        if platform == Platform::Workday {
            high.fetch_max(now.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(300));
            now.fetch_sub(1, Ordering::SeqCst);
        } else {
            std::thread::sleep(Duration::from_millis(100));
        }
        Ok(one_engineer(name))
    });
    let mut boards = vec![
        board(Platform::Greenhouse, "g1"),
        board(Platform::Greenhouse, "g2"),
        board(Platform::Ashby, "h1"),
        board(Platform::Workday, "a.wd1.myworkdayjobs.com/Two"),
    ];
    for tenant in ["a", "b", "c", "d", "e", "f"] {
        boards.push(board(
            Platform::Workday,
            &format!("{tenant}.wd1.myworkdayjobs.com/One"),
        ));
    }

    assert!(check(&store, &boards, &read).await.unwrap());

    let calls = calls.lock().unwrap().clone();
    assert_eq!(calls.len(), boards.len());
    assert_eq!(most.load(Ordering::SeqCst), 4);
    let of = |wanted: &str| calls.iter().find(|call| call.board == wanted).unwrap();
    let apart = |first: &Call, second: &Call| second.began.saturating_duration_since(first.ended);
    assert!(apart(of("g1"), of("g2")) >= Duration::from_millis(500));
    let (one, two) = (
        of("a.wd1.myworkdayjobs.com/One"),
        of("a.wd1.myworkdayjobs.com/Two"),
    );
    assert!(one.ended <= two.began || two.ended <= one.began);
}

/// Job ingest AC7: a restart in the middle of a pull goes on with the boards it has not tried.
#[tokio::test]
async fn an_unfinished_pull_goes_on_with_the_boards_not_yet_tried() {
    let (store, _) = fresh("pull restart").await;
    let me = candidate(&store).await;
    let now = store.now_ms().await.unwrap();
    let due = store.pull_times(now).await.unwrap().due_ms;
    let pull = store
        .begin_pull(due, now, 2, &[me.account_id])
        .await
        .unwrap()
        .unwrap();
    store
        .save_board(
            pull.id,
            now,
            axoflow_db::BoardSave {
                platform: "greenhouse".into(),
                board: "done".into(),
                result: axoflow_db::BoardResult::Read,
                postings: Vec::new(),
                candidates: Vec::new(),
                left_out: Vec::new(),
            },
        )
        .await
        .unwrap();
    let (read, calls) = recording(Duration::ZERO, |_, name| Ok(one_engineer(name)));
    let boards = [
        board(Platform::Greenhouse, "done"),
        board(Platform::Greenhouse, "left"),
    ];

    assert!(check(&store, &boards, &read).await.unwrap());

    assert_eq!(called(&calls), ["left"]);
    let status = store.pull_status(me.account_id).await.unwrap();
    assert_eq!(
        status.last_finished.map(|(_, read, all)| (read, all)),
        Some((2, 2))
    );
}

fn config(options: &sqlx::postgres::PgConnectOptions, pull_jobs: bool) -> Config {
    Config {
        database_url: support::db::url_of(options),
        addr: "127.0.0.1:0".parse().unwrap(),
        token: TOKEN.to_string(),
        hosts: Vec::new(),
        dashboard: Dashboard {
            login: "dev@example.com".to_string(),
            addr: "127.0.0.1:0".parse().unwrap(),
            hosts: Vec::new(),
            files: None,
        },
        anthropic_api_key: None,
        storage: None,
        pull_jobs,
    }
}

/// Job ingest AC17: with the pull off, `serve` reads no board.
#[tokio::test]
async fn serve_reads_no_board_when_the_pull_is_off() {
    let (store, options) = fresh("pull off").await;
    candidate(&store).await;
    let (read, calls) = recording(Duration::ZERO, |_, name| Ok(one_engineer(name)));

    serve_reading(config(&options, false), StandIns, read, async {
        tokio::time::sleep(Duration::from_millis(700)).await;
    })
    .await
    .unwrap();

    assert!(calls.lock().unwrap().is_empty());
}

/// Job ingest AC18: a stop signal does not wait for a board that has not answered.
#[tokio::test]
async fn a_stop_signal_ends_serve_while_a_board_has_not_answered() {
    let (store, options) = fresh("pull stop").await;
    candidate(&store).await;
    let started = Arc::new(AtomicUsize::new(0));
    let seen = Arc::clone(&started);
    let read: ReadFeed = Arc::new(move |platform, board: &str, _now| {
        seen.fetch_add(1, Ordering::SeqCst);
        std::thread::sleep(Duration::from_secs(120));
        Err(FeedError::Timeout {
            platform,
            board: board.to_string(),
        })
    });
    let waiting = Arc::clone(&started);
    let began = Instant::now();

    serve_reading(config(&options, true), StandIns, read, async move {
        while waiting.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();

    assert!(began.elapsed() < Duration::from_secs(10));
    // The board that had not answered is not on record as tried and the pull is not finished, so a restart reads it.
    let pool = server_pool(options).await;
    let tried: i64 = sqlx::query_scalar("SELECT count(*) FROM feed_boards")
        .fetch_one(&pool)
        .await
        .unwrap();
    let unfinished: i64 =
        sqlx::query_scalar("SELECT count(*) FROM pulls WHERE finished_at_ms IS NULL")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!((tried, unfinished), (0, 1));
}
