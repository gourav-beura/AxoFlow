# ADR-0051: The backend pulls the company boards three times a day and keeps postings apart from jobs

Status: Accepted (2026-12-24)

## Context

The feed readers, the screen rules, the list of company boards and each candidate's application answers existed, and nothing connected them. A `jobs` row held a posting together with one person's progress on it and had no owner, so only the first account could be shown jobs.

## Decision

- **When.** At 6 AM, 12 PM and 6 PM in `settings.time_zone`, `serve` reads every board of `packages/db/seed/job-boards.csv`, which is built into the program. The pull runs beside the lease sweep, when `AXOFLOW_PULL_JOBS` is `on`. The image sets it.
- **Matching uses the rules only, per candidate.** The answers and the profile become the screen's criteria. Saved job titles are required: with none, no board is contacted. Postings that match nobody are only counted.
- **Postings apart from jobs.** A new `postings` table holds each opening once. `jobs` holds one account's progress on it. Migration 0007 copies the posting columns, checks every value arrived, and only then drops them, in one transaction.
- **Pulled jobs are held.** `board` does not count them and `step` refuses them, until a later job releases them.
- **Found is a live list.** A pulled job leaves the board when a full read of its board no longer holds the posting, when it stops matching, or when its account has no titles. Its row stays. The board shows at most 300.
- **Politeness.** One request at a time to Greenhouse, Lever and Ashby, with half a second between boards. Four Workday sites at once, one for each company, with a quarter second between pages. A 429 ends that platform's reads for the pull, and for Workday that site's. A pull that a database fault stopped is tried again only when the reads it left open have ended.
- **A try belongs to the pull its read began in.** `feed_boards.tried_at_ms` is when the read began. A result saved after the next scheduled time is therefore not a try of the next pull, which reads that board again.
- **A link alone does not name a posting.** A board's posting is one on record when the link matches and it was added by hand, or this board listed it last, or the platform and company are the same; or when platform, company and requisition ID match. Another company's board that lists the link changes nothing. That holds while a board lists the posting. When a full read of the board that listed it last no longer holds it, the posting has no board, and another company's board of the same platform that lists the link takes it, with that board's company, requisition ID and text, so the job is not hidden while a board still shows it and the page names the company whose board does.
- **A posting's link follows its board.** A posting found again by company and requisition ID under another link takes that link, unless it was added by hand or another posting has the link, so "Open posting" goes to a page that is there.
- **The board says whose answers were searched.** `pull.searched` is false for an account whose titles were saved, or whose answers that decide a match changed, after the latest pull began. A pull records each candidate it starts with and a digest of those answers (`pull_accounts.answers_mark`): the titles, the locations, the three exclusions and the two sponsorship questions, when answered. Another answer, such as pay or start date, changes nothing here, and one that goes on after a restart records nobody new. The dashboard then says that the next search will use the answers, and gives no verdict on them and no left-out count.
- **A found job's source is the pull.** The API names `company board` as the source of every held job, also when its shared posting was first added by hand.

## Why

- Rules cost nothing per posting. Scoring with a model is a later job.
- About a thousand boards would add tens of thousands of rows per pull if every skipped posting were kept.
- The prepare stations are stand-ins, which would move a real job to approval with an invented brief.

## Consequences

- The previous version cannot run on the migrated database, so going back means restoring the backup the deploy makes first.
- Places were matched as words only when this was decided. [ADR-0052](0052-places-in-locations.md) changed that, and added a read of Workday's details.
- A posting that no candidate matched has no record, so it cannot be shown with a skip reason.

## Later

[ADR-0058](0058-match-scores.md) added model scoring of found jobs. It moves no stage, and held jobs stay held.

[ADR-0060](0060-apply-queue.md) lets a person move a held job to `shortlisted`. It stays held, and it stays in the list when it is delisted or stops matching.

[ADR-0063](0063-run-now.md) adds "Run now" on Home. A press records a search at its own time in `pulls`, and the pull task takes it up with the same reader, the same rules and the same saves.
