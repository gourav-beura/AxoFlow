use alloc::string::{String, ToString};
use spin::Lazy;

use regex::Regex;

use super::pattern::compile;
use unicode_normalization::UnicodeNormalization;

// The regex crate's `\b`, `\d` and `\w` are Unicode by default. JavaScript's are ASCII, so these keep the ASCII meaning.
static BLOCK_TAG: Lazy<Regex> =
    Lazy::new(|| compile(r"(?i)</?(p|div|li|ul|ol|br|h[1-6]|tr)(?-u:\b)[^>]*>"));
static ANY_TAG: Lazy<Regex> = Lazy::new(|| compile(r"(?i)</?[a-z][^>]*>"));
static ENTITY: Lazy<Regex> = Lazy::new(|| compile(r"(?i)&(#x[0-9a-f]+|#[0-9]+|[a-z]+);"));
static RUN_OF_SPACE: Lazy<Regex> = Lazy::new(|| compile(r"[ \t\u{a0}]+"));
static SPACE_BEFORE_NEWLINE: Lazy<Regex> = Lazy::new(|| compile(r" ?\n\s*"));
static MARKS: Lazy<Regex> = Lazy::new(|| compile(r"\p{M}"));

fn named_entity(name: &str) -> Option<&'static str> {
    Some(match name {
        "amp" => "&",
        "lt" => "<",
        "gt" => ">",
        "quot" => "\"",
        "apos" => "'",
        "nbsp" => " ",
        "ndash" | "mdash" => "-",
        "rsquo" | "lsquo" => "'",
        "ldquo" | "rdquo" => "\"",
        "bull" => "*",
        _ => return None,
    })
}

/// Replaces `&name;` and `&#n;` / `&#xn;`. Unknown names, out-of-range numbers and surrogates stay as written.
fn decode(text: &str) -> String {
    ENTITY
        .replace_all(text, |caps: &regex::Captures| {
            let whole = &caps[0];
            let name = &caps[1];
            if let Some(number) = name.strip_prefix('#') {
                let code = match number.strip_prefix(['x', 'X']) {
                    Some(hex) => u32::from_str_radix(hex, 16).ok(),
                    None => number.parse::<u32>().ok(),
                };
                return code
                    .filter(|&code| code <= 0x10_ffff)
                    .and_then(char::from_u32)
                    .map_or_else(|| whole.to_string(), |ch| ch.to_string());
            }
            named_entity(&name.to_ascii_lowercase())
                .map_or_else(|| whole.to_string(), str::to_string)
        })
        .into_owned()
}

/// Turns a posting body into plain lines. Some feeds send HTML with the tags themselves escaped.
pub fn html_to_text(input: &str) -> String {
    let decoded = decode(input);
    let block_breaks = BLOCK_TAG.replace_all(&decoded, "\n");
    let stripped = ANY_TAG.replace_all(&block_breaks, "");
    let text = decode(&stripped);
    let text = RUN_OF_SPACE.replace_all(&text, " ");
    let text = SPACE_BEFORE_NEWLINE.replace_all(&text, "\n");
    js_trim(&text).to_string()
}

/// JavaScript's `trim`, which the TypeScript used. Rust's `trim` keeps U+FEFF and strips U+0085,
/// so this strips the same set as JavaScript: Unicode White_Space minus U+0085, plus U+FEFF.
pub fn js_trim(text: &str) -> &str {
    text.trim_matches(|ch: char| (ch.is_whitespace() && ch != '\u{85}') || ch == '\u{feff}')
}

/// Lowercases and strips accents, so `cafe` matches "Café".
pub fn fold(text: &str) -> String {
    unaccent(text)
        .replace(['\u{2018}', '\u{2019}'], "'")
        .to_lowercase()
}

/// The text without accents, in the letter case it has.
pub(super) fn unaccent(text: &str) -> String {
    let decomposed: String = text.nfkd().collect();
    MARKS.replace_all(&decomposed, "").into_owned()
}

fn is_word_char(ch: char) -> bool {
    ch.is_ascii_lowercase() || ch.is_ascii_digit()
}

/// Whole-word match, so "AI" does not match "maintain" and "Java" does not match "JavaScript".
/// A trailing * matches any ending: "engineer*" matches "engineering".
/// A lone `*` or an empty term matches nothing.
pub fn keyword(term: &str) -> impl Fn(&str) -> bool + use<> {
    let prefix = term.ends_with('*');
    let bare = js_trim(&fold(if prefix {
        &term[..term.len() - 1]
    } else {
        term
    }))
    .to_string();
    let start_guard = bare.chars().next().is_some_and(is_word_char);
    let end_guard = !prefix && bare.chars().last().is_some_and(is_word_char);
    move |text: &str| {
        if bare.is_empty() {
            return false;
        }
        let folded = fold(text);
        let mut from = 0;
        while let Some(offset) = folded[from..].find(&bare) {
            let at = from + offset;
            let after = at + bare.len();
            let blocked_before =
                start_guard && folded[..at].chars().next_back().is_some_and(is_word_char);
            let blocked_after =
                end_guard && folded[after..].chars().next().is_some_and(is_word_char);
            if !blocked_before && !blocked_after {
                return true;
            }
            from = at + folded[at..].chars().next().map_or(1, char::len_utf8);
        }
        false
    }
}

/// The first of `terms` that matches `text`, as written in the criteria.
pub fn first_match<'a>(terms: Option<&'a [String]>, text: &str) -> Option<&'a str> {
    terms?
        .iter()
        .find(|term| keyword(term)(text))
        .map(String::as_str)
}
