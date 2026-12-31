//! The pull of the company boards (job ingest): when it runs, what it reads and saves, and how it asks the platforms.
//! Every reader here is a stand-in, so no test reaches a real job board.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axoflow_backend::pull::{Board, OpenReads, ReadFeed, boards_of, check, pull_at, seed_boards};
use axoflow_backend::server::serve_reading;
use axoflow_backend::settings::{Config, Dashboard};
use axoflow_backend::stations::stand_in::StandIns;
use axoflow_db::{BoardResult, BoardSave, Owner, PullTimes, Store};
use axoflow_feeds::{Feed, FeedError, Platform};
use axoflow_pipeline::Job;
use axoflow_pipeline::answers::{Change, Reply};
use support::{TOKEN, call, fresh, serve_with, server_pool, sign_in};

/// Signs in the first account and saves one job title for it.
async fn candidate(store: &Store) -> Owner {
    let me = sign_in(store).await;
    save_title(store, &me).await;
    me
}

async fn save_title(store: &Store, who: &Owner) {
    store
        .save_answers(
            who,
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
    let read: ReadFeed = Arc::new(
        move |platform, board: &str, _now, _wants: &dyn Fn(&Job) -> bool| {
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
        },
    );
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

    assert!(
        !check(&store, &boards, &read, &OpenReads::default())
            .await
            .unwrap()
    );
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

    assert!(
        check(&store, &boards, &read, &OpenReads::default())
            .await
            .unwrap()
    );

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

    assert!(
        check(&store, &boards, &read, &OpenReads::default())
            .await
            .unwrap()
    );
    assert!(
        !check(&store, &boards, &read, &OpenReads::default())
            .await
            .unwrap()
    );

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

    assert!(
        check(&store, &boards, &read, &OpenReads::default())
            .await
            .unwrap()
    );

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

    assert!(
        check(&store, &boards, &read, &OpenReads::default())
            .await
            .unwrap()
    );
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
    assert!(
        check(&store, &boards, &read, &OpenReads::default())
            .await
            .unwrap()
    );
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

    assert!(
        check(&store, &boards, &read, &OpenReads::default())
            .await
            .unwrap()
    );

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
            BoardSave {
                platform: "greenhouse".into(),
                board: "done".into(),
                tried_at_ms: now,
                result: BoardResult::Read,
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

    assert!(
        check(&store, &boards, &read, &OpenReads::default())
            .await
            .unwrap()
    );

    assert_eq!(called(&calls), ["left"]);
    let status = store.pull_status(me.account_id).await.unwrap();
    assert_eq!(
        status.last_finished.map(|(_, read, all)| (read, all)),
        Some((2, 2))
    );
}

/// The scheduled time that is due now, and the database clock.
async fn due_now(store: &Store) -> (i64, i64) {
    let now = store.now_ms().await.unwrap();
    (store.pull_times(now).await.unwrap().due_ms, now)
}

/// Job ingest AC9: when the same pull goes on after a restart, a platform that answered 429 in it gets nothing more,
/// and of Workday only the site that answered so.
#[tokio::test]
async fn a_platform_that_was_limited_stays_stopped_when_the_same_pull_goes_on() {
    let (store, _) = fresh("pull limited restart").await;
    let me = candidate(&store).await;
    let (due, now) = due_now(&store).await;
    let pull = store
        .begin_pull(due, now, 5, &[me.account_id])
        .await
        .unwrap()
        .unwrap();
    for (platform, name) in [
        ("greenhouse", "g1"),
        ("workday", "a.wd1.myworkdayjobs.com/One"),
    ] {
        let limited = BoardSave {
            platform: platform.into(),
            board: name.into(),
            tried_at_ms: now,
            result: BoardResult::RateLimited,
            postings: Vec::new(),
            candidates: Vec::new(),
            left_out: Vec::new(),
        };
        store.save_board(pull.id, now, limited).await.unwrap();
    }
    let (read, calls) = recording(Duration::ZERO, |_, name| Ok(one_engineer(name)));
    let boards = [
        board(Platform::Greenhouse, "g1"),
        board(Platform::Greenhouse, "g2"),
        board(Platform::Lever, "l1"),
        board(Platform::Workday, "a.wd1.myworkdayjobs.com/One"),
        board(Platform::Workday, "a.wd1.myworkdayjobs.com/Two"),
    ];

    assert!(
        check(&store, &boards, &read, &OpenReads::default())
            .await
            .unwrap()
    );

    assert_eq!(called(&calls), ["a.wd1.myworkdayjobs.com/Two", "l1"]);
}

/// A read that begins before the next scheduled time and is saved after it is a try of the pull it began in. The next
/// pull reads that board again, and a 429 that came so late does not stop the platform for the next pull.
#[tokio::test]
async fn a_result_saved_after_the_next_time_is_not_a_try_of_the_next_pull() {
    let (store, _) = fresh("pull late result").await;
    let me = candidate(&store).await;
    let (read, calls) = recording(Duration::from_millis(1_500), |platform, name| {
        Err(FeedError::Status {
            platform,
            board: name.to_string(),
            status: 429,
        })
    });
    let boards = [
        board(Platform::Greenhouse, "late"),
        board(Platform::Greenhouse, "other"),
    ];
    let open = OpenReads::default();
    let (due, now) = due_now(&store).await;
    // The next time comes one second from now, while the first board is being read.
    let first = PullTimes {
        due_ms: due,
        next_ms: now + 1_000,
    };
    let second = PullTimes {
        due_ms: first.next_ms,
        next_ms: first.next_ms + 3_600_000,
    };

    assert!(pull_at(&store, &boards, &read, &open, first).await.unwrap());
    assert_eq!(called(&calls), ["late"]);

    let (read, calls) = recording(Duration::ZERO, |_, name| Ok(one_engineer(name)));
    assert!(
        pull_at(&store, &boards, &read, &open, second)
            .await
            .unwrap()
    );

    assert_eq!(called(&calls), ["late", "other"]);
    let status = store.pull_status(me.account_id).await.unwrap();
    assert_eq!(
        status.last_finished.map(|(_, read, all)| (read, all)),
        Some((2, 2))
    );
}

/// A pull that is still running at the next scheduled time takes no more boards and is closed, and the pull of that
/// time then starts.
#[tokio::test]
async fn a_pull_still_running_at_the_next_time_takes_no_more_boards() {
    let (store, _) = fresh("pull overrun").await;
    let me = candidate(&store).await;
    let (read, calls) = recording(Duration::from_millis(1_500), |_, name| {
        Ok(one_engineer(name))
    });
    let boards = ["g1", "g2", "g3"].map(|name| board(Platform::Greenhouse, name));
    let open = OpenReads::default();
    let (due, now) = due_now(&store).await;
    let first = PullTimes {
        due_ms: due,
        next_ms: now + 1_000,
    };
    let second = PullTimes {
        due_ms: first.next_ms,
        next_ms: first.next_ms + 3_600_000,
    };

    assert!(pull_at(&store, &boards, &read, &open, first).await.unwrap());

    assert_eq!(called(&calls), ["g1"]);
    let status = store.pull_status(me.account_id).await.unwrap();
    assert_eq!(status.running, None, "the pull is closed");
    assert_eq!(
        status.last_finished.map(|(_, read, all)| (read, all)),
        Some((1, 3))
    );

    let (read, calls) = recording(Duration::ZERO, |_, name| Ok(one_engineer(name)));
    assert!(
        pull_at(&store, &boards, &read, &open, second)
            .await
            .unwrap()
    );
    assert_eq!(called(&calls), ["g1", "g2", "g3"]);
}

/// Job ingest AC10: a database fault stops a pull while a read is still open. The pull that is tried next reads that
/// board again only when the open read has ended, so a platform never has two reads at once.
#[tokio::test]
async fn a_pull_tried_again_after_a_fault_waits_for_the_read_still_open() {
    let (store, options) = fresh("pull open read").await;
    candidate(&store).await;
    let pool = server_pool(options).await;
    let begun = Arc::new(AtomicUsize::new(0));
    let release = Arc::new(AtomicBool::new(false));
    let (count, held) = (Arc::clone(&begun), Arc::clone(&release));
    // `slow` takes a second and a half. `fast` answers when the test lets it.
    let (read, calls) = recording(Duration::ZERO, move |_, name| {
        count.fetch_add(1, Ordering::SeqCst);
        if name == "slow" {
            std::thread::sleep(Duration::from_millis(1_500));
        } else {
            while !held.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        Ok(one_engineer(name))
    });
    let boards = vec![
        board(Platform::Greenhouse, "fast"),
        board(Platform::Lever, "slow"),
    ];
    let open = OpenReads::default();

    let first = {
        let (store, boards) = (store.clone(), boards.clone());
        let (read, open) = (Arc::clone(&read), open.clone());
        tokio::spawn(async move { check(&store, &boards, &read, &open).await })
    };
    while begun.load(Ordering::SeqCst) < 2 {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    // The fault: with its table away, the save of the board that answers first fails, and that ends the pull.
    sqlx::query("ALTER TABLE pulls RENAME TO pulls_away")
        .execute(&pool)
        .await
        .unwrap();
    release.store(true, Ordering::SeqCst);
    assert!(first.await.unwrap().is_err());
    sqlx::query("ALTER TABLE pulls_away RENAME TO pulls")
        .execute(&pool)
        .await
        .unwrap();

    // Tried again at once, while the first read of `slow` has about a second left.
    assert!(check(&store, &boards, &read, &open).await.unwrap());

    let calls = calls.lock().unwrap().clone();
    let mut slow: Vec<&Call> = calls.iter().filter(|call| call.board == "slow").collect();
    slow.sort_by_key(|call| call.began);
    assert_eq!(
        slow.len(),
        2,
        "the board whose result was lost is read again"
    );
    assert!(
        slow[1].began >= slow[0].ended,
        "the second read began {:?} before the first had ended",
        slow[0].ended.saturating_duration_since(slow[1].began)
    );
}

/// A candidate whose stored answers the rules refuse is left out of the pull, and the others still get their jobs.
#[tokio::test]
async fn a_candidate_whose_stored_answers_are_refused_is_left_out_and_the_others_get_jobs() {
    let (store, options) = fresh("pull refused answers").await;
    let ada = candidate(&store).await;
    let bob = support::db::account(&store, "bob@example.com", [2; 32]).await;
    save_title(&store, &bob).await;
    // A row that no save writes: the rules know no such question.
    let pool = server_pool(options).await;
    sqlx::query(
        "INSERT INTO application_answers (account_id, question, state, answer, saved_at_ms) \
         VALUES ($1, 'not_a_question', 'answered', ARRAY['x'], 1)",
    )
    .bind(bob.account_id)
    .execute(&pool)
    .await
    .unwrap();
    assert!(matches!(
        store.answers(bob.account_id).await,
        Err(axoflow_db::Error::StoredAnswers)
    ));
    let (read, _) = recording(Duration::ZERO, |_, name| Ok(one_engineer(name)));
    let boards = [board(Platform::Greenhouse, "acme")];

    assert!(
        check(&store, &boards, &read, &OpenReads::default())
            .await
            .unwrap()
    );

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
    assert!(!status.searched, "no search has used the refused answers");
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
        tracing: None,
        reporting: Default::default(),
        pull_jobs,
        delegated_submit_master: false,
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
    let read: ReadFeed = Arc::new(
        move |platform, board: &str, _now, _wants: &dyn Fn(&Job) -> bool| {
            seen.fetch_add(1, Ordering::SeqCst);
            std::thread::sleep(Duration::from_secs(120));
            Err(FeedError::Timeout {
                platform,
                board: board.to_string(),
            })
        },
    );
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

async fn save_places(store: &Store, who: &Owner, question: &str, places: &[&str]) {
    store
        .save_answers(
            who,
            vec![Change {
                question: question.into(),
                country: None,
                from: None,
                to: Some(Reply::Answered {
                    values: places.iter().map(|place| place.to_string()).collect(),
                }),
            }],
        )
        .await
        .unwrap();
}

/// Runs a pull of its own, as a later daily time would.
async fn pull_now(store: &Store, boards: &[Board], read: &ReadFeed) {
    tokio::time::sleep(Duration::from_millis(5)).await;
    let now = store.now_ms().await.unwrap();
    let times = PullTimes {
        due_ms: now,
        next_ms: now + 3_600_000,
    };
    assert!(
        pull_at(store, boards, read, &OpenReads::default(), times)
            .await
            .unwrap()
    );
}

/// The location and description of each job on the account's board, by link.
async fn shown(store: &Store, who: &Owner) -> Vec<(String, Option<String>, Option<String>)> {
    let mut found = Vec::new();
    for view in store.list_jobs(who.account_id).await.unwrap().jobs {
        let detail = store
            .job_detail(who.account_id, view.job.id)
            .await
            .unwrap()
            .unwrap();
        let posting = detail.view.job.posting;
        found.push((posting.url, posting.location, posting.description));
    }
    found.sort();
    found
}

/// A reader that answers with the postings a test sets, and reads the details of those the pull wants: a posting whose
/// details are `details` takes them.
fn detailed(
    listed: Arc<Mutex<Vec<Job>>>,
    details: Arc<Mutex<Vec<(String, String, String)>>>,
) -> ReadFeed {
    Arc::new(
        move |_platform, _board: &str, _now, wants: &dyn Fn(&Job) -> bool| {
            let mut postings = listed.lock().unwrap().clone();
            for job in &mut postings {
                if !wants(job) {
                    continue;
                }
                if let Some((_, location, description)) = details
                    .lock()
                    .unwrap()
                    .iter()
                    .find(|(title, ..)| *title == job.title)
                {
                    job.location = Some(location.clone());
                    job.description = Some(description.clone());
                }
            }
            Ok(Feed {
                postings,
                skipped: 0,
                truncated: false,
            })
        },
    )
}

fn unplaced(title: &str) -> Job {
    Job {
        description: None,
        ..job("acme", title)
    }
}

/// Job ingest part 2, AC7: a job saved with no location leaves at the next pull when it turns out to be somewhere else.
#[tokio::test]
async fn jobs_in_unwanted_places_leave_the_board_at_the_next_pull() {
    let (store, options) = fresh("pull places").await;
    let me = candidate(&store).await;
    save_places(&store, &me, "target_locations", &["Austin, TX"]).await;
    let listed = Arc::new(Mutex::new(vec![
        unplaced("Engineer One"),
        unplaced("Engineer Two"),
    ]));
    let details = Arc::new(Mutex::new(Vec::new()));
    let read = detailed(Arc::clone(&listed), Arc::clone(&details));
    let boards = [board(Platform::Greenhouse, "acme")];
    pull_now(&store, &boards, &read).await;
    assert_eq!(shown(&store, &me).await.len(), 2);

    *details.lock().unwrap() = vec![
        (
            "Engineer One".into(),
            "Belgrade".into(),
            "<p>One</p>".into(),
        ),
        (
            "Engineer Two".into(),
            "US, TX, Austin".into(),
            "<p>Two</p>".into(),
        ),
    ];
    pull_now(&store, &boards, &read).await;

    let now = shown(&store, &me).await;
    assert_eq!(now.len(), 1);
    assert_eq!(now[0].1.as_deref(), Some("US, TX, Austin"));
    assert_eq!(now[0].2.as_deref(), Some("Two"));
    let status = store.pull_status(me.account_id).await.unwrap();
    assert_eq!(status.left_out_by_location, 1);
    let pool = server_pool(options).await;
    for table in ["jobs", "postings", "job_history"] {
        let rows: i64 =
            sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT count(*) FROM {table}")))
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(rows, 2, "{table}");
    }

    // A failed board hides nothing.
    let (failing, _) = recording(Duration::ZERO, |platform, name| {
        Err(FeedError::Timeout {
            platform,
            board: name.to_string(),
        })
    });
    pull_now(&store, &boards, &failing).await;
    assert_eq!(shown(&store, &me).await, now);
}

/// Job ingest part 3, AC9: a stored job takes its completed location at the next pull, with nothing added.
#[tokio::test]
async fn a_saved_job_takes_its_completed_location_at_the_next_pull() {
    let (store, options) = fresh("pull completed location").await;
    let me = candidate(&store).await;
    let listed = Arc::new(Mutex::new(vec![Job {
        location: Some("San Francisco".to_string()),
        ..unplaced("Engineer")
    }]));
    let read = detailed(Arc::clone(&listed), Arc::default());
    let boards = [board(Platform::Ashby, "acme")];
    pull_now(&store, &boards, &read).await;
    assert_eq!(
        shown(&store, &me).await[0].1.as_deref(),
        Some("San Francisco")
    );

    listed.lock().unwrap()[0].location = Some("San Francisco, CA".to_string());
    pull_now(&store, &boards, &read).await;

    let now = shown(&store, &me).await;
    assert_eq!(now.len(), 1);
    assert_eq!(now[0].1.as_deref(), Some("San Francisco, CA"));
    let pool = server_pool(options).await;
    for table in ["jobs", "postings", "job_history"] {
        let rows: i64 =
            sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT count(*) FROM {table}")))
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(rows, 1, "{table}");
    }
}

/// Job ingest part 2: the refusal to sponsor is read from the details.
#[tokio::test]
async fn a_refusal_to_sponsor_in_the_details_leaves_the_job_out() {
    let (store, _) = fresh("pull sponsorship details").await;
    let me = candidate(&store).await;
    store
        .save_answers(
            &me,
            vec![Change {
                question: "sponsorship_now".into(),
                country: Some("US".into()),
                from: None,
                to: Some(Reply::Answered {
                    values: vec!["yes".into()],
                }),
            }],
        )
        .await
        .unwrap();
    let listed = Arc::new(Mutex::new(vec![unplaced("Engineer")]));
    let details = Arc::new(Mutex::new(vec![(
        "Engineer".into(),
        "Austin, TX".into(),
        "We will not sponsor visas.".into(),
    )]));
    let read = detailed(listed, details);

    pull_now(&store, &[board(Platform::Greenhouse, "acme")], &read).await;

    assert!(shown(&store, &me).await.is_empty());
}

/// Job ingest part 2, AC9: a posting in 60 places is saved cut at a whole place, the wanted one first.
#[tokio::test]
async fn a_very_long_list_of_places_is_cut_with_the_wanted_place_first() {
    let (store, _) = fresh("pull long places").await;
    let me = candidate(&store).await;
    save_places(&store, &me, "target_locations", &["Austin, TX"]).await;
    let mut places: Vec<String> = (0..59).map(|n| format!("Somewhere Far {n}")).collect();
    places.push("Austin, TX".to_string());
    let mut posting = unplaced("Engineer");
    posting.location = Some(places.join(" · "));
    let read = detailed(
        Arc::new(Mutex::new(vec![posting])),
        Arc::new(Mutex::new(Vec::new())),
    );

    pull_now(&store, &[board(Platform::Greenhouse, "acme")], &read).await;

    let saved = shown(&store, &me).await[0].1.clone().unwrap();
    assert!(saved.chars().count() <= 500, "{saved}");
    assert!(
        saved.starts_with("Austin, TX · Somewhere Far 0 · "),
        "{saved}"
    );
    let last = saved.rsplit(" · ").next().unwrap();
    assert!(places.iter().any(|place| place == last), "{last}");
}

/// Job ingest part 2, AC3: the pull asks for details only of a posting that matches somebody on what the list says.
#[tokio::test]
async fn the_pull_wants_details_only_of_postings_that_can_match() {
    let (store, _) = fresh("pull wants").await;
    let me = candidate(&store).await;
    save_places(&store, &me, "target_locations", &["Austin, TX"]).await;
    let asked = Arc::new(Mutex::new(Vec::new()));
    let kept = Arc::clone(&asked);
    let read: ReadFeed = Arc::new(
        move |_platform, board: &str, now, wants: &dyn Fn(&Job) -> bool| {
            let placed = |title: &str, location: Option<&str>| Job {
                location: location.map(str::to_string),
                description: None,
                ..job(board, title)
            };
            let postings = vec![
                placed("Chef", Some("Austin, TX")),
                Job {
                    posted_at: Some(now - 40.0 * 86_400_000.0),
                    ..placed("Engineer Old", Some("Austin, TX"))
                },
                placed("Engineer Elsewhere", Some("Belgrade")),
                placed("Engineer Here", Some("Austin, TX")),
                placed("Engineer Counted", None),
            ];
            for posting in &postings {
                if wants(posting) {
                    kept.lock().unwrap().push(posting.title.clone());
                }
            }
            Ok(Feed {
                postings,
                skipped: 0,
                truncated: false,
            })
        },
    );

    pull_now(&store, &[board(Platform::Workday, "acme")], &read).await;

    assert_eq!(
        *asked.lock().unwrap(),
        ["Engineer Here", "Engineer Counted"]
    );
}

/// Epoch milliseconds of a UTC time, worked out by Postgres.
async fn utc(pool: &sqlx::PgPool, time: &str) -> i64 {
    sqlx::query_scalar("SELECT (extract(epoch from $1::timestamptz) * 1000)::bigint")
        .bind(time.to_string())
        .fetch_one(pool)
        .await
        .unwrap()
}

/// "Run now" (docs/adr/0063-run-now.md): a pressed search is taken up by the pull task, which reads every board, and
/// Home then shows it as finished. A second press while it runs starts nothing, and a press after it is refused.
#[tokio::test]
async fn a_pressed_search_is_read_by_the_pull_task_once_per_board() {
    let (store, options) = fresh("pull pressed").await;
    let pool = server_pool(options).await;
    let me = candidate(&store).await;
    let pressed = utc(&pool, "2026-12-26 16:00:00Z").await;
    store.press_pull_at(&me, 2, Some(pressed)).await.unwrap();

    let boards = [
        board(Platform::Greenhouse, "acme"),
        board(Platform::Greenhouse, "globex"),
    ];
    let (read, calls) = recording(Duration::ZERO, |_, name| Ok(one_engineer(name)));
    let now = store.now_ms().await.unwrap();
    let times = PullTimes {
        due_ms: utc(&pool, "2026-12-26 12:00:00Z").await,
        next_ms: now + 3_600_000,
    };
    assert!(
        pull_at(&store, &boards, &read, &OpenReads::default(), times)
            .await
            .unwrap()
    );
    let mut read_names = called(&calls);
    read_names.sort();
    assert_eq!(read_names, ["acme", "globex"]);
    let status = store.pull_status(me.account_id).await.unwrap();
    assert_eq!(status.running, None);
    assert_eq!(
        status.last_finished.map(|(_, read, all)| (read, all)),
        Some((2, 2))
    );
    // The press is refused while the search has only just finished.
    assert!(matches!(
        store.press_pull(&me, 2).await,
        Err(axoflow_db::Error::SearchNotStarted)
    ));
}

/// "Run now": a search pressed and then left open by a restart goes on with the boards it has not tried.
#[tokio::test]
async fn a_pressed_search_left_open_by_a_restart_goes_on_with_the_boards_not_tried() {
    let (store, options) = fresh("pull pressed restart").await;
    let pool = server_pool(options).await;
    let me = candidate(&store).await;
    let pressed = utc(&pool, "2026-12-26 16:00:00Z").await;
    store.press_pull_at(&me, 2, Some(pressed)).await.unwrap();
    let now = store.now_ms().await.unwrap();
    let due = utc(&pool, "2026-12-26 12:00:00Z").await;
    let taken = store
        .begin_pull(due, now, 2, &[me.account_id])
        .await
        .unwrap()
        .unwrap();
    // "acme" was read before the restart, and its result was saved.
    store
        .save_board(
            taken.id,
            now,
            BoardSave {
                platform: "greenhouse".into(),
                board: "acme".into(),
                tried_at_ms: now,
                result: BoardResult::Read,
                postings: Vec::new(),
                candidates: vec![me.account_id],
                left_out: Vec::new(),
            },
        )
        .await
        .unwrap();

    let boards = [
        board(Platform::Greenhouse, "acme"),
        board(Platform::Greenhouse, "globex"),
    ];
    let (read, calls) = recording(Duration::ZERO, |_, name| Ok(one_engineer(name)));
    let times = PullTimes {
        due_ms: due,
        next_ms: now + 3_600_000,
    };
    assert!(
        pull_at(&store, &boards, &read, &OpenReads::default(), times)
            .await
            .unwrap()
    );
    assert_eq!(called(&calls), ["globex"]);
    assert_eq!(
        store
            .pull_status(me.account_id)
            .await
            .unwrap()
            .last_finished
            .map(|(_, read, all)| (read, all)),
        Some((2, 2))
    );
}

/// "Run now": a search pressed while its last account's titles are removed is closed, not left open.
#[tokio::test]
async fn a_pressed_search_is_closed_when_no_account_has_titles_any_more() {
    let (store, options) = fresh("pull pressed no titles").await;
    let pool = server_pool(options).await;
    let me = candidate(&store).await;
    let pressed = utc(&pool, "2026-12-26 16:00:00Z").await;
    store.press_pull_at(&me, 2, Some(pressed)).await.unwrap();
    assert!(
        store
            .pull_status(me.account_id)
            .await
            .unwrap()
            .running
            .is_some()
    );

    store
        .save_answers(
            &me,
            vec![Change {
                question: "target_titles".into(),
                country: None,
                from: Some(Reply::Answered {
                    values: vec!["Engineer".into()],
                }),
                to: None,
            }],
        )
        .await
        .unwrap();
    let boards = [board(Platform::Greenhouse, "acme")];
    let (read, calls) = recording(Duration::ZERO, |_, name| Ok(one_engineer(name)));
    assert!(
        !check(&store, &boards, &read, &OpenReads::default())
            .await
            .unwrap()
    );
    assert!(called(&calls).is_empty());
    assert_eq!(
        store.pull_status(me.account_id).await.unwrap().running,
        None
    );
}

/// "Run now": a pressed search that no account can use is closed unread, and it marks no account as searched.
#[tokio::test]
async fn a_pressed_search_closed_unread_marks_no_account_searched() {
    let (store, options) = fresh("pull pressed unread").await;
    let pool = server_pool(options).await;
    let me = candidate(&store).await;
    let bob = support::db::account(&store, "bob@example.com", [2; 32]).await;
    save_title(&store, &bob).await;
    // Both accounts' stored answers are ones the rules refuse, so no account can be searched.
    for who in [me.account_id, bob.account_id] {
        sqlx::query(
            "INSERT INTO application_answers (account_id, question, state, answer, saved_at_ms) \
             VALUES ($1, 'not_a_question', 'answered', ARRAY['x'], 1)",
        )
        .bind(who)
        .execute(&pool)
        .await
        .unwrap();
    }
    let pressed = utc(&pool, "2026-12-26 16:00:00Z").await;
    store.press_pull_at(&me, 2, Some(pressed)).await.unwrap();
    assert!(store.pull_status(bob.account_id).await.unwrap().searched);

    let boards = [board(Platform::Greenhouse, "acme")];
    let (read, calls) = recording(Duration::ZERO, |_, name| Ok(one_engineer(name)));
    assert!(
        !check(&store, &boards, &read, &OpenReads::default())
            .await
            .unwrap()
    );
    assert!(called(&calls).is_empty());
    for who in [&me, &bob] {
        let status = store.pull_status(who.account_id).await.unwrap();
        assert_eq!(status.running, None);
        assert!(!status.searched, "no board was read for this account");
        assert_eq!(status.new_jobs, None);
    }
}

/// "Run now": a pressed search is closed once every titled account is left out, and one that is still titled and
/// usable keeps it open. The accounts left out are the ones this pull judged, not a later read of the titled list.
#[tokio::test]
async fn a_pressed_search_is_closed_when_every_titled_account_is_left_out() {
    let (store, options) = fresh("pull pressed left out").await;
    let pool = server_pool(options).await;
    let me = candidate(&store).await;
    let pressed = utc(&pool, "2026-12-26 16:00:00Z").await;
    store.press_pull_at(&me, 2, Some(pressed)).await.unwrap();
    sqlx::query(
        "INSERT INTO application_answers (account_id, question, state, answer, saved_at_ms) \
         VALUES ($1, 'not_a_question', 'answered', ARRAY['x'], 1)",
    )
    .bind(me.account_id)
    .execute(&pool)
    .await
    .unwrap();

    let boards = [board(Platform::Greenhouse, "acme")];
    let (read, calls) = recording(Duration::ZERO, |_, name| Ok(one_engineer(name)));
    assert!(
        !check(&store, &boards, &read, &OpenReads::default())
            .await
            .unwrap()
    );
    assert!(called(&calls).is_empty());
    assert_eq!(
        store.pull_status(me.account_id).await.unwrap().running,
        None
    );
}
