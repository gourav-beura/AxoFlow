//! Ashby: `GET /posting-api/job-board/{board}`, an object with a `jobs` array.

use axoflow_pipeline::Job;
use serde::Deserialize;
use serde_json::Value;

use crate::dates;
use crate::error::FeedError;
use crate::feed::{Collect, Feed, id_text, usable, web_link};
use crate::http::Client;
use crate::platform::{Platform, encode, segment};

const DEFAULT_ORIGIN: &str = "https://api.ashbyhq.com";

#[derive(Deserialize)]
struct Envelope {
    jobs: Vec<Value>,
}

/// A field of the wrong type reads as none (see `feed::lenient`), so it does not fail the posting.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Posting {
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    id: Option<Value>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    title: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    job_url: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    location: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    description_plain: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    published_at: Option<String>,
}

pub(crate) fn read(client: &Client, board: &str) -> Result<Feed, FeedError> {
    let name = segment(Platform::Ashby, board)?;
    let path = format!("/posting-api/job-board/{}", encode(&name));
    let text = client.get(Platform::Ashby, board, DEFAULT_ORIGIN, &path)?;
    let envelope: Envelope = serde_json::from_str(&text).map_err(|_| unexpected(board))?;
    let mut collect = Collect::default();
    for item in &envelope.jobs {
        let job = Posting::deserialize(item)
            .ok()
            .and_then(|posting| posting.into_job(&name));
        collect.push(job);
    }
    Ok(collect.finish(false))
}

impl Posting {
    fn into_job(self, company: &str) -> Option<Job> {
        Some(Job {
            title: usable(self.title)?,
            company: company.to_string(),
            requisition_id: id_text(self.id),
            url: web_link(self.job_url)?,
            location: usable(self.location),
            description: usable(self.description_plain),
            posted_at: self.published_at.as_deref().and_then(dates::from_rfc3339),
            ..Job::default()
        })
    }
}

fn unexpected(board: &str) -> FeedError {
    FeedError::Unexpected {
        platform: Platform::Ashby,
        board: board.to_string(),
    }
}
