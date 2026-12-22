//! The HTTP edge: one blocking client for the four feeds. Real feeds are read over HTTPS only, and a redirect to
//! plain HTTP is refused too. The one exception is a loopback address, which only the tests use.

use std::time::Duration;

use ureq::Agent;

use crate::error::FeedError;
use crate::platform::Platform;

/// The most a reply may hold after decompression: 100 MiB.
pub(crate) const MAX_BODY: u64 = 100 * 1024 * 1024;

pub(crate) struct Client {
    agent: Agent,
    /// Replaces each platform's default address. Only the tests set it, and only to a loopback HTTP address.
    origin: Option<String>,
}

impl Client {
    pub(crate) fn new(origin: Option<&str>, timeout: Duration) -> Self {
        // A loopback origin is a test server, so its redirects are returned, not followed: a redirect to another
        // address must not be followed. Real feeds keep the default, and ureq follows redirects only over HTTPS.
        let test_origin = origin.is_some_and(is_loopback_http);
        let config = Agent::config_builder()
            .timeout_global(Some(timeout))
            .https_only(!test_origin)
            .max_redirects(if test_origin { 0 } else { 10 })
            .http_status_as_error(false)
            .build();
        Self {
            agent: Agent::new_with_config(config),
            origin: origin.map(str::to_string),
        }
    }

    /// The full address of `path`, on the override when one is set, otherwise on `default_origin`.
    fn url(&self, default_origin: &str, path: &str) -> String {
        format!("{}{path}", self.origin.as_deref().unwrap_or(default_origin))
    }

    /// A GET request. Returns the reply body.
    pub(crate) fn get(
        &self,
        platform: Platform,
        board: &str,
        default_origin: &str,
        path: &str,
    ) -> Result<String, FeedError> {
        let url = self.url(default_origin, path);
        let result = self
            .agent
            .get(&url)
            .header("Accept", "application/json")
            .call();
        read(platform, board, result)
    }

    /// A POST request with a JSON body. Returns the reply body.
    pub(crate) fn post_json(
        &self,
        platform: Platform,
        board: &str,
        default_origin: &str,
        path: &str,
        body: &str,
    ) -> Result<String, FeedError> {
        let url = self.url(default_origin, path);
        let result = self
            .agent
            .post(&url)
            .header("Accept", "application/json")
            .header("Content-Type", "application/json")
            .send(body);
        read(platform, board, result)
    }
}

/// True for `http://127.0.0.1:<port>` and `http://localhost:<port>` and nothing else. The address is read up to its
/// first `/`, so a `user@host` part or a port that is not digits fails the check.
pub(crate) fn is_loopback_http(origin: &str) -> bool {
    let Some(rest) = origin.strip_prefix("http://") else {
        return false;
    };
    let authority = rest.split('/').next().unwrap_or_default();
    let Some((host, port)) = authority.rsplit_once(':') else {
        return false;
    };
    (host == "127.0.0.1" || host == "localhost")
        && !port.is_empty()
        && port.bytes().all(|b| b.is_ascii_digit())
}

/// Turns a response into its body. A 404 and any other error status are told apart, and so is a body that is too
/// large or a request that timed out.
fn read(
    platform: Platform,
    board: &str,
    result: Result<ureq::http::Response<ureq::Body>, ureq::Error>,
) -> Result<String, FeedError> {
    let mut response = result.map_err(|error| transport(platform, board, &error))?;
    let status = response.status().as_u16();
    let owned = || board.to_string();
    if status == 404 {
        return Err(FeedError::NotFound {
            platform,
            board: owned(),
        });
    }
    if !(200..300).contains(&status) {
        return Err(FeedError::Status {
            platform,
            board: owned(),
            status,
        });
    }
    response
        .body_mut()
        .with_config()
        .limit(MAX_BODY)
        .read_to_string()
        .map_err(|error| body_error(platform, board, &error))
}

/// A reply whose body cannot be read. A body that is not UTF-8 is a reply that is not the feed, not a network fault.
fn body_error(platform: Platform, board: &str, error: &ureq::Error) -> FeedError {
    match error {
        ureq::Error::Io(io) if io.kind() == std::io::ErrorKind::InvalidData => {
            FeedError::Unexpected {
                platform,
                board: board.to_string(),
            }
        }
        _ => transport(platform, board, error),
    }
}

fn transport(platform: Platform, board: &str, error: &ureq::Error) -> FeedError {
    let board = board.to_string();
    match error {
        ureq::Error::Timeout(_) => FeedError::Timeout { platform, board },
        ureq::Error::BodyExceedsLimit(_) => FeedError::TooLarge { platform, board },
        _ => FeedError::Unreachable { platform, board },
    }
}
