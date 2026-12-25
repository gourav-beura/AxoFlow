//! Each reader fills the employer's ID of a posting (job ingest), so one opening under two addresses is one posting.
#![allow(clippy::expect_used, reason = "a test fails with the message")]

mod support;

use axoflow_feeds::Platform;
use support::{Reply, Server, read_from};

fn ids(platform: Platform, board: &str, body: &'static str) -> Vec<Option<String>> {
    let server = Server::start(move |_| Reply::json(200, body));
    read_from(&server.origin, platform, board)
        .expect("feed reads")
        .postings
        .into_iter()
        .map(|job| job.requisition_id)
        .collect()
}

#[test]
fn greenhouse_lever_and_ashby_give_their_id_as_text() {
    let greenhouse = r#"{"jobs":[
      {"id":4012,"title":"A","absolute_url":"https://boards.greenhouse.io/acme/jobs/4012"},
      {"id":[1],"title":"B","absolute_url":"https://boards.greenhouse.io/acme/jobs/2"}]}"#;
    assert_eq!(
        ids(Platform::Greenhouse, "acme", greenhouse),
        [Some("4012".to_string()), None]
    );
    let lever = r#"[{"id":"ab-12","text":"A","hostedUrl":"https://jobs.lever.co/acme/ab-12"},
      {"id":" ","text":"B","hostedUrl":"https://jobs.lever.co/acme/2"}]"#;
    assert_eq!(
        ids(Platform::Lever, "acme", lever),
        [Some("ab-12".to_string()), None]
    );
    let ashby =
        r#"{"jobs":[{"id":"uuid-1","title":"A","jobUrl":"https://jobs.ashbyhq.com/acme/uuid-1"}]}"#;
    assert_eq!(
        ids(Platform::Ashby, "acme", ashby),
        [Some("uuid-1".to_string())]
    );
}

#[test]
fn workday_takes_the_part_after_the_last_underscore_of_the_path_when_it_has_a_digit() {
    let body = r#"{"jobPostings":[
      {"title":"A","externalPath":"/job/Austin-TX/Senior_Engineer_R-12345"},
      {"title":"B","externalPath":"/job/Remote/Data_Engineer"},
      {"title":"C","externalPath":"/job/Remote/Engineer"}]}"#;
    assert_eq!(
        ids(
            Platform::Workday,
            "acme.wd5.myworkdayjobs.com/Careers",
            body
        ),
        [Some("R-12345".to_string()), None, None]
    );
}
