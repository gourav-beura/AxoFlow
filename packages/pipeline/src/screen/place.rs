//! How a saved place compares with what a posting says about its location (docs/adr/0052-places-in-locations.md).
//! A location can name several places, and each is judged alone. Words are compared without letter case, accents or
//! punctuation. A two-letter state or province code counts only in capitals.

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;
use spin::Lazy;

use regex::Regex;

use super::pattern::compile;
use super::text::{fold, js_trim, keyword, unaccent};
use super::types::Locations;

/// What joins the places of one location.
const JOIN: &str = " · ";

/// A location is a feed's text, which is untrusted, and comparing takes longer the longer it is. So only this many
/// characters of a location are read,
const READ_CHARS: usize = 20_000;
/// and this many of each of its places.
const PLACE_CHARS: usize = 500;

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
    ("NM", "new mexico", UnitedStates), ("NY", "new york", UnitedStates), ("NY", "new york city", UnitedStates),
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

/// Codes of states and provinces that are also a country's code. As the first word of a whole place that does not name
/// the state's country, such a code is the other country: "IN-Bangalore" is in India. Anywhere later, such as after
/// "or" or "/", it is the state.
#[rustfmt::skip]
const COUNTRY_CODES: &[&str] = &[
    "AL", "AR", "AZ", "CA", "CO", "DE", "GA", "ID", "IL", "IN", "KY", "LA", "MA", "MD", "ME", "MN", "MO", "MS",
    "MT", "NC", "NE", "PA", "SC", "SD", "TN", "VA", "NL", "NU", "PE", "SK", "YT",
];

/// Words that can stand beside a city and leave it the same city.
const BESIDE_A_CITY: &[&str] = &[
    "remote", "hybrid", "office", "hq", "city", "area", "greater", "metro",
];

/// Words that are no town's name, besides the ones above.
const NO_TOWN: &[&str] = &[
    "at",
    "downtown",
    "headquarters",
    "in",
    "of",
    "on",
    "onsite",
    "site",
    "the",
];

/// Names that hold a state's or a country's name, and short names, with the state and the country they are in.
#[rustfmt::skip]
const KNOWN_PLACES: &[(&str, Option<&str>, Option<Country>)] = &[
    ("baja california", None, None),
    ("iowa city", Some("IA"), Some(UnitedStates)),
    ("kansas city", None, Some(UnitedStates)),
    ("la canada", None, None),
    ("nyc", Some("NY"), Some(UnitedStates)),
    ("oklahoma city", Some("OK"), Some(UnitedStates)),
    ("quebec city", Some("QC"), Some(Canada)),
    ("virginia beach", Some("VA"), Some(UnitedStates)),
];

/// The ways a saved place names the city of New York.
const NEW_YORK: &[&str] = &["new york", "new york city", "nyc"];

/// One word of a location or a saved place.
#[derive(Debug)]
struct Word {
    /// Lower case, without accents.
    low: String,
    /// Written wholly in capitals.
    capitals: bool,
    /// First, or parted from the word before by more than spaces: a comma, a hyphen, a bracket.
    after_break: bool,
    /// Joined to the word before by "/", "&" or "+".
    joined: bool,
}

/// The words of a text. Punctuation and hyphens part words, except the dots of initials: "D.C." is one word.
fn words(text: &str) -> Vec<Word> {
    let plain = unaccent(text);
    let mut found: Vec<(String, bool, bool, bool)> = Vec::new();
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
                Some((last, true, ..)) if initial && between == "." => last.push_str(&current),
                _ => {
                    let after_break = found.is_empty() || !between.trim().is_empty();
                    let joined = between.contains(['/', '&', '+']);
                    found.push((current.clone(), initial, after_break, joined));
                }
            }
            current.clear();
            between.clear();
        }
        between.push(ch);
    }
    found
        .into_iter()
        .map(|(word, _, after_break, joined)| Word {
            capitals: word.chars().all(char::is_uppercase),
            low: fold(&word),
            after_break,
            joined,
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

fn region_of_code(low: &str) -> Option<&'static Region> {
    REGIONS
        .iter()
        .find(|region| region.0.eq_ignore_ascii_case(low))
}

/// What one word, or a few words read together, are in a location.
#[derive(Debug, Clone, Copy)]
enum Kind {
    Country(Country),
    /// A state's or province's code, in capitals.
    Code(&'static Region),
    /// A state's or province's name.
    Name(&'static Region),
    /// One of [`KNOWN_PLACES`], or a name before "City".
    Known(Option<&'static Region>, Option<Country>),
    /// "or" or "and", between two places.
    Or,
    Number,
    /// A word that names no town.
    Filler,
    Other,
}

#[derive(Debug, Clone, Copy)]
struct Item {
    kind: Kind,
    /// Its words: from `start` up to, and not with, `end`.
    start: usize,
    end: usize,
}

fn country_at(words: &[Word], at: usize) -> Option<(usize, Country)> {
    let word = words.get(at)?;
    [
        ("united states of america", UnitedStates),
        ("united states", UnitedStates),
        ("usa", UnitedStates),
        ("canada", Canada),
    ]
    .iter()
    .find_map(|(phrase, country)| phrase_at(words, at, phrase).map(|count| (count, *country)))
    .or(match word.low.as_str() {
        "us" if word.capitals => Some((1, UnitedStates)),
        "can" if word.capitals => Some((1, Canada)),
        _ => None,
    })
}

/// The longest known place or state's or province's name that starts at `at`.
fn name_at(words: &[Word], at: usize) -> Option<(usize, Kind)> {
    let known = KNOWN_PLACES.iter().filter_map(|(phrase, code, country)| {
        let count = phrase_at(words, at, phrase)?;
        Some((count, Kind::Known(code.and_then(region_of_code), *country)))
    });
    let named = REGIONS
        .iter()
        .filter_map(|region| Some((phrase_at(words, at, region.1)?, Kind::Name(region))));
    let (count, kind) = known.chain(named).max_by_key(|(count, _)| *count)?;
    // "Michigan City" is a town and not the state.
    let city_follows = words.get(at + count).is_some_and(|word| word.low == "city");
    match kind {
        Kind::Name(_) if city_follows => Some((count + 1, Kind::Known(None, None))),
        _ => Some((count, kind)),
    }
}

fn items(words: &[Word]) -> Vec<Item> {
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(word) = words.get(at) {
        let low = word.low.as_str();
        let (count, kind) = if let Some(named) = name_at(words, at) {
            named
        } else if let Some((count, country)) = country_at(words, at) {
            (count, Kind::Country(country))
        } else if let Some(region) = region_of_code(low).filter(|_| word.capitals) {
            (1, Kind::Code(region))
        } else if low == "and" || (low == "or" && !word.capitals) {
            (1, Kind::Or)
        } else if low.chars().all(|ch| ch.is_ascii_digit()) {
            (1, Kind::Number)
        } else if BESIDE_A_CITY.contains(&low) || NO_TOWN.contains(&low) {
            (1, Kind::Filler)
        } else {
            (1, Kind::Other)
        };
        found.push(Item {
            kind,
            start: at,
            end: at + count,
        });
        at += count;
    }
    found
}

fn names_a_place(item: &Item) -> bool {
    matches!(
        item.kind,
        Kind::Country(_) | Kind::Code(_) | Kind::Name(_) | Kind::Known(..)
    )
}

/// The parts that "or", "and", "/", "&" and "+" join. A part joined by a sign that names no state or country goes with
/// the next one: "Dallas/Fort Worth, TX" is one place.
fn joined_parts<'a>(words: &[Word], items: &'a [Item]) -> Vec<&'a [Item]> {
    let mut parts = Vec::new();
    let (mut from, mut named) = (0, false);
    for (at, item) in items.iter().enumerate() {
        let or = matches!(item.kind, Kind::Or);
        let sign = words.get(item.start).is_some_and(|word| word.joined);
        if or || (sign && named) {
            parts.extend(items.get(from..at));
            from = if or { at + 1 } else { at };
            named = false;
        }
        named |= names_a_place(item);
    }
    parts.extend(items.get(from..));
    parts.retain(|part| !part.is_empty());
    parts
}

/// The places of a list parted by punctuation only, such as "San Francisco, CA, Vancouver, BC". A list that starts
/// with a town ends a place where a town follows a state or country. A list that starts with its country or a code ends
/// one only where the next country is named.
fn listed_places<'a>(words: &[Word], part: &'a [Item]) -> Vec<&'a [Item]> {
    let leading = part
        .iter()
        .find(|item| !matches!(item.kind, Kind::Filler | Kind::Number))
        .is_some_and(|item| matches!(item.kind, Kind::Country(_) | Kind::Code(_)));
    let set_apart = |item: &Item| words.get(item.start).is_some_and(|word| word.after_break);
    let mut places = Vec::new();
    let mut from = 0;
    // Whether the place so far names a town, and whether it then names a state or country.
    let (mut town, mut closed) = (false, false);
    for (at, item) in part.iter().enumerate() {
        let next = part.get(at + 1);
        // "New York, NY": a state's name before a code is a town's name.
        let is_town = match item.kind {
            Kind::Other | Kind::Known(..) => true,
            Kind::Name(_) => next.is_some_and(|next| matches!(next.kind, Kind::Code(_))),
            _ => false,
        };
        let starts_next = set_apart(item)
            && if leading {
                town && matches!(item.kind, Kind::Country(_))
            } else {
                let list_with_country_first = matches!(item.kind, Kind::Country(_))
                    && next
                        .is_some_and(|next| set_apart(next) && matches!(next.kind, Kind::Code(_)));
                closed && (is_town || list_with_country_first)
            };
        if starts_next {
            places.extend(part.get(from..at));
            from = at;
            (town, closed) = (false, false);
        }
        closed |= town && matches!(item.kind, Kind::Country(_) | Kind::Code(_) | Kind::Name(_));
        town |= is_town;
    }
    places.extend(part.get(from..));
    places
}

/// One place as it is read: its words, and the countries, states and provinces that its own words say it is in.
struct Spot {
    start: usize,
    end: usize,
    united_states: bool,
    canada: bool,
    /// Each state or province, with the words that say so.
    regions: Vec<(usize, usize, &'static Region)>,
    /// A first word that is a state's code and also a country's, such as the CA of "CA-San-Diego". Only a saved city
    /// and state reads it as the state.
    first_code: Option<&'static Region>,
    /// The place's only sign of a country is a two-letter code that is also a country's code (DE of "Berlin, DE").
    code_only: bool,
}

impl Spot {
    fn in_country(&self, country: Country) -> bool {
        match country {
            UnitedStates => self.united_states,
            Canada => self.canada,
        }
    }

    fn in_region(&self, code: &str) -> bool {
        self.regions.iter().any(|(_, _, region)| region.0 == code)
    }
}

/// A word of a known place: that place's words, from the first up to the one after the last, its state and country.
type InKnown = Option<(usize, usize, Option<&'static Region>, Option<Country>)>;

/// A location's place as it is read.
struct Reading {
    words: Vec<Word>,
    spots: Vec<Spot>,
    /// For each word, whether it is a CA that means Canada.
    canada_ca: Vec<bool>,
    known: Vec<InKnown>,
}

/// Reads one spot. Nothing outside `items` says anything about it.
fn read_spot(words: &[Word], items: &[Item], canada_ca: &mut [bool]) -> Spot {
    let (mut named_us, mut named_canada, mut zip) = (false, false, false);
    let (mut province_code, mut province_name) = (false, false);
    let mut named_known = false;
    for item in items {
        match item.kind {
            Kind::Country(UnitedStates) => named_us = true,
            Kind::Country(Canada) => named_canada = true,
            Kind::Known(_, Some(_)) => named_known = true,
            Kind::Code(region) => province_code |= region.2 == Canada,
            Kind::Name(region) => province_name |= region.2 == Canada,
            Kind::Number => {
                zip |= words
                    .get(item.start)
                    .is_some_and(|word| word.low.len() == 5);
            }
            Kind::Known(..) | Kind::Or | Kind::Filler | Kind::Other => {}
        }
    }
    let mut spot = Spot {
        start: items.first().map_or(0, |item| item.start),
        end: items.last().map_or(0, |item| item.end),
        united_states: named_us,
        canada: named_canada,
        regions: Vec::new(),
        first_code: None,
        code_only: false,
    };
    let named = named_us || named_canada || named_known;
    let mut coded = false;
    let mut names = Vec::new();
    // Whether a code set apart by punctuation was read. It decides, and a state's name is then a town's name.
    let mut decided = false;
    // Whether a town, or "remote", and whether a province's name, stand before the item.
    let (mut town_before, mut province_before) = (false, false);
    for (at, item) in items.iter().enumerate() {
        let word = words.get(item.start);
        match item.kind {
            Kind::Code(region) => {
                // "Toronto, Ontario, CA" and "CA-Ontario-Toronto" are in Canada. "Ontario, CA" is a city in
                // California.
                let canadian = region.0 == "CA"
                    && !named_us
                    && !zip
                    && (named_canada
                        || province_code
                        || (at == 0 && province_name)
                        || (province_before && town_before));
                let first = item.start == 0
                    && COUNTRY_CODES.contains(&region.0)
                    && !(match region.2 {
                        UnitedStates => named_us,
                        Canada => named_canada,
                    });
                coded |= !canadian && COUNTRY_CODES.contains(&region.0);
                if canadian {
                    spot.canada = true;
                    if let Some(flag) = canada_ca.get_mut(item.start) {
                        *flag = true;
                    }
                } else if first && !(region.0 == "CA" && named_us) {
                    // "CA-Toronto" is in Canada.
                    spot.canada |= region.0 == "CA";
                    spot.first_code = Some(region);
                } else {
                    decided |= word.is_some_and(|word| word.after_break);
                    spot.regions.push((item.start, item.end, region));
                }
            }
            Kind::Name(region) => {
                province_before |= region.2 == Canada;
                names.push((item.start, item.end, region));
            }
            Kind::Known(region, country) => {
                town_before = true;
                spot.united_states |= country == Some(UnitedStates);
                spot.canada |= country == Some(Canada);
                if let Some(region) = region {
                    spot.regions.push((item.start, item.end, region));
                }
            }
            Kind::Other => town_before = true,
            Kind::Filler => town_before |= word.is_some_and(|word| word.low == "remote"),
            Kind::Country(_) | Kind::Or | Kind::Number => {}
        }
    }
    // "Washington, District of Columbia" is not in the state of Washington. Only the name is dropped: the code of
    // "DC, NY, WA" stays.
    if spot.in_region("DC") || names.iter().any(|(.., region)| region.0 == "DC") {
        names.retain(|(.., region)| region.0 != "WA");
    }
    if !decided {
        // "Ontario CA": a name right before another state's code is a town's name.
        // The codes were read in the order of their words, so one look finds the code after a name.
        names.retain(|&(_, end, name)| {
            spot.regions
                .binary_search_by_key(&end, |&(start, ..)| start)
                .ok()
                .and_then(|at| spot.regions.get(at))
                .is_none_or(|(.., code)| code.0 == name.0)
        });
        // A name that is not in the country the place names is a town's name. Of names in two countries with neither
        // named, the last one counts: "Ontario, California" is in California.
        names.retain(|(_, _, region)| match region.2 {
            UnitedStates => named_us || !named_canada,
            Canada => named_canada || !named_us,
        });
        if let Some(&(_, _, last)) = names.last() {
            let both = named_us && named_canada;
            names.retain(|(_, _, region)| both || region.2 == last.2);
        }
        spot.regions.append(&mut names);
    }
    spot.united_states |= spot.regions.iter().any(|(.., r)| r.2 == UnitedStates);
    spot.canada |= spot.regions.iter().any(|(.., r)| r.2 == Canada);
    spot.code_only = coded && !named;
    spot
}

/// Parts a place into its spots and reads each. The work grows in step with the length of the text.
fn read(text: &str) -> Reading {
    let words = words(text);
    let items = items(&words);
    let mut canada_ca = alloc::vec![false; words.len()];
    let mut known = alloc::vec![None; words.len()];
    for item in &items {
        if let Kind::Known(region, country) = item.kind
            && let Some(slots) = known.get_mut(item.start..item.end)
        {
            slots.fill(Some((item.start, item.end, region, country)));
        }
    }
    let mut spots = Vec::new();
    for part in joined_parts(&words, &items) {
        for place in listed_places(&words, part) {
            spots.push(read_spot(&words, place, &mut canada_ca));
        }
    }
    Reading {
        words,
        spots,
        canada_ca,
        known,
    }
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

/// Whether the saved words stand in the place as whole words and mean the same there. A saved "Ontario, CA" is not in
/// "Toronto, Ontario, CA", where that CA is Canada, and a saved "California" is not in "Baja California".
fn said(saved: &str, term: &[&str], place: &Reading, text: &str) -> bool {
    let phrase = term.join(" ");
    let ends_in_ca = term.len() > 1 && term.last() == Some(&"ca");
    let saved_as_canada = ends_in_ca && read(saved).canada_ca.last() == Some(&true);
    let mut stands = false;
    for start in 0..place.words.len() {
        let Some(count) = phrase_at(&place.words, start, &phrase) else {
            continue;
        };
        stands = true;
        let end = start + count;
        let other_ca =
            ends_in_ca && !saved_as_canada && place.canada_ca.get(end - 1) == Some(&true);
        // Part of a place in another country only, such as the "Canada" of "La Canada".
        let part_of_another = place.known.get(start..end).is_some_and(|known| {
            known
                .iter()
                .flatten()
                .any(|&(from, to, _, country)| country.is_none() && (from < start || to > end))
        });
        if !other_ca && !part_of_another {
            return true;
        }
    }
    // Forms the words do not cover, such as a saved "Eng*".
    !stands && keyword(saved)(text)
}

/// A saved city and state against one spot. The state, said outside the city's words, confirms the city. Without it the
/// city counts only when `city_alone` and nothing else stands beside it but its country and words such as "remote".
fn city_in_spot(
    place: &Reading,
    spot: &Spot,
    spellings: &[&str],
    state: &Region,
    city_alone: bool,
) -> bool {
    // Where the state is said first ends and where it is said last starts, so one look answers for each city.
    let of_state = || spot.regions.iter().filter(|(.., r)| r.0 == state.0);
    let first_end = of_state().map(|(_, end, _)| *end).min();
    let last_start = of_state().map(|(start, _, _)| *start).max();
    let beside = |at: usize, word: &Word| {
        // A word of the country's name, which has at most four words.
        let of_country = (0..=at.min(3)).any(|back| {
            country_at(&place.words, at - back)
                .is_some_and(|(count, country)| country == state.2 && count > back)
        });
        BESIDE_A_CITY.contains(&word.low.as_str())
            || of_country
            || (state.2 == Canada && word.low == "ca")
    };
    let others = || {
        (spot.start..spot.end)
            .filter(|&at| place.words.get(at).is_some_and(|word| !beside(at, word)))
    };
    let (first_other, last_other) = (others().next(), others().next_back());
    (spot.start..spot.end).any(|start| {
        spellings
            .iter()
            .filter_map(|spelling| phrase_at(&place.words, start, spelling))
            .any(|count| {
                let end = start + count;
                if end > spot.end {
                    return false;
                }
                let outside = first_end.is_some_and(|first| first <= start)
                    || last_start.is_some_and(|last| last >= end);
                // "NYC" and "Oklahoma City" say their state themselves.
                let by_itself = matches!(
                    place.known.get(start),
                    Some(Some((from, to, Some(region), _)))
                        if *from >= start && *to <= end && region.0 == state.0
                );
                let by_first_code = spot.first_code.is_some_and(|code| code.0 == state.0);
                let alone = city_alone
                    && first_other.is_none_or(|at| at >= start)
                    && last_other.is_none_or(|at| at < end);
                outside || by_itself || by_first_code || alone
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
    let place = read(text);
    let in_region = |code: &str| place.spots.iter().any(|spot| spot.in_region(code));
    let in_country = |country| place.spots.iter().any(|spot| spot.in_country(country));
    // A saved two-letter state code is read only as that state: "OR" is not the word "or".
    if let [code] = term.as_slice()
        && let Some(state) = region_of_code(code)
    {
        return in_region(state.0);
    }
    if said(saved, &term, &place, text) {
        return true;
    }
    if let Some(country) = country_of(&term) {
        return in_country(country);
    }
    if term.contains(&"remote") {
        let rest: Vec<&str> = term
            .iter()
            .copied()
            .filter(|word| *word != "remote")
            .collect();
        if let Some(country) = country_of(&rest) {
            return has_phrase(&place.words, "remote") && in_country(country);
        }
    }
    let mut parts: Vec<String> = saved
        .split(',')
        .map(|part| lows(&words(part)).join(" "))
        .filter(|part| !part.is_empty())
        .collect();
    // The country after a city and state adds nothing: "Austin, TX, US", "Toronto, ON, CA". The CA of "Ontario, CA"
    // is a state, so CA is a country only after a city and a province.
    while let [.., before, last] = parts.as_slice()
        && (country_of(&last.split(' ').collect::<Vec<_>>()).is_some()
            || (parts.len() > 2
                && last == "ca"
                && region_named(&before.split(' ').collect::<Vec<_>>())
                    .is_some_and(|region| region.2 == Canada)))
    {
        parts.pop();
    }
    // "New York", with or without its country, is the city and not the state.
    if let [city] = parts.as_slice()
        && NEW_YORK.contains(&city.as_str())
    {
        return NEW_YORK.iter().any(|name| has_phrase(&place.words, name));
    }
    let Some(last) = parts.pop() else {
        return false;
    };
    let Some(state) = region_named(&last.split(' ').collect::<Vec<_>>()) else {
        return false;
    };
    if parts.is_empty() {
        return in_region(state.0);
    }
    let city = parts.join(" ");
    if city == "remote" {
        return has_phrase(&place.words, "remote") && in_region(state.0);
    }
    let as_saved = [city.as_str()];
    let spellings: &[&str] = if NEW_YORK.contains(&city.as_str()) {
        NEW_YORK
    } else {
        &as_saved
    };
    place
        .spots
        .iter()
        .any(|spot| city_in_spot(&place, spot, spellings, state, city_alone))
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

/// The signs that show a text may hold several places.
const SEVERAL_PLACES: &[char] = &[',', ';', '|', '·', '/', '&', '+', '\n', '\r'];

/// One place of a posting, completed with the state and the country that its board states for it. Text that may hold
/// several places, or that already names a state, a province, the United States or Canada, is left as written, and so
/// is a place in any other country.
pub fn complete_place(text: &str, state: Option<&str>, country: Option<&str>) -> String {
    let unchanged = || text.to_string();
    let Some(country) = country.and_then(stated_country) else {
        return unchanged();
    };
    if text.contains(SEVERAL_PLACES) {
        return unchanged();
    }
    let words = words(text);
    if words
        .iter()
        .any(|word| word.low == "or" || word.low == "and")
    {
        return unchanged();
    }
    // "New York City" is a city, though it is also read as the state's name.
    let names_one = items(&words).iter().any(|item| match item.kind {
        Kind::Country(_) | Kind::Code(_) => true,
        Kind::Name(_) => phrase_at(&words, item.start, "new york city").is_none(),
        _ => false,
    });
    if names_one {
        return unchanged();
    }
    let region = state
        .and_then(|state| region_named(&lows(&self::words(state))))
        .filter(|region| region.2 == country && !says_remote(text));
    match region {
        Some(region) => format!("{text}, {}", region.0),
        None => match country {
            UnitedStates => format!("{text}, United States"),
            Canada => format!("{text}, Canada"),
        },
    }
}

/// The country a board states, by name or code. "CA" is Canada's code here, and no state.
fn stated_country(country: &str) -> Option<Country> {
    match lows(&words(country)).as_slice() {
        ["ca"] => Some(Canada),
        words => country_of(words),
    }
}

/// True when the word "remote" stands in a location as a whole word, in any letter case.
pub fn says_remote(location: &str) -> bool {
    words(location).iter().any(|word| word.low == "remote")
}

/// The first `chars` characters of a text.
fn start_of(text: &str, chars: usize) -> &str {
    match text.char_indices().nth(chars) {
        Some((end, _)) => text.get(..end).unwrap_or(text),
        None => text,
    }
}

/// One place of a job's location, as far as its country goes (`job_country` in formfill).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlaceCountry {
    /// The place's words, lower case and without accents, one space apart.
    pub text: String,
    /// The country that the place's own words name: "US" or "CA". None when they name none, or both.
    pub country: Option<&'static str>,
    /// The place's only sign of a country is a two-letter code that is also a country's code, such as DE of "Berlin, DE".
    pub code_only: bool,
    /// Its words name both the United States and Canada, such as "US, Canada".
    pub both: bool,
}

/// Each spot of a job's location, read for its country alone. A spot is a place or a part of one that the reader
/// keeps apart: a comma-parted list is read as its own spots, so a town with no state or country is a spot of its own.
pub fn place_countries(location: &str) -> Vec<PlaceCountry> {
    places(location)
        .flat_map(|place| {
            let reading = read(place);
            let words = &reading.words;
            reading
                .spots
                .iter()
                .map(|spot| {
                    let country = match (spot.united_states, spot.canada) {
                        (true, false) => Some("US"),
                        (false, true) => Some("CA"),
                        _ => None,
                    };
                    let both = spot.united_states && spot.canada;
                    let text = words.get(spot.start..spot.end).unwrap_or_default();
                    PlaceCountry {
                        text: lows(text).join(" "),
                        country,
                        code_only: spot.code_only,
                        both,
                    }
                })
                .collect::<Vec<_>>()
        })
        .collect()
}

/// The places of a location, parted at ` · `, `;`, `|` and line breaks.
fn places(location: &str) -> impl Iterator<Item = &str> {
    start_of(location, READ_CHARS)
        .split(['·', ';', '|', '\n', '\r'])
        .map(|place| start_of(js_trim(place), PLACE_CHARS))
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
