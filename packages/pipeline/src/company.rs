//! The company name a person reads (docs/adr/0064-readable-company-names.md).
//!
//! A pulled job has two names. The stored company is the board's web name (`abby-care`), which identifies the
//! posting. The name a board sends (`company_name`, when it sends one) is kept beside it. What is shown is the sent
//! name, or else the web name tidied. A job added by hand keeps the name it was given.

use alloc::{
    string::{String, ToString},
    vec::Vec,
};

use crate::letter::{Sentence, code_findings};

/// Longest sent name in characters. The company column takes the same.
pub const MAX_SENT_CHARS: usize = 200;

/// A name a board sent, cleaned for saving. Control characters and byte-order marks are dropped, so `Ada\u{1}ptive`
/// reads `Adaptive`; white space is a break, and runs of it become one space; the ends are trimmed. None when nothing
/// is left, when the name is longer than the limit, or when the letter's code checks stop it (`letter::code_findings`):
/// a character that does not show, a link, an email address, a phone number or a placeholder. A name of one word that
/// is itself a host, such as `Booking.com`, is a brand and not a link. A longer name holding a host, such as
/// `Acme evil.example`, is refused, so feed text cannot add a host to the letter's link check. The name is shown as
/// plain text only, and the letter's greeting takes it as it is, so it must not carry any of those.
pub fn sent_name(text: &str) -> Option<String> {
    let name = clean(text)?;
    // The name is its own posting text, so its numbers pass the number check.
    let sentence = Sentence {
        text: name.clone(),
        ..Sentence::default()
    };
    // One word with no path, query, port or address mark is judged as a company named that way. A longer name, or one
    // with such a mark, gets no exemption, because the company's words would count as known names in the link check.
    let plain_word = !name.contains(|c: char| c.is_whitespace() || "/?#=&:@".contains(c));
    let company = plain_word.then_some(name.as_str());
    if !code_findings(&[sentence], &[], &name, company).is_empty() {
        return None;
    }
    Some(name)
}

/// The cleaned name, or None when nothing is left or it is longer than `MAX_SENT_CHARS`. It stops reading as soon as
/// the limit is passed, so a very long reply costs no more than the limit.
fn clean(text: &str) -> Option<String> {
    let mut name = String::new();
    let mut count = 0;
    let mut pending_space = false;
    for ch in text.chars() {
        if ch.is_whitespace() {
            pending_space = !name.is_empty();
            continue;
        }
        // A byte-order mark is no white space in Rust, but a feed can put one in a name, and JavaScript trims it.
        if ch.is_control() || ch == '\u{feff}' {
            continue;
        }
        if pending_space {
            name.push(' ');
            count += 1;
            pending_space = false;
        }
        name.push(ch);
        count += 1;
        if count > MAX_SENT_CHARS {
            return None;
        }
    }
    (!name.is_empty()).then_some(name)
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
