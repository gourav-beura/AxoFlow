//! The pull of the company boards, three times a day (docs/adr/0051-job-ingest.md): when one is due, it reads each
//! board of the list, judges every posting for each candidate who has saved job titles, and saves what matches. It
//! runs beside the lease sweep. The rules that decide a match are the core's; the reads are the feeds adapter's, passed
//! in, so a test never reaches a real board.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;
use std::time::Duration;

use axoflow_db::{
    BoardResult, BoardSave, Error, LeftOut, PullTimes, SeenPosting, StartedPull, Store,
};
use axoflow_feeds::{Feed, FeedError, Platform};
use axoflow_pipeline::matching::{Judgement, Wanted, wanted};
use axoflow_pipeline::{Job, Locations, cut_places, html_to_text, wanted_first};
use axoflow_reporting::{Fault, Reporter};
use tokio::sync::{Mutex, OwnedRwLockReadGuard, RwLock, oneshot};
use tokio::task::JoinSet;

/// How often the backend looks for a due pull. A first saved title waits this long at most.
pub const CHECK_EVERY: Duration = Duration::from_secs(30);

/// The wait between two boards of Greenhouse, Lever or Ashby.
pub const BOARD_PAUSE: Duration = Duration::from_millis(500);

/// The most Workday sites read at once.
pub const WORKDAY_AT_ONCE: usize = 4;

/// The source a pulled posting carries.
pub const PULLED_SOURCE: &str = "company board";

/// The company boards, from the seed file, built into the program.
const SEED: &str = include_str!("../../../packages/db/seed/job-boards.csv");

/// The longest location the database takes, in characters.
const MAX_LOCATION_CHARS: usize = 500;

/// Reads one board: the platform, the board's name in the list, the time of the read in epoch milliseconds, and which
/// postings are worth reading the details of.
pub type ReadFeed = Arc<
    dyn Fn(Platform, &str, f64, &dyn Fn(&Job) -> bool) -> Result<Feed, FeedError> + Send + Sync,
>;

/// The reader of the real job boards.
pub fn live_reader() -> ReadFeed {
    Arc::new(axoflow_feeds::read_feed)
}

/// The feed reads that have begun and not ended, over every pull of one server. A read runs on its own thread, which
/// goes on when its pull is stopped by a fault. The pull that is tried next waits here for those reads to end, so a
/// platform never gets more requests at once than was decided.
#[derive(Debug, Clone, Default)]
pub struct OpenReads(Arc<RwLock<()>>);

impl OpenReads {
    /// Counts one read as open until the value returned is dropped.
    async fn begin(&self) -> OwnedRwLockReadGuard<()> {
        Arc::clone(&self.0).read_owned().await
    }

    /// Waits until no read is open.
    async fn ended(&self) {
        drop(self.0.write().await);
    }
}

/// One board of the list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Board {
    pub platform: Platform,
    pub board: String,
}

impl Board {
    /// The company a Workday site belongs to: the first label of its host.
    fn tenant(&self) -> String {
        let host = self.board.split('/').next().unwrap_or_default();
        host.split('.')
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase()
    }
}

/// The boards of the seed file. A board written again in another letter case is the same board, and the first spelling
/// is used.
pub fn seed_boards() -> Vec<Board> {
    boards_of(SEED)
}

/// The boards of a `platform,board,careers_url` file with a header line.
pub fn boards_of(csv: &str) -> Vec<Board> {
    let mut seen = HashSet::new();
    csv.lines()
        .skip(1)
        .filter_map(|line| {
            let mut fields = line.split(',');
            let platform = Platform::from_name(fields.next()?.trim())?;
            let board = fields.next()?.trim();
            let new = !board.is_empty() && seen.insert((platform.name(), board.to_lowercase()));
            new.then(|| Board {
                platform,
                board: board.to_string(),
            })
        })
        .collect()
}

/// Looks for a due pull once per `every`, until the task is stopped. A pull that cannot go on is tried again at the
/// next look.
pub async fn run(
    store: Store,
    boards: Vec<Board>,
    read: ReadFeed,
    every: Duration,
    reporter: Reporter,
) {
    let open = OpenReads::default();
    loop {
        if let Err(error) = check(&store, &boards, &read, &open).await {
            eprintln!("pull: stopped, and will be tried again: {error}");
            reporter.error(Fault::JobPull);
        }
        tokio::time::sleep(every).await;
    }
}

/// Runs the pull that is due, if there is one and a candidate has saved job titles. Returns whether one ran. `open`
/// is the same value at every call of one server.
pub async fn check(
    store: &Store,
    boards: &[Board],
    read: &ReadFeed,
    open: &OpenReads,
) -> Result<bool, Error> {
    let times = store.pull_times(store.now_ms().await?).await?;
    pull_at(store, boards, read, open, times).await
}

/// Runs the pull of the time `times.due_ms`, unless it has finished or no candidate has saved job titles. It takes no
/// new board once the database clock reaches `times.next_ms`, and is then closed. Returns whether it ran.
pub async fn pull_at(
    store: &Store,
    boards: &[Board],
    read: &ReadFeed,
    open: &OpenReads,
    times: PullTimes,
) -> Result<bool, Error> {
    // The titled accounts are read once, so the ones left out are exactly the ones judged here.
    let titled = store.candidates().await?;
    let (candidates, left_out) = wanted_by_account(store, &titled).await?;
    if candidates.is_empty() {
        // No account can be searched, so a search that waits to go on is closed rather than left open. A title saved
        // after `titled` was read is not one of the left-out accounts, so it keeps the search open.
        store
            .close_open_pulls(store.now_ms().await?, &left_out)
            .await?;
        return Ok(false);
    }
    let now = store.now_ms().await?;
    let ids: Vec<i64> = candidates.iter().map(|(id, _)| *id).collect();
    let total = i32::try_from(boards.len()).unwrap_or(i32::MAX);
    let Some(pull) = store.begin_pull(times.due_ms, now, total, &ids).await? else {
        return Ok(false);
    };
    let shared = Arc::new(Pull {
        store: store.clone(),
        id: pull.id,
        until_ms: times.next_ms,
        candidates: Arc::new(candidates),
        read: Arc::clone(read),
        open: open.clone(),
        saving: Mutex::new(()),
    });
    read_boards(shared, pull, boards).await?;
    store.finish_pull(pull.id, store.now_ms().await?).await?;
    Ok(true)
}

/// What each titled account is looking for. The accounts the rules leave out are returned as the second list: one with no
/// title in its answers, or one whose stored answers or profile the rules refuse. Only the account's ID is logged.
async fn wanted_by_account(
    store: &Store,
    titled: &[i64],
) -> Result<(Vec<(i64, Wanted)>, Vec<i64>), Error> {
    let mut all = Vec::new();
    let mut left_out = Vec::new();
    for &account in titled {
        let read = async {
            let answers = store.answers(account).await?;
            let profile = store.profile(account).await?;
            Ok::<_, Error>(wanted(
                answers.iter().map(|answer| (&answer.key, &answer.reply)),
                profile.as_ref().map(|profile| &profile.details),
            ))
        };
        match read.await {
            Ok(Some(found)) => all.push((account, found)),
            Ok(None) => left_out.push(account),
            Err(Error::StoredAnswers | Error::StoredProfile) => {
                eprintln!(
                    "pull: left out account {account}: its stored answers or profile are not ones the rules accept"
                );
                left_out.push(account);
            }
            Err(error) => return Err(error),
        }
    }
    Ok((all, left_out))
}

/// Boards read one after the other, with a pause between them.
struct Lane {
    boards: Vec<Board>,
    pause: Duration,
    /// Whether a refusal for too many requests ends the lane: true for a platform that serves every company from one
    /// address, false for one Workday company, where only the refusing site stops.
    stops_when_limited: bool,
}

/// What every lane of one pull shares.
struct Pull {
    store: Store,
    id: i64,
    until_ms: i64,
    candidates: Arc<Vec<(i64, Wanted)>>,
    read: ReadFeed,
    open: OpenReads,
    /// Saves run one at a time.
    saving: Mutex<()>,
}

/// Reads the boards this pull has not tried yet, those tried longest ago first.
async fn read_boards(shared: Arc<Pull>, pull: StartedPull, boards: &[Board]) -> Result<(), Error> {
    // A pull that a fault stopped can have left reads open. Their results are not saved, so those boards are read
    // again here, and not before the earlier read of each has ended.
    shared.open.ended().await;
    let tries = shared.store.board_tries().await?;
    let mut tried: HashMap<(&str, &str), i64> = HashMap::new();
    let mut limited: HashSet<&str> = HashSet::new();
    for last in &tries {
        tried.insert((&last.platform, &last.board), last.tried_at_ms);
        if last.tried_at_ms >= pull.scheduled_at_ms && last.result == BoardResult::RateLimited {
            limited.insert(&last.platform);
        }
    }
    let last_try = |board: &Board| {
        tried
            .get(&(board.platform.name(), board.board.as_str()))
            .copied()
    };
    let mut due: Vec<&Board> = boards
        .iter()
        .filter(|board| last_try(board).is_none_or(|at| at < pull.scheduled_at_ms))
        .filter(|board| {
            board.platform == Platform::Workday || !limited.contains(board.platform.name())
        })
        .collect();
    due.sort_by_key(|board| last_try(board));

    let mut running = JoinSet::new();
    for platform in [Platform::Greenhouse, Platform::Lever, Platform::Ashby] {
        let lane = Lane {
            boards: due
                .iter()
                .filter(|board| board.platform == platform)
                .map(|board| (*board).clone())
                .collect(),
            pause: BOARD_PAUSE,
            stops_when_limited: true,
        };
        running.spawn(read_lane(Arc::clone(&shared), lane));
    }

    // One lane for each Workday company, so a company gets one request at a time; a few of them run at once.
    let mut companies: Vec<(String, Vec<Board>)> = Vec::new();
    for board in due
        .iter()
        .filter(|board| board.platform == Platform::Workday)
    {
        let tenant = board.tenant();
        match companies.iter_mut().find(|(known, _)| *known == tenant) {
            Some((_, sites)) => sites.push((*board).clone()),
            None => companies.push((tenant, vec![(*board).clone()])),
        }
    }
    let waiting: Arc<Mutex<VecDeque<Vec<Board>>>> = Arc::new(Mutex::new(
        companies.into_iter().map(|(_, sites)| sites).collect(),
    ));
    for _ in 0..WORKDAY_AT_ONCE {
        let shared = Arc::clone(&shared);
        let waiting = Arc::clone(&waiting);
        running.spawn(async move {
            loop {
                let next = waiting.lock().await.pop_front();
                let Some(boards) = next else {
                    return Ok(());
                };
                let lane = Lane {
                    boards,
                    pause: Duration::ZERO,
                    stops_when_limited: false,
                };
                read_lane(Arc::clone(&shared), lane).await?;
            }
        });
    }

    // A failed save ends the whole pull: dropping the set stops the other lanes.
    while let Some(ended) = running.join_next().await {
        match ended {
            Ok(result) => result?,
            Err(_) => eprintln!("pull: a board reader stopped unexpectedly"),
        }
    }
    Ok(())
}

async fn read_lane(pull: Arc<Pull>, lane: Lane) -> Result<(), Error> {
    for (index, board) in lane.boards.iter().enumerate() {
        if index > 0 {
            tokio::time::sleep(lane.pause).await;
        }
        let now = pull.store.now_ms().await?;
        // The next pull is due: this one takes no more boards.
        if now >= pull.until_ms {
            break;
        }
        let save = read_board(&pull, board, now).await;
        let limited = save.result == BoardResult::RateLimited;
        save_one(&pull, save).await?;
        if limited && lane.stops_when_limited {
            break;
        }
    }
    Ok(())
}

async fn save_one(pull: &Pull, save: BoardSave) -> Result<(), Error> {
    let _one_at_a_time = pull.saving.lock().await;
    let failed = BoardSave {
        platform: save.platform.clone(),
        board: save.board.clone(),
        tried_at_ms: save.tried_at_ms,
        result: BoardResult::Failed,
        postings: Vec::new(),
        candidates: Vec::new(),
        left_out: Vec::new(),
    };
    let now = pull.store.now_ms().await?;
    if let Err(error) = pull.store.save_board(pull.id, now, save).await {
        eprintln!(
            "pull: {} {}: could not be saved: {error}",
            failed.platform, failed.board
        );
        // Recorded as failed, so one board cannot hold the pull back. This fails too when the database is away.
        pull.store.save_board(pull.id, now, failed).await?;
    }
    Ok(())
}

/// Reads and judges one board on its own thread. The thread is not one the runtime waits for, so a stop signal does
/// not wait for a slow board. The read counts as open until the thread ends.
async fn read_board(pull: &Pull, board: &Board, now_ms: i64) -> BoardSave {
    let (send, receive) = oneshot::channel();
    let read = Arc::clone(&pull.read);
    let candidates = Arc::clone(&pull.candidates);
    let one = board.clone();
    let open = pull.open.begin().await;
    let started = std::thread::Builder::new()
        .name("pull".to_string())
        .spawn(move || {
            // Details are asked for only when the posting, with what the list says, matches somebody.
            let wants = |job: &Job| {
                candidates.iter().any(|(_, wanted)| {
                    matches!(wanted.judge(job, now_ms as f64), Judgement::Match { .. })
                })
            };
            let result = read(one.platform, &one.board, now_ms as f64, &wants);
            // The pull was stopped when nobody receives.
            let _ = send.send(judge(&one, result, &candidates, now_ms));
            drop(open);
        });
    let saved = match started {
        Ok(_) => receive.await.ok(),
        Err(_) => None,
    };
    saved.unwrap_or_else(|| {
        eprintln!(
            "pull: {} {}: the read stopped unexpectedly",
            board.platform.name(),
            board.board
        );
        empty_save(board, now_ms, BoardResult::Failed)
    })
}

fn empty_save(board: &Board, tried_at_ms: i64, result: BoardResult) -> BoardSave {
    BoardSave {
        platform: board.platform.name().to_string(),
        board: board.board.clone(),
        tried_at_ms,
        result,
        postings: Vec::new(),
        candidates: Vec::new(),
        left_out: Vec::new(),
    }
}

/// Judges what a board sent for each candidate. `now_ms` is when the read began.
fn judge(
    board: &Board,
    result: Result<Feed, FeedError>,
    candidates: &[(i64, Wanted)],
    now_ms: i64,
) -> BoardSave {
    let feed = match result {
        Ok(feed) => feed,
        Err(error) => {
            eprintln!("pull: {} {}: {error}", board.platform.name(), board.board);
            return empty_save(board, now_ms, failure(&error));
        }
    };
    let result = if feed.truncated {
        BoardResult::CutShort
    } else if feed.postings.is_empty() {
        BoardResult::Empty
    } else {
        BoardResult::Read
    };
    let mut save = empty_save(board, now_ms, result);
    save.candidates = candidates.iter().map(|(id, _)| *id).collect();
    save.left_out = candidates
        .iter()
        .map(|(id, _)| LeftOut {
            account_id: *id,
            by_location: 0,
            by_other: 0,
        })
        .collect();
    let places: Vec<&Locations> = candidates
        .iter()
        .filter_map(|(_, wanted)| wanted.places())
        .collect();
    for mut job in feed.postings {
        job.description = job.description.map(|text| html_to_text(&text));
        let mut matches = Vec::new();
        for ((id, wanted), left) in candidates.iter().zip(&mut save.left_out) {
            match wanted.judge(&job, now_ms as f64) {
                Judgement::Match { reason } => matches.push((*id, reason)),
                Judgement::LeftOutByLocation => left.by_location += 1,
                Judgement::LeftOutByOther => left.by_other += 1,
                Judgement::OtherTitle => {}
            }
        }
        // Judged on every place above. What is saved starts with the places somebody wants, so a cut keeps them.
        job.location = job
            .location
            .map(|location| cut_places(&wanted_first(&location, &places), MAX_LOCATION_CHARS));
        save.postings.push(SeenPosting {
            posting: posting(board.platform, job),
            matches,
        });
    }
    save
}

fn posting(platform: Platform, job: Job) -> axoflow_db::Posting {
    axoflow_db::Posting {
        platform: platform.name().to_string(),
        source: PULLED_SOURCE.to_string(),
        requisition_id: job.requisition_id,
        company: Some(job.company),
        title: Some(job.title),
        url: job.url,
        location: job.location,
        description: job.description,
        posted_at: job.posted_at,
        salary: job.salary,
    }
}

fn failure(error: &FeedError) -> BoardResult {
    match error {
        FeedError::NotFound { .. } => BoardResult::NotFound,
        FeedError::Status { status: 429, .. } => BoardResult::RateLimited,
        FeedError::Timeout { .. } => BoardResult::Timeout,
        FeedError::Unreachable { .. } => BoardResult::Unreachable,
        FeedError::Unexpected { .. } => BoardResult::Unexpected,
        FeedError::InvalidBoard { .. }
        | FeedError::Status { .. }
        | FeedError::TooLarge { .. }
        | FeedError::InsecureAddress { .. } => BoardResult::Failed,
    }
}
