use core::fmt;

use crate::platform::Platform;

/// Why a feed could not be read. Each case is a value calling code can match on. `Display` gives the message
/// a person reads, and it names the platform and the board.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FeedError {
    /// The board name is refused before any request is sent.
    InvalidBoard { platform: Platform, board: String },
    /// The board answered 404.
    NotFound { platform: Platform, board: String },
    /// The board answered with another error status.
    Status {
        platform: Platform,
        board: String,
        status: u16,
    },
    /// The reply is not the JSON the feed is known to send.
    Unexpected { platform: Platform, board: String },
    /// The board did not answer within the time limit.
    Timeout { platform: Platform, board: String },
    /// The host could not be reached, or the connection was refused or broke.
    Unreachable { platform: Platform, board: String },
    /// The reply is larger than the limit after decompression.
    TooLarge { platform: Platform, board: String },
    /// The address is plain HTTP and not a loopback address, so the feed is not read.
    InsecureAddress { platform: Platform, board: String },
}

impl FeedError {
    /// The platform the error came from.
    pub fn platform(&self) -> Platform {
        match self {
            Self::InvalidBoard { platform, .. }
            | Self::NotFound { platform, .. }
            | Self::Status { platform, .. }
            | Self::Unexpected { platform, .. }
            | Self::Timeout { platform, .. }
            | Self::Unreachable { platform, .. }
            | Self::TooLarge { platform, .. }
            | Self::InsecureAddress { platform, .. } => *platform,
        }
    }
}

impl fmt::Display for FeedError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidBoard { platform, board } => write!(
                f,
                "{} board \"{board}\" is not valid. {}",
                platform.name(),
                platform.board_hint()
            ),
            Self::NotFound { platform, board } => write!(
                f,
                "{} has no board named \"{board}\" (HTTP 404). Check the name in the board's careers link.",
                platform.name()
            ),
            Self::Status {
                platform,
                board,
                status,
            } => write!(
                f,
                "{} returned HTTP {status} for board \"{board}\", not the feed. Try again later.",
                platform.name()
            ),
            Self::Unexpected { platform, board } => write!(
                f,
                "{} sent something other than the expected JSON for board \"{board}\". The feed's format may have changed.",
                platform.name()
            ),
            Self::Timeout { platform, board } => write!(
                f,
                "{} did not answer for board \"{board}\" within {} seconds. Try again later.",
                platform.name(),
                crate::feed::TIMEOUT.as_secs()
            ),
            Self::Unreachable { platform, board } => write!(
                f,
                "could not reach {} for board \"{board}\". Check the network connection, then try again.",
                platform.name()
            ),
            Self::InsecureAddress { platform, board } => write!(
                f,
                "{} must be read over HTTPS, so the feed for board \"{board}\" was not read.",
                platform.name()
            ),
            Self::TooLarge { platform, board } => write!(
                f,
                "{} sent more than {} MiB for board \"{board}\", so it was not read.",
                platform.name(),
                crate::http::MAX_BODY / (1024 * 1024)
            ),
        }
    }
}

impl core::error::Error for FeedError {}
