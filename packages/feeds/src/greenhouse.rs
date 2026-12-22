//! Greenhouse: `GET /v1/boards/{board}/jobs?content=true`, an object with a `jobs` array.

use axoflow_pipeline::Job;
use serde::Deserialize;
use serde_json::Value;

use crate::dates;
use crate::error::FeedError;
use crate::feed::{Collect, Feed, usable};
use crate::http::Client;
use crate::platform::{Platform, encode, segment};

const DEFAULT_ORIGIN: &str = "https://boards-api.greenhouse.io";

#[derive(Deserialize)]
struct Envelope {
    jobs: Vec<Value>,
}

#[derive(Deserialize)]
struct Posting {
    title: Option<String>,
    absolute_url: Option<String>,
    location: Option<Named>,
    content: Option<String>,
    first_published: Option<String>,
}

#[derive(Deserialize)]
struct Named {
    name: Option<String>,
}

pub(crate) fn read(client: &Client, board: &str, _now_ms: f64) -> Result<Feed, FeedError> {
    let name = segment(Platform::Greenhouse, board)?;
    let path = format!("/v1/boards/{}/jobs?content=true", encode(&name));
    let text = client.get(Platform::Greenhouse, board, DEFAULT_ORIGIN, &path)?;
    let envelope: Envelope = serde_json::from_str(&text).map_err(|_| unexpected(board))?;
    let mut collect = Collect::default();
    for item in &envelope.jobs {
        let job = Posting::deserialize(item)
            .ok()
            .and_then(|posting| posting.into_job(board));
        collect.push(job);
    }
    Ok(collect.finish(false))
}

impl Posting {
    fn into_job(self, company: &str) -> Option<Job> {
        Some(Job {
            title: usable(self.title)?,
            company: company.to_string(),
            url: usable(self.absolute_url)?,
            location: self.location.and_then(|named| usable(named.name)),
            description: usable(self.content),
            posted_at: self
                .first_published
                .as_deref()
                .and_then(dates::from_rfc3339),
            ..Job::default()
        })
    }
}

fn unexpected(board: &str) -> FeedError {
    FeedError::Unexpected {
        platform: Platform::Greenhouse,
        board: board.to_string(),
    }
}
