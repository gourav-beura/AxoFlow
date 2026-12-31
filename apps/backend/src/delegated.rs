//! Ask AxoFlow to submit, the dry-run check, and the one click (docs/adr/0078-delegated-submit-gate.md,
//! docs/adr/0079-delegated-submit-click.md). The master switch ships off. Typed values stay in memory
//! and are not logged.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use axoflow_db::{DelegatedAnswer, FillJob, Owner, Store};
use axoflow_pipeline::stage::Stage;
use axoflow_worker_client::Inspect;
use axum::Extension;
use axum::extract::rejection::PathRejection;
use axum::extract::{Path, Request, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::{get, post};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::access::Access;
use crate::dashboard::{canonical_id, json_response, not_found};
use crate::fill::{AskSnapshot, Filling, fill_json};
use crate::writes::{accept, internal, invalid, refusal};

/// The master switch, layered by `serve`. Missing means off.
#[derive(Clone, Copy, Debug, Default)]
pub struct Master(pub bool);

const SMALL: usize = 1024;

struct Shared {
    store: Store,
    access: Arc<Access>,
}

pub(crate) fn routes(store: Store, access: Arc<Access>) -> axum::Router {
    axum::Router::new()
        .route(
            "/api/delegated-submit",
            get(read_mode).put(write_mode).post(write_mode),
        )
        .route("/api/jobs/{id}/fill/ask", post(start_ask))
        .route("/api/jobs/{id}/fill/ask/confirm", post(confirm_ask))
        .route("/api/jobs/{id}/fill/ask/cancel", post(cancel_ask))
        .route(
            "/api/jobs/{id}/fill/delegated-outcome",
            post(delegated_outcome),
        )
        .route("/api/jobs/{id}/fill/finish", post(finish_hand))
        .route("/api/jobs/{id}/fill/finish/renew", post(finish_renew))
        .route("/api/jobs/{id}/fill/finish/input", post(finish_input))
        .with_state(Arc::new(Shared { store, access }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ModeBody {
    mode: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AskBody {
    control: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SnapshotBody {
    snapshot_id: String,
}

fn master_of(master: Option<Extension<Master>>) -> bool {
    master.is_some_and(|Extension(Master(on))| on)
}

fn filling_of(filling: Option<Extension<Filling>>) -> Filling {
    filling
        .map(|Extension(filling)| filling)
        .unwrap_or_default()
}

async fn read_mode(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    master: Option<Extension<Master>>,
) -> Response {
    match shared.store.delegated_submit(&owner).await {
        Ok(mode) => json_response(
            StatusCode::OK,
            &json!({ "mode": mode, "masterOn": master_of(master) }),
        ),
        Err(_) => internal("the setting"),
    }
}

async fn write_mode(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    master: Option<Extension<Master>>,
    request: Request,
) -> Response {
    let body = match accept::<ModeBody>(&shared.access, request, SMALL).await {
        Ok(body) => body,
        Err(answer) => return answer,
    };
    if !matches!(body.mode.as_str(), "off" | "dry_run" | "on") {
        return invalid("The request is not valid.");
    }
    if shared
        .store
        .set_delegated_submit(&owner, &body.mode)
        .await
        .is_err()
    {
        return internal("the setting");
    }
    json_response(
        StatusCode::OK,
        &json!({ "mode": body.mode, "masterOn": master_of(master) }),
    )
}

async fn start_ask(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    filling: Option<Extension<Filling>>,
    master: Option<Extension<Master>>,
    path: Result<Path<String>, PathRejection>,
    request: Request,
) -> Response {
    let body = match accept::<AskBody>(&shared.access, request, SMALL).await {
        Ok(body) => body,
        Err(answer) => return answer,
    };
    let Some(id) = path.ok().and_then(|Path(text)| canonical_id(&text)) else {
        return not_found();
    };
    let filling = filling_of(filling);
    let Some(inner) = filling.0.as_ref() else {
        return changed();
    };
    let job = match shared.store.fill_job(owner.account_id, id).await {
        Ok(Some(job)) => job,
        Ok(None) => return not_found(),
        Err(_) => return internal("the fill"),
    };
    let mode = match shared.store.delegated_submit(&owner).await {
        Ok(mode) => mode,
        Err(_) => return internal("the setting"),
    };
    let master_on = master_of(master);
    let dry_run = mode == "dry_run";
    if mode == "off" || (mode == "on" && !master_on) {
        return refusal(
            StatusCode::CONFLICT,
            "fill_changed",
            "Ask AxoFlow to submit is off.",
        );
    }
    if let Some(reason) = refuse_job(&job, dry_run) {
        return refusal(StatusCode::CONFLICT, "fill_changed", reason);
    }
    if !dry_run && shared.store.delegated_started(id).await.unwrap_or(true) {
        return refusal(
            StatusCode::CONFLICT,
            "fill_changed",
            "This job may already have been sent.",
        );
    }
    if !dry_run {
        match shared.store.settings().await {
            Ok(settings) if settings.pause_all => {
                return refusal(StatusCode::CONFLICT, "fill_changed", "Pause all is on.");
            }
            Ok(_) => {}
            Err(_) => return internal("the fill"),
        }
        match shared.store.job(id).await {
            Ok(stored) if stored.state.stage() != Stage::Ready || !job.approved => {
                return refusal(
                    StatusCode::CONFLICT,
                    "fill_changed",
                    "Approve the cover letter first.",
                );
            }
            Ok(_) => {}
            Err(_) => return internal("the fill"),
        }
    }
    let (session, worker_id, from_share) = {
        let mut list = inner.list();
        let Some(entry) = list.of_job(owner.account_id, id) else {
            return changed();
        };
        if !entry.form_read || entry.worker_id.is_none() || entry.take.is_some() {
            return changed();
        }
        if entry.answering {
            return refusal(
                StatusCode::CONFLICT,
                "fill_busy",
                "The form is being filled.",
            );
        }
        let from_share = entry.sharing;
        if from_share {
            let Some(share) = &entry.share else {
                return changed();
            };
            if body.control.as_deref() != Some(share.control.as_str()) {
                return changed();
            }
        }
        (
            entry.session,
            entry.worker_id.clone().unwrap_or_default(),
            from_share,
        )
    };
    if inner.worker.ask_hold(&worker_id).await.is_err() {
        return changed();
    }
    let inspect = match inner.worker.inspect(&worker_id).await {
        Ok(inspect) => inspect,
        Err(_) => {
            let _ = inner.worker.ask_release(&worker_id, from_share).await;
            return changed();
        }
    };
    let snapshot_id = snapshot_id();
    let snapshot = AskSnapshot {
        id: snapshot_id.clone(),
        form_version: inspect.form_version,
        fields: inspect.fields.clone(),
        submits: inspect.submits,
        dry_run,
    };
    if let Some(entry) = inner.list().of_session(session) {
        entry.sharing = false;
        entry.share = None;
        entry.ask_hold = true;
        entry.ask_from_share = from_share;
        entry.ask_snapshot = Some(snapshot);
        entry.form_version = inspect.form_version;
    }
    json_response(
        StatusCode::OK,
        &confirm_json(&snapshot_id, &inspect, dry_run),
    )
}

async fn confirm_ask(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    filling: Option<Extension<Filling>>,
    master: Option<Extension<Master>>,
    path: Result<Path<String>, PathRejection>,
    request: Request,
) -> Response {
    let body = match accept::<SnapshotBody>(&shared.access, request, SMALL).await {
        Ok(body) => body,
        Err(answer) => return answer,
    };
    let Some(id) = path.ok().and_then(|Path(text)| canonical_id(&text)) else {
        return not_found();
    };
    let filling = filling_of(filling);
    let Some(inner) = filling.0.as_ref() else {
        return changed();
    };
    let (session, worker_id, snapshot) = {
        let mut list = inner.list();
        let Some(entry) = list.of_job(owner.account_id, id) else {
            return changed();
        };
        let Some(snapshot) = entry.ask_snapshot.clone() else {
            return changed();
        };
        if snapshot.id != body.snapshot_id {
            return refusal(
                StatusCode::CONFLICT,
                "fill_changed",
                "Submit was not clicked. The form did not match.",
            );
        }
        (
            entry.session,
            entry.worker_id.clone().unwrap_or_default(),
            snapshot,
        )
    };
    let inspect = match inner.worker.inspect(&worker_id).await {
        Ok(inspect) => inspect,
        Err(_) => return changed(),
    };
    let job = match shared.store.fill_job(owner.account_id, id).await {
        Ok(Some(job)) => job,
        Ok(None) => return not_found(),
        Err(_) => return internal("the fill"),
    };
    let letter = shared.store.letter(id).await.ok().flatten();
    let approved_letter = letter
        .as_ref()
        .and_then(|letter| letter.approved_at_ms.map(|_| letter_text(letter)));
    let brief = brief_of(inner, session);
    let person_edits = inner
        .list()
        .of_session(session)
        .map(|entry| entry.person_edits.clone())
        .unwrap_or_default();
    let doubt = gate(
        &snapshot,
        &inspect,
        &brief,
        &person_edits,
        approved_letter.as_deref(),
    );
    let _ = axoflow_db::note_share(
        &shared.store,
        &owner,
        id,
        if doubt.is_some() {
            "gate_refused"
        } else if snapshot.dry_run {
            "dry_run_checked"
        } else {
            "asked_submit"
        },
        if snapshot.dry_run || doubt.is_some() {
            "axoflow"
        } else {
            "you"
        },
        if doubt.is_some() {
            "Submit was not clicked. The form did not match."
        } else if snapshot.dry_run {
            "Dry run: checked, Submit not clicked."
        } else {
            "You asked AxoFlow to submit."
        },
    )
    .await;
    let from_share = inner
        .list()
        .of_session(session)
        .is_some_and(|entry| entry.ask_from_share);
    let _ = from_share;
    if let Some(reason) = doubt {
        let _ = inner.worker.ask_release(&worker_id, false).await;
        if let Some(entry) = inner.list().of_session(session) {
            entry.ask_hold = false;
            entry.ask_snapshot = None;
            entry.ask_from_share = false;
        }
        return json_response(
            StatusCode::OK,
            &json!({
                "passed": false,
                "clicked": false,
                "dryRun": snapshot.dry_run,
                "message": reason,
            }),
        );
    }
    if snapshot.dry_run {
        let _ = inner.worker.ask_release(&worker_id, false).await;
        if let Some(entry) = inner.list().of_session(session) {
            entry.ask_hold = false;
            entry.ask_snapshot = None;
            entry.ask_from_share = false;
        }
        return json_response(
            StatusCode::OK,
            &json!({
                "passed": true,
                "clicked": false,
                "dryRun": true,
                "message": "Dry run: checked, Submit not clicked.",
            }),
        );
    }
    let mode = match shared.store.delegated_submit(&owner).await {
        Ok(mode) => mode,
        Err(_) => return internal("the setting"),
    };
    if mode != "on" || !master_of(master) {
        let _ = inner.worker.ask_release(&worker_id, false).await;
        if let Some(entry) = inner.list().of_session(session) {
            entry.ask_hold = false;
            entry.ask_snapshot = None;
            entry.ask_from_share = false;
        }
        return json_response(
            StatusCode::OK,
            &json!({
                "passed": true,
                "clicked": false,
                "dryRun": false,
                "message": "The form matches. Submit was not clicked.",
            }),
        );
    }
    if shared
        .store
        .delegated_start_submitting(&owner, id)
        .await
        .is_err()
    {
        let _ = inner.worker.ask_release(&worker_id, false).await;
        if let Some(entry) = inner.list().of_session(session) {
            entry.ask_hold = false;
            entry.ask_snapshot = None;
            entry.ask_from_share = false;
        }
        return refusal(
            StatusCode::CONFLICT,
            "fill_changed",
            "Submit was not clicked. Submitting could not be saved.",
        );
    }
    let outcome = inner.worker.submit(&worker_id).await;
    if let Some(entry) = inner.list().of_session(session) {
        entry.ask_snapshot = None;
        entry.ask_from_share = false;
    }
    let Ok(outcome) = outcome else {
        let _ = shared.store.delegated_unknown(id).await;
        if let Some(entry) = inner.list().of_session(session) {
            entry.ask_hold = false;
            entry.delegated = Some(crate::fill::DelegatedHold {
                asking: true,
                finish: false,
                unsent: false,
            });
        }
        return json_response(
            StatusCode::OK,
            &json!({
                "passed": true,
                "clicked": false,
                "dryRun": false,
                "message": "Did the application go through?",
            }),
        );
    };
    if outcome.code {
        let _ = shared.store.delegated_code_needed(id).await;
        let _ = axoflow_db::note_share(
            &shared.store,
            &owner,
            id,
            "waiting_code",
            "axoflow",
            "The form asked for a code.",
        )
        .await;
    }
    if outcome.proved_unsent && !outcome.code && !outcome.captcha {
        let _ = shared.store.delegated_unsent(id).await;
        let _ = inner.worker.ask_release(&worker_id, false).await;
        if let Some(entry) = inner.list().of_session(session) {
            entry.ask_hold = false;
            entry.delegated = Some(crate::fill::DelegatedHold {
                asking: false,
                finish: false,
                unsent: true,
            });
        }
        return json_response(
            StatusCode::OK,
            &json!({
                "passed": true,
                "clicked": outcome.clicked,
                "dryRun": false,
                "message": "Nothing was sent.",
            }),
        );
    }
    let finish = outcome.code || outcome.captcha;
    if !finish {
        let _ = shared.store.delegated_unknown(id).await;
        let _ = axoflow_db::note_share(
            &shared.store,
            &owner,
            id,
            "submit_asked",
            "axoflow",
            "Did the application go through?",
        )
        .await;
    }
    if let Some(entry) = inner.list().of_session(session) {
        entry.ask_hold = finish;
        entry.delegated = Some(crate::fill::DelegatedHold {
            asking: !finish,
            finish,
            unsent: false,
        });
    }
    let _ = job;
    json_response(
        StatusCode::OK,
        &json!({
            "passed": true,
            "clicked": outcome.clicked,
            "dryRun": false,
            "message": if finish {
                "Finish the code or CAPTCHA by hand."
            } else {
                "Did the application go through?"
            },
        }),
    )
}

async fn cancel_ask(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    filling: Option<Extension<Filling>>,
    path: Result<Path<String>, PathRejection>,
    request: Request,
) -> Response {
    let body = match accept::<SnapshotBody>(&shared.access, request, SMALL).await {
        Ok(body) => body,
        Err(answer) => return answer,
    };
    let Some(id) = path.ok().and_then(|Path(text)| canonical_id(&text)) else {
        return not_found();
    };
    let filling = filling_of(filling);
    let Some(inner) = filling.0.as_ref() else {
        return changed();
    };
    let (session, worker_id, restore) = {
        let mut list = inner.list();
        let Some(entry) = list.of_job(owner.account_id, id) else {
            return changed();
        };
        if entry
            .ask_snapshot
            .as_ref()
            .is_none_or(|snapshot| snapshot.id != body.snapshot_id)
        {
            return changed();
        }
        (
            entry.session,
            entry.worker_id.clone().unwrap_or_default(),
            entry.ask_from_share,
        )
    };
    let _ = inner.worker.ask_release(&worker_id, restore).await;
    if let Some(entry) = inner.list().of_session(session) {
        entry.ask_hold = false;
        entry.ask_snapshot = None;
        if restore {
            entry.sharing = true;
        }
        entry.ask_from_share = false;
    }
    let offered = match filling.offer_for(&shared.store, &owner, id).await {
        Ok(Some(found)) => found,
        Ok(None) => return not_found(),
        Err(_) => return internal("the fill"),
    };
    json_response(
        StatusCode::OK,
        &fill_json(&filling, offered.0, &offered.1, owner.account_id, id),
    )
}

fn refuse_job(job: &FillJob, dry_run: bool) -> Option<&'static str> {
    if job.taken_over.is_some() {
        return Some("This job was taken over.");
    }
    if job.maybe_submitted {
        return Some("This job may already have been sent.");
    }
    if matches!(
        job.stage,
        Stage::Submitting | Stage::WaitingCode | Stage::Submitted | Stage::Confirmed
    ) {
        return Some("This job may already have been sent.");
    }
    if !dry_run && job.stage != Stage::Ready {
        return Some("Approve the cover letter first.");
    }
    None
}

fn brief_of(inner: &std::sync::Arc<crate::fill::Inner>, session: u64) -> HashMap<String, String> {
    let mut brief = HashMap::new();
    if let Some(entry) = inner.list().of_session(session) {
        for (key, info) in &entry.shown.fields {
            if let Some(answer) = &info.answer {
                brief.insert(key.clone(), answer.clone());
            }
        }
    }
    brief
}

fn letter_text(letter: &axoflow_db::Letter) -> String {
    let mut text = letter.greeting.clone();
    for sentence in &letter.sentences {
        if !text.is_empty() {
            text.push(' ');
        }
        text.push_str(&sentence.text);
    }
    if let Some(name) = &letter.signoff_name {
        text.push(' ');
        text.push_str(name);
    }
    text
}

fn gate(
    snapshot: &AskSnapshot,
    live: &Inspect,
    brief: &HashMap<String, String>,
    person_edits: &[String],
    approved_letter: Option<&str>,
) -> Option<&'static str> {
    if live.form_version != snapshot.form_version || live.submits != 1 || snapshot.submits != 1 {
        return Some("Submit was not clicked. The form did not match.");
    }
    if live.fields.len() != snapshot.fields.len() {
        return Some("Submit was not clicked. The form did not match.");
    }
    for field in &live.fields {
        let Some(was) = snapshot.fields.iter().find(|held| held.key == field.key) else {
            return Some("Submit was not clicked. The form did not match.");
        };
        if was.value != field.value
            || was.required != field.required
            || was.file != field.file
            || was.prefilled != field.prefilled
        {
            return Some("Submit was not clicked. The form did not match.");
        }
        if field.required && field.value.trim().is_empty() && field.file.is_none() {
            return Some("Submit was not clicked. The form did not match.");
        }
        let letter_field = field.label.to_lowercase().contains("cover letter");
        if letter_field {
            let Some(approved) = approved_letter else {
                return Some("Submit was not clicked. The form did not match.");
            };
            if field.value.trim() != approved.trim() && field.file.is_none() {
                return Some("Submit was not clicked. The form did not match.");
            }
            continue;
        }
        if field.value.trim().is_empty() && field.file.is_none() {
            continue;
        }
        let accounted = brief
            .get(&field.key)
            .is_some_and(|want| want == &field.value)
            || field.prefilled
            || person_edits.iter().any(|key| key == &field.key);
        if !accounted {
            return Some("Submit was not clicked. The form did not match.");
        }
    }
    None
}

fn confirm_json(id: &str, inspect: &Inspect, dry_run: bool) -> Value {
    let fields: Vec<Value> = inspect
        .fields
        .iter()
        .map(|field| {
            json!({
                "key": field.key,
                "label": field.label,
                "required": field.required,
                "value": field.value,
                "prefilled": field.prefilled,
                "file": field.file.as_ref().map(|file| json!({
                    "bytes": file.bytes,
                    "sha256": file.sha256,
                })),
            })
        })
        .collect();
    json!({
        "snapshotId": id,
        "dryRun": dry_run,
        "submits": inspect.submits,
        "fields": fields,
        "message": if dry_run {
            "AxoFlow will check this form and will not click Submit."
        } else {
            "AxoFlow will check this form and click Submit once. This cannot be undone."
        },
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OutcomeBody {
    answer: String,
}

async fn delegated_outcome(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    filling: Option<Extension<Filling>>,
    path: Result<Path<String>, PathRejection>,
    request: Request,
) -> Response {
    let body = match accept::<OutcomeBody>(&shared.access, request, SMALL).await {
        Ok(body) => body,
        Err(answer) => return answer,
    };
    let Some(id) = path.ok().and_then(|Path(text)| canonical_id(&text)) else {
        return not_found();
    };
    let answer = match body.answer.as_str() {
        "yes" => DelegatedAnswer::Yes,
        "not_yet" => DelegatedAnswer::NotYet,
        "did_not" => DelegatedAnswer::No,
        _ => return invalid("The request is not valid."),
    };
    if shared
        .store
        .delegated_outcome(&owner, id, answer)
        .await
        .is_err()
    {
        return refusal(
            StatusCode::CONFLICT,
            "wrong_stage",
            "This job is not in a stage where you can do that.",
        );
    }
    if answer != DelegatedAnswer::NotYet {
        let filling = filling_of(filling);
        if let Some(inner) = filling.0.as_ref()
            && let Some(entry) = inner.list().of_job(owner.account_id, id)
        {
            entry.delegated = None;
            entry.ask_hold = false;
        }
    }
    json_response(StatusCode::OK, &json!({ "ok": true }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FinishSize {
    width: u32,
    height: u32,
}

async fn finish_hand(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    filling: Option<Extension<Filling>>,
    path: Result<Path<String>, PathRejection>,
    request: Request,
) -> Response {
    let body = match accept::<FinishSize>(&shared.access, request, SMALL).await {
        Ok(body) => body,
        Err(answer) => return answer,
    };
    let Some(id) = path.ok().and_then(|Path(text)| canonical_id(&text)) else {
        return not_found();
    };
    let filling = filling_of(filling);
    let Some(inner) = filling.0.as_ref() else {
        return changed();
    };
    let worker_id = {
        let mut list = inner.list();
        let Some(entry) = list.of_job(owner.account_id, id) else {
            return changed();
        };
        if !entry.delegated.as_ref().is_some_and(|hold| hold.finish) {
            return changed();
        }
        entry.worker_id.clone().unwrap_or_default()
    };
    let size = axoflow_worker_client::Size {
        width: body.width,
        height: body.height,
    };
    match inner.worker.finish_hands(&worker_id, size).await {
        Ok((control, _)) => {
            if let Some(entry) = inner.list().of_job(owner.account_id, id) {
                if let Some(hold) = entry.delegated.as_mut() {
                    hold.finish = true;
                }
                entry.finish_control = Some(control.clone());
            }
            json_response(StatusCode::OK, &json!({ "control": control }))
        }
        Err(_) => changed(),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FinishControl {
    control: String,
}

async fn finish_renew(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    filling: Option<Extension<Filling>>,
    path: Result<Path<String>, PathRejection>,
    request: Request,
) -> Response {
    let body = match accept::<FinishControl>(&shared.access, request, SMALL).await {
        Ok(body) => body,
        Err(answer) => return answer,
    };
    let Some(id) = path.ok().and_then(|Path(text)| canonical_id(&text)) else {
        return not_found();
    };
    let filling = filling_of(filling);
    let Some(inner) = filling.0.as_ref() else {
        return changed();
    };
    let worker_id = {
        let mut list = inner.list();
        let Some(entry) = list.of_job(owner.account_id, id) else {
            return changed();
        };
        if entry.finish_control.as_deref() != Some(body.control.as_str()) {
            return changed();
        }
        entry.worker_id.clone().unwrap_or_default()
    };
    match inner.worker.finish_renew(&worker_id, &body.control).await {
        Ok(_) => json_response(StatusCode::OK, &json!({ "ok": true })),
        Err(_) => changed(),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FinishInput {
    control: String,
    seq: u64,
    seen: axoflow_worker_client::Size,
    events: Vec<axoflow_worker_client::Input>,
}

async fn finish_input(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    filling: Option<Extension<Filling>>,
    path: Result<Path<String>, PathRejection>,
    request: Request,
) -> Response {
    let body = match accept::<FinishInput>(&shared.access, request, 128 * 1024).await {
        Ok(body) => body,
        Err(answer) => return answer,
    };
    let Some(id) = path.ok().and_then(|Path(text)| canonical_id(&text)) else {
        return not_found();
    };
    let filling = filling_of(filling);
    let Some(inner) = filling.0.as_ref() else {
        return changed();
    };
    let (worker_id, control) = {
        let mut list = inner.list();
        let Some(entry) = list.of_job(owner.account_id, id) else {
            return changed();
        };
        let Some(control) = entry.finish_control.clone() else {
            return changed();
        };
        if control != body.control {
            return changed();
        }
        (entry.worker_id.clone().unwrap_or_default(), control)
    };
    let batch = axoflow_worker_client::Batch {
        seq: body.seq,
        seen: body.seen,
        events: body.events,
    };
    match inner
        .worker
        .finish_input(&worker_id, &control, &batch)
        .await
    {
        Ok(_) => json_response(StatusCode::OK, &json!({ "ok": true })),
        Err(_) => changed(),
    }
}

fn snapshot_id() -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_nanos());
    format!("ask-{now}")
}

fn changed() -> Response {
    refusal(
        StatusCode::CONFLICT,
        "fill_changed",
        "This fill has moved on. The page shows where it is now.",
    )
}
