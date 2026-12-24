//! The Claude API adapter: turns the bytes of a PDF résumé into the core's profile types, or a typed error. It is the
//! only code that talks to the Claude API (docs/adr/0044-resume-reading-and-profile.md).
//!
//! One request, with no tools and no Files API: the PDF and then the instruction, with the answer held to a JSON schema.
//! The details it returns are what the model reported; `axoflow_pipeline::profile::read_details` cleans and limits them.
//! The adapter reads no environment variable: the caller gives it the key.

mod error;
mod reply;
mod request;

use std::time::Duration;

use anthropic::Client;
use anthropic::types::beta::messages::BetaStopReason;
use axoflow_pipeline::profile::Details;

pub use error::{Failure, ReadError};
pub use request::{MAX_TOKENS, MODEL};

/// The time for the whole call, the retry included.
pub const CALL_LIMIT: Duration = Duration::from_secs(120);

/// Reads résumés with the Claude API.
#[derive(Clone)]
pub struct ClaudeReader {
    client: Client,
}

impl core::fmt::Debug for ClaudeReader {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("ClaudeReader")
    }
}

impl ClaudeReader {
    /// A reader that calls the API with this key. It reads none of the SDK's environment variables, so none of them
    /// changes where a résumé goes.
    pub fn new(api_key: &str) -> Result<ClaudeReader, ReadError> {
        Client::new(api_key)
            .map(ClaudeReader::with_client)
            .map_err(|_| ReadError::new(Failure::NotSent, None))
    }

    /// A reader on a client that is already built, such as the SDK's mock in a test.
    pub fn with_client(client: Client) -> ClaudeReader {
        ClaudeReader { client }
    }

    /// Reads one PDF. Dropping the future drops the request.
    pub async fn read(&self, pdf: &[u8]) -> Result<Details, ReadError> {
        let call = self
            .client
            .beta()
            .messages()
            .create(request::params(pdf))
            .max_retries(1);
        let message = tokio::time::timeout(CALL_LIMIT, call.send())
            .await
            .map_err(|_| ReadError::new(Failure::TimedOut, None))?
            .map_err(ReadError::from_call)?;
        let request_id = message.request_id().map(str::to_string);
        // Partial or declined output is never shown: only a finished answer is read.
        let failure = match message.stop_reason {
            Some(BetaStopReason::EndTurn) => match message.parse_output::<reply::Answer>() {
                Ok(answer) => return Ok(answer.into_details()),
                Err(_) => Failure::BadReply,
            },
            Some(BetaStopReason::Refusal) => Failure::Declined,
            Some(BetaStopReason::MaxTokens) => Failure::CutOff,
            Some(BetaStopReason::SchemaEnforcementFailed) => Failure::SchemaFailed,
            _ => Failure::Stopped,
        };
        Err(ReadError::new(failure, request_id))
    }
}
