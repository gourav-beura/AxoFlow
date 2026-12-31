# Dashboard API: guide for the frontend

The backend serves five endpoints for accounts and sessions, two for the board and the job page, four for the profile, two for the application answers, one for reports and six for filling an employer's form, in the shape of [openapi.json](openapi.json). The rest of the contract is not built yet.

## Where it is

- Dev, on the tailnet: `https://cephilab.tail6bc98a.ts.net:8446` (the dashboard and the API on one address). Only a Tailscale user gets an answer.
- Local: run the backend with `AXOFLOW_DASHBOARD_ADDR=127.0.0.1:8788` (below). Then `npm run dev --workspace @axoflow/dashboard` proxies `/api` from Vite's address to it, with the development login added.

## Sign-in

Two checks, in this order ([ADR-0047](../../docs/adr/0047-accounts.md)):

1. Tailscale Serve sets the caller's login. The browser code sends none. A request without exactly one login, or with another `Host` name, gets 403. This keeps the dashboard private; it does not say which account is asking.
2. A session cookie, `__Host-axoflow_session`, which the browser holds and sends by itself. Every `/api` request without a session that stands gets 401 `signed_out`, except sign up, log in and the password reset.
3. The header `AxoFlow-Account`: the email of the account the page shows, as UTF-8 in base64url without padding. Another tab can change the cookie, so every POST that needs a session, except logout, must carry it, and a read that carries it is checked too. Another account's session, or a write without the header, gets 401 `signed_out`.

Call the API with a path from the origin's root, such as `/api/jobs`, never a relative one.

The prod site at `/jobs/` has no API. It shows the samples, with a "Sample data" label. The dashboard at the dev address reads this API ([ADR-0042](../../docs/adr/0042-dashboard-reads-the-api.md)), and `https://cephilab.tail6bc98a.ts.net/job-dev/` redirects to it ([ADR-0050](../../docs/adr/0050-job-dev-redirects-to-the-dev-app.md)).

## Endpoints

Accounts ([ADR-0047](../../docs/adr/0047-accounts.md)). A `Session` is `{email}`, and each call that logs in sets the cookie:

- `GET /api/session` returns the `Session`, or 401 `signed_out`.
- `POST /api/session` takes `{email, password}` and logs in. 401 `wrong_login`; 429 `too_many_attempts` after 10 failures in a row, for 15 minutes.
- `POST /api/session/end` takes `{}`, ends this session, clears the cookie and answers 204.
- `POST /api/accounts` takes `{email, password}` and signs up. 409 `email_taken` or `first_account_needed`; 400 `invalid_request` names the field.
- `POST /api/password-reset` takes `{email, code, password}`. 400 `reset_code_invalid`. The owner makes the code with `axoflow-backend reset-code <email>`.

Each account reads its own jobs. Another account's job ID is 404, the same as an unknown one.

- `GET /api/jobs` returns `{"jobs": [Job], "pull": Pull, "scoring": Scoring}`. Jobs you added come first, newest update first, then the jobs AxoFlow found, newest posting first. It holds at most 300 found jobs, and `pull.notShown` counts the rest. It does not page. `pull` says whether this server searches, whether you have saved job titles, whether a search began with the answers you have now (`searched`), the search that runs, the last one that finished, the next time, and how many jobs with your titles the rules left out ([ADR-0051](../../docs/adr/0051-job-ingest.md)).
  The list is gzip compressed for a request that takes gzip. Its answer has a weak `ETag`; a request with that value in `If-None-Match` gets 304 with no body while the list is the same. A `Server-Timing` header says how long each server step took ([ADR-0059](../../docs/adr/0059-faster-job-list.md)).
- `GET /api/jobs/{id}` returns one `Application`. `id` is the decimal text the board gives, such as `"12"`. Any other text (`j_001`, `0`, `007`, a number beyond 64 bits) is 404.

The profile ([ADR-0044](../../docs/adr/0044-resume-reading-and-profile.md)):

- `GET /api/profile` returns `{"profile": Profile or null, "resumeReading": "ready" or "not_set_up"}`.
- `POST /api/profile/resume` takes `{fileName, contentBase64}` for one PDF up to 5 MiB, and returns what the résumé states, for the form. Nothing in the profile changes. It can take up to 2 minutes; wait 150 seconds before giving up.
- `POST /api/profile` takes `{version, resumeId, details}` and returns the saved `Profile`.
- `GET /api/profile/resume` returns the PDF saved with the profile, as `application/pdf` with `Content-Disposition: attachment` and `Cache-Control: no-store` ([ADR-0049](../../docs/adr/0049-resume-files-in-minio.md)). It takes no ID: the session says whose it is. 404 when there is none, 503 `storage_unavailable` when the file store does not answer.

The application answers ([ADR-0046](../../docs/adr/0046-application-answers.md)):

- `GET /api/answers` returns `{"answers": [Entry]}`. An entry is `{question, country, reply, savedAt}`, and `reply` is `{"state": "answered", "values": [...]}` or `{"state": "declined"}`. A question with no entry was never answered. The questions, their options and the countries are the `AnswerQuestion` and `CountryCode` schemas.
- `POST /api/answers` takes `{"changes": [{question, country, from, to}]}` and returns the same shape as the GET. `from` is the reply you loaded and `to` the new one; `null` is no entry. All changes are saved or none. 409 `answers_changed` means a stored reply is neither.

The apply queue ([ADR-0060](../../docs/adr/0060-apply-queue.md)):

- `POST /api/jobs/{id}/queue` takes `{}`, moves a found job that the search found to `shortlisted`, and returns the `Job`. The job stays held and is released to the Writer and Reviewer ([ADR-0061](../../docs/adr/0061-writer-and-reviewer.md)), and a Greenhouse job's form is filled ([ADR-0062](../../docs/adr/0062-live-filling.md)). Nothing is submitted.
- `POST /api/jobs/{id}/take-back` takes `{}`, moves a job you added back to `found` from any step before it may have been submitted, and returns the `Job`.
- Queue and take back are writes like the others. Asking for the state the job is already in answers 200 and writes nothing. 409 `wrong_stage` for any other state, and 404 for an unknown ID or another account's job. The body is at most 1 KiB.
- `POST /api/approvals` takes 1 to 20 jobs, each with the letter version you read, and answers per job: `approved`, or `refused` with `not_found`, `brief_changed` or `wrong_stage`. Each job is approved or refused on its own, in order, so a job that fails does not undo or hide the others. An `approved` result has no `job` only when the job could not be shown afterwards.
- `POST /api/jobs/{id}/send-back` takes `{"comment"}` (up to 1,000 characters, or empty) and asks for the letter again. It needs the job in `awaiting_approval`, `ready` or `needs_you`, and answers 409 `wrong_stage` otherwise. Its body is at most 8 KiB, and the body of an approval at most 4 KiB.
- A `Job` says where its letter stands in `writing`, and an `Application` holds the letter in `brief.letter`. `applyQueue` is `started` while a letter is being written, waits, is approved or needs you.
- Each `Job` says where it stands in `applyQueue`: `can_add`, `queued`, `queued_unlisted` (queued, but the last search no longer listed it as a match) or `not_offered`. A queued job stays in the list while it is queued, and does not count towards the 300 found jobs.

Filling a form ([ADR-0062](../../docs/adr/0062-live-filling.md), [ADR-0064](../../docs/adr/0064-fill-the-whole-form.md)). Apply starts the fill; no route submits anything. The answers typed into the form are returned to the job's own account:

- `GET /api/fills` returns `{"fills": [FillRow]}`, newest press first: what waits, is open or finished in the last 24 hours. `position` is the place in the waiting list, or null.
- `GET /api/jobs/{id}/fill` returns `{offer, host, session}`. `offer` says whether the job can be filled, or the first reason why not. `session` is null, or the job's fill: its `step` and `round` while open, and each field's status, source, answer and round. A done fill has a `verdict`, `approved` or `needs_you`; with `needs_you` the failed fields have a `reason`, and `problem` says when it could not be checked at all. A `FillRow` has the same five and the `failed` fields with their reasons.
- `GET /api/jobs/{id}/fill/frame?after=N` returns `image/jpeg` with the header `AxoFlow-Frame`, waiting up to 10 seconds for a picture newer than `N`; 204 when there is none, 404 with no fill.
- `POST /api/jobs/{id}/fill` takes `{}` and fills the form (again). 409 `fill_not_offered`, 503 `fill_unavailable`.
- `POST /api/jobs/{id}/fill/control` takes `{"action": "pause" | "continue" | "carry_on" | "stop"}`. 409 `fill_changed` when the state does not allow it.
- Each field of a fill has `key`, `kind`, `control`, `options`, `maxLength` and `multiple`, and the session has `formVersion`. `POST /api/jobs/{id}/fill/answers` takes `{"formVersion", "answers"}` where each answer is `{"key", "value"}`, `{"key", "choose"}` or `{"key", "picked"}`. It puts only those answers into the held form. 409 `fill_changed` when the fill has moved on, is taken over, in shared control, or is already being filled. The body is at most 256 KiB. Nothing typed is stored.
- `POST /api/jobs/{id}/fill/matches` takes `{"formVersion", "key", "query"}` and returns the option texts the live search box showed, or why none came. Nothing of the query or the results is stored.
- `POST /api/jobs/{id}/fill/share` takes the screen size and an optional taking click, and gives shared control after the first read. Blocks stay on. `POST /api/jobs/{id}/fill/hand-back` takes `{"control"}` and hands control back. A done fill with person edits has verdict `complete`.

Reports ([ADR-0057](../../docs/adr/0057-reporting-through-the-backend.md)):

- `POST /api/reports` takes `{kind: "page", page}` or `{kind: "error", page, name, frames}` and answers 204, also when reporting is off. `page` is `home`, `jobs`, `job`, `profile` or `other`. A frame is `{file, line, position}`, the file a script's name with no folder; at most 10, the throwing one first. It takes no message or address. The body may be up to 8 KiB.

The writes need `Content-Type: application/json` and an `Origin` that is the dashboard's own. A browser sends `Origin` itself on a same-origin POST. The Vite proxy rewrites the dev server's own origin to the local backend's.

Not built yet:

- `POST /api/jobs`, skip, save, pause and resume answer 405 with an empty body and change nothing.
- `GET /api/events` (live events) answers 404 `not_found`.

### Take over ([ADR-0065](../../docs/adr/0065-take-over.md))

- A fill's session has `canTakeOver`, `heldUntil` and `takeOver` (`connected`, `sends`, `blocked`, `idleSoon`). A row of the list has `question` and `connected`. A job has `takeOver` once you took its form.
- `POST /api/jobs/{id}/fill/take-over` takes `{"width", "height"}` and returns the control ID, what the device needs (`input`) and the fill. 409 `fill_changed` when no browser is held.
- `POST .../fill/renew` `{"control"}` at least every 20 seconds keeps the block lifted.
- `POST .../fill/input` takes `{"control", "seq", "seen", "events"}`, and `.../fill/file` `{"control", "box", "name", "type", "data"}`. Send one batch at a time. 409 `control_moved` or `take_over_lapsed`.
- `POST /api/jobs/{id}/submit-outcome` takes `{"answer": "submitted" | "not_submitted", "control"?}` and returns the job.

### Ask and dry run ([ADR-0078](../../docs/adr/0078-delegated-submit-gate.md))

- `GET` and `POST /api/delegated-submit` read and write `{mode, masterOn}` for this account. `mode` is `off`, `dry_run` or `on`. `masterOn` is the server switch and ships false.
- `POST /api/jobs/{id}/fill/ask` returns a confirm snapshot. `.../ask/confirm` runs the gate and, for a real Ask with master and account on, records `submitting` and clicks Submit once. `.../ask/cancel` returns to the state before Ask. `.../delegated-outcome` answers "Did the application go through?". `.../finish` hands the browser to the person for a code or CAPTCHA.

## Match scores

A job AxoFlow found can have a match score ([ADR-0058](../../docs/adr/0058-match-scores.md)):

- `score`: 1.0 to 5.0 with one decimal, or null.
- `scoreState`: `scored`, `waiting` (it will be scored), `failed` (it couldn't be scored) or `none`.
- `match`: null, or `{"fits", "gaps", "concern", "stale", "at"}`. `fits` are up to 3 phrases of your profile that the posting asks for, `gaps` up to 2 phrases of the posting that your profile lacks, `concern` one of `none`, `role`, `seniority`, `location`, `work_authorization` and `pay`, and `stale` is true when the profile, a sent answer or the posting changed since. Nothing is scored again by itself.

`scoring` on the list says where scoring stands: `state` is `off`, `needs_profile`, `idle`, `working`, `limit_reached` or `unavailable`; `sent` and `waiting` count your jobs; `stale` counts the out-of-date and failed scores; `nextAt` is set for `limit_reached` and `unavailable`.

`POST /api/scores/refresh` with `{}` queues those out-of-date and failed scores, within the same daily limit, and answers 204. It needs the session, the `AxoFlow-Account` header and the dashboard's own `Origin`, like every write.

`POST /api/pull/start` with `{}` is "Run now" ([ADR-0063](../../docs/adr/0063-run-now.md)). It starts the search of the company boards that the daily times run, and answers 204 when it is recorded or a search already runs. It reads no board: the search starts within 30 seconds. 409 `search_not_started` means nothing starts: the account has no saved job titles, a search finished less than 30 minutes ago, a scheduled search is less than 20 minutes away, or the server does not search. `pull.againAt` says when a press is next accepted, and `pull.lastFinished.newJobs` says how many new jobs the last search matched for you, or null when it began with other answers.

## Fields that are empty for now

The database does not hold these yet, so they come back empty:

- `activity`: null. `briefVersion` is null until a job has a letter.
- `flags`, `replies`: `[]`.
- `brief` is null until a job has a letter. `proof`: null.
- `history[].verdict`: null.

`remote` is true when the stored location says remote, as a whole word, and null otherwise. `outcome` is `"pending"` for a submitted or confirmed job, and null otherwise. `reason` is set for skipped, failed and needs-you jobs, and for a found job that no station works on yet, where it says why the job matched. `source` reads `You sent a link` for a link you sent, and `company board` for a job AxoFlow found. A stored job the rules cannot read is left out of the list; asking for it by ID gives 500.

## Errors

An error has the contract's shape, `{"code": ..., "message": ...}`, except the 405 above, which has no body.

- 403, `forbidden`: the login or the host is not allowed, or a write is not from the dashboard's own page. The message names nothing.
- 401, `signed_out` or `wrong_login`. 429, `too_many_attempts`. 409, `email_taken` or `first_account_needed`. 400, `reset_code_invalid`.
- 404, `not_found`: no job has this ID, or the ID is not in the canonical form.
- 500, `internal`: something failed on the server. The body holds no detail.
- 400, `invalid_request`: the body is not valid. A refused save names the field, as `field: sentence`.
- 409, `profile_changed`, `resume_in_progress` or `answers_changed`.
- 413, `file_too_large`. 415, `unsupported_media_type`.
- 422, `resume_unreadable`. 503, `parser_unavailable` or `storage_unavailable`: the form can still be filled in and saved by hand.

Responses are `application/json` with `Cache-Control: no-store`, except the PDF of `GET /api/profile/resume`.

## Run it locally

The one-command path is [docs/test-env.md](../../docs/test-env.md): it starts Postgres, MinIO, the backend and Vite, seeds an invented account with a stored résumé, and prints the dashboard URL. Stop removes only that run.

These commands were run as written. They need Docker and Cargo, and Node 22.18 or later. Without the four `AXOFLOW_STORAGE_*` settings ([docs/deploy.md](../../docs/deploy.md)) reading a résumé is not set up and downloading one answers 503.

```bash
# 1. A throwaway Postgres on loopback (the image is the one the server uses).
docker run -d --name axoflow-dev-db -e POSTGRES_USER=axoflow -e POSTGRES_PASSWORD=devpassword123 -e POSTGRES_DB=axoflow -p 127.0.0.1:55432:5432 postgres@sha256:d010eedf02d9fddccef1645e12d6ea4154b2b412606e130bc2149740613fcbc0
until docker exec axoflow-dev-db pg_isready -h 127.0.0.1 -p 5432 -U axoflow -d axoflow >/dev/null 2>&1; do sleep 1; done

# 2. The settings, for this shell only. The token and the login are examples; nothing here is a real secret.
export DATABASE_URL='postgres://axoflow:devpassword123@127.0.0.1:55432/axoflow'
export AXOFLOW_TOOLS_TOKEN='devtoken-0123456789abcdef0123456789abcdef'
export AXOFLOW_STATIONS=stand-in
export AXOFLOW_DASHBOARD_LOGIN=dev@example.com
export AXOFLOW_DASHBOARD_ADDR=127.0.0.1:8788

# 3. Invented jobs for the board (added once; a second run adds nothing). On dev, the Hermes loop may pick up and
#    move them.
cargo run -q -p axoflow-backend -- add-test-jobs

# 4. The backend, in this same terminal, which has the settings of step 2. It stays in the foreground.
cargo run -q -p axoflow-backend -- serve

# 5. In another terminal: create the first account (its cookie goes to a file), then the list and one job. The login
#    header is what Tailscale Serve sends.
curl -s -c /tmp/axoflow-cookie -H 'Tailscale-User-Login: dev@example.com' -H 'Origin: http://127.0.0.1:8788' -H 'Content-Type: application/json' -d '{"email":"dev@example.com","password":"an invented local password"}' http://127.0.0.1:8788/api/accounts
curl -s -b /tmp/axoflow-cookie -H 'Tailscale-User-Login: dev@example.com' http://127.0.0.1:8788/api/jobs
curl -s -b /tmp/axoflow-cookie -H 'Tailscale-User-Login: dev@example.com' http://127.0.0.1:8788/api/jobs/1
# A write also names the account, in base64url:
curl -s -b /tmp/axoflow-cookie -H 'Tailscale-User-Login: dev@example.com' -H 'Origin: http://127.0.0.1:8788' -H 'Content-Type: application/json' -H "AxoFlow-Account: $(printf dev@example.com | base64 | tr '+/' '-_' | tr -d '=')" -d '{"changes":[]}' http://127.0.0.1:8788/api/answers
```

Stop the backend with Ctrl-C. Remove the database with `docker rm -f axoflow-dev-db`.

The dev server starts with no jobs, so its list is `{"jobs":[]}` until someone adds them. [docs/deploy.md](../../docs/deploy.md#test-jobs-on-dev) has the command.

## Check the contract

```bash
npm run check --workspace @axoflow/api
```

`scripts/validate-response.mjs <SchemaName>` checks a JSON body from standard input against one schema, for example `JobsResponse` or `Application`.
