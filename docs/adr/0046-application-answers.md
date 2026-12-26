# ADR-0046: Application answers are a fixed list of questions, each answered, declined or never asked

Status: Accepted (2026-12-24)

Note: [ADR-0047](0047-accounts.md) gives each answer an owner: one row for each account, question and country.

Note: [ADR-0051](0051-job-ingest.md) uses the job titles, locations, exclusions and sponsorship answers to match postings.

## Context

Application forms ask for things a résumé does not state: whether you may work in a country, whether you need sponsorship, how you want to work, and voluntary self-identification questions. The saved profile holds résumé details only ([ADR-0044](0044-resume-reading-and-profile.md)).

## Decision

- **Questions.** A fixed list, in the core (`packages/pipeline/src/answers.rs`) and in the contract (`AnswerQuestion` in `packages/api/openapi.json`). A test compares the two. Questions about working in a country are asked once per country. The voluntary questions are for the United States only, because the categories belong to it.
- **Three states.** Answered is a row with values, declined is a row without values, and never asked is no row. They stay distinct in the database, the API and the page. Nothing is chosen in advance or suggested from the profile. "No" is an answer, not a decline.
- **One shape.** An answer is a list of texts for every kind of question, in one table, `application_answers` (migration 0004).
- **Writes.** `POST /api/answers` sends each change with the reply that was loaded and the new one. All changes are saved together or none. A stored reply that is neither is 409 `answers_changed`, and one that is already the new one counts as done. So two tabs that change different questions do not block each other, a repeated save is safe, and there is no version number or extra table. The checks on the request are those of the profile writes.
- **Sponsorship** is two questions, now and in the future, because the answers can differ.
- **Never collected:** passport, ID, visa and Social Security numbers, and date of birth. A text the core recognises as an ID number is refused.

## Rules for the later apply worker

No code follows these yet.

- **Answered:** fill it only when one of the form's options clearly means the saved answer, for the same question and country.
- **Declined:** choose the form's "prefer not to say" option.
- **Anything else**, including no entry, no clear match, or a declined question with no such option: stop, and the job goes to `needs_you`. Never infer one answer from another.
- The value still reaches the form through the approved brief, so invariants 3 to 5 in [ARCHITECTURE.md](../../ARCHITECTURE.md) hold.

## Accepted risks

- Race, gender, disability and veteran status are stored in the dev database and its backups on cephi-server, unencrypted, under the risks ADR-0044 accepts for the résumé. Clearing an answer removes it from the database, but backups keep it until they are pruned.
- The voluntary option names were not checked against a live employer form. Several pages say the US labor department dropped its disability form (CC-305) in 2026; the official notice was not checked. The question stays, since employers may still ask it.
- Target titles, locations and exclusions are saved and not used yet. Screening still reads its private criteria file ([screening](../screening.md)).

## Revisit

- When screening reads the saved criteria, and when the worker maps a form's wording to a question.
