//! The company name a person reads (docs/adr/0064-readable-company-names.md).
//!
//! A pulled job has two names. The stored company is the board's web name (`abby-care`), which identifies the
//! posting. The name a board sends (`company_name`, when it sends one) is kept beside it. What is shown is the sent
//! name, or else the web name tidied. A job added by hand keeps the name it was given.

use alloc::{
    string::{String, ToString},
    vec::Vec,
};

/// Longest sent name in characters. The company column takes the same.
pub const MAX_SENT_CHARS: usize = 200;

/// A name a board sent, cleaned for saving: control characters are dropped, runs of white space become one space, and
/// the ends are trimmed. None when nothing is left or the name is longer than the limit. The text is never run or
/// used to build a link: it is shown as plain text.
pub fn sent_name(text: &str) -> Option<String> {
    let words: Vec<&str> = text
        // A byte-order mark is no white space in Rust, but a feed can put one in a name and JavaScript trims it.
        .split(|ch: char| ch.is_whitespace() || ch.is_control() || ch == '\u{feff}')
        .filter(|word| !word.is_empty())
        .collect();
    let name = words.join(" ");
    (!name.is_empty() && name.chars().count() <= MAX_SENT_CHARS).then_some(name)
}

/// A web name made readable: split at `-`, `_` and white space, drop empty parts, capitalise the first letter of each
/// part, leave the other characters alone (so a dot does not split), and join with one space. The part `ai` becomes
/// "AI". None when nothing is left.
pub fn tidy(web_name: &str) -> Option<String> {
    let parts: Vec<String> = web_name
        .split(|ch: char| ch == '-' || ch == '_' || ch.is_whitespace())
        .filter(|part| !part.is_empty())
        .map(|part| {
            if part.eq_ignore_ascii_case("ai") {
                "AI".to_string()
            } else {
                capitalise(part)
            }
        })
        .collect();
    (!parts.is_empty()).then(|| parts.join(" "))
}

fn capitalise(part: &str) -> String {
    let mut chars = part.chars();
    match chars.next() {
        Some(first) => {
            let mut word: String = first.to_uppercase().collect();
            word.push_str(chars.as_str());
            word
        }
        None => String::new(),
    }
}

/// The company to show. A job the pull found (`pulled`) shows the name its board sent, or else the tidied web name,
/// or the web name as stored when nothing is left to tidy. Any other job shows the stored name exactly.
pub fn shown(sent: Option<&str>, stored: &str, pulled: bool) -> String {
    if !pulled {
        return stored.to_string();
    }
    if let Some(name) = sent {
        return name.to_string();
    }
    tidy(stored).unwrap_or_else(|| stored.to_string())
}
