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
            } => match status {
                401 | 403 => write!(
                    f,
                    "{} refused access to board \"{board}\" (HTTP {status}). The board may be private or closed. Check its careers link.",
                    platform.name()
                ),
                410 => write!(
                    f,
                    "{} no longer has board \"{board}\" (HTTP 410). Check the name in the board's careers link.",
                    platform.name()
                ),
                400..=499 if !matches!(status, 408 | 429) => write!(
                    f,
                    "{} rejected the request for board \"{board}\" (HTTP {status}). Check the board name in its careers link.",
                    platform.name()
                ),
                // A timeout, a rate limit or a server error can pass, so trying again later can help.
                408 | 429 | 500..=599 => write!(
                    f,
                    "{} returned HTTP {status} for board \"{board}\", not the feed. Try again later.",
                    platform.name()
                ),
                _ => write!(
                    f,
                    "{} returned HTTP {status} for board \"{board}\", not the feed. Check the board name in its careers link.",
                    platform.name()
                ),
            },
            Self::Unexpected { platform, board } => write!(
                f,
                "{} sent something other than the expected JSON for board \"{board}\". Check the board name in its careers link. If the name is right, the feed's format may have changed and the reader needs an update.",
                platform.name()
            ),
            Self::Timeout { platform, board } => write!(
                f,
                "{} did not answer for board \"{board}\" within {} seconds. Try again later.",
                platform.name(),
                crate::feed::TIMEOUT.as_secs()
            ),
            Self::Unreachable { platform, board } => match platform {
                // A mistyped host is an unreachable host too, so the board name is checked as well as the network.
                Platform::Workday => write!(
                    f,
                    "could not reach workday for board \"{board}\". Check the network connection, then try again. Check the host and site in the board name, such as acme.wd5.myworkdayjobs.com/Careers."
                ),
                _ => write!(
                    f,
                    "could not reach {} for board \"{board}\". Check the network connection, then try again.",
                    platform.name()
                ),
            },
            Self::InsecureAddress { platform, board } => write!(
                f,
                "{} must be read over HTTPS, so the feed for board \"{board}\" was not read. Check the board's careers link, or try again later.",
                platform.name()
            ),
            Self::TooLarge { platform, board } => write!(
                f,
                "{} sent more than {} MiB for board \"{board}\", so it was not read. This board cannot be read until the size limit in packages/feeds is raised.",
                platform.name(),
                crate::http::MAX_BODY / (1024 * 1024)
            ),
        }
    }
}

impl core::error::Error for FeedError {}
