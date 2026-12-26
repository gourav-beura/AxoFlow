//! Removes contact values and possible ID numbers from texts, for what is recorded about a call (`trace`) and for what
//! is sent to score a job (`score`). Removing too much is accepted; leaving a contact value or such a number in is not.

use axoflow_pipeline::letter::is_term_pair;
use axoflow_pipeline::profile::Details;
use serde_json::Value;

pub(crate) const REMOVED: &str = "[removed]";

/// A reported contact value, in lower case. A `whole` one is only replaced where it stands on its own, so that a short
/// one does not eat into other words.
struct Secret {
    text: Vec<char>,
    whole: bool,
}

pub(crate) struct Secrets {
    /// The longest first.
    values: Vec<Secret>,
    /// The digits of each reported phone number that has enough to tell it from a date.
    phones: Vec<String>,
}

/// A character of a script that writes no space between words, so that a letter beside it says nothing about where a
/// word ends: Thai, kana, the CJK ideographs and Hangul.
fn unspaced(character: char) -> bool {
    matches!(
        character,
        '\u{0e00}'..='\u{0e7f}'
            | '\u{3040}'..='\u{30ff}'
            | '\u{3400}'..='\u{4dbf}'
            | '\u{4e00}'..='\u{9fff}'
            | '\u{ac00}'..='\u{d7af}'
            | '\u{f900}'..='\u{faff}'
            | '\u{20000}'..='\u{3ffff}'
    )
}

/// One character in lower case, so that a position in the lowered text is the same position in the text.
fn lower(character: char) -> char {
    character.to_lowercase().next().unwrap_or(character)
}

impl Secrets {
    pub(crate) fn of(all: [&Details; 2]) -> Secrets {
        Secrets::collect(all, true)
    }

    /// As `of`, without the city, region and country, which a person types as a preference in an answer.
    pub(crate) fn without_places(details: &Details) -> Secrets {
        Secrets::collect([details, details], false)
    }

    /// As `of`, for a letter the model wrote. A city, region or country that the posting names goes to the model with
    /// the posting already, so it stays. Everything else is removed.
    pub(crate) fn for_letter(details: &Details, posting: &str) -> Secrets {
        let mut secrets = Secrets::of([details, details]);
        let lowered = |text: &str| text.trim().chars().map(lower).collect::<Vec<char>>();
        let posting = lowered(posting);
        let address = &details.address;
        let places: Vec<Vec<char>> = [&address.city, &address.region, &address.country]
            .into_iter()
            .flatten()
            .map(|place| lowered(place))
            .collect();
        let name: Vec<Vec<char>> = details
            .name
            .iter()
            .flat_map(|name| name.split(|c: char| !c.is_alphanumeric()))
            .map(lowered)
            .collect();
        let part_of_word = |index: usize| posting.get(index).is_some_and(|c| c.is_alphanumeric());
        let posted = |value: &[char]| {
            !value.is_empty()
                && posting.windows(value.len()).enumerate().any(|(at, found)| {
                    found == value
                        && !at.checked_sub(1).is_some_and(part_of_word)
                        && !part_of_word(at + value.len())
                })
        };
        secrets.values.retain(|secret| {
            !(places.contains(&secret.text) && !name.contains(&secret.text) && posted(&secret.text))
        });
        secrets
    }

    fn collect(all: [&Details; 2], places: bool) -> Secrets {
        let mut values = Vec::new();
        let mut add = |value: &str, whole: bool| {
            let text: Vec<char> = value.trim().chars().map(lower).collect();
            // A blank or one-character value would turn every such letter of a text into the mark.
            if text.len() >= 2 {
                let whole = whole || text.len() < 4;
                values.push(Secret { text, whole });
            }
        };
        let mut phones = Vec::new();
        for details in all {
            let address = &details.address;
            let place = [&address.city, &address.region, &address.country];
            for value in [
                &details.name,
                &details.email,
                &details.phone,
                &address.street,
                &address.postal_code,
            ]
            .into_iter()
            .chain(place.into_iter().filter(|_| places))
            .flatten()
            {
                add(value, false);
            }
            if let Some(name) = &details.name {
                let words = name.split(|c: char| c.is_whitespace() || c == ',' || c == '.');
                // Also each part between any other marks: a nickname in brackets or quotes, and each half of a
                // hyphenated name. The words above stay, for a name whose accents are marks of their own.
                let parts = name.split(|c: char| !c.is_alphanumeric());
                for word in words.chain(parts.clone()) {
                    add(word, true);
                }
                // A name in an unspaced script is often written without the space it was reported with.
                if name.chars().any(unspaced) {
                    add(&name.split_whitespace().collect::<String>(), false);
                    add(
                        &parts
                            .filter(|part| part.chars().any(unspaced))
                            .collect::<String>(),
                        false,
                    );
                }
            }
            let links = [&details.linkedin, &details.github, &details.website]
                .into_iter()
                .chain(details.projects.iter().map(|project| &project.link))
                .flatten();
            for link in links {
                add(link, false);
                // The same link is often written without its scheme or `www.`.
                let bare = link.trim();
                let bare = bare.split_once("://").map_or(bare, |(_, rest)| rest);
                let bare = bare.strip_prefix("www.").unwrap_or(bare);
                add(bare.trim_end_matches('/'), false);
            }
            phones.extend(
                details
                    .phone
                    .as_deref()
                    .map(digits)
                    .filter(|digits| digits.len() >= 7),
            );
        }
        values.sort_by_key(|secret| std::cmp::Reverse(secret.text.len()));
        Secrets { values, phones }
    }

    pub(crate) fn scrub_all(&self, value: &mut Value) {
        match value {
            Value::String(text) => *text = self.scrub(text),
            Value::Array(list) => list.iter_mut().for_each(|item| self.scrub_all(item)),
            Value::Object(map) => map.values_mut().for_each(|item| self.scrub_all(item)),
            _ => {}
        }
    }

    /// Removes the reported values, then anything that looks like a phone number, an address or a link. What is left
    /// is kept only when it can hold no ID number.
    pub(crate) fn scrub(&self, text: &str) -> String {
        let cleaned = self.without_contacts(text);
        if may_hold_id_number(&cleaned) {
            REMOVED.to_string()
        } else {
            cleaned
        }
    }

    /// As `scrub`, for a text that is sent to the model: digits grouped by commas are an amount, not an ID number, so
    /// an achievement such as `1,250,000 users` stays. None when the text may hold an ID number, and is left out.
    pub(crate) fn scrub_for_sending(&self, text: &str) -> Option<String> {
        let cleaned = self.without_contacts(text);
        (!may_hold_id_number(&without_amounts(&cleaned))).then_some(cleaned)
    }

    fn without_contacts(&self, text: &str) -> String {
        links(&self.phones(&self.repeats(text)))
    }

    fn repeats(&self, text: &str) -> String {
        let original: Vec<char> = text.chars().collect();
        let lowered: Vec<char> = original.iter().copied().map(lower).collect();
        let part_of_word = |index: usize| {
            lowered
                .get(index)
                .is_some_and(|next| next.is_alphanumeric() && !unspaced(*next))
        };
        let mut out = String::new();
        let mut at = 0;
        while let Some(character) = original.get(at) {
            let found = self.values.iter().find(|secret| {
                let end = at + secret.text.len();
                lowered.get(at..end) == Some(secret.text.as_slice())
                    && !(secret.whole
                        && (at.checked_sub(1).is_some_and(part_of_word) || part_of_word(end)))
            });
            match found {
                Some(secret) => {
                    out.push_str(REMOVED);
                    at += secret.text.len();
                }
                None => {
                    out.push(*character);
                    at += 1;
                }
            }
        }
        out
    }

    /// Replaces each run of digits and the marks phone numbers are written with, when it has 10 digits or more, holds
    /// the reported number, or is that number without its country code.
    fn phones(&self, text: &str) -> String {
        let mut out = String::new();
        let mut run = String::new();
        for character in text.chars() {
            if in_phone(character) {
                run.push(character);
            } else {
                self.end_run(&mut out, &mut run);
                out.push(character);
            }
        }
        self.end_run(&mut out, &mut run);
        out
    }

    fn end_run(&self, out: &mut String, run: &mut String) {
        let found = digits(run);
        // A trunk prefix, the zero in front of a local number, is not part of the number with its country code.
        let local = found.trim_start_matches('0');
        let phone = found.chars().count() >= 10
            || self
                .phones
                .iter()
                .any(|phone| found.contains(phone) || (local.len() >= 7 && phone.ends_with(local)));
        if phone {
            // The white space around the number stays.
            let start = run.len() - run.trim_start().len();
            let end = run.trim_end().len();
            out.push_str(run.get(..start).unwrap_or_default());
            out.push_str(REMOVED);
            out.push_str(run.get(end..).unwrap_or_default());
        } else {
            out.push_str(run);
        }
        run.clear();
    }
}

fn digits(text: &str) -> String {
    text.chars()
        .filter(|character| character.is_numeric())
        .collect()
}

fn in_phone(character: char) -> bool {
    character.is_numeric()
        || character.is_whitespace()
        || matches!(
            character,
            '-' | '.' | '(' | ')' | '+' | '/' | '\u{2010}'..='\u{2015}' | '\u{2212}'
        )
}

/// The text with each amount replaced by a word, for the ID number check only. An amount is digits in comma groups:
/// one to three, then twos or threes, then three, such as `1,250,000` or `12,50,000`, with no letter or digit beside it.
fn without_amounts(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    let mut before: Option<char> = None;
    while let Some(start) = rest.find(|c: char| c.is_ascii_digit()) {
        let (head, tail) = rest.split_at(start);
        out.push_str(head);
        before = head.chars().last().or(before);
        let length = tail
            .find(|c: char| !(c.is_ascii_digit() || c == ','))
            .unwrap_or(tail.len());
        let (run, after) = tail.split_at(length);
        // A comma that ends the run is punctuation.
        let number = run.trim_end_matches(',');
        let alone = !before.is_some_and(char::is_alphanumeric)
            && !after
                .chars()
                .next()
                .is_some_and(|c| c.is_alphanumeric() && number.len() == run.len());
        if alone && is_amount(number) {
            out.push_str("amount");
            out.push_str(run.get(number.len()..).unwrap_or_default());
        } else {
            out.push_str(run);
        }
        before = run.chars().last();
        rest = after;
    }
    out.push_str(rest);
    out
}

fn is_amount(number: &str) -> bool {
    let groups: Vec<&str> = number.split(',').collect();
    match groups.as_slice() {
        [first, middle @ .., last] => {
            (1..=3).contains(&first.len())
                && middle.iter().all(|group| (2..=3).contains(&group.len()))
                && last.len() == 3
        }
        _ => false,
    }
}

/// How many digits in a row are too many to keep: a passport number has six or more, a Social Security number nine.
const ID_DIGITS: usize = 6;

/// Whether the text may hold a passport, ID or Social Security number, labelled or not. It does not say which part is
/// the number, so the whole text is left out. Digits count together until a word stands between them. A year counts
/// like any other digits, unless all of what was counted together is a date (`is_date`).
fn may_hold_id_number(text: &str) -> bool {
    // What is being counted: where it starts and ends, its digits, and the word in front of it.
    let (mut start, mut end, mut run) = (None, 0, 0);
    let mut before = "";
    let too_long = |start: Option<usize>, end: usize, run: usize, before: &str| {
        run >= ID_DIGITS
            && !start
                .and_then(|start| text.get(start..end))
                .is_some_and(|stretch| is_date(stretch, before))
    };
    for word in text
        .split(|character: char| !character.is_alphanumeric())
        .filter(|word| !word.is_empty())
    {
        let count = word.chars().filter(|c| c.is_numeric()).count();
        let length = word.chars().count();
        // A short word in capitals is a part of some ID numbers, as in `QQ 12 34 56 C`.
        let part = length <= 2 && word.chars().all(char::is_uppercase);
        if count == 0 && !part {
            if too_long(start, end, run, before) {
                return true;
            }
            (start, run, before) = (None, 0, word);
            continue;
        }
        // Some national ID numbers mix letters with fewer digits.
        if count > 0 && count < length && count >= 4 && length >= 8 {
            return true;
        }
        // The word is a slice of the text, so this is its position in it.
        let at = word.as_ptr().addr() - text.as_ptr().addr();
        start.get_or_insert(at);
        end = at + word.len();
        run += count;
    }
    too_long(start, end, run, before)
}

/// Whether the whole of a stretch of digits is one of the few dates that are long enough to look like an ID number: a
/// range of two years such as `2019 - 2023`, a month and year such as `01/2019`, or the number and year of a standard
/// after `ISO` or `IEC`, such as `27001:2013`. Any digit or capital part beside it makes it none of these.
fn is_date(stretch: &str, before: &str) -> bool {
    let digits = |text: &str| text.bytes().all(|byte| byte.is_ascii_digit());
    let year = |text: &str| {
        text.len() == 4 && digits(text) && (text.starts_with("19") || text.starts_with("20"))
    };
    if let Some((month, of)) = stretch.split_once('/') {
        return month.len() == 2 && digits(month) && ("01"..="12").contains(&month) && year(of);
    }
    if let Some((number, of)) = stretch.split_once(':') {
        return matches!(before, "ISO" | "IEC")
            && matches!(number.len(), 4 | 5)
            && digits(number)
            && year(of);
    }
    stretch
        .split_once(['-', '\u{2013}', '\u{2014}'])
        .is_some_and(|(from, to)| {
            let (from, to) = (from.trim(), to.trim());
            year(from) && year(to) && from <= to
        })
}

/// Replaces each word that holds `@`, `://` or `www.`, or is a domain name with a path. A pair of résumé terms that
/// the letter's link check keeps, such as `ASP.NET/C#`, is none.
fn links(text: &str) -> String {
    text.split_inclusive(char::is_whitespace)
        .map(|piece| {
            let word = piece.trim_end();
            if is_link(word) {
                format!("{REMOVED}{}", piece.get(word.len()..).unwrap_or_default())
            } else {
                piece.to_string()
            }
        })
        .collect()
}

fn is_link(word: &str) -> bool {
    const ENDINGS: [&str; 10] = [
        ".com", ".net", ".org", ".io", ".dev", ".me", ".app", ".co", ".ai", ".in",
    ];
    let pair = is_term_pair(word);
    let word = word.to_lowercase();
    word.contains('@')
        || word.contains('\u{ff20}')
        || word.contains("://")
        || word.contains("www.")
        || (!pair
            && word
                .split_once('/')
                .is_some_and(|(host, _)| ENDINGS.iter().any(|ending| host.ends_with(ending))))
}
