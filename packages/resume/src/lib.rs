//! The Claude API adapter: turns the bytes of a PDF résumé into the core's profile types, or a typed error, scores
//! jobs against a profile in Message Batches (`score`, docs/adr/0058-match-scores.md), and writes and reviews cover
//! letters (`letter` and `review`, docs/adr/0061-writer-and-reviewer.md), and reads, writes, checks and approves a
//! filled form (`form`, docs/adr/0064-fill-the-whole-form.md). It is the only code that talks
//! to the Claude API (docs/adr/0044-resume-reading-and-profile.md).
//!
//! One request, with no tools and no Files API: the PDF and then the instruction, with the answer held to a JSON schema.
//! The details it returns are what the model reported; `axoflow_pipeline::profile::read_details` cleans and limits them.
//! The adapter reads no environment variable: the caller gives it the key.

mod error;
mod form;
mod letter;
mod redact;
mod reply;
mod request;
mod review;
mod score;
mod trace;

use std::time::Duration;

use anthropic::Client;
use anthropic::types::beta::messages::BetaStopReason;
use axoflow_pipeline::model_call::{ModelCall, Outcome};
use axoflow_pipeline::profile::Details;

pub use error::{Failure, ReadError};
pub use form::{
    AnswerEntry, ApproveEntry, CheckEntry, FORM_INSTRUCTION_VERSION, FormCall, FormRequest,
    MeaningEntry, ReadEntry, ReadSource, SentField, form_block, form_bytes, form_record,
};
pub use letter::{
    CallEnd, CallFailure, ClaudeLetters, LETTER_CALL_LIMIT, LetterCall, WRITER_INSTRUCTION_VERSION,
    WRITER_MODEL, WriterRequest, earlier_block, letter_candidate, profile_block, recorded_findings,
    recorded_letter, writer_bytes, writer_record,
};
pub use request::{MAX_TOKENS, MODEL};
pub use review::{
    REVIEWER_INSTRUCTION_VERSION, REVIEWER_MODEL, ReviewRequest, letter_block, review_bytes,
    review_record,
};
pub use score::{
    BatchError, BatchState, ClaudeScorer, SCORE_INSTRUCTION_VERSION, SCORE_MAX_TOKENS, SCORE_MODEL,
    ScoreAnswer, ScoreLine, ScoreRequest, candidate_block, custom_id, request_bytes, scored_call,
    scored_output, sent_candidate,
};
pub use trace::started_call;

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

    /// Reads one PDF, and returns the record of the call with the result. Dropping the future drops the request.
    pub async fn read(&self, pdf: &[u8]) -> (Result<Details, ReadError>, ModelCall) {
        let mut record = started_call(pdf.len());
        let result = self.ask(pdf, &mut record).await;
        record.outcome = match &result {
            Ok(_) => Outcome::Ok,
            Err(error) => Outcome::Error(error.failure.as_str()),
        };
        if record.request_id.is_none() {
            record.request_id = result.as_ref().err().and_then(|e| e.request_id.clone());
        }
        (result, record)
    }

    async fn ask(&self, pdf: &[u8], record: &mut ModelCall) -> Result<Details, ReadError> {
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
        trace::note_reply(record, &message);
        // Partial or declined output is never shown: only a finished answer is read.
        let failure = match message.stop_reason {
            Some(BetaStopReason::EndTurn) => match message.parse_output::<reply::Answer>() {
                Ok(answer) => {
                    let details = answer.into_details();
                    record.output = trace::redacted(&details);
                    return Ok(details);
                }
                Err(_) => Failure::BadReply,
            },
            Some(BetaStopReason::Refusal) => Failure::Declined,
            Some(BetaStopReason::MaxTokens) => Failure::CutOff,
            Some(BetaStopReason::SchemaEnforcementFailed) => Failure::SchemaFailed,
            _ => Failure::Stopped,
        };
        record.output = Some(trace::length_only(&message));
        Err(ReadError::new(failure, record.request_id.clone()))
    }
}
