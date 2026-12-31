//! The Reviewer, Writer and Approver loop of one fill (docs/adr/0064-fill-the-whole-form.md). The core decides what code
//! places and what a model's answer must pass; this calls the models, within the day's writing limit, and turns each
//! reading of the form into the next plan or the verdict. At most two rounds. The worker is told values only.
//!
//! The values are read once, when the fill first reads its form. No log line holds one.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime};

use axoflow_db::{CallOutcome, FormStation, ResumePlace, Store};
use axoflow_langfuse::Account;
use axoflow_pipeline::answers::{Key, Reply};
use axoflow_pipeline::fill::{Kind, LeftField, Note};
use axoflow_pipeline::formfill::{
    Asked, Context, Control, Decision, Item, MAX_FIELDS, MAX_READINGS, MAX_ROUNDS, Reading, Source,
    Value, Why, Written, after_reading, asks_after_location_search, check_written, decide,
    settle_follow_ups, text_limit,
};
use axoflow_pipeline::letter::writing_ceiling;
use axoflow_pipeline::model_call::cost_nanodollars;
use axoflow_pipeline::profile::Details;
use axoflow_pipeline::stage::Stage;
use axoflow_resume::{
    CallEnd, CallFailure, ClaudeLetters, FormCall, FormRequest, LetterCall, ReadSource, SentField,
    form_block, form_bytes, form_record, letter_candidate, profile_block,
};
use axoflow_storage::{Storage, sha256_hex};
use axoflow_worker_client::{Attachment, Field, FormPlan, Planned, Status};

use crate::tracing::Tracer;
use crate::writing::Writing;

/// The words before the name of a cover letter, as the dashboard copies it.
const SIGN_OFF: &str = "Best regards,";

/// What the loop needs beside the worker and the store. The default calls no model and attaches no file.
#[derive(Clone, Default)]
pub struct Helpers {
    pub claude: Option<ClaudeLetters>,
    pub tracer: Tracer,
    pub storage: Option<Storage>,
    pub writing: Writing,
}

/// Why the loop could not ask a model, which keeps a fill from being approved.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Problem {
    NoKey,
    Limit,
    Model,
    TooManyFields,
    Changing,
}

impl Problem {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Problem::NoKey => "no_key",
            Problem::Limit => "limit_reached",
            Problem::Model => "model_failed",
            Problem::TooManyFields => "too_many_fields",
            Problem::Changing => "keeps_changing",
        }
    }
}

/// The step the loop is at, for the Live tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Step {
    Reading,
    Writing,
    Letter,
    Filling,
    Checking,
}

impl Step {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Step::Reading => "reading",
            Step::Writing => "writing",
            Step::Letter => "waiting_for_letter",
            Step::Filling => "filling",
            Step::Checking => "checking",
        }
    }
}

/// What the person is told of one field.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Info {
    pub source: Source,
    pub answer: Option<String>,
    pub round: u32,
    pub reason: Option<String>,
    /// The note the person sees, when the loop changed it from the worker's: a follow-up box that does apply after all.
    pub note: Option<Note>,
}

/// What the list shows of a fill's loop.
#[derive(Debug, Clone, Default)]
pub(crate) struct Shown {
    pub step: Option<Step>,
    pub round: u32,
    pub fields: BTreeMap<String, Info>,
    /// Whether the filled form passed every check. None until the loop has ended.
    pub approved: Option<bool>,
    pub problem: Option<Problem>,
}

/// Where the loop asks whether the fill is still wanted, and says where it is.
pub(crate) trait Watch: Sync {
    fn wanted(&self) -> bool;
    fn show(&self, shown: &Shown);
}

/// The next thing to tell the worker.
pub(crate) enum Next {
    Plan(FormPlan),
    Finish,
    /// The fill was stopped while the loop worked.
    Stopped,
}

#[derive(Debug, Clone)]
struct Memo {
    item: Item,
    source: Source,
    value: Option<Value>,
    why: Option<Why>,
    /// What was found wrong with the Writer's answer.
    findings: Vec<String>,
    /// Whether the Writer answers this field.
    written: bool,
    /// A follow-up box that was "not needed" when planned, and is left for the person: its earlier field did not choose
    /// what its condition names, once the form was checked.
    demoted: bool,
    /// The box holds the text of an earlier round, which failed, and the Writer did not give a new one. It is never
    /// planned again and the field fails with its reason.
    stale: bool,
    round: u32,
}

/// What the answers are made from, read once.
struct Snapshot {
    details: Details,
    answers: Vec<(Key, Reply)>,
    company: Option<String>,
    location: Option<String>,
    email: Option<String>,
    resume: Option<Attachment>,
}

impl Snapshot {
    fn context(&self) -> Context<'_> {
        Context {
            details: &self.details,
            answers: &self.answers,
            company: self.company.as_deref(),
            location: self.location.as_deref(),
            has_resume: self.resume.is_some(),
        }
    }
}

pub(crate) struct Loop {
    job_id: i64,
    account_id: i64,
    snapshot: Option<Snapshot>,
    memo: BTreeMap<String, Memo>,
    readings: u32,
    /// The form changes without end or has too many fields: nothing more is typed. Set by the first such problem, which
    /// `shown.problem` may not record when another came first.
    halted: bool,
    pub(crate) shown: Shown,
    /// When waiting for a letter ends.
    letter_until: Instant,
    poll: Duration,
    /// Set once a model could not be asked, so no further call is tried.
    stopped_calls: AtomicBool,
    /// A location search that had shown options has already been given to the Writer after a miss.
    location_asked: bool,
    /// Fields the person edited. Their values are never sent to a model.
    person_edits: std::collections::BTreeSet<String>,
}

fn item_of(field: &Field) -> Item {
    Item {
        key: field.key.clone(),
        id: field.id.clone(),
        label: field.label.clone(),
        kind: field.kind,
        control: field.control,
        options: field.options.clone(),
        required: field.required,
        max_length: field.max_length,
        multiple: field.multiple,
        accepts_pdf: field.accepts_pdf,
    }
}

fn kind_word(item: &Item) -> &'static str {
    match item.control {
        Control::Select | Control::Combobox => "menu",
        Control::Radio | Control::Checkbox => "choice",
        Control::Textarea => "long text",
        Control::File => "file",
        Control::Input => "text",
    }
}

fn sent(item: &Item) -> SentField {
    SentField {
        key: item.key.clone(),
        label: item.label.clone(),
        kind: kind_word(item),
        options: item.options.clone(),
        max_length: item.options.is_empty().then(|| text_limit(item)),
        ..SentField::default()
    }
}

fn left_note(item: &Item, source: Source, why: Option<Why>) -> Note {
    match (item.kind, why) {
        (_, Some(Why::NotNeeded)) => Note::NotNeeded,
        (Kind::File, _) => Note::File,
        (Kind::Choice, _) => Note::Choice,
        (_, Some(Why::NoAnswer)) if source == Source::Profile => Note::NotInProfile,
        _ => Note::Question,
    }
}

impl Loop {
    pub(crate) fn new(job_id: i64, account_id: i64, letter_wait: Duration, poll: Duration) -> Loop {
        Loop {
            job_id,
            account_id,
            snapshot: None,
            memo: BTreeMap::new(),
            readings: 0,
            halted: false,
            shown: Shown {
                round: 1,
                ..Shown::default()
            },
            letter_until: Instant::now() + letter_wait,
            poll,
            stopped_calls: AtomicBool::new(false),
            location_asked: false,
            person_edits: std::collections::BTreeSet::new(),
        }
    }

    pub(crate) fn keep_person_edits(&mut self, keys: &[String]) {
        self.person_edits.extend(keys.iter().cloned());
    }

    async fn load(&self, store: &Store, helpers: &Helpers) -> Result<Snapshot, axoflow_db::Error> {
        let profile = store.profile(self.account_id).await?;
        let answers = store.answers(self.account_id).await?;
        let job = store.fill_job(self.account_id, self.job_id).await?;
        let location = store
            .job_detail(self.account_id, self.job_id)
            .await?
            .and_then(|detail| detail.view.job.posting.location);
        let email = store.account_email(self.account_id).await?;
        let file_name = profile
            .as_ref()
            .and_then(|profile| profile.resume.as_ref())
            .map(|resume| resume.file_name.clone());
        let resume = match (file_name, store.resume_file(self.account_id).await?) {
            (Some(name), Some(file)) => {
                let bytes = match file.place {
                    ResumePlace::Database(bytes) => Some(bytes),
                    ResumePlace::Store(stored) => match &helpers.storage {
                        Some(storage) => storage.get(&stored.key).await.ok().filter(|bytes| {
                            i64::try_from(bytes.len()).is_ok_and(|len| len == stored.size_bytes)
                                && sha256_hex(bytes) == stored.sha256
                        }),
                        None => None,
                    },
                };
                bytes.map(|bytes| Attachment { name, bytes })
            }
            _ => None,
        };
        Ok(Snapshot {
            details: profile.map(|profile| profile.details).unwrap_or_default(),
            answers: answers
                .into_iter()
                .map(|answer| (answer.key, answer.reply))
                .collect(),
            company: job.as_ref().and_then(|job| job.company.clone()),
            location,
            email,
            resume,
        })
    }

    fn step(&mut self, watch: &impl Watch, step: Step) {
        self.shown.step = Some(step);
        watch.show(&self.shown);
    }

    fn problem(&mut self, problem: Problem) {
        self.shown.problem.get_or_insert(problem);
        self.stopped_calls.store(true, Ordering::SeqCst);
    }

    /// One call, paid for from the writing day before it is made, settled and traced after. The call runs on its own
    /// task, so its cost is recorded even when nothing waits for it any more. None when there is no usable answer.
    async fn call<T, F>(
        &mut self,
        store: &Store,
        helpers: &Helpers,
        request: FormRequest,
        station: FormStation,
        run: F,
    ) -> Option<T>
    where
        T: Send + 'static,
        F: FnOnce(ClaudeLetters, FormRequest) -> tokio::task::JoinHandle<CallEnd<T>> + Send,
    {
        if self.stopped_calls.load(Ordering::SeqCst) {
            return None;
        }
        let Some(claude) = helpers.claude.clone() else {
            self.problem(Problem::NoKey);
            return None;
        };
        let call = request.call;
        let ceiling = form_bytes(&request).and_then(|bytes| writing_ceiling(call.model(), bytes));
        let Some(ceiling) = ceiling else {
            self.problem(Problem::Model);
            return None;
        };
        let reserved = store
            .reserve_form(self.job_id, self.shown.round, station, ceiling, None)
            .await;
        let id = match reserved {
            Ok(Some(id)) => id,
            Ok(None) => {
                self.problem(Problem::Limit);
                return None;
            }
            Err(_) => {
                eprintln!("fill: job {}: a call could not be reserved", self.job_id);
                self.problem(Problem::Model);
                return None;
            }
        };
        let account = self
            .snapshot
            .as_ref()
            .and_then(|snapshot| snapshot.email.clone())
            .map(|email| Account {
                user_id: email,
                session_id: None,
            });
        let (store, tracer, job_id) = (store.clone(), helpers.tracer.clone(), self.job_id);
        let block_bytes: Vec<usize> = request.blocks.iter().map(String::len).collect();
        let start = SystemTime::now();
        let clock = Instant::now();
        let answer = run(claude, request);
        let settled = tokio::spawn(async move {
            let end = answer.await.ok()?;
            let failure = end.result.as_ref().err().copied();
            let spent = match failure {
                Some(CallFailure::NotRun) => Some(0),
                Some(CallFailure::Unclear) => None,
                _ => end
                    .tokens
                    .and_then(|tokens| cost_nanodollars(call.model(), tokens)),
            };
            let outcome = match failure {
                None => CallOutcome::Ok,
                Some(CallFailure::NotRun) => CallOutcome::Refused,
                Some(CallFailure::Unclear) => CallOutcome::Unclear,
                Some(CallFailure::Declined) => CallOutcome::Declined,
                Some(CallFailure::Unusable) => CallOutcome::Unusable,
            };
            if store.settle_form(id, spent, outcome).await.is_err() {
                eprintln!("fill: job {job_id}: a call's cost could not be stored");
            }
            let traced = form_record(
                call,
                LetterCall {
                    job_id,
                    block_bytes: &block_bytes,
                    model: end.model.as_deref(),
                    tokens: end.tokens,
                    request_id: end.request_id.as_deref(),
                    output: None,
                    failure,
                },
            );
            tracer.send(traced, account, start, clock.elapsed());
            end.result.ok()
        });
        match settled.await {
            Ok(Some(value)) => Some(value),
            _ => {
                self.problem(Problem::Model);
                None
            }
        }
    }

    fn remember(&mut self, item: Item, decision: Decision) {
        let mut memo = Memo {
            source: Source::You,
            value: None,
            why: None,
            findings: Vec::new(),
            written: false,
            demoted: false,
            stale: false,
            round: self.shown.round,
            item,
        };
        match decision {
            Decision::Place { source, value } => {
                memo.source = source;
                memo.value = Some(value);
            }
            Decision::Leave { source, why } => {
                memo.source = source;
                memo.why = Some(why);
            }
            Decision::Write { source } => {
                memo.source = source;
                memo.written = true;
            }
            Decision::Letter => {
                memo.source = Source::Write;
                memo.why = Some(Why::NoLetter);
            }
            // Nothing read it, so it stays yours.
            Decision::Ask => memo.why = Some(Why::OnlyYou),
        }
        self.memo.insert(memo.item.key.clone(), memo);
    }

    /// Decides every field that was not there before: by rule, then by the Reviewer's reading, the Writer and the
    /// letter. The keys of the new fields, in page order.
    async fn answer_new(
        &mut self,
        store: &Store,
        helpers: &Helpers,
        watch: &impl Watch,
        fields: &[Field],
    ) -> Vec<String> {
        let new: Vec<usize> = (0..fields.len())
            .filter(|at| {
                fields
                    .get(*at)
                    .is_some_and(|f| !self.memo.contains_key(&f.key))
            })
            .collect();
        if new.is_empty() {
            return Vec::new();
        }
        self.step(watch, Step::Reading);
        let items: Vec<Item> = fields.iter().map(item_of).collect();
        let Some(snapshot) = self.snapshot.as_ref() else {
            return Vec::new();
        };
        let decisions = decide(&items, &snapshot.context());
        let mut fresh: Vec<(Item, Decision)> = new
            .iter()
            .filter_map(|at| Some((items.get(*at)?.clone(), decisions.get(*at)?.clone())))
            .collect();

        let asked: Vec<SentField> = fresh
            .iter()
            .filter(|(_, decision)| *decision == Decision::Ask)
            .map(|(item, _)| sent(item))
            .collect();
        if !asked.is_empty() {
            let request = FormRequest {
                call: FormCall::Read,
                blocks: vec![form_block(&snapshot.details, &asked)],
            };
            let readings = self
                .call(store, helpers, request, FormStation::Reader, |claude, r| {
                    tokio::spawn(async move { claude.read_form(&r).await })
                })
                .await;
            let Some(snapshot) = self.snapshot.as_ref() else {
                return Vec::new();
            };
            let readings: Option<Vec<Reading>> = readings.map(|entries| {
                entries
                    .into_iter()
                    .map(|entry| Reading {
                        key: entry.key,
                        asked: match entry.source {
                            ReadSource::Profile => Asked::Profile,
                            ReadSource::SavedAnswer => Asked::SavedAnswer,
                            ReadSource::Write => Asked::Write,
                            ReadSource::You => Asked::You,
                        },
                        question: entry.question,
                        country: entry.country,
                        meanings: entry
                            .meanings
                            .into_iter()
                            .filter_map(|m| Some((usize::try_from(m.option).ok()?, m.value)))
                            .collect(),
                    })
                    .collect()
            });
            for (item, decision) in &mut fresh {
                if *decision != Decision::Ask {
                    continue;
                }
                *decision = match &readings {
                    Some(readings) => after_reading(
                        item,
                        &snapshot.context(),
                        readings.iter().find(|r| r.key == item.key),
                    ),
                    None => Decision::Leave {
                        source: Source::You,
                        why: Why::NotChecked,
                    },
                };
            }
        }

        let keys: Vec<String> = fresh.iter().map(|(item, _)| item.key.clone()).collect();
        let letters: Vec<String> = fresh
            .iter()
            .filter(|(_, decision)| *decision == Decision::Letter)
            .map(|(item, _)| item.key.clone())
            .collect();
        for (item, decision) in fresh {
            self.remember(item, decision);
        }
        let written: Vec<String> = keys
            .iter()
            .filter(|key| self.memo.get(*key).is_some_and(|m| m.written))
            .cloned()
            .collect();
        self.write(store, helpers, watch, &written).await;
        for key in letters {
            self.letter(store, helpers, watch, &key).await;
        }
        keys
    }

    /// Asks the Writer for these fields, and checks each answer in code.
    async fn write(
        &mut self,
        store: &Store,
        helpers: &Helpers,
        watch: &impl Watch,
        keys: &[String],
    ) {
        if keys.is_empty() {
            return;
        }
        self.step(watch, Step::Writing);
        let Some(snapshot) = self.snapshot.as_ref() else {
            return;
        };
        let candidate = letter_candidate(&snapshot.details);
        let asked: Vec<SentField> = keys
            .iter()
            .filter_map(|key| self.memo.get(key))
            .map(|memo| SentField {
                problems: memo.findings.clone(),
                ..sent(&memo.item)
            })
            .collect();
        let request = FormRequest {
            call: FormCall::Write,
            blocks: vec![
                profile_block(&candidate),
                form_block(&snapshot.details, &asked),
            ],
        };
        let answers = self
            .call(store, helpers, request, FormStation::Writer, |claude, r| {
                tokio::spawn(async move { claude.write_form(&r).await })
            })
            .await;
        let company = self.snapshot.as_ref().and_then(|s| s.company.clone());
        let profile: Vec<&str> = candidate.profile_texts();
        let round = self.shown.round;
        for key in keys {
            let Some(memo) = self.memo.get_mut(key) else {
                continue;
            };
            memo.round = round;
            memo.findings = Vec::new();
            let answer = answers
                .as_ref()
                .and_then(|answers| answers.iter().find(|answer| &answer.key == key));
            let Some(answer) = answer else {
                // Nothing was written when the call failed: the Writer did not decide that the profile lacks it.
                memo.why = Some(if answers.is_some() {
                    Why::NoAnswer
                } else {
                    Why::NotChecked
                });
                // The Writer leaves out what the profile does not answer: that is for you.
                memo.written = false;
                memo.stale = memo.value.is_some();
                continue;
            };
            let options: Option<Vec<usize>> = answer
                .options
                .iter()
                .map(|index| usize::try_from(*index).ok())
                .collect();
            let checked = match options {
                Some(options) => check_written(
                    &memo.item,
                    &Written {
                        key: key.clone(),
                        options,
                        text: answer.text.clone(),
                        evidence: answer.evidence.clone(),
                    },
                    &profile,
                    company.as_deref(),
                ),
                None => Err(vec![
                    "It names an option that is not in the menu.".to_string(),
                ]),
            };
            match checked {
                Ok(value) => {
                    memo.value = Some(value);
                    memo.why = None;
                    memo.stale = false;
                }
                Err(findings) => {
                    memo.findings = findings;
                    memo.stale = memo.value.is_some();
                }
            }
        }
    }

    /// Whether a letter can still be written for the job while the fill waits.
    async fn letter_can_come(&self, store: &Store, helpers: &Helpers) -> bool {
        if !helpers.writing.is_on()
            || helpers
                .writing
                .paused_until(crate::writing::now_ms())
                .is_some()
        {
            return false;
        }
        let day_open = store.writing_day(None).await.is_ok_and(|day| !day.is_full);
        day_open
            && store.job(self.job_id).await.is_ok_and(|job| {
                matches!(job.state.stage(), Stage::Shortlisted | Stage::Drafted)
                    && job
                        .posting
                        .description
                        .is_some_and(|text| !text.trim().is_empty())
            })
    }

    /// Takes a letter that passed its checks, approved or not, waiting while one can still come.
    async fn letter(&mut self, store: &Store, helpers: &Helpers, watch: &impl Watch, key: &str) {
        let letter = loop {
            if !watch.wanted() {
                return;
            }
            let letter = store.letter(self.job_id).await.ok().flatten();
            if let Some(letter) = letter.filter(|letter| letter.passed == Some(true)) {
                break letter;
            }
            if Instant::now() >= self.letter_until || !self.letter_can_come(store, helpers).await {
                return;
            }
            self.step(watch, Step::Letter);
            tokio::time::sleep(self.poll).await;
        };
        let mut paragraphs: Vec<String> = Vec::new();
        for sentence in &letter.sentences {
            match paragraphs.last_mut() {
                Some(last) if !sentence.starts_paragraph => {
                    last.push(' ');
                    last.push_str(&sentence.text);
                }
                _ => paragraphs.push(sentence.text.clone()),
            }
        }
        let signed = match &letter.signoff_name {
            Some(name) => format!("{SIGN_OFF}\n{name}"),
            None => SIGN_OFF.to_string(),
        };
        let mut parts = vec![letter.greeting.clone()];
        parts.extend(paragraphs);
        parts.push(signed);
        let text = parts.join("\n\n");
        if let Some(memo) = self.memo.get_mut(key) {
            if memo
                .item
                .max_length
                .is_some_and(|max| text.chars().count() > max)
            {
                memo.why = Some(Why::LetterTooLong);
            } else {
                memo.why = None;
                memo.value = Some(Value::Text {
                    text,
                    compare: axoflow_pipeline::fill::Compare::Exact,
                });
            }
        }
    }

    /// The plan for these fields: a value for each that has one, and a note for each new one that has none.
    fn plan_of(&mut self, keys: &[String], with_left: bool) -> FormPlan {
        let mut plan = FormPlan {
            hold: true,
            file: self.snapshot.as_ref().and_then(|s| s.resume.clone()),
            ..FormPlan::default()
        };
        for memo in keys.iter().filter_map(|key| self.memo.get(key)) {
            match &memo.value {
                Some(_) if memo.stale => {}
                Some(value) => plan.values.push(Planned {
                    key: memo.item.key.clone(),
                    value: value.clone(),
                }),
                None if with_left => plan.left.push(LeftField {
                    key: memo.item.key.clone(),
                    note: left_note(&memo.item, memo.source, memo.why),
                }),
                None => {}
            }
        }
        if !plan.values.iter().any(|v| v.value == Value::Resume) {
            plan.file = None;
        }
        plan
    }

    fn info(&self, memo: &Memo, reason: Option<String>) -> Info {
        let answer = memo.value.as_ref().map(|value| match value {
            Value::Resume => self
                .snapshot
                .as_ref()
                .and_then(|s| s.resume.as_ref())
                .map(|file| file.name.clone())
                .unwrap_or_default(),
            other => other.words(),
        });
        Info {
            source: memo.source,
            answer,
            round: memo.round,
            reason,
            note: memo
                .demoted
                .then(|| left_note(&memo.item, memo.source, memo.why)),
        }
    }

    fn publish(&mut self, watch: &impl Watch, reasons: &BTreeMap<String, String>) {
        let fields = self
            .memo
            .iter()
            .map(|(key, memo)| (key.clone(), self.info(memo, reasons.get(key).cloned())))
            .collect();
        self.shown.fields = fields;
        watch.show(&self.shown);
    }

    /// Why a field keeps the form from passing, by code alone.
    fn code_reason(memo: &Memo, field: &Field) -> Option<String> {
        if memo.stale {
            return Some(match (memo.findings.first(), memo.why) {
                (Some(finding), _) => finding.clone(),
                (None, Some(why)) => why.words().to_string(),
                (None, None) => "The Writer did not write a new answer for it.".to_string(),
            });
        }
        let filled = matches!(field.status, Status::Filled | Status::AlreadyThere);
        if filled {
            return None;
        }
        if memo.value.is_some() {
            return Some(
                match field.note {
                    Some(Note::HasOtherText) => "It holds something AxoFlow did not put there.",
                    Some(Note::Choice | Note::NoMatch) => {
                        "No search result is your city, region and country."
                    }
                    Some(Note::SeveralMatches) => {
                        "More than one search result is your city, region and country."
                    }
                    Some(Note::NoResultInTime) => "The search gave no result in time.",
                    Some(Note::School) => "No school in the list has exactly your school's name.",
                    Some(Note::SchoolSeveral) => {
                        "More than one school in the list has exactly your school's name."
                    }
                    Some(Note::File) => "The upload did not finish.",
                    _ => "AxoFlow could not fill it.",
                }
                .to_string(),
            );
        }
        if !field.required {
            return None;
        }
        Some(match memo.findings.first() {
            Some(finding) => finding.clone(),
            None => memo.why.unwrap_or(Why::OnlyYou).words().to_string(),
        })
    }

    /// Checks the filled form: by code, then the Reviewer on the written texts, then the Approver on every filled
    /// field. The fields that fail, each with its reason.
    async fn check(
        &mut self,
        store: &Store,
        helpers: &Helpers,
        watch: &impl Watch,
        fields: &[Field],
    ) -> BTreeMap<String, String> {
        self.step(watch, Step::Checking);
        let mut failed: BTreeMap<String, String> = fields
            .iter()
            .filter_map(|field| {
                let memo = self.memo.get(&field.key)?;
                Some((field.key.clone(), Loop::code_reason(memo, field)?))
            })
            .collect();
        let Some(snapshot) = self.snapshot.as_ref() else {
            return failed;
        };
        let details = snapshot.details.clone();
        let filled: Vec<&Memo> = fields
            .iter()
            .filter(|f| matches!(f.status, Status::Filled | Status::AlreadyThere))
            .filter(|f| !self.person_edits.contains(&f.key))
            .filter_map(|f| self.memo.get(&f.key))
            .collect();
        // A model sees an answer only when a model wrote or chose it: code's own values stay with code.
        let shown_answer = |memo: &Memo| {
            memo.written
                .then(|| memo.value.as_ref().map(Value::words))
                .flatten()
        };
        let texts: Vec<SentField> = filled
            .iter()
            .filter(|m| m.written && matches!(m.value, Some(Value::Text { .. })))
            .map(|m| SentField {
                key: m.item.key.clone(),
                label: m.item.label.clone(),
                answer: shown_answer(m),
                ..SentField::default()
            })
            .collect();
        let all: Vec<SentField> = filled
            .iter()
            .map(|m| SentField {
                key: m.item.key.clone(),
                label: m.item.label.clone(),
                source: Some(m.source.as_str()),
                answer: shown_answer(m),
                ..SentField::default()
            })
            .collect();
        if !texts.is_empty() {
            let keys: Vec<String> = texts.iter().map(|f| f.key.clone()).collect();
            let request = FormRequest {
                call: FormCall::Check,
                blocks: vec![form_block(&details, &texts)],
            };
            let reply = self
                .call(
                    store,
                    helpers,
                    request,
                    FormStation::Reviewer,
                    |claude, r| tokio::spawn(async move { claude.check_form(&r).await }),
                )
                .await;
            if let Some(reply) = reply {
                for key in keys {
                    match reply.iter().find(|entry| entry.key == key) {
                        Some(entry) if entry.ok => {}
                        Some(entry) => {
                            let problem = entry.problem.clone();
                            failed.entry(key).or_insert_with(|| {
                                problem.unwrap_or_else(|| "The Reviewer failed it.".to_string())
                            });
                        }
                        // A field the answer leaves out was not checked.
                        None => self.problem(Problem::Model),
                    }
                }
            }
        }
        if !all.is_empty() {
            let keys: Vec<String> = all.iter().map(|f| f.key.clone()).collect();
            let candidate = letter_candidate(&details);
            let request = FormRequest {
                call: FormCall::Approve,
                blocks: vec![profile_block(&candidate), form_block(&details, &all)],
            };
            let reply = self
                .call(
                    store,
                    helpers,
                    request,
                    FormStation::Approver,
                    |claude, r| tokio::spawn(async move { claude.approve_form(&r).await }),
                )
                .await;
            if let Some(reply) = reply {
                for key in keys {
                    match reply.iter().find(|entry| entry.key == key) {
                        Some(entry) if entry.pass => {}
                        Some(entry) => {
                            let reason = entry.reason.clone();
                            failed.entry(key).or_insert_with(|| {
                                reason.unwrap_or_else(|| "The Approver failed it.".to_string())
                            });
                        }
                        None => self.problem(Problem::Model),
                    }
                }
            }
        }
        failed
    }

    /// Judges each follow-up box that was "not needed" from the form as it now stands: a box stays not needed only while
    /// the menu its condition names is in the form and chose none of the named things. Any other box is counted as left.
    fn settle_follow_ups(&mut self, fields: &[Field], failed: &BTreeMap<String, String>) {
        let items: Vec<Item> = fields.iter().map(item_of).collect();
        let mut decisions: Vec<Decision> = fields
            .iter()
            .map(|field| match self.memo.get(&field.key) {
                Some(memo) => match &memo.value {
                    Some(value) => Decision::Place {
                        source: memo.source,
                        value: value.clone(),
                    },
                    None => Decision::Leave {
                        source: memo.source,
                        why: memo.why.unwrap_or(Why::OnlyYou),
                    },
                },
                None => Decision::Ask,
            })
            .collect();
        let in_form: Vec<bool> = fields
            .iter()
            .map(|field| {
                matches!(field.status, Status::Filled | Status::AlreadyThere)
                    && !failed.contains_key(&field.key)
            })
            .collect();
        let before = decisions.clone();
        settle_follow_ups(&items, &mut decisions, &in_form);
        for (field, (was, now)) in fields.iter().zip(before.iter().zip(&decisions)) {
            if was != now
                && let Some(memo) = self.memo.get_mut(&field.key)
            {
                memo.why = Some(Why::OnlyYou);
                memo.source = Source::You;
                memo.demoted = true;
            }
        }
    }

    fn finish(&mut self, watch: &impl Watch, failed: &BTreeMap<String, String>) -> Next {
        self.shown.approved = Some(failed.is_empty() && self.shown.problem.is_none());
        self.shown.step = None;
        self.publish(watch, failed);
        Next::Finish
    }

    /// After a location search that had shown options finds nothing, Ask the Writer from those options once.
    async fn ask_after_location_search(
        &mut self,
        store: &Store,
        helpers: &Helpers,
        watch: &impl Watch,
        fields: &[Field],
        failed: &BTreeMap<String, String>,
    ) -> Option<Next> {
        if self.location_asked {
            return None;
        }
        let keys: Vec<String> = fields
            .iter()
            .filter(|field| failed.contains_key(&field.key))
            .filter_map(|field| {
                let memo = self.memo.get(&field.key)?;
                (matches!(memo.value, Some(Value::Search { .. }))
                    && asks_after_location_search(&memo.item))
                .then(|| field.key.clone())
            })
            .collect();
        if keys.is_empty() {
            return None;
        }
        self.location_asked = true;
        let details = self.snapshot.as_ref()?.details.clone();
        let asked: Vec<SentField> = keys
            .iter()
            .filter_map(|key| self.memo.get(key).map(|memo| sent(&memo.item)))
            .collect();
        if asked.is_empty() {
            return None;
        }
        self.step(watch, Step::Reading);
        let request = FormRequest {
            call: FormCall::Read,
            blocks: vec![form_block(&details, &asked)],
        };
        let readings = self
            .call(store, helpers, request, FormStation::Reader, |claude, r| {
                tokio::spawn(async move { claude.read_form(&r).await })
            })
            .await;
        let snapshot = self.snapshot.as_ref()?;
        let readings: Option<Vec<Reading>> = readings.map(|entries| {
            entries
                .into_iter()
                .map(|entry| Reading {
                    key: entry.key,
                    asked: match entry.source {
                        ReadSource::Profile => Asked::Profile,
                        ReadSource::SavedAnswer => Asked::SavedAnswer,
                        ReadSource::Write => Asked::Write,
                        ReadSource::You => Asked::You,
                    },
                    question: entry.question,
                    country: entry.country,
                    meanings: entry
                        .meanings
                        .into_iter()
                        .filter_map(|m| Some((usize::try_from(m.option).ok()?, m.value)))
                        .collect(),
                })
                .collect()
        });
        let decided: Vec<(Item, Decision)> = keys
            .iter()
            .filter_map(|key| {
                let memo = self.memo.get(key)?;
                let item = memo.item.clone();
                let decision = match &readings {
                    Some(readings) => after_reading(
                        &item,
                        &snapshot.context(),
                        readings.iter().find(|r| r.key == item.key),
                    ),
                    None => Decision::Leave {
                        source: Source::You,
                        why: Why::NotChecked,
                    },
                };
                Some((item, decision))
            })
            .collect();
        for (item, decision) in decided {
            self.remember(item, decision);
        }
        let written: Vec<String> = keys
            .iter()
            .filter(|key| self.memo.get(*key).is_some_and(|m| m.written))
            .cloned()
            .collect();
        self.write(store, helpers, watch, &written).await;
        if !watch.wanted() {
            return Some(Next::Stopped);
        }
        let plan = self.plan_of(&keys, false);
        if plan.values.is_empty() {
            return None;
        }
        self.publish(watch, &BTreeMap::new());
        self.step(watch, Step::Filling);
        Some(Next::Plan(plan))
    }

    /// What to do with one reading of the form: the plan for what is new, or the checks and the verdict, or the second
    /// round. `first` is true for the reading that the worker made before anything was filled.
    pub(crate) async fn read(
        &mut self,
        store: &Store,
        helpers: &Helpers,
        watch: &impl Watch,
        fields: &[Field],
        first: bool,
    ) -> Result<Next, axoflow_db::Error> {
        if self.snapshot.is_none() {
            self.step(watch, Step::Reading);
            self.snapshot = Some(self.load(store, helpers).await?);
        }
        self.readings += 1;
        if fields.len() > MAX_FIELDS {
            self.problem(Problem::TooManyFields);
            self.halted = true;
        } else if self.readings > MAX_READINGS
            && fields.iter().any(|f| !self.memo.contains_key(&f.key))
        {
            self.problem(Problem::Changing);
            self.halted = true;
        }
        if self.halted {
            if first {
                return Ok(Next::Plan(FormPlan {
                    hold: true,
                    ..FormPlan::default()
                }));
            }
            // The form is not checked, but a box judged from the form as it stands is still judged.
            self.settle_follow_ups(fields, &BTreeMap::new());
            return Ok(self.finish(watch, &BTreeMap::new()));
        }
        let new = self.answer_new(store, helpers, watch, fields).await;
        if !watch.wanted() {
            return Ok(Next::Stopped);
        }
        if first
            || new
                .iter()
                .any(|key| self.memo.get(key).is_some_and(|m| m.value.is_some()))
        {
            self.publish(watch, &BTreeMap::new());
            self.step(watch, Step::Filling);
            return Ok(Next::Plan(self.plan_of(&new, true)));
        }
        let failed = self.check(store, helpers, watch, fields).await;
        if !watch.wanted() {
            return Ok(Next::Stopped);
        }
        self.settle_follow_ups(fields, &failed);
        if let Some(next) = self
            .ask_after_location_search(store, helpers, watch, fields, &failed)
            .await
        {
            return Ok(next);
        }
        // A required field that only you can answer ends the fill without a second round.
        let yours = fields.iter().any(|field| {
            field.required
                && !matches!(field.status, Status::Filled | Status::AlreadyThere)
                && self
                    .memo
                    .get(&field.key)
                    .is_some_and(|m| m.value.is_none() && !m.written)
        });
        let again: Vec<String> = self
            .memo
            .values()
            .filter(|m| {
                m.written
                    && m.why != Some(Why::LetterTooLong)
                    && (!m.findings.is_empty() || failed.contains_key(&m.item.key))
            })
            .map(|m| m.item.key.clone())
            .collect();
        let may = self.shown.round < MAX_ROUNDS
            && !yours
            && !again.is_empty()
            && !self.stopped_calls.load(Ordering::SeqCst);
        if !may {
            return Ok(self.finish(watch, &failed));
        }
        self.shown.round += 1;
        self.readings = 0;
        for key in &again {
            if let (Some(memo), Some(reason)) = (self.memo.get_mut(key), failed.get(key))
                && memo.findings.is_empty()
            {
                memo.findings = vec![reason.clone()];
            }
        }
        self.write(store, helpers, watch, &again).await;
        if !watch.wanted() {
            return Ok(Next::Stopped);
        }
        let plan = self.plan_of(&again, false);
        if plan.values.is_empty() {
            // Nothing new was written, so what failed still stands.
            return Ok(self.finish(watch, &failed));
        }
        self.publish(watch, &BTreeMap::new());
        self.step(watch, Step::Filling);
        Ok(Next::Plan(plan))
    }
}

#[cfg(test)]
mod tests {
    use axoflow_pipeline::fill::Kind;
    use axoflow_pipeline::formfill::Control;

    use super::*;

    fn worked(note: Option<Note>, status: Status) -> Field {
        Field {
            key: "f1".to_string(),
            id: None,
            label: "School".to_string(),
            kind: Kind::Text,
            required: true,
            status,
            note,
            control: Control::Combobox,
            options: Vec::new(),
            max_length: None,
            multiple: false,
            accepts_pdf: false,
        }
    }

    fn chosen_memo(field: &Field) -> Memo {
        Memo {
            item: item_of(field),
            source: Source::Profile,
            value: Some(Value::Choose(vec!["Acme".to_string()])),
            why: None,
            findings: Vec::new(),
            written: false,
            demoted: false,
            stale: false,
            round: 1,
        }
    }

    #[test]
    fn each_search_and_school_failure_gives_its_own_reason() {
        for (note, reason) in [
            (
                Note::NoMatch,
                "No search result is your city, region and country.",
            ),
            (
                Note::SeveralMatches,
                "More than one search result is your city, region and country.",
            ),
            (Note::NoResultInTime, "The search gave no result in time."),
            (
                Note::School,
                "No school in the list has exactly your school's name.",
            ),
            (
                Note::SchoolSeveral,
                "More than one school in the list has exactly your school's name.",
            ),
        ] {
            let field = worked(Some(note), Status::LeftForYou);
            let memo = chosen_memo(&field);
            assert_eq!(
                Loop::code_reason(&memo, &field).as_deref(),
                Some(reason),
                "{note:?}"
            );
        }
    }

    #[test]
    fn a_follow_up_box_that_does_not_apply_keeps_the_not_needed_note() {
        let field = worked(None, Status::LeftForYou);
        let item = item_of(&field);
        assert_eq!(
            left_note(&item, Source::Rule, Some(Why::NotNeeded)),
            Note::NotNeeded
        );
        assert_ne!(
            left_note(&item, Source::Rule, Some(Why::OnlyYou)),
            Note::NotNeeded
        );
    }
}
