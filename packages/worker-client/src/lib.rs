//! The adapter for the apply worker: one HTTP and JSON call for each thing the backend asks of it
//! (docs/adr/0062-live-filling.md). The worker is told values and reports fields; it never calls back.
//!
//! No error holds the address, the token, a value or an answer's body.

mod hands;

pub use hands::{Batch, Choice, ChosenFile, Feedback, FileWanted, Input, Menu, Rect, Size};

use std::net::IpAddr;
use std::time::Duration;

use axoflow_pipeline::fill::{Compare, Kind, LeftField, Note};
use axoflow_pipeline::formfill::{Control, Value as Entry};
use reqwest::{Client, Method, Response, StatusCode, Url, redirect};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// How long one call may take. A frame call waits up to ten seconds in the worker.
const CALL_LIMIT: Duration = Duration::from_secs(8);
const FRAME_LIMIT: Duration = Duration::from_secs(15);
const CONNECT_LIMIT: Duration = Duration::from_secs(2);
/// The largest answer read: a picture of a whole form, or a report with every menu's options, is smaller.
const MAX_BYTES: usize = 16 * 1024 * 1024;
/// How long a plan, which carries the résumé file, may take.
const PLAN_LIMIT: Duration = Duration::from_secs(20);
/// How long putting the person's answers into a held form may take.
const PERSON_LIMIT: Duration = Duration::from_secs(60);
/// The fewest characters of a token.
pub const MIN_TOKEN_CHARS: usize = 32;

/// Why a call failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    /// The settings cannot name a worker.
    Settings,
    /// The worker did not answer, or not as agreed.
    Unreachable,
    /// Five forms are open.
    Busy,
    /// The worker refuses to fill: a wall or the browser is missing.
    NotReady,
    /// The host is not one a form may be opened on.
    Address,
    /// The plan is for another reading of the form.
    FormChanged,
    /// This reading already has a plan.
    AlreadyPlanned,
    /// The fill's state does not allow this.
    State,
    /// The worker has no such fill.
    Missing,
    /// Another device has taken control since, or the fill was never taken over.
    Control,
    /// The user's page stopped renewing, so the block is back on.
    Lapsed,
    /// The file box asked for another file, or for none.
    Gone,
    /// The file box does not take this kind of file.
    Kind,
    /// The worker refuses what was sent.
    Invalid,
}

impl core::fmt::Display for Error {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str(match self {
            Error::Settings => "the worker settings are not valid",
            Error::Unreachable => "the worker did not answer",
            Error::Busy => "the worker is full",
            Error::NotReady => "the worker refuses to fill",
            Error::Address => "the worker refuses the address",
            Error::FormChanged => "the form changed",
            Error::AlreadyPlanned => "the form already has a plan",
            Error::State => "the fill's state does not allow this",
            Error::Missing => "the worker has no such fill",
            Error::Control => "the take-over moved on",
            Error::Lapsed => "the take-over lapsed",
            Error::Gone => "the file box is gone",
            Error::Kind => "the file box refuses this kind of file",
            Error::Invalid => "the worker refuses the request",
        })
    }
}

impl core::error::Error for Error {}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    Opening,
    Filling,
    Pausing,
    Paused,
    NeedsYou,
    /// The plan is filled and the fill waits for its review.
    Filled,
    Done,
    /// The user has the form: the worker does nothing in it.
    TakenOver,
    Ended,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    Captcha,
    CheckBlocked,
    UnknownPage,
    Stopped,
    JobChanged,
    Parked,
    TimeLimit,
    NotOpen,
    Closed,
    BrowserUnavailable,
    BrowserCrashed,
}

impl Reason {
    pub fn as_str(self) -> &'static str {
        match self {
            Reason::Captcha => "captcha",
            Reason::CheckBlocked => "check_blocked",
            Reason::UnknownPage => "unknown_page",
            Reason::Stopped => "stopped",
            Reason::JobChanged => "job_changed",
            Reason::Parked => "parked",
            Reason::TimeLimit => "time_limit",
            Reason::NotOpen => "not_open",
            Reason::Closed => "closed",
            Reason::BrowserUnavailable => "browser_unavailable",
            Reason::BrowserCrashed => "browser_crashed",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Waiting,
    Typing,
    Filled,
    AlreadyThere,
    LeftForYou,
    CouldNotFill,
}

impl Status {
    pub fn as_str(self) -> &'static str {
        match self {
            Status::Waiting => "waiting",
            Status::Typing => "typing",
            Status::Filled => "filled",
            Status::AlreadyThere => "already_there",
            Status::LeftForYou => "left_for_you",
            Status::CouldNotFill => "could_not_fill",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum WireKind {
    Text,
    Email,
    Tel,
    Url,
    LongText,
    Choice,
    File,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum WireNote {
    Choice,
    File,
    Question,
    NotInProfile,
    NameUnclear,
    HasOtherText,
    NoMatch,
    SeveralMatches,
    NoResultInTime,
    School,
    SchoolSeveral,
    NotNeeded,
}

fn wire_note(note: Note) -> WireNote {
    match note {
        Note::Choice => WireNote::Choice,
        Note::File => WireNote::File,
        Note::Question => WireNote::Question,
        Note::NotInProfile => WireNote::NotInProfile,
        Note::NameUnclear => WireNote::NameUnclear,
        Note::HasOtherText => WireNote::HasOtherText,
        Note::NoMatch => WireNote::NoMatch,
        Note::SeveralMatches => WireNote::SeveralMatches,
        Note::NoResultInTime => WireNote::NoResultInTime,
        Note::School => WireNote::School,
        Note::SchoolSeveral => WireNote::SchoolSeveral,
        Note::NotNeeded => WireNote::NotNeeded,
    }
}

/// One field of the form. It never holds what is in the box.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Field {
    pub key: String,
    pub id: Option<String>,
    pub label: String,
    pub kind: Kind,
    pub required: bool,
    pub status: Status,
    pub note: Option<Note>,
    pub control: Control,
    /// The texts of the options, as read from the page.
    pub options: Vec<String>,
    pub max_length: Option<usize>,
    pub multiple: bool,
    pub accepts_pdf: bool,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum WireControl {
    Input,
    Textarea,
    Select,
    Radio,
    Checkbox,
    Combobox,
    File,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WireField {
    key: String,
    dom_id: Option<String>,
    label: String,
    kind: WireKind,
    required: bool,
    status: Status,
    note: Option<WireNote>,
    control: WireControl,
    options: Vec<String>,
    max_length: Option<usize>,
    multiple: bool,
    accepts_pdf: bool,
}

impl From<WireField> for Field {
    fn from(field: WireField) -> Field {
        Field {
            key: field.key,
            id: field.dom_id,
            label: field.label,
            kind: match field.kind {
                WireKind::Text => Kind::Text,
                WireKind::Email => Kind::Email,
                WireKind::Tel => Kind::Tel,
                WireKind::Url => Kind::Url,
                WireKind::LongText => Kind::LongText,
                WireKind::Choice => Kind::Choice,
                WireKind::File => Kind::File,
                WireKind::Other => Kind::Other,
            },
            required: field.required,
            status: field.status,
            note: field.note.map(|note| match note {
                WireNote::Choice => Note::Choice,
                WireNote::File => Note::File,
                WireNote::Question => Note::Question,
                WireNote::NotInProfile => Note::NotInProfile,
                WireNote::NameUnclear => Note::NameUnclear,
                WireNote::HasOtherText => Note::HasOtherText,
                WireNote::NoMatch => Note::NoMatch,
                WireNote::SeveralMatches => Note::SeveralMatches,
                WireNote::NoResultInTime => Note::NoResultInTime,
                WireNote::School => Note::School,
                WireNote::SchoolSeveral => Note::SchoolSeveral,
                WireNote::NotNeeded => Note::NotNeeded,
            }),
            control: match field.control {
                WireControl::Input => Control::Input,
                WireControl::Textarea => Control::Textarea,
                WireControl::Select => Control::Select,
                WireControl::Radio => Control::Radio,
                WireControl::Checkbox => Control::Checkbox,
                WireControl::Combobox => Control::Combobox,
                WireControl::File => Control::File,
            },
            options: field.options,
            max_length: field.max_length,
            multiple: field.multiple,
            accepts_pdf: field.accepts_pdf,
        }
    }
}

/// One live field as the gate reads it. `value` is never logged.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct InspectField {
    pub key: String,
    pub label: String,
    pub required: bool,
    pub value: String,
    pub file: Option<InspectFile>,
    pub prefilled: bool,
}

/// An attached file's size and SHA-256. The name is not sent.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InspectFile {
    pub bytes: u64,
    pub sha256: String,
}

/// The live form as the gate reads it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Inspect {
    pub form_version: u32,
    pub fields: Vec<InspectField>,
    pub submits: u32,
}

/// What the worker reports after the one Submit click. No typed value.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ClickOutcome {
    pub clicked: bool,
    pub sends: Sends,
    pub proved_unsent: bool,
    pub code: bool,
    pub captcha: bool,
}

/// Where one fill stands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Report {
    pub state: State,
    pub reason: Option<Reason>,
    /// Grows by one each time the form is read. Zero before the first reading.
    pub form_version: u32,
    pub fields: Vec<Field>,
    /// Some once the user has taken over.
    pub take_over: Option<TakeOver>,
    /// True once the worker has finished the first read of the page.
    pub form_read: bool,
    /// Set while the person has shared control.
    pub share: Option<Share>,
    /// Field keys the person changed or cleared. Never a typed value.
    pub person_edits: Vec<String>,
}

/// Where shared control stands in the worker.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Share {
    /// The person's page renews the hold. Blocks stay on.
    pub connected: bool,
}

/// Where a take-over stands in the worker.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Sends {
    None,
    Sent,
    /// Sent, and answered with an error status.
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TakeOver {
    /// The user's page renews the lift.
    pub connected: bool,
    pub sends: Sends,
    /// The host of the last send that was refused.
    pub blocked: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WireReport {
    #[serde(rename = "id")]
    _id: String,
    state: State,
    reason: Option<Reason>,
    form_version: u32,
    fields: Vec<WireField>,
    take_over: Option<TakeOver>,
    form_read: bool,
    share: Option<Share>,
    person_edits: Vec<String>,
}

impl From<WireReport> for Report {
    fn from(report: WireReport) -> Report {
        Report {
            state: report.state,
            reason: report.reason,
            form_version: report.form_version,
            fields: report.fields.into_iter().map(Field::from).collect(),
            take_over: report.take_over,
            form_read: report.form_read,
            share: report.share,
            person_edits: report.person_edits,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Health {
    pub version: String,
    pub browser: String,
    pub ready: bool,
    pub problem: Option<String>,
}

impl Health {
    /// The worker found one of the two walls around the page missing.
    pub fn walls_missing(&self) -> bool {
        self.problem.as_deref() == Some("walls")
    }
}

/// What goes into one field.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Planned {
    pub key: String,
    pub value: Entry,
}

/// The file that a `Resume` value attaches.
#[derive(Clone, PartialEq, Eq)]
pub struct Attachment {
    pub name: String,
    pub bytes: Vec<u8>,
}

impl core::fmt::Debug for Attachment {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("Attachment(..)")
    }
}

/// One answer the person typed or chose for a held form. A search pick names the query and the option text.
#[derive(Clone, PartialEq, Eq)]
pub enum PersonValue {
    Text {
        key: String,
        value: String,
        compare: Compare,
    },
    Choose {
        key: String,
        choose: Vec<String>,
    },
    Pick {
        key: String,
        query: String,
        text: String,
    },
}

impl core::fmt::Debug for PersonValue {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            PersonValue::Text { key, compare, .. } => f
                .debug_struct("Text")
                .field("key", key)
                .field("compare", compare)
                .finish_non_exhaustive(),
            PersonValue::Choose { key, choose } => f
                .debug_struct("Choose")
                .field("key", key)
                .field("count", &choose.len())
                .finish(),
            PersonValue::Pick { key, .. } => f
                .debug_struct("Pick")
                .field("key", key)
                .finish_non_exhaustive(),
        }
    }
}

/// The option texts a search box showed, or why none came. Debug prints no query and no option text.
#[derive(Clone, PartialEq, Eq)]
pub struct Matches {
    pub options: Vec<String>,
    pub reason: Option<String>,
}

impl core::fmt::Debug for Matches {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Matches")
            .field("count", &self.options.len())
            .field("reason", &self.reason)
            .finish()
    }
}

/// The values for one reading of the form.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FormPlan {
    pub values: Vec<Planned>,
    pub left: Vec<LeftField>,
    /// Needed when a value is `Resume`; such a value is left out when there is no file.
    pub file: Option<Attachment>,
    /// The worker reads the form again after filling and waits, rather than finishes.
    pub hold: bool,
}

/// Standard base64 with padding, for the file in a plan.
fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let group = (0..3).fold(0u32, |group, at| {
            (group << 8) | u32::from(chunk.get(at).copied().unwrap_or(0))
        });
        for place in 0..4 {
            if place <= chunk.len() {
                let index = (group >> (18 - 6 * place)) & 63;
                let letter = usize::try_from(index).ok().and_then(|i| ALPHABET.get(i));
                out.push(letter.map_or('=', |letter| char::from(*letter)));
            } else {
                out.push('=');
            }
        }
    }
    out
}

fn wire_value(planned: &Planned, file: Option<&Attachment>) -> Option<Value> {
    let key = &planned.key;
    Some(match &planned.value {
        Entry::Text { text, compare } => {
            let compare = match compare {
                Compare::Exact => "exact",
                Compare::Digits => "digits",
            };
            json!({ "key": key, "value": text, "compare": compare })
        }
        Entry::Choose(options) => json!({ "key": key, "choose": options }),
        Entry::Search {
            query,
            retry,
            matches,
        } => {
            json!({ "key": key, "search": { "query": query, "retry": retry, "matches": matches } })
        }
        Entry::Exact { query, name } => {
            json!({ "key": key, "exact": { "query": query, "name": name } })
        }
        Entry::Resume => {
            let file = file?;
            json!({ "key": key, "file": { "name": file.name, "data": base64(&file.bytes) } })
        }
    })
}

/// What the person asks of an open fill.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Pause,
    Continue,
    CarryOn,
    Stop,
    /// The review is over: take the picture and be done.
    Finish,
}

impl Action {
    pub fn as_str(self) -> &'static str {
        match self {
            Action::Pause => "pause",
            Action::Continue => "continue",
            Action::CarryOn => "carry_on",
            Action::Stop => "stop",
            Action::Finish => "finish",
        }
    }
}

/// Why a fill is ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum End {
    Stopped,
    JobChanged,
    Parked,
    TimeLimit,
    /// Only closes the browser of a fill that is done.
    Finished,
}

impl End {
    pub fn as_str(self) -> &'static str {
        match self {
            End::Stopped => "stopped",
            End::JobChanged => "job_changed",
            End::Parked => "parked",
            End::TimeLimit => "time_limit",
            End::Finished => "finished",
        }
    }
}

/// One picture of the page and its number.
#[derive(Clone, PartialEq, Eq)]
pub struct Picture {
    pub number: u64,
    pub jpeg: Vec<u8>,
}

impl core::fmt::Debug for Picture {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        write!(f, "Picture({})", self.number)
    }
}

/// The one worker. Its `Debug` output holds no address and no token.
#[derive(Clone)]
pub struct Worker {
    client: Client,
    base: Url,
    token: String,
}

impl core::fmt::Debug for Worker {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("Worker(..)")
    }
}

/// `http://`, a loopback IP address and a port, and nothing else.
fn worker_address(text: &str) -> Option<Url> {
    let url = Url::parse(text).ok()?;
    let host = url
        .host_str()?
        .trim_start_matches('[')
        .trim_end_matches(']');
    let loopback = host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback());
    let plain = url.scheme() == "http"
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none()
        && url.username().is_empty()
        && url.password().is_none();
    (loopback && plain).then_some(url)
}

/// An ID the worker made: it goes into a path, so only letters and digits pass.
fn checked_id(id: &str) -> Result<&str, Error> {
    let plain = !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric());
    if plain { Ok(id) } else { Err(Error::Missing) }
}

/// The body, up to the limit.
async fn read(mut response: Response) -> Result<Vec<u8>, Error> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| Error::Unreachable)? {
        if bytes.len() + chunk.len() > MAX_BYTES {
            return Err(Error::Unreachable);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

async fn parsed<T: DeserializeOwned>(response: Response) -> Result<T, Error> {
    serde_json::from_slice(&read(response).await?).map_err(|_| Error::Unreachable)
}

/// The error an answer that is not a success names.
async fn refusal(response: Response) -> Error {
    #[derive(Deserialize)]
    struct Body {
        error: String,
    }
    let status = response.status();
    let word = parsed::<Body>(response).await.map(|body| body.error);
    match (status, word.as_deref()) {
        (StatusCode::NOT_FOUND, _) => Error::Missing,
        (StatusCode::CONFLICT, Ok("busy")) => Error::Busy,
        (StatusCode::CONFLICT, Ok("form_changed")) => Error::FormChanged,
        (StatusCode::CONFLICT, Ok("already_planned")) => Error::AlreadyPlanned,
        (StatusCode::CONFLICT, Ok("state")) => Error::State,
        (StatusCode::CONFLICT, Ok("control")) => Error::Control,
        (StatusCode::CONFLICT, Ok("lapsed")) => Error::Lapsed,
        (StatusCode::CONFLICT, Ok("gone")) => Error::Gone,
        (StatusCode::UNPROCESSABLE_ENTITY, Ok("kind")) => Error::Kind,
        (StatusCode::BAD_REQUEST, _) => Error::Invalid,
        (StatusCode::UNPROCESSABLE_ENTITY, _) => Error::Address,
        (StatusCode::SERVICE_UNAVAILABLE, _) => Error::NotReady,
        _ => Error::Unreachable,
    }
}

impl Worker {
    /// The worker at `address` (`http://127.0.0.1:8161`) with its token. Nothing is sent.
    pub fn new(address: &str, token: &str) -> Result<Worker, Error> {
        let base = worker_address(address).ok_or(Error::Settings)?;
        if token.chars().count() < MIN_TOKEN_CHARS
            || !token.bytes().all(|byte| byte.is_ascii_graphic())
        {
            return Err(Error::Settings);
        }
        let client = Client::builder()
            .no_proxy()
            .redirect(redirect::Policy::none())
            .connect_timeout(CONNECT_LIMIT)
            .build()
            .map_err(|_| Error::Settings)?;
        Ok(Worker {
            client,
            base,
            token: token.to_string(),
        })
    }

    async fn send(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
        limit: Duration,
    ) -> Result<Response, Error> {
        let url = self.base.join(path).map_err(|_| Error::Settings)?;
        let mut request = self
            .client
            .request(method, url)
            .timeout(limit)
            .header("Authorization", format!("Bearer {}", self.token));
        if let Some(body) = body {
            request = request
                .header("Content-Type", "application/json")
                .body(body.to_string());
        }
        let response = request.send().await.map_err(|_| Error::Unreachable)?;
        if response.status().is_success() {
            Ok(response)
        } else {
            Err(refusal(response).await)
        }
    }

    pub async fn health(&self) -> Result<Health, Error> {
        parsed(self.send(Method::GET, "health", None, CALL_LIMIT).await?).await
    }

    /// The fills that hold a browser.
    pub async fn fills(&self) -> Result<Vec<String>, Error> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Body {
            ids: Vec<String>,
        }
        let response = self.send(Method::GET, "fills", None, CALL_LIMIT).await?;
        Ok(parsed::<Body>(response).await?.ids)
    }

    /// Opens the form and returns the fill's ID.
    pub async fn start(&self, url: &str) -> Result<String, Error> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Body {
            id: String,
        }
        let response = self
            .send(
                Method::POST,
                "fills",
                Some(json!({ "url": url })),
                CALL_LIMIT,
            )
            .await?;
        Ok(parsed::<Body>(response).await?.id)
    }

    pub async fn report(&self, id: &str) -> Result<Report, Error> {
        let path = format!("fills/{}", checked_id(id)?);
        let response = self.send(Method::GET, &path, None, CALL_LIMIT).await?;
        Ok(parsed::<WireReport>(response).await?.into())
    }

    /// Sends the values for one reading of the form.
    pub async fn plan(&self, id: &str, form_version: u32, plan: &FormPlan) -> Result<(), Error> {
        let path = format!("fills/{}/plan", checked_id(id)?);
        let values: Vec<Value> = plan
            .values
            .iter()
            .filter_map(|value| wire_value(value, plan.file.as_ref()))
            .collect();
        let left: Vec<Value> = plan
            .left
            .iter()
            .map(|field| json!({ "key": field.key, "note": wire_note(field.note) }))
            .collect();
        let mut body = json!({ "formVersion": form_version, "values": values, "left": left });
        if let Some(members) = body.as_object_mut().filter(|_| plan.hold) {
            members.insert("hold".to_string(), Value::Bool(true));
        }
        self.send(Method::PUT, &path, Some(body), PLAN_LIMIT)
            .await?;
        Ok(())
    }

    /// Puts the person's answers into a held finished form and returns the report after the reread.
    pub async fn person_fill(
        &self,
        id: &str,
        form_version: u32,
        values: &[PersonValue],
    ) -> Result<Report, Error> {
        let path = format!("fills/{}/answers", checked_id(id)?);
        let values: Vec<Value> = values
            .iter()
            .map(|value| match value {
                PersonValue::Text {
                    key,
                    value,
                    compare,
                } => {
                    let compare = match compare {
                        Compare::Exact => "exact",
                        Compare::Digits => "digits",
                    };
                    json!({ "key": key, "value": value, "compare": compare })
                }
                PersonValue::Choose { key, choose } => json!({ "key": key, "choose": choose }),
                PersonValue::Pick { key, query, text } => {
                    json!({ "key": key, "pick": { "query": query, "text": text } })
                }
            })
            .collect();
        let body = json!({ "formVersion": form_version, "values": values });
        let response = self
            .send(Method::PUT, &path, Some(body), PERSON_LIMIT)
            .await?;
        Ok(parsed::<WireReport>(response).await?.into())
    }

    /// Types a query into a search box and returns the option texts. Nothing is clicked.
    pub async fn person_matches(
        &self,
        id: &str,
        form_version: u32,
        key: &str,
        query: &str,
    ) -> Result<Matches, Error> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Body {
            options: Vec<String>,
            reason: Option<String>,
        }
        let path = format!("fills/{}/matches", checked_id(id)?);
        let body = json!({ "formVersion": form_version, "key": key, "query": query });
        let response = self
            .send(Method::PUT, &path, Some(body), PERSON_LIMIT)
            .await?;
        let parsed = parsed::<Body>(response).await?;
        Ok(Matches {
            options: parsed.options,
            reason: parsed.reason,
        })
    }

    pub async fn control(&self, id: &str, action: Action) -> Result<Report, Error> {
        let path = format!("fills/{}/control", checked_id(id)?);
        let body = json!({ "action": action.as_str() });
        let response = self
            .send(Method::POST, &path, Some(body), CALL_LIMIT)
            .await?;
        Ok(parsed::<WireReport>(response).await?.into())
    }

    /// A picture newer than `after`, waiting up to ten seconds for one.
    pub async fn frame(&self, id: &str, after: u64) -> Result<Option<Picture>, Error> {
        let path = format!("fills/{}/frame?after={after}", checked_id(id)?);
        let response = self.send(Method::GET, &path, None, FRAME_LIMIT).await?;
        if response.status() == StatusCode::NO_CONTENT {
            return Ok(None);
        }
        let number = response
            .headers()
            .get("AxoFlow-Frame")
            .and_then(|value| value.to_str().ok())
            .and_then(|text| text.parse::<u64>().ok())
            .ok_or(Error::Unreachable)?;
        Ok(Some(Picture {
            number,
            jpeg: read(response).await?,
        }))
    }

    /// Live values and Submit controls for the gate. The answer holds typed values; the caller does not log them.
    pub async fn inspect(&self, id: &str) -> Result<Inspect, Error> {
        let path = format!("fills/{}/inspect", checked_id(id)?);
        let response = self.send(Method::GET, &path, None, PERSON_LIMIT).await?;
        parsed::<Inspect>(response).await
    }

    /// Hold the form for Ask. The agent does not fill.
    pub async fn ask_hold(&self, id: &str) -> Result<(), Error> {
        let path = format!("fills/{}/ask-hold", checked_id(id)?);
        self.send(Method::POST, &path, Some(json!({})), CALL_LIMIT)
            .await?;
        Ok(())
    }

    /// End the Ask hold. `restore_share` gives shared control back.
    pub async fn ask_release(&self, id: &str, restore_share: bool) -> Result<(), Error> {
        let path = format!("fills/{}/ask-release", checked_id(id)?);
        self.send(
            Method::POST,
            &path,
            Some(json!({ "restoreShare": restore_share })),
            CALL_LIMIT,
        )
        .await?;
        Ok(())
    }

    /// Clicks Submit once on a held form. The backend has already saved `submitting`.
    pub async fn submit(&self, id: &str) -> Result<ClickOutcome, Error> {
        let path = format!("fills/{}/submit", checked_id(id)?);
        let response = self
            .send(Method::POST, &path, Some(json!({})), PERSON_LIMIT)
            .await?;
        parsed::<ClickOutcome>(response).await
    }

    /// Hands the same browser to the person after a code or CAPTCHA. Does not take the form over.
    pub async fn finish_hands(
        &self,
        id: &str,
        size: hands::Size,
    ) -> Result<(String, hands::Feedback), Error> {
        self.finish_claim(id, size).await
    }

    /// Ends a fill. It succeeds also when the fill has already ended.
    pub async fn end(&self, id: &str, reason: End) -> Result<(), Error> {
        let path = format!("fills/{}", checked_id(id)?);
        let body = json!({ "reason": reason.as_str() });
        // Closing a hung browser takes the worker up to five seconds, and its last picture three.
        self.send(Method::DELETE, &path, Some(body), FRAME_LIMIT)
            .await?;
        Ok(())
    }
}
