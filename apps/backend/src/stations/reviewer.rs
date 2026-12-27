//! The Reviewer: the checks in code first, and when they pass one call that judges every sentence against the saved
//! profile (docs/adr/0061-writer-and-reviewer.md). A letter that code stops costs nothing.

use axoflow_db::{Error, Job, LetterReview, WritingStation};
use axoflow_pipeline::letter::{code_findings, cut_findings, review_findings, writing_ceiling};
use axoflow_resume::{
    REVIEWER_INSTRUCTION_VERSION, REVIEWER_MODEL, ReviewRequest, letter_block, recorded_findings,
    review_bytes, review_record,
};

use super::{Letters, PaidCall, Reply, sources};

pub(crate) async fn review(letters: &Letters, job: &Job, claim: i64) -> Result<Reply, Error> {
    let sources = match sources(&letters.store, job).await? {
        Ok(sources) => sources,
        Err(missing) => return Ok(Reply::Deferred(missing)),
    };
    let Some(letter) = letters.store.letter(job.id).await? else {
        return Ok(Reply::Deferred("no_letter"));
    };
    let mut found = code_findings(
        &letter.sentences,
        &sources.candidate.profile_texts(),
        &sources.posting_block,
        job.posting.shown_company().as_deref(),
    );
    // The Reviewer must see every sentence as it can be approved, so a letter it could not see is not sent to it.
    let sent = letter_block(&sources.details, &letter.sentences, &sources.posting_block);
    let letter_block = match sent {
        Ok(block) if found.is_empty() => block,
        sent => {
            found.extend(sent.err().unwrap_or_default());
            return Ok(Reply::Checked(LetterReview {
                code_findings: cut_findings(found),
                ..LetterReview::default()
            }));
        }
    };
    let Some(claude) = letters.claude.clone() else {
        return Ok(Reply::Deferred("no_key"));
    };
    let request = ReviewRequest {
        profile_block: sources.profile_block.clone(),
        posting_block: sources.posting_block.clone(),
        letter_block,
    };
    let ceiling = review_bytes(&request).and_then(|bytes| writing_ceiling(REVIEWER_MODEL, bytes));
    let call = PaidCall {
        job_id: job.id,
        claim,
        account_id: sources.account_id,
        station: WritingStation::Reviewer,
        model: REVIEWER_MODEL,
        ceiling,
        block_bytes: vec![
            request.profile_block.len(),
            request.posting_block.len(),
            request.letter_block.len(),
        ],
    };
    let details = sources.details.clone();
    let sentences = letter.sentences;
    let answer = letters
        .paid(
            call,
            claude,
            move |claude| tokio::spawn(async move { claude.review(&request).await }),
            move |judged| {
                // Postgres holds no NUL, so such an answer cannot be used.
                if judged
                    .iter()
                    .any(|one| one.problem.as_ref().is_some_and(|text| text.contains('\0')))
                {
                    return None;
                }
                let findings = review_findings(&sentences, &judged)?;
                let traced = recorded_findings(&details, &findings);
                Some((findings, traced))
            },
            review_record,
        )
        .await?;
    Ok(match answer {
        Ok(findings) => Reply::Checked(LetterReview {
            code_findings: Vec::new(),
            review_findings: findings,
            reviewer: Some((REVIEWER_INSTRUCTION_VERSION, REVIEWER_MODEL.to_string())),
        }),
        Err(reply) => reply,
    })
}
