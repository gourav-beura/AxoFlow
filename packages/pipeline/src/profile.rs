//! The candidate's profile and its rules: what a résumé states, cleaned and limited, and what may be saved.
//!
//! The same walk over the details runs twice. A reading (`read_details`) drops and shortens, and says that it did, so
//! that you can compare the form with your résumé. A save (`check_details`) refuses instead, and names the field. No
//! message holds a value from the profile.

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use regex::Regex;
use serde::{Deserialize, Serialize};
use spin::Lazy;

/// The largest résumé file, in bytes.
pub const MAX_FILE_BYTES: usize = 5 * 1024 * 1024;
// The limits on text are in Unicode characters, and the limits on lists are in entries. The contract has the same ones.
pub const MAX_FILE_NAME: usize = 200;
pub const MAX_EMAIL: usize = 254;
pub const MAX_LINK: usize = 2048;
pub const MAX_SUMMARY: usize = 4000;
pub const MAX_HIGHLIGHT: usize = 1000;
pub const MAX_SKILL: usize = 100;
pub const MAX_TEXT: usize = 200;
pub const MAX_ENTRIES: usize = 30;
pub const MAX_HIGHLIGHTS: usize = 40;
pub const MAX_SKILLS: usize = 200;

/// Everything a profile says about you. Every key is always present: a scalar that is not given is `null`, and a list
/// with nothing in it is empty. Dates are text as the résumé writes them.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Details {
    #[serde(deserialize_with = "Option::deserialize")]
    pub name: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub email: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub phone: Option<String>,
    pub address: Address,
    #[serde(deserialize_with = "Option::deserialize")]
    pub linkedin: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub github: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub website: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub summary: Option<String>,
    pub education: Vec<Education>,
    pub experience: Vec<Experience>,
    pub projects: Vec<Project>,
    pub skills: Vec<String>,
    pub certifications: Vec<Certification>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Address {
    #[serde(deserialize_with = "Option::deserialize")]
    pub street: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub city: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub region: Option<String>,
    #[serde(rename = "postalCode", deserialize_with = "Option::deserialize")]
    pub postal_code: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub country: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Education {
    #[serde(deserialize_with = "Option::deserialize")]
    pub school: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub degree: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub field: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub start: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub end: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Experience {
    #[serde(deserialize_with = "Option::deserialize")]
    pub company: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub title: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub location: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub start: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub end: Option<String>,
    pub highlights: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Project {
    #[serde(deserialize_with = "Option::deserialize")]
    pub name: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub link: Option<String>,
    pub highlights: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Certification {
    #[serde(deserialize_with = "Option::deserialize")]
    pub name: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub issuer: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub date: Option<String>,
}

/// What a reading changed, so that the page can say so.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Notice {
    /// A value or a list was cut to its limit.
    Shortened,
    /// A value that held an ID or passport number was left out.
    IdNumberRemoved,
}

/// The details of a reading, ready to review, and what was changed in them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reading {
    pub details: Details,
    pub notices: Vec<Notice>,
}

/// Why details cannot be saved. The field is a path such as `experience[0].company`, as the request sent it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refused {
    pub field: String,
    pub problem: Problem,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Problem {
    Required,
    NeedsCompanyOrTitle,
    NeedsSchoolOrDegree,
    TooLong(usize),
    TooMany(usize),
    NotAnEmail,
    NotALink,
    IdNumber,
}

impl core::fmt::Display for Refused {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        write!(f, "{}: ", self.field)?;
        match self.problem {
            Problem::Required => f.write_str("This is needed to save."),
            Problem::NeedsCompanyOrTitle => f.write_str("Enter a company or a job title."),
            Problem::NeedsSchoolOrDegree => f.write_str("Enter a school or a degree."),
            Problem::TooLong(max) => write!(f, "Use at most {max} characters."),
            Problem::TooMany(max) => write!(f, "Use at most {max} entries."),
            Problem::NotAnEmail => f.write_str("Enter an email address such as name@example.com."),
            Problem::NotALink => f.write_str("Enter a web link that starts with http or https."),
            Problem::IdNumber => {
                f.write_str("Remove the ID or passport number. AxoFlow does not keep them.")
            }
        }
    }
}

impl core::error::Error for Refused {}

/// Why an uploaded file is not read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileProblem {
    NoName,
    NameTooLong,
    TooLarge,
    NotPdf,
}

/// Checks an uploaded résumé before anything reads it, and returns its name without control characters.
pub fn check_resume_file(name: &str, bytes: &[u8]) -> Result<String, FileProblem> {
    if bytes.len() > MAX_FILE_BYTES {
        return Err(FileProblem::TooLarge);
    }
    let name = clean(name, false);
    if name.is_empty() {
        return Err(FileProblem::NoName);
    }
    if name.chars().count() > MAX_FILE_NAME {
        return Err(FileProblem::NameTooLong);
    }
    if !bytes.starts_with(b"%PDF-") {
        return Err(FileProblem::NotPdf);
    }
    Ok(name)
}

/// What a model reported, made safe to review: cleaned, without ID numbers and links of other kinds, cut to the
/// limits, and without entries that say nothing. Nothing required is checked, because you complete it.
pub fn read_details(details: Details) -> Reading {
    let mut walk = Walk {
        saving: false,
        notices: Vec::new(),
    };
    // A reading refuses nothing, so the walk cannot fail.
    let details = walk.details(details).unwrap_or_default();
    let mut notices = Vec::new();
    for notice in [Notice::Shortened, Notice::IdNumberRemoved] {
        if walk.notices.contains(&notice) {
            notices.push(notice);
        }
    }
    Reading { details, notices }
}

/// The details as they are stored, or the first field, in the order of the form, that stops the save.
pub fn check_details(details: Details) -> Result<Details, Refused> {
    Walk {
        saving: true,
        notices: Vec::new(),
    }
    .details(details)
}

#[derive(Clone, Copy)]
enum Kind {
    Text(usize),
    /// Text that may run over several lines.
    Lines(usize),
    Email,
    Link,
}

impl Kind {
    fn max(self) -> usize {
        match self {
            Kind::Text(max) | Kind::Lines(max) => max,
            Kind::Email => MAX_EMAIL,
            Kind::Link => MAX_LINK,
        }
    }
}

struct Walk {
    saving: bool,
    notices: Vec<Notice>,
}

impl Walk {
    fn refuse(field: &str, problem: Problem) -> Refused {
        Refused {
            field: field.to_string(),
            problem,
        }
    }

    fn value(
        &mut self,
        value: Option<String>,
        field: &str,
        kind: Kind,
    ) -> Result<Option<String>, Refused> {
        let Some(value) = value else {
            return Ok(None);
        };
        let mut text = clean(&value, matches!(kind, Kind::Lines(_)));
        if text.is_empty() {
            return Ok(None);
        }
        // Checked before anything is cut, so that no part of a number is left behind.
        if has_id_number(&text) {
            if self.saving {
                return Err(Self::refuse(field, Problem::IdNumber));
            }
            self.notices.push(Notice::IdNumberRemoved);
            return Ok(None);
        }
        match kind {
            Kind::Link => match web_link(&text) {
                Some(link) => text = link,
                None if self.saving => return Err(Self::refuse(field, Problem::NotALink)),
                None => return Ok(None),
            },
            Kind::Email if self.saving && !is_email(&text) => {
                return Err(Self::refuse(field, Problem::NotAnEmail));
            }
            _ => {}
        }
        if text.chars().count() > kind.max() {
            if self.saving {
                return Err(Self::refuse(field, Problem::TooLong(kind.max())));
            }
            self.notices.push(Notice::Shortened);
            let cut: String = text.chars().take(kind.max()).collect();
            text = js_trim(&cut).to_string();
        }
        Ok(Some(text))
    }

    /// Holds a list to its limit: a save refuses a longer one, and a reading keeps the first entries.
    fn limit<T>(&mut self, mut list: Vec<T>, field: &str, max: usize) -> Result<Vec<T>, Refused> {
        if list.len() > max {
            if self.saving {
                return Err(Self::refuse(field, Problem::TooMany(max)));
            }
            self.notices.push(Notice::Shortened);
            list.truncate(max);
        }
        Ok(list)
    }

    fn list(
        &mut self,
        values: Vec<String>,
        field: &str,
        kind: Kind,
        max: usize,
    ) -> Result<Vec<String>, Refused> {
        let mut kept = Vec::new();
        for (index, value) in values.into_iter().enumerate() {
            if let Some(value) = self.value(Some(value), &format!("{field}[{index}]"), kind)? {
                kept.push(value);
            }
        }
        self.limit(kept, field, max)
    }

    fn details(&mut self, d: Details) -> Result<Details, Refused> {
        let name = self.value(d.name, "name", Kind::Text(MAX_TEXT))?;
        if self.saving && name.is_none() {
            return Err(Self::refuse("name", Problem::Required));
        }
        let email = self.value(d.email, "email", Kind::Email)?;
        if self.saving && email.is_none() {
            return Err(Self::refuse("email", Problem::Required));
        }
        let phone = self.value(d.phone, "phone", Kind::Text(MAX_TEXT))?;
        let a = d.address;
        let text = Kind::Text(MAX_TEXT);
        let address = Address {
            street: self.value(a.street, "address.street", text)?,
            city: self.value(a.city, "address.city", text)?,
            region: self.value(a.region, "address.region", text)?,
            postal_code: self.value(a.postal_code, "address.postalCode", text)?,
            country: self.value(a.country, "address.country", text)?,
        };
        let linkedin = self.value(d.linkedin, "linkedin", Kind::Link)?;
        let github = self.value(d.github, "github", Kind::Link)?;
        let website = self.value(d.website, "website", Kind::Link)?;
        let summary = self.value(d.summary, "summary", Kind::Lines(MAX_SUMMARY))?;

        let mut experience = Vec::new();
        for (i, e) in d.experience.into_iter().enumerate() {
            let at = |key: &str| format!("experience[{i}].{key}");
            let entry = Experience {
                company: self.value(e.company, &at("company"), text)?,
                title: self.value(e.title, &at("title"), text)?,
                location: self.value(e.location, &at("location"), text)?,
                start: self.value(e.start, &at("start"), text)?,
                end: self.value(e.end, &at("end"), text)?,
                highlights: self.list(
                    e.highlights,
                    &at("highlights"),
                    Kind::Text(MAX_HIGHLIGHT),
                    MAX_HIGHLIGHTS,
                )?,
            };
            if entry == Experience::default() {
                continue;
            }
            if self.saving && entry.company.is_none() && entry.title.is_none() {
                return Err(Self::refuse(&at("company"), Problem::NeedsCompanyOrTitle));
            }
            experience.push(entry);
        }
        let experience = self.limit(experience, "experience", MAX_ENTRIES)?;

        let mut education = Vec::new();
        for (i, e) in d.education.into_iter().enumerate() {
            let at = |key: &str| format!("education[{i}].{key}");
            let entry = Education {
                school: self.value(e.school, &at("school"), text)?,
                degree: self.value(e.degree, &at("degree"), text)?,
                field: self.value(e.field, &at("field"), text)?,
                start: self.value(e.start, &at("start"), text)?,
                end: self.value(e.end, &at("end"), text)?,
            };
            if entry == Education::default() {
                continue;
            }
            if self.saving && entry.school.is_none() && entry.degree.is_none() {
                return Err(Self::refuse(&at("school"), Problem::NeedsSchoolOrDegree));
            }
            education.push(entry);
        }
        let education = self.limit(education, "education", MAX_ENTRIES)?;

        let mut projects = Vec::new();
        for (i, p) in d.projects.into_iter().enumerate() {
            let at = |key: &str| format!("projects[{i}].{key}");
            let entry = Project {
                name: self.value(p.name, &at("name"), text)?,
                link: self.value(p.link, &at("link"), Kind::Link)?,
                highlights: self.list(
                    p.highlights,
                    &at("highlights"),
                    Kind::Text(MAX_HIGHLIGHT),
                    MAX_HIGHLIGHTS,
                )?,
            };
            if entry == Project::default() {
                continue;
            }
            if self.saving && entry.name.is_none() {
                return Err(Self::refuse(&at("name"), Problem::Required));
            }
            projects.push(entry);
        }
        let projects = self.limit(projects, "projects", MAX_ENTRIES)?;

        let skills = self.list(d.skills, "skills", Kind::Text(MAX_SKILL), MAX_SKILLS)?;

        let mut certifications = Vec::new();
        for (i, c) in d.certifications.into_iter().enumerate() {
            let at = |key: &str| format!("certifications[{i}].{key}");
            let entry = Certification {
                name: self.value(c.name, &at("name"), text)?,
                issuer: self.value(c.issuer, &at("issuer"), text)?,
                date: self.value(c.date, &at("date"), text)?,
            };
            if entry == Certification::default() {
                continue;
            }
            if self.saving && entry.name.is_none() {
                return Err(Self::refuse(&at("name"), Problem::Required));
            }
            certifications.push(entry);
        }
        let certifications = self.limit(certifications, "certifications", MAX_ENTRIES)?;

        Ok(Details {
            name,
            email,
            phone,
            address,
            linkedin,
            github,
            website,
            summary,
            education,
            experience,
            projects,
            skills,
            certifications,
        })
    }
}

/// Removes control characters, which Postgres and the page cannot keep, and the white space around the text. A tab or
/// line break becomes a space, except that text of several lines keeps its line breaks.
pub(crate) fn clean(text: &str, keep_lines: bool) -> String {
    let text = if keep_lines {
        text.replace("\r\n", "\n").replace('\r', "\n")
    } else {
        text.replace("\r\n", " ")
    };
    let kept: String = text
        .chars()
        .filter_map(|c| match c {
            '\n' if keep_lines => Some('\n'),
            '\n' | '\r' | '\t' => Some(' '),
            c if c.is_control() => None,
            c => Some(c),
        })
        .collect();
    js_trim(&kept).to_string()
}

/// A Social Security number by its shape: three, two and four digits split by hyphens (of any kind) or spaces, however
/// many of them.
static SSN: Lazy<Regex> = Lazy::new(|| {
    compile(r"(?:^|[^0-9])[0-9]{3}[\s\p{Pd}]+[0-9]{2}[\s\p{Pd}]+[0-9]{4}(?:[^0-9]|$)")
});

/// What names a number as an ID number. A year, a phone number or a postal code has no such label.
const SSN_LABEL: &str = r"(?:ssn|s\.s\.n\.?)";
const OTHER_LABEL: &str = r"(?:social[\s\p{Pd}]*security|passport)";
/// What may stand between a label and its number: punctuation, a short remark in brackets, the words of a label and
/// the masked first groups of a number.
const FILL: &str = r#"(?:[\s.:#=()/\\|,'"\p{Pd}]|\([^()0-9]{0,40}\)|(?:x{2,}|[*•●]+)|last\s*(?:4|four)|(?:ends?|ending)\s*(?:in|with)|card|number|num|no|id|is|tin|itin|ssn|usa|us|u\.s\.a?|digits?|of)*"#;

/// Digits after a label.
static LABELLED: Lazy<[Regex; 8]> = Lazy::new(|| {
    // What says that a few digits after a label are part of a number and not, say, a year.
    const MARK: &str = r"(?:[:#=]|number|num|no|last\s*(?:4|four)|(?:ends?|ending)\s*(?:in|with))";
    const LETTERS: &str = r"(?:[a-z]{1,2}\s?)?";
    let label = format!("(?i)(?:^|[^a-z])(?:{SSN_LABEL}|{OTHER_LABEL})");
    let ssn = format!("(?i)(?:^|[^a-z]){SSN_LABEL}");
    [
        // Six or more digits, with one hyphen or dot, or any spaces, between them.
        compile(&format!(
            r"{label}{FILL}{LETTERS}[0-9](?:(?:\s*|[.\p{{Pd}}])[0-9]){{5,}}"
        )),
        // The three groups of a Social Security number with slashes, which dates do not have.
        compile(&format!(
            r"{label}{FILL}[0-9]{{3}}\s*/\s*[0-9]{{2}}\s*/\s*[0-9]{{4}}"
        )),
        // An SSN is never a year, so four digits are enough, with anything that splits them.
        compile(&format!(
            r"{ssn}{FILL}{LETTERS}[0-9](?:[\s.\p{{Pd}}]*[0-9]){{3,}}"
        )),
        compile(&format!(r"{label}{FILL}{MARK}{FILL}{LETTERS}[0-9]{{4,}}")),
        // Masked first digits, then the last four. The mask itself says that the digits are part of a number. One
        // bullet or asterisk is a separator and not a mask.
        compile(&format!(
            r"{label}{FILL}(?:x{{2,}}|[*•●]{{2,}})[\s\p{{Pd}}x*•●]*[0-9]{{4}}"
        )),
        // Other words between: an unbroken number of eight or nine digits. A phone number is longer.
        compile(&format!(
            r"{label}[^0-9\n]{{0,40}}?[^a-z0-9\n][0-9]{{8,9}}(?:[^0-9]|$)"
        )),
        // The same with a letter in front, which no phone number or count has, so six digits are enough.
        compile(&format!(
            r"{label}[^0-9\n]{{0,40}}?[^a-z0-9\n][a-z]{{1,2}}[0-9]{{6,9}}(?:[^0-9]|$)"
        )),
        // The same after a colon, where seven digits are enough.
        compile(&format!(
            r"{label}[^0-9\n]{{0,40}}?:\s*[0-9]{{7}}(?:[^0-9]|$)"
        )),
    ]
});

/// The word of letters and digits after a label, as some passport numbers are.
static LABELLED_WORD: Lazy<Regex> = Lazy::new(|| {
    compile(&format!(
        r"(?i)(?:^|[^a-z])(?:{SSN_LABEL}|{OTHER_LABEL}){FILL}([a-z0-9]{{6,12}})(?:[^a-z0-9]|$)"
    ))
});

/// Two years with a dash between them, the second in four digits or two, which after a label is a time and not a number.
static YEAR_RANGE: Lazy<Regex> =
    Lazy::new(|| compile(r"\b(?:19|20)[0-9]{2}\s*\p{Pd}\s*(?:(?:19|20)[0-9]{2}|[0-9]{2})\b"));

pub(crate) fn has_id_number(text: &str) -> bool {
    if SSN.is_match(text) {
        return true;
    }
    let text = YEAR_RANGE.replace_all(text, " ; ");
    let text = text.as_ref();
    LABELLED.iter().any(|pattern| pattern.is_match(text))
        || LABELLED_WORD.captures_iter(text).any(|found| {
            found
                .get(1)
                .is_some_and(|word| word.as_str().chars().filter(char::is_ascii_digit).count() >= 6)
        })
}

#[expect(
    clippy::expect_used,
    reason = "the patterns are fixed literals that the tests compile, so a failure is a source bug and not input"
)]
fn compile(source: &str) -> Regex {
    Regex::new(source).expect("a fixed pattern in src/profile must compile")
}

fn is_email(text: &str) -> bool {
    let Some((local, domain)) = text.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && !domain.contains('@')
        && !text.contains(char::is_whitespace)
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
}

/// The text as an http or https link. One with no scheme gets `https://`. None for another scheme, or for text that is
/// not a link to a named host.
fn web_link(text: &str) -> Option<String> {
    if text.contains(char::is_whitespace) {
        return None;
    }
    let link = if let Some((scheme, rest)) = text.split_once("://") {
        let scheme = scheme.to_ascii_lowercase();
        if scheme != "http" && scheme != "https" {
            return None;
        }
        format!("{scheme}://{rest}")
    } else if has_other_scheme(text) {
        return None;
    } else {
        format!("https://{text}")
    };
    let url = url::Url::parse(&link).ok()?;
    let named = url.host_str().is_some_and(|host| host.contains('.'));
    (named && url.username().is_empty() && url.password().is_none()).then_some(link)
}

/// Whether text with no `://` starts with a scheme such as `mailto:`. A dot before the colon, or a digit after it,
/// means a host and a port.
fn has_other_scheme(text: &str) -> bool {
    text.split_once(':').is_some_and(|(head, tail)| {
        head.starts_with(|c: char| c.is_ascii_alphabetic())
            && head
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '-')
            && !tail.starts_with(|c: char| c.is_ascii_digit())
    })
}

/// As JavaScript's `trim`, which also strips a byte-order mark and keeps U+0085.
fn js_trim(text: &str) -> &str {
    text.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
}
