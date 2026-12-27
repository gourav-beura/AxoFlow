# ADR-0063: Run now starts the scheduled company board search from Home

Status: Accepted (2026-12-27)

## Context

The backend reads the company boards only at 6 AM, 12 PM and 6 PM ([ADR-0051](0051-job-ingest.md)). Someone who has just changed their job titles or locations waits up to 12 hours to see what matches. Home showed where the search stood, but had no way to start one and did not say how many new jobs a search had brought.

## Decision

- **A button on Home.** "Run now" sits under the search line, and also shows when the job list is empty. Any signed-in account with saved job titles can press it. It is not on the Jobs board, not on the sample site, and not shown on a server that does not search.
- **The same search.** A press starts the search the schedule runs: every board in the list, the same reader, matching, pauses, platform limits and saves, for every account with saved titles. Boards read earlier the same day are read again.
- **A press records a search and reads nothing.** The route adds a `pulls` row with the database clock's time as `scheduled_at_ms`, and its `pull_accounts` rows, with no schema change. The pull task takes that row up at its next check, within 30 seconds, so there is still one reader of the boards. A pressed search that is still open when a scheduled time comes is closed then, and the scheduled search starts. A press just after a scheduled time, before the check, is that time's one search: the check that read its times before that time leaves the press for the next check. A search that is closed before it reads a board, because no account can be searched, drops its `pull_accounts` rows, so Home shows no result for it.
- **A restart or a fault goes on.** A search left open is taken up again, and reads only the boards it has not tried.
- **Refusals.** `POST /api/pull/start` answers 409 `search_not_started` when the account has no saved job titles, when the server does not search, when a search finished less than 30 minutes ago (by the database clock), or when a scheduled search is less than 20 minutes away. A press while a search runs answers 204 and records nothing. The checks of every write apply, as for `POST /api/scores/refresh`.
- **The advisory lock.** A press and the start of a pull take the same lock, so a press and a scheduled start cannot both record one search.
- **What Home is told.** `Pull.againAt` is when a press is next accepted, or null when none applies, and is decided by the server. `PullFinished.newJobs` is the number of held jobs this account's search added (`jobs.found_at` between the search's start and finish), or null when the search did not begin with the account's titles and the answers that decide a match as they are now. A job the account had before, or one that left the list and came back, is not counted.

## Why

- One search with one reader keeps the boards' limits and the schedule's rules; a second kind of search would have needed its own.
- The 30-minute wait and the 20 minutes before a scheduled search keep the job sites from being asked too often, and keep a pressed search from being cut short by a scheduled one.
- The server decides when a press is accepted, so a wrong clock in the browser changes only what is drawn.

## Consequences

- A search takes about 20 minutes, and the button is off meanwhile. Home says so, and can be left and come back to.
- A press is refused in the 20 minutes before a scheduled search, so the scheduled search is never cut short by a press started after it.
- A pressed row's `scheduled_at_ms` is the time of the press, not a slot of the schedule. The check that a clock has not gone back now compares it with the database clock.
- The 30-minute wait is measured from the end of the last search, scheduled or pressed.

## Later

[ADR-0045](0045-dashboard-follows-the-prototype.md) and [ADR-0051](0051-job-ingest.md) have a note on this decision.
