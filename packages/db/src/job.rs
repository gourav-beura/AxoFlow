use axoflow_pipeline::Salary;
use axoflow_pipeline::company::{sent_name, shown};
use axoflow_pipeline::stage::JobState;

use crate::error::InvalidJob;

/// Longest URL in bytes that is saved.
pub(crate) const MAX_URL_BYTES: usize = 2048;
/// Longest title and location in characters.
const MAX_SHORT_TEXT_CHARS: usize = 500;
/// Longest description in characters. Feed descriptions run to tens of kilobytes.
const MAX_DESCRIPTION_CHARS: usize = 200_000;
/// Longest salary currency in characters.
const MAX_CURRENCY_CHARS: usize = 10;
/// Longest reason of a change in characters.
const MAX_REASON_CHARS: usize = 2_000;
/// Longest platform, company or requisition ID in characters. Postgres limits how long an indexed value can be.
pub(crate) const MAX_ID_CHARS: usize = 200;
/// The JavaScript date range in milliseconds: a posting date outside it is not a possible date.
const MAX_DATE_MS: f64 = 8.64e15;

/// The source of a posting that the company boards' pull found. The backend's `PULLED_SOURCE` holds the same text; a
/// backend test shows a pulled job's sent name, which fails when the two differ.
pub(crate) const PULLED_SOURCE: &str = "company board";

/// The posting fields of a job, as the feeds and the links give them. Company and title may be missing for a link
/// that has not been read yet.
#[derive(Debug, Clone)]
pub struct Posting {
    pub platform: String,
    pub source: String,
    pub requisition_id: Option<String>,
    /// The board's web name. It identifies the posting, and is shown only through `shown_company`.
    pub company: Option<String>,
    /// The company name the board sent, when it sent one (docs/adr/0064-readable-company-names.md).
    pub company_name: Option<String>,
    pub title: Option<String>,
    pub url: String,
    pub location: Option<String>,
    pub description: Option<String>,
    /// Epoch milliseconds.
    pub posted_at: Option<f64>,
    pub salary: Option<Salary>,
}

/// A job as stored: its ID, its posting, its posting key and its stage state.
#[derive(Debug, Clone)]
pub struct Job {
    pub id: i64,
    pub posting: Posting,
    pub url_key: String,
    /// The reason of the last change.
    pub reason: String,
    pub state: JobState,
}

impl Posting {
    /// The company to show for this posting (see `axoflow_pipeline::company::shown`). None when it has no company.
    pub fn shown_company(&self) -> Option<String> {
        shown_company(
            self.company.as_deref(),
            self.company_name.as_deref(),
            &self.source,
        )
    }

    /// Removes NUL characters (Postgres text cannot hold them), checks the limits, and turns a missing or impossible
    /// posting date into None. A missing or blank optional field is None.
    pub(crate) fn checked(self) -> Result<Posting, InvalidJob> {
        let platform = clean(&self.platform);
        if platform.is_empty() || platform.chars().count() > MAX_ID_CHARS {
            return Err(invalid("platform", "must be 1 to 200 characters"));
        }
        let source = clean(&self.source);
        if source.is_empty() || source.chars().count() > MAX_ID_CHARS {
            return Err(invalid("source", "must be 1 to 200 characters"));
        }
        let requisition_id = optional(self.requisition_id);
        if requisition_id
            .as_ref()
            .is_some_and(|id| id.chars().count() > MAX_ID_CHARS)
        {
            return Err(invalid("requisition ID", "must be at most 200 characters"));
        }
        let company = optional(self.company);
        if company
            .as_ref()
            .is_some_and(|name| name.chars().count() > MAX_ID_CHARS)
        {
            return Err(invalid("company", "must be at most 200 characters"));
        }
        let url = clean(&self.url);
        if url.len() > MAX_URL_BYTES {
            return Err(invalid("url", "must be at most 2048 bytes"));
        }
        if !is_http(&url) {
            return Err(invalid("url", "must be http or https"));
        }
        let title = optional(self.title);
        if title
            .as_ref()
            .is_some_and(|text| text.chars().count() > MAX_SHORT_TEXT_CHARS)
        {
            return Err(invalid("title", "must be at most 500 characters"));
        }
        let location = optional(self.location);
        if location
            .as_ref()
            .is_some_and(|text| text.chars().count() > MAX_SHORT_TEXT_CHARS)
        {
            return Err(invalid("location", "must be at most 500 characters"));
        }
        let description = optional(self.description);
        if description
            .as_ref()
            .is_some_and(|text| text.chars().count() > MAX_DESCRIPTION_CHARS)
        {
            return Err(invalid("description", "must be at most 200000 characters"));
        }
        let currency = self
            .salary
            .as_ref()
            .and_then(|salary| optional(salary.currency.clone()));
        if currency
            .as_ref()
            .is_some_and(|code| code.chars().count() > MAX_CURRENCY_CHARS)
        {
            return Err(invalid("salary currency", "must be at most 10 characters"));
        }
        // A name that is too long or blank is left out, and the job shows the tidied web name.
        let company_name = self.company_name.as_deref().and_then(sent_name);
        Ok(Posting {
            platform,
            source,
            requisition_id,
            company,
            company_name,
            title,
            url,
            location,
            description,
            posted_at: self.posted_at.and_then(possible_date),
            salary: self.salary.map(|salary| Salary {
                min: salary.min.filter(|value| value.is_finite()),
                max: salary.max.filter(|value| value.is_finite()),
                currency,
            }),
        })
    }
}

/// The company a job shows: `shown` for a pulled posting, and the stored company for any other.
pub(crate) fn shown_company(
    company: Option<&str>,
    company_name: Option<&str>,
    source: &str,
) -> Option<String> {
    company.map(|stored| shown(company_name, stored, source == PULLED_SOURCE))
}

fn invalid(field: &'static str, reason: &'static str) -> InvalidJob {
    InvalidJob { field, reason }
}

pub(crate) fn clean(text: &str) -> String {
    text.chars().filter(|ch| *ch != '\0').collect()
}

fn optional(text: Option<String>) -> Option<String> {
    text.map(|text| clean(&text))
        .filter(|text| !text.trim().is_empty())
}

fn is_http(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

/// A finite date in the JavaScript range, as whole milliseconds. Anything else is saved as missing.
fn possible_date(ms: f64) -> Option<f64> {
    (ms.is_finite() && ms.abs() <= MAX_DATE_MS).then(|| ms.trunc())
}

/// The reason of a change, with its NUL characters removed, or an invalid job when it is too long.
pub(crate) fn checked_reason(reason: &str) -> Result<String, InvalidJob> {
    let reason = clean(reason);
    if reason.chars().count() > MAX_REASON_CHARS {
        return Err(invalid("reason", "must be at most 2000 characters"));
    }
    Ok(reason)
}

/// The posted date as stored (whole milliseconds), for a value the checks let through.
pub(crate) fn date_ms(value: Option<f64>) -> Option<i64> {
    value.and_then(possible_date).map(|ms| ms as i64)
}
