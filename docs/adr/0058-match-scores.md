# ADR-0058: Found jobs are scored by Claude, within 1 dollar a day

Status: Accepted (2026-12-25)

## Context

The pull finds jobs by rules only ([ADR-0051](0051-job-ingest.md)), so nothing said which found job fits a person best. The profile, the application answers, the posting text, the Claude SDK, the price table, traces and error reports existed, and nothing connected them to a found job.

## Decision

The user decided the model (`claude-sonnet-5-6`), the limit (1 US dollar a day), the three new tables, the profile and answer fields that go to Anthropic, the batches, and that an old score stays until "Update" is pressed.

1. **Message Batches, one request per job, one batch open at a time, at most 40.** Batches cost half, and nobody waits for a score. A batch may take up to 24 hours. A request holds one posting and one account.
2. **Two allow lists in the core** say what is sent: from the profile the summary, experience, education without dates, project names and highlights, skills and certifications; from the answers the titles, locations, work arrangement, employment type, relocation, pay expectation, work authorization and the two sponsorship questions. Name, contact details, links, the PDF and the other answers are never sent, and contact values repeated in free text are removed. One exception: in an answer, the person's city, region and country stay as typed, so they are sent when the person typed them there, such as a target location of "Chicago, United States". Without them the model cannot judge the location. Name, email, phone, street, postal code and links are removed from answers too, and so is a place name that is also a word of the person's name. In the profile's free text, city, region and country are still removed. A text that may hold an ID number is left out whole, except that digits grouped by commas count as an amount. A pay answer typed as bare digits, such as `150000`, therefore is not sent.
3. **The answer holds no free text**: a score, up to 3 phrases of the profile, up to 2 phrases of the posting and one of six concerns. The core checks each phrase against the data and drops the others. A profile phrase must stand in the saved profile's sent fields as they are saved, not in the text as sent, so the mark of a removed value is no fact; a phrase with no letter or digit is dropped. A score of 3.0 or more with no profile phrase left is a failed answer.
4. **The limit is reserved before anything is sent.** One transaction adds the highest possible cost of the batch to the day (`America/Chicago`) with a conditional update, and a database check refuses more than 1,000,000,000 billionths. The highest cost counts every byte sent, plus 2,000, as an input token at the cache-write price, and 3,000 output tokens. The create call is never retried by the SDK. A call with no answer keeps its reservation spent. The real cost replaces the reservation when the batch ends.
5. **Nothing is scored again by itself.** A score is marked older when the profile fields and answers that may be sent, or the posting's title, company or description, change. The mark is taken before contact values are replaced and before the cut, so a change to a name, a contact detail or a link changes nothing. Home's sentence beside the button says "have an older score or couldn't be scored" when the list holds a job that couldn't be scored, because the button's count includes those. The person presses "Update", and those jobs queue behind unscored ones.
6. **The person sees a percentage** (`score / 5`, rounded), with the word "match" under it on a card, by their amendment of 2026-12-25. The API and the database keep 1.0 to 5.0.
7. **A score only orders and explains.** It moves no stage, releases no held job and sends nothing.

## What the Claude docs say (read 2026-12-25)

- Errored, canceled and expired batch requests are not billed. A batch expires after 24 hours and its results can be read for 29 days. `fallbacks` is not supported in batches. Cache hits in a batch are best effort.
- A `refusal` reports its tokens in `usage` whether or not it is billed, and nothing says which applies, so the reported usage is charged.
- `stop_reason: "schema_enforcement_failed"` comes with HTTP 200 as a succeeded result and is billed.
- Structured outputs work in batches. The API adds a short system prompt, which the 2,000-token margin covers. String lengths and number ranges are not enforced.
- Sonnet 5.6 cannot have thinking turned off and its default effort is `medium`, so `low` is set.

## How

- The rules are in `packages/pipeline/src/scoring.rs`, the Claude calls in `packages/resume/src/score.rs`, the tables and the reservation in `packages/db/src/scores.rs`, and the task and route in `apps/backend/src/scoring.rs` and `scores.rs`.
- The task runs when `ANTHROPIC_API_KEY` is set and `AXOFLOW_PULL_JOBS` is on, and looks every 60 seconds. A free Models API call comes before a reservation. After a refused or unreachable API the next try is an hour later. This pause is in memory, so a restart tries again at once.
- A batch with no API ID after 5 minutes, or not ended 48 hours after sending, is `lost`. Its jobs count one try each, and a job is tried at most three times.
- A refused batch removes its requests, so they count no try.

## Consequences

- The previous version cannot run on the migrated database (migration 0008), so going back means restoring the backup the deploy makes first.
- A restored backup forgets what was spent since it was made. The spend limit of the key's Console workspace is the second guard.
- Job postings and part of a candidate's profile leave the machine for Anthropic.
- Resume reading is not counted in the limit.

## Later

[ADR-0060](0060-apply-queue.md) scores a queued job as it does a found one.
