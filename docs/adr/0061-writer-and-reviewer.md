# ADR-0061: Apply releases a job to the Writer and Reviewer, and you approve the letter

Status: Accepted (2026-12-26)

## Context

[ADR-0060](0060-apply-queue.md) queues a job and keeps it held, and left open how a held job is released. The prepare stations were stand-ins that would invent a brief. The person who applies wants a cover letter that claims nothing their profile does not say.

## Decision

1. **Apply releases the job.** `job_work.released_for_writing` is set in the same transaction as the move to `shortlisted`. `held` stays true, so only the Writer and Reviewer take it, and only in `shortlisted` or `drafted`. Jobs queued before this change wait for **Write the letter**. The time of the release is kept too (`released_for_writing_at_ms`), and letters are written in that order, one job at a time. A job that cannot be worked, such as one whose stored letter cannot be read, is set aside for 10 minutes so it does not hold up the others.
2. **The Writer is `claude-sonnet-5-6` and the Reviewer is `claude-opus-5-6`**, both at effort `medium`, as plain stations on the `anthropic` SDK with no agent framework. This replaces the rule that the Reviewer runs on a different provider (PRD R12).
3. **Each sentence carries its evidence**, the profile phrases it rests on. Code checks first (phrases word for word in the profile, numbers, links, placeholders, length), and a letter that fails costs no Reviewer call. Then the Reviewer judges every sentence, and code decides the result. **The Reviewer sees each sentence exactly as you would approve it.** A sentence that removing contact values or possible ID numbers would blank or change (your name, a place from your address, a contact detail, or six or more digits outside comma groups) is a code finding, so it goes back to the Writer and nothing extra is sent. A city, region or country that the posting itself names is left in, since the posting already carries it. Three failed rounds in a row move the job to `needs_you`.
4. **You approve the version you read.** Approval moves the job to `ready`, which stays held: no filler takes it. Ask again and Take back work from every stage until a job may have been submitted. `take_back` now also leaves `drafted`, `awaiting_approval`, `ready` and `needs_you`, and `send_back` also leaves `ready` and `needs_you` for the letter (changes the table of [ADR-0033](0033-postgres-adapter-and-stage-rules.md)).
5. **Writing and reviewing share a limit of $3 a day for the server**, apart from scoring's $1 ([ADR-0058](0058-match-scores.md)). Each call reserves its highest possible cost first, and the database refuses a day past the limit.
6. **Only allowed fields are sent**: the profile fields scoring sends and the posting, redacted. The name is added by code after the answer. No `fallbacks` are used, since another model could cost more than the reservation.

## Why

A letter is the one part of an application that can be written and checked before anything can be filled. Keeping the job held and ending at `ready` means nothing can be sent without a later decision.

## Consequences

- Opus 5.6 needs 30-day data retention at Anthropic.
- The apply worker must decide what releases an approved job.
- A name that is also a common word, such as Will, makes every sentence with that word fail the check. The job ends in `needs_you` and you write that letter yourself.
- Form answers, the résumé order and editing by hand are later parts.
- [ADR-0062](0062-live-filling.md) adds filling: Apply also types the contact details into a Greenhouse form. It does not wait for the letter or the approval, and nothing is submitted.
