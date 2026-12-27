# Product requirements

Status: draft, 2026-12-21. The story is in [product](product.md), the design in [ARCHITECTURE.md](../ARCHITECTURE.md). Stories with acceptance criteria are in [features/](features/).

## User and setting

- Candidates with their own account, profile, résumé and answers ([ADR-0047](adr/0047-accounts.md)). Jobs are found for each candidate with saved job titles ([ADR-0051](adr/0051-job-ingest.md)); they are applied to for the first account only, for now.
- The AI services run on a ZBook Fury with Ubuntu; the web app and its backend run on a second server ([ADR-0025](adr/0025-two-hosts-grpc-nginx.md)).
- The dashboard is reachable from the private network only. No phone access for now.

## Goals

| Goal | Target | Status |
|---|---|---|
| Submitted applications a day | At least 50 to 60 ([ADR-0012](adr/0012-daily-volume.md)). 100 is the ideal, later | Decided |
| Invented answers | 0 | Decided |
| Submits without your approval, in approve mode | 0 | Decided |
| Duplicate applications | 0 | Decided |
| Your time reviewing | 30 minutes a day or less | Decided |
| Applications approved without edits | 7 of 10 or more | Decided |
| Replies | Counted, no target yet | Decided |

Quality rules win over volume: a job that fails a check is not sent to reach the number.

First milestone: one real Greenhouse application goes from found to submitted. The daily target is reached by ramping up after that, 5, 15, 30 then 60, moving on only when the step before had no wrong submit.

## What 50 to 60 a day needs

The numbers here are estimates until measured.

| Need | Why | Requirement |
|---|---|---|
| About 85 prepared applications a day | If 7 of 10 are approved and sent | R2, R13 |
| Enough openings on platforms we fill | Guided jobs are filled by hand and will not scale. Supply on Greenhouse and Ashby for your criteria is unknown | R4 |
| Batch review | At 30 seconds each, 60 approvals take 30 minutes, in 3 to 6 batches | R14 |
| About 5 hours of browser time | 5 minutes a job; five browsers at once would shorten it, not yet measured on real forms | R20, R24 |
| Model capacity for about 85 jobs through three stations, and more for the Scout | Likely needs API keys rather than subscriptions | R12 |

## Requirements

### Finding jobs

- **R1** Search the [job sources](job-sources.md) at least 3 times a day. Web search runs once a day, on application-system platforms only.
- **R2** Screen every posting against your criteria before a model reads it.
- **R3** Keep one record per job and never apply twice.
- **R4** Show, per source and day, how many openings were found, kept and submitted, and warn when the queue cannot meet the day's target.
- **R5** Accept a link you send and put it at the front of the queue.
- **R6** Save each posting's full description when the job is found, and let you read it from Home or the job page, even after the posting closes. Show it as plain text: a posting is untrusted.

### Preparing

- **R10** Build a brief with a value for every form field, from the profile and answer bank only.
- **R11** Ask you about anything unknown, once, and reuse the answer.
- **R12** Check each brief for unsupported claims and review it on a second model ([ADR-0061](adr/0061-writer-and-reviewer.md)).
- **R13** Keep at least a day's target of briefs waiting before the daily run.
- **R14** In approve mode, offer a review queue. You choose a batch of 10, 15 or 20, can hold some back, and approve the rest together. Flagged briefs (a question for you, a new answer, a review finding, or a score below 4.0) are listed separately and approved one by one.
- **R15** Let you edit an answer yourself. The edit is fact-checked, saved to the answer bank for reuse, and that application does not count as approved without edits.
- **R16** Tailor the résumé for each job by reordering only: skills and experience lines move, and none are added, removed or reworded. Code checks that the lines match your base résumé before the brief is offered. The brief shows the new order beside the original.

### Applying

- **R20** Start at the time you set and run until the cap (60 to begin) or an empty queue. Pause all stops it.
- **R21** Two modes, set by you for each platform: approve and automatic. New platforms start in approve mode. Dry run is a separate switch: forms are filled and nothing is sent. Automatic releases unflagged briefs without waiting, including those already waiting when you switch (the number is shown before you confirm); flagged ones still wait for you. A failed check on a submit turns the platform back to approve, and switching back returns unsent released jobs to your queue.
- **R27** Keep an approval record for each platform: confirmed submissions in a row with no errors. A send-back or a failed check resets it. The dashboard shows it before you switch to automatic; 20 or more is the suggestion, not a lock.
- **R28** Check the posting is still open before sending. Drop any application that has waited 7 days for your review, and record why.
- **R29** Pause one application, including while its form is being filled, and resume it later. Nothing is sent while paused, the browser goes to the next job, and resuming checks the posting and fills the form again. Once Submit is clicked it cannot be paused.
- **R22** Gate every submit against the approved brief.
- **R30** Before anything is sent, fill every field that the profile, saved answers, résumé or a written text can answer truthfully, have it checked and approved, and show each field with its answer or why it needs you ([ADR-0064](adr/0064-fill-the-whole-form.md)).
- **R23** Count `submitted` only with a confirmation page or email.
- **R24** A blocked, slow or stuck job is parked and the next one starts.
- **R25** Show the form live, and let you take over the browser. Taking over means you watch and then type yourself, not two at once. If the live viewer does not work, the agent pauses and gives you the answer sheet to finish in your own browser.
- **R26** For platforms without a filler, give an answer sheet and let you mark it submitted.

### Keeping you up to date

- **R30** A Kanban board, list and timeline of every job.
- **R38** A Home page showing every job found, including skipped ones with the reason, as match cards or a list. Filter by status, source, location, match and remote; search, or paste a link to add a job; pass on a job; read its details in a side panel without leaving the page. Beside it: what Axo is doing, what was applied and what is next.
- **R31** Read replies, read only, and match them to applications.
- **R32** A daily digest and a Today page. No emails or messages are sent to you.
- **R33** Copy status to the Google Sheet and keep your notes.
- **R34** Ask Axo, the chat face of Hermes: add a job, get status, start a run. It cannot approve or submit.
- **R35** Switch the dashboard between light and dark, or follow the system. The choice is remembered.
- **R36** Axo and each station agent have an animated axolotl icon: resting (gentle motion), working (types on a laptop) and recalling (memory cards circle it while it looks something up). In chat it also listens and talks. It holds still when the system asks for reduced motion.
- **R37** A Sources page: turn each source on or off, add one, set its schedule and score threshold, run it now, and see its last and next run.
- **R39** Save a job for later. A saved job is not prepared or sent and does not expire. Bring it back when you want it; one that was already approved asks for approval again. If its posting has closed, say so.
- **R53** An Activity page: a calendar of each day's found, applied and replied jobs, a chart of applications per day, progress against a daily application goal with its streaks, totals and rates for a chosen range, the path from found to interview, and results by source and by week, so you can judge how well the search is working.
- **R54** The Sources page shows search coverage: for each source and day, how many scheduled runs finished, which were missed or returned nothing, and the titles searched.
- **R55** Each submitted application has an outcome (pending, callback, interview, offer or rejected), set from employer email and changeable by you.
- **R56** Before Submit is clicked, every field is read back from the form and compared with the approved brief. The comparison and a screenshot are kept on the job.

### Outreach

- **R40** Draft a cold email from profile text you paste. It is saved as a draft; you send it.
- **R41** Never log into or drive LinkedIn.

### Watching the platform

- **R50** Report errors to GlitchTip and dashboard usage to Umami ([ADR-0016](adr/0016-glitchtip-umami.md)).
- **R51** Send no personal data with either.
- **R52** Run all the time on both hosts, whether or not the dashboard is open. Services start again after a crash or a restart. Opening the dashboard shows the current state and what happened while it was closed. A daily run missed because the machine was off runs as soon as it is back, checking first that each posting is still open.

## Not now

Phone access, automatic sending of email, automating LinkedIn, public access, and jobs for a second candidate.

## Open

- Target roles, locations and the rest of your criteria.
- Which providers have API keys, and the monthly budget.
- The Outlook account, and whether it is personal or work.

