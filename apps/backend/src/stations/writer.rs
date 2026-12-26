//! The Writer: one call that writes a job's letter from the saved profile and the posting, and for a later round from
//! the letter before it, its findings and your comment (docs/adr/0061-writer-and-reviewer.md).

use axoflow_db::{Error, Job, NewLetter, WritingStation};
use axoflow_pipeline::letter::{Sentence, greeting, writing_ceiling};
use axoflow_resume::{
    WRITER_INSTRUCTION_VERSION, WRITER_MODEL, WriterRequest, earlier_block, recorded_letter,
    writer_bytes, writer_record,
};

use super::{Letters, PaidCall, Reply, sources};

pub(crate) async fn write(letters: &Letters, job: &Job, claim: i64) -> Result<Reply, Error> {
    let Some(claude) = letters.claude.clone() else {
        return Ok(Reply::Deferred("no_key"));
    };
    let sources = match sources(&letters.store, job).await? {
        Ok(sources) => sources,
        Err(missing) => return Ok(Reply::Deferred(missing)),
    };
    let earlier = letters
        .store
        .letter(job.id)
        .await?
        .filter(|letter| letter.asked_again || letter.passed == Some(false))
        .map(|letter| {
            let findings: Vec<String> = letter
                .code_findings
                .iter()
                .chain(&letter.review_findings)
                .cloned()
                .collect();
            earlier_block(
                &sources.details,
                &letter.sentences,
                &findings,
                letter.comment.as_deref(),
            )
        });
    let request = WriterRequest {
        profile_block: sources.profile_block.clone(),
        posting_block: sources.posting_block.clone(),
        earlier_block: earlier.filter(|_| false),
    };
    let ceiling = writer_bytes(&request).and_then(|bytes| writing_ceiling(WRITER_MODEL, bytes));
    let mut block_bytes = vec![request.profile_block.len(), request.posting_block.len()];
    block_bytes.extend(request.earlier_block.as_ref().map(String::len));
    let call = PaidCall {
        job_id: job.id,
        claim,
        account_id: sources.account_id,
        station: WritingStation::Writer,
        model: WRITER_MODEL,
        ceiling,
        block_bytes,
    };
    let details = sources.details.clone();
    let answer = letters
        .paid(
            call,
            claude,
            move |claude| tokio::spawn(async move { claude.write(&request).await }),
            move |sentences: Vec<Sentence>| {
                // Postgres holds no NUL, so such an answer cannot be used.
                let nul = |text: &String| text.contains('\u{1}');
                if sentences
                    .iter()
                    .any(|sentence| nul(&sentence.text) || sentence.evidence.iter().any(nul))
                {
                    return None;
                }
                let traced = recorded_letter(&details, &sentences);
                Some((sentences, traced))
            },
            writer_record,
        )
        .await?;
    Ok(match answer {
        Ok(sentences) => Reply::Letter(Box::new(NewLetter {
            sentences,
            greeting: greeting(job.posting.company.as_deref()),
            signoff_name: sources
                .details
                .name
                .clone()
                .filter(|name| !name.trim().is_empty()),
            profile_mark: sources.profile_mark(),
            posting_mark: sources.posting_mark(),
            writer_version: WRITER_INSTRUCTION_VERSION,
            writer_model: WRITER_MODEL.to_string(),
        })),
        Err(reply) => reply,
    })
}
