//! The four platforms, and the board names each one takes. A board name is checked here, before any request, and
//! is percent-encoded once when it goes into a URL.

use crate::error::FeedError;

/// A company job feed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    Greenhouse,
    Lever,
    Ashby,
    Workday,
}

impl Platform {
    /// Reads a platform name as the command line writes it.
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "greenhouse" => Some(Self::Greenhouse),
            "lever" => Some(Self::Lever),
            "ashby" => Some(Self::Ashby),
            "workday" => Some(Self::Workday),
            _ => None,
        }
    }

    /// The name a person types and reads.
    pub fn name(self) -> &'static str {
        match self {
            Self::Greenhouse => "greenhouse",
            Self::Lever => "lever",
            Self::Ashby => "ashby",
            Self::Workday => "workday",
        }
    }

    /// What a valid board name looks like, for the error message.
    pub(crate) fn board_hint(self) -> &'static str {
        match self {
            Self::Greenhouse => {
                "Use the board name from its careers link, such as acme for boards.greenhouse.io/acme."
            }
            Self::Lever => {
                "Use the board name from its careers link, such as acme for jobs.lever.co/acme."
            }
            Self::Ashby => {
                "Use the board name from its careers link, such as acme for jobs.ashbyhq.com/acme."
            }
            Self::Workday => {
                "Use the form <host>/<site>, such as acme.wd5.myworkdayjobs.com/Careers."
            }
        }
    }
}

/// A Workday board, read from `<host>/<site>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Workday {
    /// The host, such as `acme.wd5.myworkdayjobs.com`.
    pub host: String,
    /// The first label of the host, such as `acme`. The API path uses it.
    pub tenant: String,
    /// The site name, decoded, such as `Careers`.
    pub site: String,
}

/// Checks a board name that is one path segment (Greenhouse, Lever, Ashby) and returns it decoded.
/// A name already encoded in the company list, such as `edison%20scientific`, decodes to `edison scientific`.
pub(crate) fn segment(platform: Platform, board: &str) -> Result<String, FeedError> {
    let invalid = || FeedError::InvalidBoard {
        platform,
        board: board.to_string(),
    };
    let decoded = decode(board).ok_or_else(invalid)?;
    if !valid_segment(&decoded) {
        return Err(invalid());
    }
    Ok(decoded)
}

/// Checks a Workday board, `<host>/<site>`, and returns its parts. The host must be a `.myworkdayjobs.com` host.
pub(crate) fn workday(board: &str) -> Result<Workday, FeedError> {
    let platform = Platform::Workday;
    let invalid = || FeedError::InvalidBoard {
        platform,
        board: board.to_string(),
    };
    let (host, site) = board.split_once('/').ok_or_else(invalid)?;
    let suffix = ".myworkdayjobs.com";
    let tenant = host.strip_suffix(suffix).ok_or_else(invalid)?;
    let host_ok = !tenant.is_empty()
        && tenant.split('.').all(|label| !label.is_empty())
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.');
    if !host_ok {
        return Err(invalid());
    }
    let site = segment(platform, site).map_err(|_| invalid())?;
    let tenant = host.split('.').next().unwrap_or_default().to_string();
    Ok(Workday {
        host: host.to_string(),
        tenant,
        site,
    })
}

/// Percent-encodes one path segment. Every byte outside the unreserved set is encoded once.
pub(crate) fn encode(segment: &str) -> String {
    let mut out = String::with_capacity(segment.len());
    for byte in segment.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// Decodes the valid `%XX` sequences of a name. A `%` that does not start one is kept. Returns `None` when the
/// result is not UTF-8.
pub(crate) fn decode(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = bytes
            .get(i + 1..i + 3)
            .and_then(|pair| core::str::from_utf8(pair).ok());
        match (bytes[i], hex.and_then(|h| u8::from_str_radix(h, 16).ok())) {
            (b'%', Some(byte)) => {
                out.push(byte);
                i += 3;
            }
            _ => {
                out.push(bytes[i]);
                i += 1;
            }
        }
    }
    String::from_utf8(out).ok()
}

/// A decoded name that is one path segment: not empty, not `.` or `..`, and with no slash, query, fragment or
/// control character that would change the path.
fn valid_segment(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name
            .chars()
            .any(|c| matches!(c, '/' | '\\' | '?' | '#') || c.is_control())
}
