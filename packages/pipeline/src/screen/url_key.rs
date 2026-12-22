use alloc::{
    format,
    string::{String, ToString},
    vec::Vec,
};
use spin::Lazy;

use regex::Regex;

use super::pattern::compile;

use super::text::js_trim;

static TRACKING: Lazy<Regex> = Lazy::new(|| {
    compile(
        r"(?i)^(utm_.*|gh_src|lever-(source|origin)(\[\])?|fbclid|gclid|msclkid|mc_cid|mc_eid|trk|trackingid)$",
    )
});
static BOARD_TRACKING: Lazy<Regex> = Lazy::new(|| compile(r"(?i)^(ref|src|source)$"));
static JOB_BOARDS: Lazy<Regex> =
    Lazy::new(|| compile(r"(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com)$"));
static WORKDAY_JOB: Lazy<Regex> = Lazy::new(|| {
    compile(r"^(?:/[a-z]{2}-[A-Z]{2})?/([^/]+)/job/(?:.*/)?[^/]*_([^/_]*[0-9][^/_]*)$")
});

/// One key per posting. It strips too little rather than too much: two keys for one job
/// is a duplicate to notice, one key for two jobs silently loses a job.
pub fn url_key(raw: &str) -> String {
    let trimmed = js_trim(raw);
    let Ok(url) = url::Url::parse(trimmed) else {
        return trimmed.to_string();
    };
    let host = url.host_str().unwrap_or("").to_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host).to_string();
    let host = if host == "boards.greenhouse.io" {
        "job-boards.greenhouse.io".to_string()
    } else {
        host
    };
    let path = url.path().trim_end_matches('/');
    let path = strip_suffix_ci(path, "/apply")
        .or_else(|| strip_suffix_ci(path, "/application"))
        .unwrap_or(path)
        .to_string();

    // Workday repeats a posting under locale and city segments; the trailing requisition ID does not change.
    if host.ends_with(".myworkdayjobs.com")
        && let Some(caps) = WORKDAY_JOB.captures(&path)
    {
        return format!("{host}/{}/{}", &caps[1], &caps[2]);
    }

    let on_board = JOB_BOARDS.is_match(&host);
    let mut pairs: Vec<String> = url
        .query_pairs()
        .filter(|(name, _)| {
            !TRACKING.is_match(name) && !(on_board && BOARD_TRACKING.is_match(name))
        })
        .map(|(name, value)| format!("{name}={value}"))
        .collect();
    // Sorted by UTF-16 code units, as JavaScript's default sort does.
    pairs.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    let query = pairs.join("&");
    if query.is_empty() {
        format!("{host}{path}")
    } else {
        format!("{host}{path}?{query}")
    }
}

/// Case-insensitive suffix removal, as the `/(apply|application)$/i` regex did.
fn strip_suffix_ci<'a>(path: &'a str, suffix: &str) -> Option<&'a str> {
    let split = path.len().checked_sub(suffix.len())?;
    let (head, tail) = (path.get(..split)?, path.get(split..)?);
    tail.eq_ignore_ascii_case(suffix).then_some(head)
}
