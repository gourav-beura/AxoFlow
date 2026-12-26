//! Why a résumé was not read. An error holds the kind of failure and the API's request ID, and nothing else: no key, no
//! text from the résumé or the reply, and none of the SDK's own message.

use anthropic::{ApiErrorKind, CallError, ErrorType};

/// The kind of failure.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    /// No answer within the time limit.
    TimedOut,
    /// The API could not be reached.
    Unreachable,
    /// The API refused the call: the key, billing, a rate limit, overload or a fault of its own.
    ApiRefused,
    /// The request could not be made.
    NotSent,
    /// The API rejected the request's content, such as a PDF with a password.
    Rejected,
    /// The model declined to answer.
    Declined,
    /// The answer reached the token limit before it was complete.
    CutOff,
    /// The answer did not match the schema.
    SchemaFailed,
    /// The model stopped for another reason.
    Stopped,
    /// The reply could not be read.
    BadReply,
}

impl Failure {
    /// True when reading could work later with the same file: the service was not there to read it.
    pub fn is_unavailable(self) -> bool {
        matches!(
            self,
            Failure::TimedOut | Failure::Unreachable | Failure::ApiRefused | Failure::NotSent
        )
    }

    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Failure::TimedOut => "no answer in time",
            Failure::Unreachable => "the API could not be reached",
            Failure::ApiRefused => "the API refused the call",
            Failure::NotSent => "the request could not be made",
            Failure::Rejected => "the API rejected the file",
            Failure::Declined => "the model declined",
            Failure::CutOff => "the answer was cut off",
            Failure::SchemaFailed => "the answer did not match the schema",
            Failure::Stopped => "the model stopped early",
            Failure::BadReply => "the reply could not be read",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReadError {
    pub failure: Failure,
    pub request_id: Option<String>,
}

impl ReadError {
    pub fn new(failure: Failure, request_id: Option<String>) -> ReadError {
        ReadError {
            failure,
            request_id,
        }
    }

    pub(crate) fn from_call(error: CallError) -> ReadError {
        match error {
            CallError::Api(api) => {
                // The API reports an empty credit balance as an invalid request, so its words are the only sign.
                let billing = api.error_type() == Some(&ErrorType::Billing)
                    || api
                        .message()
                        .is_some_and(|text| text.contains("credit balance"));
                let about_content = matches!(
                    api.kind(),
                    ApiErrorKind::BadRequest
                        | ApiErrorKind::ContentTooLarge
                        | ApiErrorKind::UnprocessableEntity
                );
                let failure = if about_content && !billing {
                    Failure::Rejected
                } else {
                    Failure::ApiRefused
                };
                ReadError::new(failure, api.request_id().map(str::to_string))
            }
            CallError::Timeout(_) => ReadError::new(Failure::TimedOut, None),
            CallError::Connection(_) => ReadError::new(Failure::Unreachable, None),
            CallError::Decode(_) => ReadError::new(Failure::BadReply, None),
            _ => ReadError::new(Failure::NotSent, None),
        }
    }
}

impl core::fmt::Display for ReadError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str(self.failure.as_str())?;
        match &self.request_id {
            Some(id) => write!(f, " (request {})", id.escape_debug()),
            None => Ok(()),
        }
    }
}

impl core::error::Error for ReadError {}
