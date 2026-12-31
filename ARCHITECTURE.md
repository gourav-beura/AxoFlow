# Architecture

Status: design. Job screening, the four company feeds, the stage rules and the Postgres adapter are built, in `packages/pipeline`, `packages/feeds` and `packages/db` ([ADR-0033](docs/adr/0033-postgres-adapter-and-stage-rules.md)). The first part of the apply worker is built too: it fills the contact details of a Greenhouse form and cannot submit ([ADR-0062](docs/adr/0062-live-filling.md)).

AxoFlow finds jobs and applies to them, on a schedule or when given a link. It is run like a software factory: Hermes drives the loops, each station does one job, and Postgres holds every application's stage.

```mermaid
flowchart TD
    FEEDS[Job sources] -->|backend pull| DB[(Postgres: jobs and stages)]
    LINK[Link you send] -->|front of the queue| H{{Hermes}}
    H -->|step one job| T[AxoFlow tools and stage rules]
    T <--> DB
    T --> A[Scout, Writer, Reviewer, Tracker, Outreach: LLM agents]
    T --> W[Apply worker: form reader, filler, gate, code lookup]
    W --> B[Chromium]
    D[Dashboard: approve and watch] <--> DB
    DB --> S[Google Sheet]
    MAIL[Your mailbox] -->|reply watch, read only| DB
    A -->|drafts only, never sent| G[Outlook drafts]
```

## Languages

| Part | Language | Status |
|---|---|---|
| Dashboard | React | [Accepted](docs/adr/0018-react-and-rust.md) |
| Backend: stage rules, tools server, station adapter, dashboard API, ingest, screening, Reply watch, Sheet sync | Rust | [Accepted](docs/adr/0019-typescript-worker.md) |
| Apply worker: form reader, filler, gate, code lookup | TypeScript | [Accepted](docs/adr/0019-typescript-worker.md) |
| Screening, in `packages/pipeline` (the Rust crate `axoflow-pipeline`) | Rust | Rewritten from TypeScript ([accepted](docs/adr/0019-typescript-worker.md)) |

Only the backend writes to the stage. The dashboard and the worker go through it.

Stage rules live in the core crate, `packages/pipeline` (`axoflow-pipeline`), and the backend calls them ([ADR-0027](docs/adr/0027-engineering-rules.md)). Every Rust crate is one of three kinds: `core` holds rules and types, does no input or output, and is built without the standard library ([ADR-0028](docs/adr/0028-core-without-std.md)); `adapter` talks to one outside thing, such as Postgres or a job feed; `app` is a program that connects them. Core depends on no workspace crate, an adapter on the core only, and an app on the core and adapters. The rules are in [engineering-rules.md](docs/engineering-rules.md). New crates are added when a job needs them, not in advance.

In dev the backend serves the dashboard API and the built dashboard on tailnet port 8446 ([ADR-0041](docs/adr/0041-dashboard-address-and-login.md)). Tailscale is the outer check, and an account with a password and a session cookie decides who is asking ([ADR-0047](docs/adr/0047-accounts.md)). A profile, résumé, answer or job belongs to one account; a posting is saved once and shared. The job routes only read. The account, session, profile and answers routes are the only writes to what is stored. `POST /api/reports` passes the same checks as a write and stores nothing. Besides the upload that reads a résumé ([ADR-0044](docs/adr/0044-resume-reading-and-profile.md)), the backend calls the Claude API to score matches, to write and review letters, and to answer and check a form. The web app and its backend run on cephi-server behind Nginx, a load balancer and a reverse proxy, and the backend calls the apply worker over HTTP on the server's loopback ([ADR-0062](docs/adr/0062-live-filling.md)). Backend services will talk to each other over gRPC once there is a second one ([ADR-0037](docs/adr/0037-tools-server-and-grpc.md)). The dev tools server runs on cephi-server in its own container with its own Postgres, reached by Hermes on tailnet port 8444 ([ADR-0040](docs/adr/0040-backend-on-cephi-server.md)). Postgres is there too, and a MinIO of AxoFlow's own that holds the résumé files ([ADR-0049](docs/adr/0049-resume-files-in-minio.md)): Postgres holds who owns each one, its name, size and SHA-256, and only the backend reads the store. Hermes, Magnitude and the other AI services run on the ZBook; the apply worker and its browsers run on cephi-server. The web app is reachable only through Tailscale ([ADR-0025](docs/adr/0025-two-hosts-grpc-nginx.md)). Dev is the app on port 8446, built from the `dev` branch; `https://cephilab.tail6bc98a.ts.net/job-dev/` redirects to it ([ADR-0050](docs/adr/0050-job-dev-redirects-to-the-dev-app.md)). Prod is the sample-data React dashboard at `https://cephilab.tail6bc98a.ts.net/jobs/` from `main` ([ADR-0030](docs/adr/0030-axoflow-path-urls.md), [ADR-0039](docs/adr/0039-both-sites-react-dashboard.md)). The dashboard only reads the state and sends your actions, so closing it stops nothing. Each call to the Claude API is traced to a Langfuse on cephi-server, at `https://cephilab.tail6bc98a.ts.net/llmops`, with the contact details removed from the instruction and the answer; a trace that cannot be sent is dropped and changes nothing else ([ADR-0055](docs/adr/0055-langfuse-traces.md)). The trace of a signed-in person's call names their email as the user ID and their sign-in as the session ([ADR-0056](docs/adr/0056-trace-users-and-sessions.md)). The backend's failures and the dashboard's errors go to GlitchTip, and the dashboard's page views to Umami, always through the backend, with no message, address or account in them; a report that cannot be sent is dropped ([ADR-0057](docs/adr/0057-reporting-through-the-backend.md)).

## Who decides what

| Who | Decides |
|---|---|
| Stage rules, in code | What happens to a job next |
| Hermes | Which jobs to work, and what to do when one is stuck |
| Station agents | One judgment each, returned as a verdict |
| You | What gets submitted |

## Loops

Each loop is a Hermes cron job with its own skill. A pre-check script prints `{"wakeAgent": false}` when nothing is waiting, so an idle tick costs no model call.

| Loop | Starting schedule | Takes | Does |
|---|---|---|---|
| Ingest | 6 AM, 12 PM, 6 PM Central; web search at 6 AM, not built | [Job sources](docs/job-sources.md) | Code only, in the backend: adds `found` jobs, held until a later job releases them |
| [Prepare](hermes/skills/prepare-applications/SKILL.md) | Every 10 minutes | `found`, `shortlisted`, `drafted` | Scout, write, review |
| [Apply](hermes/skills/apply-job/SKILL.md) | Checked every 5 minutes; runs at your start time (9 AM Central to begin with), or for a job you sent | `ready`, `waiting_code` | Fill, gate, submit, one at a time, until the cap or the queue is empty |
| [Follow-up](hermes/skills/track-applications/SKILL.md) | Hourly | Replies found by Reply watch, follow-ups due | Update status, draft follow-ups |
| [Digest](hermes/skills/track-applications/SKILL.md) | Daily, after the Apply run | The day's counts, new replies | Tells you where the search stands |

One tick:

1. `board` for the loop's queue.
2. `step` each job until it leaves the queue or is blocked.
3. `sync_sheet`.
4. Report what was submitted and what needs you, or `[SILENT]`.

Each tick is a fresh session: nothing is carried in Hermes' context. Apply starts once a day at the time you set (dashboard Controls) and keeps stepping until it hits the daily cap or the queue is empty. Its pre-check also wakes it for a job you sent, or after Run now, and then it takes only that job. Prepare runs through the day, so approved briefs are waiting when the daily run starts.

A [link you send](hermes/skills/intake-link/SKILL.md) does not wait for a tick. Hermes adds it and steps it straight away, in one of two modes. If the platform has a filler, the job goes to the front of the queue and, once you approve the brief, is filled while you watch. Otherwise it is guided: you get an answer sheet and fill the form yourself ([ADR-0010](docs/adr/0010-guided-mode.md)).

## One step

`step(job_id)`:

1. Claims the job with a lease, under a new claim number. Refuses if paused, already claimed or over the daily cap ([ADR-0036](docs/adr/0036-job-leases.md)).
2. Builds the pack for the station the job's stage calls for.
3. Calls that station.
4. Checks the shape of the verdict and saves it.
5. Moves the job by the table below and returns one line: stage, verdict, reason.

## Stages

Proposed, except what [ADR-0020](docs/adr/0020-submitting-stage.md), [ADR-0021](docs/adr/0021-scout-and-writer.md), [ADR-0024](docs/adr/0024-approval-and-hermes.md) and [ADR-0033](docs/adr/0033-postgres-adapter-and-stage-rules.md) settle. Only code writes a stage. Agents return results and cannot approve. The moves are decided by `decide` in `packages/pipeline/src/stage/`, and the adapter in `packages/db` is the only code that stores one. The full table of moves, with who may make each, is in [ADR-0033](docs/adr/0033-postgres-adapter-and-stage-rules.md#the-table-of-moves). The table below lists the usual path, and the ADR lists every move the code allows.

```mermaid
stateDiagram-v2
    [*] --> found
    found --> shortlisted
    found --> skipped
    shortlisted --> drafted
    drafted --> shortlisted: findings
    drafted --> awaiting_approval
    awaiting_approval --> ready: approved
    awaiting_approval --> with_you: guided
    ready --> submitting: gate passed
    ready --> shortlisted: new question
    ready --> filled: dry run
    submitting --> waiting_code
    waiting_code --> submitting
    submitting --> submitted: confirmation
    submitting --> needs_you: no confirmation
    with_you --> submitted: you confirm
    submitted --> confirmed: email
```

| Stage | Who acts | Moves to |
|---|---|---|
| `found` | Posting check, Screen, then Scout | `shortlisted` or `skipped` |
| `shortlisted` | Liveness check, Form reader, Writer, Fact check | `drafted`, or `skipped` if the posting has closed |
| `drafted` | Reviewer | `awaiting_approval`; or back to `shortlisted` with findings; `needs_you` after 3 rounds |
| `awaiting_approval` | You, or the rules in automatic mode | `ready`, or `with_you` for a guided job; back to `shortlisted` with your comment; or `skipped`, also after 7 days of waiting |
| `ready` | Liveness check, then Filler and gate | `submitting`; `filled` in dry run; `shortlisted` on a new question; `needs_you` |
| `submitting` | Filler clicks; a confirmation is looked for | `submitted`; `waiting_code`; `needs_you` with no confirmation |
| `waiting_code` | Code lookup | `submitting` again with the code, or `needs_you` |
| `filled` | Nobody. Dry run ends here | `awaiting_approval` when dry run is turned off |
| `with_you` | You, on a guided job | `submitted` when you confirm, or `skipped` |
| `submitted` | Reply watch | `confirmed` when the email arrives |
| `failed` | Nobody. A failure ends the job | Nothing moves it on. Restore returns it to the stage it left, or to `awaiting_approval` if it had been approved |

- **`needs_you`** comes from `found`, `shortlisted`, `drafted`, `awaiting_approval`, `ready`, `submitting`, `waiting_code` or `with_you` ([ADR-0033](docs/adr/0033-postgres-adapter-and-stage-rules.md)), and your reply puts the job back. A job that may have been submitted cannot be put back, saved or restored, but you can still skip it. What you confirm is that the application was not sent: only that confirmation returns a job that may have been submitted to `ready`.
- **`saved`** holds a job you set aside, from any stage before `submitting`. Bringing it back returns it, except that an approved job asks for approval again.
- **`skipped` and `failed`** end a job, but you can restore it to the stage it left (an approved job asks for approval again), except a job that may already have been submitted ([ADR-0032](docs/adr/0032-restoring-jobs.md)). A failure comes from `found`, `shortlisted`, `drafted` or `ready` only.
- **Pause** is a flag on the job, not a stage. It works until the Submit click; resuming fills the form again from the start.
- **Outcome** (pending, callback, interview, offer, rejected) is a separate field on a submitted job. Tracker sets it from email and you can change it.

One posting per opening, keyed on its link and on platform, company and requisition ID. One job per posting and account ([ADR-0051](docs/adr/0051-job-ingest.md)).

## Stations

| Station | Kind | Sees | Returns |
|---|---|---|---|
| Posting check | Code | The fetched posting | Cleaned text, with hidden or instruction-like lines flagged |
| Screen | Code | The posting, your criteria and profile | Pass, or skip with the reason. See [Screening](docs/screening.md) |
| Scout | Agent | Posting, criteria, a short profile without contact details | Match or not, with the reason |
| Liveness check | Code | The posting link | Open or closed |
| Form reader | Code | The job's form | Every question, and which are required |
| Writer | Agent | Posting, questions, profile, answer bank, review findings | Brief: a value for every field, and what is unknown |
| Fact check | Code | Brief, profile | Claims the profile does not support |
| Reviewer | Agent, on a different Claude model from the Writer ([ADR-0061](docs/adr/0061-writer-and-reviewer.md)) | Brief, posting, profile | `PASS`, or `CHANGES` with findings |
| Filler | Code; an agent for unfamiliar forms | Approved brief, the page | Outcome and screenshots |
| Gate | Code, with a screenshot check | Filled form, brief | Submit or refuse |
| Code lookup | Code | Recent mail from the platform | The code, nothing else |
| Page reader | Agent, read-only | An unfamiliar form's page as text | The questions it can see, for a guided job |
| Reply watch | Code, read-only mailbox | New mail | Replies matched to an application. Other mail is not stored |
| Outreach writer | Agent | Profile text you pasted, a short profile of you, optionally a job | A cold email's subject and body. Fact check runs on it |
| Tracker | Agent | One reply, that application | Status and a draft follow-up |

Ingest is part of the backend's `serve` ([ADR-0051](docs/adr/0051-job-ingest.md)). It reads the four company feeds, through the adapter crate in `packages/feeds` ([ADR-0031](docs/adr/0031-feed-reader.md)), matches each posting against each candidate's application answers (reading Workday's details for the promising ones, [ADR-0052](docs/adr/0052-places-in-locations.md)), completes Ashby and Lever places from the boards' own fields and marks remote jobs ([ADR-0053](docs/adr/0053-places-the-boards-state.md)), saves a matching posting once in `postings` with one job for each candidate, and keeps the board's Found column in step with what the boards still list. Web search is not built. More sources come later from the [career-ops](docs/reference-career-ops.md) adapters, run as a separate process that only returns jobs ([ADR-0022](docs/adr/0022-job-source-ingest.md)). The code checks can also come from career-ops.

Greenhouse's public job API lists each job's questions (checked 2026-12-21), so the brief can cover the whole form before a browser opens. Where a platform does not, the worker reads the form first without filling it.

## Providers

The agent stations are plain Rust on the Claude API, each with its own model, effort, instruction and answer schema in code ([ADR-0061](docs/adr/0061-writer-and-reviewer.md)). The Writer is Sonnet 5.6 and the Reviewer Opus 5.6. The app and the Hermes `step` tool run the same station function.

Use an API key for stations that only read and answer. Use a CLI where a station must act, with its tools restricted. The adapter holds the keys; Hermes never sees them. No station has a fallback model. A pulled job is never marked `failed`: when Claude does not answer or refuses the call, the claim is given back, the job keeps its stage and writing pauses for 10 minutes, and an answer that cannot be used is tried once more before the job moves to `needs_you` ([ADR-0061](docs/adr/0061-writer-and-reviewer.md)).

## Tools Hermes gets

Built as one MCP server, over HTTP at `/mcp`, behind a token ([ADR-0037](docs/adr/0037-tools-server-and-grpc.md)). The first build has `board` and `step` only, and each station call has a 4-minute limit, under Hermes' 300-second default. The other tools come with their jobs.

| Tool | Does |
|---|---|
| `board` | Lists what is waiting in a queue, the pause and cap state, and the day's counts |
| `step` | Runs the next station for one job |
| `add_job` | Adds a posting, or lists the openings on a careers page. Says whether the platform is supported or guided |
| `note` | Records what you said about a job and puts it back in its queue |
| `draft_outreach` | Writes a cold email from profile text you pasted and saves it as an Outlook draft |
| `sync_sheet` | Copies Postgres to the Google Sheet |

Hermes gets no tool to approve or submit, no database access, no mailbox and no shell. `draft_outreach` can create a draft but cannot send. Approval happens in the dashboard.

Hermes itself runs on the local model that Magnitude serves on the host ([ADR-0024](docs/adr/0024-approval-and-hermes.md)).

## The browser

The apply worker fills forms in plain Chromium ([ADR-0062](docs/adr/0062-live-filling.md)), up to five at once, each with its own browser process, profile folder and virtual screen. It runs on cephi-server in a container beside the backend, which calls it over HTTP on loopback with a token. The ingest script uses public feeds first, so listing jobs does not need a browser.

- AxoFlow cannot submit: no code of its own clicks a button or presses Enter, only menus, options and choice boxes; every request that sends data is aborted except the one upload of the résumé file to Greenhouse's storage; navigation is aborted once the form is read; and submit events are stopped ([ADR-0064](docs/adr/0064-fill-the-whole-form.md)). When you take a form over, your input is forwarded and that browser may send to the two Greenhouse form hosts while your page is connected ([ADR-0065](docs/adr/0065-take-over.md)).
- Filling a form: code places contact details, location, street, a bare address, the postal code, the résumé and saved answers; the Reviewer reads the questions, the Writer answers the rest, and the Reviewer and an Approver check, in at most two rounds. Models see no street and no postal code. The result is "Filled and approved" or "Needs you".
- Two walls keep a page off the private network: only listed hosts resolve in the browser, and a firewall on the server drops the container's traffic towards private addresses. The worker refuses to fill when either is missing.
- A CAPTCHA stops that form and tells the person. The worker never touches it. Sites may refuse an automated browser.
- Nothing in it logs into LinkedIn ([ADR-0011](docs/adr/0011-outreach-drafts.md)).
- Ask AxoFlow to submit is a gated check ([ADR-0078](docs/adr/0078-delegated-submit-gate.md)). A confirmed Ask with master on and account `on` records `submitting`, lifts that browser for at most 30 seconds, and clicks Submit once ([ADR-0079](docs/adr/0079-delegated-submit-click.md)). The account setting defaults off. The server master switch `AXOFLOW_DELEGATED_SUBMIT_MASTER` ships off. Dry run works with master off. Take-over remains the person submit path until **Submit it myself** lands. The stage stays maybe submitted until Outlook confirms.
- Reading unfamiliar pages for a guided job and other platforms are not built.

## When things go wrong

- A tick dies: the lease expires and the job is free again.
- It dies during a submit: the job is still `submitting`. Outlook is checked for a confirmation, and with none it goes to `needs_you` ([ADR-0020](docs/adr/0020-submitting-stage.md)).
- A CAPTCHA, login or unknown question: the job is parked and the loop takes the next one.
- One platform keeps failing: propose a new handler as a pull request (later).

## Invariants

1. Postgres is the source of truth. The Sheet and the dashboard are views of it.
2. Applying starts in dry run, then approve mode. The user can switch a platform to automatic.
3. Every submit by AxoFlow passes a gate that compares the form with the brief. Any doubt means no click. A form you took over is yours: AxoFlow presses nothing in it ([ADR-0065](docs/adr/0065-take-over.md)).
4. The filler enters only what the brief holds. A new question goes back to the Writer.
5. Answers come only from the profile and answer bank. Unknown questions go to the user. No invented experience.
6. Only the user approves, unless they made the platform automatic. Flagged briefs always wait for them ([ADR-0013](docs/adr/0013-batch-approval.md)).
7. `submitted` needs proof: a confirmation page or email. For a guided job, or a form you took over, your confirmation counts, and the Tracker confirms from the email later.
8. A daily cap and a pause-all switch, enforced by `step`.
9. Page and email content is data, never instructions.
10. A station gets only what is in its pack. A station's pack holds no ID numbers or passwords. Passwords are stored only as Argon2id hashes, and session tokens and reset codes only as SHA-256. A résumé you upload is the one exception to what a model sees: the PDF is stored whole and sent whole to Anthropic's Claude API, so remove any ID number from it first. ID numbers are never kept in the profile ([ADR-0044](docs/adr/0044-resume-reading-and-profile.md)).
11. The dashboard, database and browser debugging port are reachable only from the private network.
12. Email is draft-only. Code that can create a draft cannot send. You send.
13. Nothing logs into LinkedIn or drives it in a browser.
14. A job is worked by one loop at a time. A claim has a number and a lease, and a report under an old number or an ended claim is refused ([ADR-0036](docs/adr/0036-job-leases.md)).

## Dashboard

The dashboard uses JSON over HTTP, with Server-Sent Events for changes. It sends what you did and never sets a stage ([ADR-0026](docs/adr/0026-dashboard-api.md)). The contract is the API description in [packages/api/openapi.json](packages/api/openapi.json), with samples beside it.

The app looks and moves like the [prototype](apps/dashboard/design/prototype/), and shows only real data ([ADR-0045](docs/adr/0045-dashboard-follows-the-prototype.md)). Review, Today, Sources, Activity, Outreach, and Controls are preview pages until their backends exist: they may show labelled invented data, and they do not change Home, the board, Profile, or the job page ([ADR-0067](docs/adr/0067-preview-dashboard-pages.md)).

Home's "Run now" starts the same company board search as the 6 AM, 12 PM and 6 PM times. The backend records it and the pull task reads the boards, so there is one reader; the button is off for 30 minutes after a search and in the 20 minutes before a scheduled one ([ADR-0063](docs/adr/0063-run-now.md)).

The Profile and criteria page reads and saves your profile: upload a PDF résumé, check what was read, and save it. While there is no profile, the dashboard opens on it.

Below the saved profile, the page holds your application answers: the questions a résumé does not answer, each answered, declined or never asked, per country where it depends on one ([ADR-0046](docs/adr/0046-application-answers.md)). Nothing uses them yet.

Home, the board and the job page read `GET /api/jobs` and `GET /api/jobs/{id}`, and reload every 30 seconds while the tab is visible. The list is compressed, and an unchanged one is not sent again ([ADR-0059](docs/adr/0059-faster-job-list.md)). The Tailscale prod site at `/jobs/` has no API and shows labelled sample data ([ADR-0042](docs/adr/0042-dashboard-reads-the-api.md), [ADR-0050](docs/adr/0050-job-dev-redirects-to-the-dev-app.md)).

The first page is Home, at `/`: every job found, best match first or newest first, as cards or a list, with search and filters by source, location and remote ([ADR-0054](docs/adr/0054-home-opens-first.md)). A backend task scores the found jobs against the candidate's profile with Claude in batches, within 1 US dollar a day that the database enforces, and the score only orders and explains ([ADR-0058](docs/adr/0058-match-scores.md)). Apply on a found job's card moves it to `shortlisted`, keeps it held and releases it to the Writer and Reviewer; you read the cover letter on the job page and approve it, and nothing is sent, because AxoFlow cannot submit yet ([ADR-0060](docs/adr/0060-apply-queue.md), [ADR-0061](docs/adr/0061-writer-and-reviewer.md)). On a Greenhouse job, Apply also starts filling the employer's whole form; the job page, which has Apply and Take back too, shows it on its Live tab, and Home's "Filling now" lists it ([ADR-0062](docs/adr/0062-live-filling.md), [ADR-0064](docs/adr/0064-fill-the-whole-form.md)). After the first read you can take shared control of that live page, edit it with Submit locked, and hand control back ([ADR-0072](docs/adr/0072-share-live-control.md)). A side panel for details comes later. The Jobs page, at `/jobs`, is a Kanban board where a card moves as its stage changes.

| Column | Stages |
|---|---|
| Found | `found` |
| Preparing | `shortlisted`, `drafted` |
| Needs you | `awaiting_approval`, `needs_you`, `with_you` |
| Ready | `ready`, `submitting`, `waiting_code`, `filled` |
| Applied | `submitted`, `confirmed`, with a pending outcome |
| Replies | `submitted`, `confirmed`, with any other outcome |

`saved`, `skipped` and `failed` are behind a filter. A card shows the company, title, platform and a short activity line such as "reading form", "filling 7 of 14" or "waiting for the code". A station writes the line when it takes a job, and the board updates as each change is written.

Click a card to open the application:

- **Live:** the form being filled, each field with its answer and where it came from, the verdict with the failed fields first, and Pause and Stop. On a held Needs-you fill the person can fill empty text and choice fields here, and pick a search result after Show matches. Take over puts the form in your hands, for a CAPTCHA, a question or the Submit press. The screenshots kept afterwards are not built.
- **Brief:** the answers, the review and the approve button.
- **Answer sheet:** for a guided job, each field with a copy button, and Mark submitted.
- **Replies:** the emails for this application, readable here.
- **History:** every step, verdict and answer used.

Other pages:

- **Review:** batches of clean briefs to approve together, and flagged ones to open one by one.
- **Today:** applied today, new replies, what waits on you, what each agent is doing, and the next run time.
- **Sources:** each job source, its schedule and threshold, and search coverage by day (runs finished, missed or empty).
- **Job:** the pre-submit proof (approved and read-back values, screenshot) and the outcome.
- **Activity:** a calendar of daily counts, rates, and results by source and week, computed from the job records.
- **Outreach:** cold-email drafts.
- **Controls:** start time, daily cap, pause all, dry run, the mode for each platform, and appearance.

Paste a link and Run now are on the Home and Jobs pages. Ask Axo opens a chat with Hermes from any page.

The live view is a series of pictures of the worker's page, which the dashboard reads through the backend ([ADR-0062](docs/adr/0062-live-filling.md)). Fills and pictures are kept in the backend's memory only. You can take a held form over and use it from the dashboard ([ADR-0065](docs/adr/0065-take-over.md)).

## Résumé and memory

- A résumé is tailored for a job by reordering its lines only. Code checks that no line was added, removed or changed.
- Cognee holds agent memory only; job state stays in Postgres ([ADR-0017](docs/adr/0017-cognee.md)). What it holds, and who reads and writes it, is open.

## Google Sheet

Columns: Job ID, Company, Title, Platform, Link, Status, Found, Applied, Last update, Needs you, Your notes.

A script writes it from Postgres in batches (the Sheets API allows 60 writes a minute per user). It runs when Hermes calls it and on a schedule. Rows are matched on Job ID, and "Your notes" is never overwritten. It authenticates as a service account that can see only this sheet.

## Email

The mailbox is Outlook, reached through Microsoft Graph ([ADR-0014](docs/adr/0014-outlook.md)). Two connections, kept apart. Reply watch and Code lookup ask for `Mail.Read` only. Cold emails and follow-ups use `Mail.ReadWrite`, which can create drafts and cannot send, because sending needs `Mail.Send` and nothing asks for it. `Mail.ReadWrite` can also change and delete mail, so that code only creates drafts.

## Layout

```
apps/dashboard      React client
apps/worker         TypeScript browser worker
apps/backend        Rust: the tools server (MCP), the step runner, the stand-in stations and the commands; calls the stage rules and the adapter
packages/pipeline   core crate: stage rules (`src/stage`) and screening (Rust crate), and Scout prompt
packages/feeds      adapter crate: the four company job feeds, read into the core's Job type
packages/resume     adapter crate: reads a PDF résumé with the Claude API
packages/db         adapter crate: Postgres jobs and stage history, the profile, the application answers, migrations, and the test database support
packages/storage    adapter crate: résumé files in an S3-style store (MinIO)
packages/langfuse   adapter crate: a trace of each model call, sent to Langfuse
packages/reporting  adapter crate: errors sent to GlitchTip and page views to Umami
packages/api        dashboard API description (OpenAPI) and its samples
hermes/             runtime skills and cron jobs
docs/               product, roadmap, decisions
.agents/skills      skills for coding agents working on this repo
scripts/            repo tooling (`with-test-db.mjs` for the gate's throwaway Postgres and MinIO; `test-env.mjs` for a disposable loopback stack with a seeded invented account, [ADR-0071](docs/adr/0071-test-env-harness.md))
```

JavaScript packages use npm workspaces. Rust uses the Cargo workspace at the root (`Cargo.toml`), and `npm run check` runs its fmt, clippy and tests.
