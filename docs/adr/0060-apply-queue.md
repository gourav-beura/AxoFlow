# ADR-0060: You add a found job to the apply queue, and nothing is applied yet

Status: Accepted (2026-12-25)

## Context

The pull holds every job it finds ([ADR-0051](0051-job-ingest.md)): no station works on it. There is no apply worker, and the prepare stations are stand-ins that would invent a brief. A person who finds a job they want had no way to say so.

## Decision

1. **Apply on a found job's card moves it from `found` to `shortlisted`.** It stays held, so no queue, tool or station takes it, and nothing is filled in or submitted. Every screen that says "Queued" also says that nothing is applied yet.
2. **Take back moves it from `shortlisted` to `found`.** It is a new step, `take_back`, that only you can do. A job that is not held has no button, so work a station has begun is never undone.
3. **The core says which jobs are queued** (`claim::apply_queue`) from the stage, `held` and `listed`, and which request makes a move (`claim::queue_move`). The store and the API both use it. The API gives it as `applyQueue` on every job: `not_offered`, `can_add`, `queued` or `queued_unlisted`.
4. **Two routes, `POST /api/jobs/{id}/queue` and `/take-back`**, with every check of a write. A job already in the state asked for is answered with no write; any other state is 409 `wrong_stage`.
5. **A queued job stays in the list** when its posting is delisted, when it stops matching and when the account has no titles. It does not count towards the 300 found jobs or towards the search's matches. It is still scored.
6. **Only pulled jobs can be queued, from Home's cards only.** The list view, the board and the job page show the state.

## Why

Keeping the job held means the queue needs no database change and cannot start work by accident. Reusing `shortlisted` puts the job in the board's Preparing column, where the apply worker will look for it.

## Consequences

- [ADR-0061](0061-writer-and-reviewer.md) releases a queued job to the Writer and Reviewer, and changes decisions 1, 2 and 4: Apply now starts a letter, and Take back works from every step.
- The apply worker must decide how held jobs reach it.
- A queued job's `reason` stays why it matched. Its history records each press.
- A card is no longer one link: its coloured top is the link, and the footer beside it holds the actions.

## Later

Home cards now put the company and status on top, and the body is the link. Apply stays the only primary action.
- [ADR-0062](0062-live-filling.md) makes Apply on a Greenhouse job also fill the contact details of the employer's form. Nothing is submitted.
