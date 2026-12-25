//! How a saved place compares with what a posting says about its location (docs/adr/0052-places-in-locations.md).
//! A location can name several places, and each is judged alone. Words are compared without letter case, accents or
//! punctuation. A two-letter state or province code counts only in capitals.

use alloc::string::{String, ToString};
use alloc::vec::Vec;
use spin::Lazy;

use regex::Regex;

use super::pattern::compile;
use super::text::{fold, js_trim, keyword, unaccent};
use super::types::Locations;

/// What joins the places of one location.
const JOIN: &str = " · ";

/// Feeds put these where a location should be. They say nothing, so they count as no location.
static NO_PLACE: Lazy<Regex> = Lazy::new(|| {
    compile(r"(?i)^(n/?a|none|tbd|tba|unknown|various|multiple( locations)?|anywhere|-+|\.+)$")
});

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Country {
    UnitedStates,
    Canada,
}

/// A state of the United States or a province of Canada: its code, its name and its country.
type Region = (&'static str, &'static str, Country);

use Country::{Canada, UnitedStates};

#[rustfmt::skip]
const REGIONS: &[Region] = &[
    ("AL", "alabama", UnitedStates), ("AK", "alaska", UnitedStates), ("AZ", "arizona", UnitedStates),
    ("AR", "arkansas", UnitedStates), ("CA", "california", UnitedStates), ("CO", "colorado", UnitedStates),
    ("CT", "connecticut", UnitedStates), ("DE", "delaware", UnitedStates), ("FL", "florida", UnitedStates),
    ("GA", "georgia", UnitedStates), ("HI", "hawaii", UnitedStates), ("ID", "idaho", UnitedStates),
    ("IL", "illinois", UnitedStates), ("IN", "indiana", UnitedStates), ("IA", "iowa", UnitedStates),
    ("KS", "kansas", UnitedStates), ("KY", "kentucky", UnitedStates), ("LA", "louisiana", UnitedStates),
    ("ME", "maine", UnitedStates), ("MD", "maryland", UnitedStates), ("MA", "massachusetts", UnitedStates),
    ("MI", "michigan", UnitedStates), ("MN", "minnesota", UnitedStates), ("MS", "mississippi", UnitedStates),
    ("MO", "missouri", UnitedStates), ("MT", "montana", UnitedStates), ("NE", "nebraska", UnitedStates),
    ("NV", "nevada", UnitedStates), ("NH", "new hampshire", UnitedStates), ("NJ", "new jersey", UnitedStates),
    ("NM", "new mexico", UnitedStates), ("NY", "new york", UnitedStates),
    ("NC", "north carolina", UnitedStates), ("ND", "north dakota", UnitedStates), ("OH", "ohio", UnitedStates),
    ("OK", "oklahoma", UnitedStates), ("OR", "oregon", UnitedStates), ("PA", "pennsylvania", UnitedStates),
    ("RI", "rhode island", UnitedStates), ("SC", "south carolina", UnitedStates),
    ("SD", "south dakota", UnitedStates), ("TN", "tennessee", UnitedStates), ("TX", "texas", UnitedStates),
    ("UT", "utah", UnitedStates), ("VT", "vermont", UnitedStates), ("VA", "virginia", UnitedStates),
    ("WA", "washington", UnitedStates), ("WV", "west virginia", UnitedStates),
    ("WI", "wisconsin", UnitedStates), ("WY", "wyoming", UnitedStates),
    ("DC", "district of columbia", UnitedStates),
    ("AB", "alberta", Canada), ("BC", "british columbia", Canada), ("MB", "manitoba", Canada),
    ("NB", "new brunswick", Canada), ("NL", "newfoundland and labrador", Canada), ("NL", "newfoundland", Canada),
    ("NS", "nova scotia", Canada), ("NT", "northwest territories", Canada), ("NU", "nunavut", Canada),
    ("ON", "ontario", Canada), ("PE", "prince edward island", Canada), ("QC", "quebec", Canada),
    ("SK", "saskatchewan", Canada), ("YT", "yukon", Canada),
];

/// Codes of states and provinces that are also a country's code. As the first word of a place that does not name the
/// state's country, such a code is the other country: "IN-Bangalore" is in India.
#[rustfmt::skip]
const COUNTRY_CODES: &[&str] = &[
    "AL", "AR", "AZ", "CA", "CO", "DE", "GA", "ID", "IL", "IN", "KY", "LA", "MA", "MD", "ME", "MN", "MO", "MS",
    "MT", "NC", "NE", "PA", "SC", "SD", "TN", "VA", "NL", "NU", "PE", "SK", "YT",
];

/// Words that can stand beside a city and leave it the same city.
const BESIDE_A_CITY: &[&str] = &[
    "remote", "hybrid", "office", "hq", "city", "area", "greater", "metro",
];

/// One word of a location or a saved place.
#[derive(Debug)]
struct Word {
    /// Lower case, without accents.
    low: String,
    /// Written wholly in capitals.
    capitals: bool,
}

/// The words of a text. Punctuation and hyphens part words, except the dots of initials: "D.C." is one word.
fn words(text: &str) -> Vec<Word> {
    let plain = unaccent(text);
    let mut found: Vec<(String, bool)> = Vec::new();
    let mut current = String::new();
    let mut between = String::new();
    for ch in plain.chars().chain([' ']) {
        if ch.is_alphanumeric() {
            current.push(ch);
            continue;
        }
        if !current.is_empty() {
            let initial = current.chars().count() == 1 && current.chars().all(char::is_uppercase);
            match found.last_mut() {
                Some((last, true)) if initial && between == "." => last.push_str(&current),
                _ => found.push((current.clone(), initial)),
            }
            current.clear();
            between.clear();
        }
        between.push(ch);
    }
    found
        .into_iter()
        .map(|(word, _)| Word {
            capitals: word.chars().all(char::is_uppercase),
            low: fold(&word),
        })
        .collect()
}

/// Where `phrase`, words parted by one space, begins at `at`: the number of words it takes.
fn phrase_at(words: &[Word], at: usize, phrase: &str) -> Option<usize> {
    let mut count = 0;
    for part in phrase.split(' ') {
        if words.get(at + count).is_none_or(|word| word.low != part) {
            return None;
        }
        count += 1;
    }
    Some(count)
}

fn has_phrase(words: &[Word], phrase: &str) -> bool {
    (0..words.len()).any(|at| phrase_at(words, at, phrase).is_some())
}

fn has_capitals(words: &[Word], code: &str) -> bool {
    words.iter().any(|word| word.capitals && word.low == code)
}

fn names_country(words: &[Word], country: Country) -> bool {
    match country {
        UnitedStates => {
            has_phrase(words, "united states")
                || has_phrase(words, "usa")
                || has_capitals(words, "us")
        }
        Canada => has_phrase(words, "canada") || has_capitals(words, "can"),
    }
}

/// The state and province names in the words, the longest at each word, so "West Virginia" is not "Virginia". Each is
/// given with where it starts and how many words it takes.
fn region_names(words: &[Word]) -> Vec<(usize, usize, &'static Region)> {
    let mut found = Vec::new();
    let mut at = 0;
    while at < words.len() {
        let longest = REGIONS
            .iter()
            .filter_map(|region| phrase_at(words, at, region.1).map(|count| (count, region)))
            .max_by_key(|(count, _)| *count);
        match longest {
            Some((count, region)) => {
                found.push((at, count, region));
                at += count;
            }
            None => at += 1,
        }
    }
    found
}

fn region_of_code(low: &str) -> Option<&'static Region> {
    REGIONS
        .iter()
        .find(|region| region.0.eq_ignore_ascii_case(low))
}

/// The codes of the states and provinces a place is in, read from their names and from codes written in capitals.
fn regions(words: &[Word]) -> Vec<&'static Region> {
    let names = region_names(words);
    let united_states = names_country(words, UnitedStates);
    let canada = names_country(words, Canada);
    let province_code = words.iter().any(|word| {
        word.capitals && region_of_code(&word.low).is_some_and(|region| region.2 == Canada)
    });
    let codes = words.iter().enumerate().filter_map(|(at, word)| {
        if !word.capitals
            || names
                .iter()
                .any(|(start, count, _)| (*start..start + count).contains(&at))
        {
            return None;
        }
        let region = region_of_code(&word.low)?;
        let named = match region.2 {
            UnitedStates => united_states,
            Canada => canada,
        };
        let other_country = match region.2 {
            UnitedStates => canada && !united_states,
            Canada => united_states && !canada,
        };
        // "ON, CA" is Ontario in Canada.
        let canada_code = region.0 == "CA" && province_code && !united_states;
        let first_is_country = at == 0 && COUNTRY_CODES.contains(&region.0) && !named;
        (!other_country && !canada_code && !first_is_country).then_some(region)
    });
    let mut found: Vec<&'static Region> = codes.collect();
    found.extend(names.iter().map(|(_, _, region)| *region));
    // "Washington, DC" is not in the state of Washington.
    if found.iter().any(|region| region.0 == "DC") {
        found.retain(|region| region.0 != "WA");
    }
    found
}

fn in_country(words: &[Word], country: Country) -> bool {
    // "CA-Toronto": as a first word with no country named, CA is Canada.
    let leading_ca = country == Canada
        && words
            .first()
            .is_some_and(|word| word.capitals && word.low == "ca")
        && !names_country(words, UnitedStates);
    names_country(words, country)
        || leading_ca
        || regions(words).iter().any(|region| region.2 == country)
}

fn lows(words: &[Word]) -> Vec<&str> {
    words.iter().map(|word| word.low.as_str()).collect()
}

fn country_of(words: &[&str]) -> Option<Country> {
    match words {
        ["united", "states"] | ["united", "states", "of", "america"] | ["usa"] | ["us"] => {
            Some(UnitedStates)
        }
        ["canada"] | ["can"] => Some(Canada),
        _ => None,
    }
}

/// The state or province a whole saved part names, by code or by name.
fn region_named(words: &[&str]) -> Option<&'static Region> {
    match words {
        [code] if code.len() == 2 => region_of_code(code),
        _ => {
            let name = words.join(" ");
            REGIONS.iter().find(|region| region.1 == name)
        }
    }
}

/// Whether the words beside a city leave it that city: only its country and words such as "remote" or "office".
fn only_beside(words: &[Word], country: Country) -> bool {
    let phrases: &[&str] = match country {
        UnitedStates => &["united states of america", "united states", "usa", "us"],
        Canada => &["canada", "can", "ca"],
    };
    let mut at = 0;
    while at < words.len() {
        let taken = phrases
            .iter()
            .chain(BESIDE_A_CITY)
            .find_map(|phrase| phrase_at(words, at, phrase));
        match taken {
            Some(count) => at += count,
            None => return false,
        }
    }
    true
}

/// A saved city and state against one place. The state confirms the city. Without it the city counts only when
/// `city_alone` and nothing else stands beside it but its country and words such as "remote".
fn city_and_state(place: &[Word], city: &str, state: &Region, city_alone: bool) -> bool {
    if city == "remote" {
        return has_phrase(place, "remote")
            && regions(place).iter().any(|region| region.0 == state.0);
    }
    let as_saved = [city];
    let spellings: &[&str] = if city == "new york" {
        &["new york", "nyc"]
    } else {
        &as_saved
    };
    let names = region_names(place);
    (0..place.len()).any(|start| {
        spellings
            .iter()
            .filter_map(|spelling| phrase_at(place, start, spelling))
            .any(|count| {
                let end = start + count;
                let outside = |at: usize| at < start || at >= end;
                let by_code = place.iter().enumerate().any(|(at, word)| {
                    outside(at) && word.capitals && word.low.eq_ignore_ascii_case(state.0)
                });
                let by_name = names.iter().any(|(from, length, region)| {
                    region.0 == state.0 && (from + length <= start || *from >= end)
                });
                let alone = || {
                    let before = place.get(..start).unwrap_or_default();
                    let after = place.get(end..).unwrap_or_default();
                    only_beside(before, state.2) && only_beside(after, state.2)
                };
                by_code || by_name || (city_alone && alone())
            })
    })
}

/// Whether a saved place matches one place of a location. `city_alone` lets a saved "City, ST" match the city written
/// without its state, which is for wanted places: excluding "Paris, TX" does not drop "Paris".
fn matches(saved: &str, text: &str, city_alone: bool) -> bool {
    let term = words(saved);
    let term = lows(&term);
    if term.is_empty() {
        return false;
    }
    let place = words(text);
    // A saved two-letter state code is read only as that state: "OR" is not the word "or".
    if let [code] = term.as_slice()
        && let Some(state) = region_of_code(code)
    {
        return regions(&place).iter().any(|region| region.0 == state.0);
    }
    if keyword(saved)(text) || has_phrase(&place, &term.join(" ")) {
        return true;
    }
    if let Some(country) = country_of(&term) {
        return in_country(&place, country);
    }
    if term.contains(&"remote") {
        let rest: Vec<&str> = term
            .iter()
            .copied()
            .filter(|word| *word != "remote")
            .collect();
        if let Some(country) = country_of(&rest) {
            return has_phrase(&place, "remote") && in_country(&place, country);
        }
    }
    if term == ["new", "york"] {
        return has_phrase(&place, "nyc");
    }

    let mut parts: Vec<String> = saved
        .split(',')
        .map(|part| lows(&words(part)).join(" "))
        .filter(|part| !part.is_empty())
        .collect();
    while parts.len() > 1
        && parts
            .last()
            .is_some_and(|part| country_of(&part.split(' ').collect::<Vec<_>>()).is_some())
    {
        parts.pop();
    }
    let Some(last) = parts.pop() else {
        return false;
    };
    let Some(state) = region_named(&last.split(' ').collect::<Vec<_>>()) else {
        return false;
    };
    if parts.is_empty() {
        return regions(&place).iter().any(|region| region.0 == state.0);
    }
    city_and_state(&place, &parts.join(" "), state, city_alone)
}

/// The first of the saved places that matches, as written.
fn first_place<'a>(saved: Option<&'a [String]>, text: &str, city_alone: bool) -> Option<&'a str> {
    saved?
        .iter()
        .find(|term| matches(term, text, city_alone))
        .map(String::as_str)
}

/// True when the text says nothing about where a job is, such as "N/A" or "Multiple Locations".
pub fn states_no_place(text: &str) -> bool {
    let text = js_trim(text);
    text.is_empty() || NO_PLACE.is_match(text)
}

/// The places of a location, parted at ` · `, `;`, `|` and line breaks.
fn places(location: &str) -> impl Iterator<Item = &str> {
    location
        .split(['·', ';', '|', '\n', '\r'])
        .map(js_trim)
        .filter(|place| !place.is_empty())
}

/// What the rules say about a location.
pub(super) enum Verdict<'a> {
    /// A place passes, or the location says nothing.
    Passes,
    /// Every place is excluded. The first excluded word found.
    Excluded(&'a str),
    /// No place that is left is a wanted one.
    NotWanted,
}

/// A location passes when at least one of its places is wanted and not excluded. An always-allowed place passes
/// whatever else is said about it.
pub(super) fn judge<'a>(location: &str, rules: &'a Locations) -> Verdict<'a> {
    let allow = rules.allow.as_deref().unwrap_or_default();
    let mut excluded = None;
    let (mut stated, mut all_excluded) = (false, true);
    for place in places(location).filter(|place| !states_no_place(place)) {
        stated = true;
        if first_place(rules.always_allow.as_deref(), place, true).is_some() {
            return Verdict::Passes;
        }
        if let Some(word) = first_place(rules.block.as_deref(), place, false) {
            excluded = excluded.or(Some(word));
            continue;
        }
        all_excluded = false;
        if allow.is_empty() || first_place(Some(allow), place, true).is_some() {
            return Verdict::Passes;
        }
    }
    match excluded {
        _ if !stated => Verdict::Passes,
        Some(word) if all_excluded => Verdict::Excluded(word),
        _ => Verdict::NotWanted,
    }
}

/// How high a place stands for one person: named by a wanted list, then not excluded, then excluded.
fn rank(place: &str, rules: &Locations) -> u8 {
    if first_place(rules.always_allow.as_deref(), place, true).is_some() {
        0
    } else if first_place(rules.block.as_deref(), place, false).is_some() {
        2
    } else if first_place(rules.allow.as_deref(), place, true).is_some() {
        0
    } else {
        1
    }
}

/// The location with the places that any of these people name first, then those nobody excludes. A location whose
/// order does not change is returned as written.
pub fn wanted_first(location: &str, people: &[&Locations]) -> String {
    let mut ranked: Vec<(u8, usize, &str)> = places(location)
        .enumerate()
        .map(|(at, place)| {
            let best = people.iter().map(|rules| rank(place, rules)).min();
            (best.unwrap_or(1), at, place)
        })
        .collect();
    ranked.sort_unstable_by_key(|(rank, at, _)| (*rank, *at));
    if ranked
        .iter()
        .enumerate()
        .all(|(now, (_, was, _))| now == *was)
    {
        return location.to_string();
    }
    let ordered: Vec<&str> = ranked.iter().map(|(_, _, place)| *place).collect();
    ordered.join(JOIN)
}

/// The location cut at a whole place to at most `max_chars` characters. A first place that alone is longer is cut
/// inside.
pub fn cut_places(location: &str, max_chars: usize) -> String {
    if location.chars().count() <= max_chars {
        return location.to_string();
    }
    let mut kept = String::new();
    let mut length = 0;
    for place in places(location) {
        let join = if kept.is_empty() { "" } else { JOIN };
        let next = length + join.chars().count() + place.chars().count();
        if next > max_chars {
            break;
        }
        kept.push_str(join);
        kept.push_str(place);
        length = next;
    }
    if kept.is_empty() {
        return places(location)
            .next()
            .unwrap_or_default()
            .chars()
            .take(max_chars)
            .collect();
    }
    kept
}
