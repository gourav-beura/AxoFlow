use std::sync::LazyLock;

use regex::Regex;

use super::text::html_to_text;

static YEARS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(?-u:\b)([0-9]{1,2})\s*(?:\+|plus)?\s*(?:(?:-|–|to)\s*[0-9]{1,2}\s*\+?\s*)?(?:years?|yrs?)(?-u:\b)",
    )
    .unwrap()
});
static OPTIONAL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?-u:\b)(preferred|nice[- ]to[- ]have|a plus|bonus|ideally|desired)(?-u:\b)")
        .unwrap()
});
static REQUIRED_HEADING: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(?-u:\b)(requirements?|qualifications|must[- ]have|minimum|what you|you have|responsibilities|about)(?-u:\b)",
    )
    .unwrap()
});
static EXPERIENCE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(?-u:\b)experience(?-u:\b)").unwrap());

/// Splits after each run of whitespace that follows `.`, `;`, `!` or `?`. Stands in for a lookbehind split.
fn sentences(line: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut start = 0;
    let mut previous: Option<char> = None;
    let mut chars = line.char_indices().peekable();
    while let Some((at, ch)) = chars.next() {
        if ch.is_whitespace() && matches!(previous, Some('.' | ';' | '!' | '?')) {
            parts.push(&line[start..at]);
            let mut end = at + ch.len_utf8();
            while let Some(&(next_at, next)) = chars.peek() {
                if !next.is_whitespace() {
                    break;
                }
                end = next_at + next.len_utf8();
                chars.next();
            }
            start = end;
        }
        previous = Some(ch);
    }
    parts.push(&line[start..]);
    parts
}

/// The most years of experience the posting requires, or None when it states none.
pub fn required_years(description: &str) -> Option<u32> {
    let mut optional_section = false;
    let mut most: Option<u32> = None;
    for line in html_to_text(description).split('\n') {
        let heading =
            line.encode_utf16().count() < 70 && !line.chars().any(|ch| ch.is_ascii_digit());
        if heading && OPTIONAL.is_match(line) {
            optional_section = true;
        } else if heading && REQUIRED_HEADING.is_match(line) {
            optional_section = false;
        }
        if optional_section {
            continue;
        }
        for sentence in sentences(line) {
            if OPTIONAL.is_match(sentence) || !EXPERIENCE.is_match(sentence) {
                continue;
            }
            for caps in YEARS.captures_iter(sentence) {
                let years: u32 = caps[1].parse().unwrap_or(u32::MAX);
                if years <= 25 {
                    most = Some(most.unwrap_or(0).max(years));
                }
            }
        }
    }
    most
}
