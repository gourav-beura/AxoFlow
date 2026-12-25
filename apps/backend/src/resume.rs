//! What reads a résumé. The routes call `ResumeParser`; the Claude API adapter is one implementation and the tests'
//! fake is the other. The trait is here and not in the core, because the core never calls it.

use std::future::Future;

use axoflow_pipeline::model_call::ModelCall;
use axoflow_pipeline::profile::Details;
use axoflow_resume::{ClaudeReader, ReadError};

/// Reads one PDF into the details it states, as reported and not yet cleaned, with the record of the call it made.
pub trait ResumeParser: Send + Sync + 'static {
    fn read(
        &self,
        pdf: Vec<u8>,
    ) -> impl Future<Output = (Result<Details, ReadError>, ModelCall)> + Send;
}

impl ResumeParser for ClaudeReader {
    async fn read(&self, pdf: Vec<u8>) -> (Result<Details, ReadError>, ModelCall) {
        ClaudeReader::read(self, &pdf).await
    }
}

/// The line written to stderr for a failed reading: the kind of failure and the API's request ID, and nothing else.
pub fn failure_line(error: &ReadError) -> String {
    format!("dashboard: reading a résumé failed: {error}")
}
