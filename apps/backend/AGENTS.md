# Backend

The dashboard listener (`127.0.0.1:8788` by default and `127.0.0.1:8131` on the server, `/api/jobs`, the built files from `AXOFLOW_DASHBOARD_FILES`) is in `dashboard.rs`, `access.rs` and `files.rs`. Each request passes the Tailscale and host check in `access.rs`, then the session check in `session.rs`, before anything else ([ADR-0047](../../docs/adr/0047-accounts.md)). Only the session read, login, sign-up and password reset are public. A write other than logout also names its account in the `AxoFlow-Account` header, and a session for another account is refused, so keep new routes behind that check. `accounts.rs` holds those routes and logout, `password.rs` the Argon2id hashing and the limit on guesses. A handler takes the `Owner` from the request, never an account ID from the client. No log line or error body holds an email, a password, a code or a token. `add-test-jobs` (`test_jobs.rs`) adds the invented jobs for the board and is idempotent by link; `remove-test-jobs` deletes those and nothing else.

`apply_queue.rs` holds the apply queue's two writes, `/api/jobs/{id}/queue` and `/take-back` ([ADR-0060](../../docs/adr/0060-apply-queue.md)). They move a job and release nothing: a queued job stays held.

`GET /api/jobs` is the only compressed route, and `list_answer.rs` gives it its tag, its 304 and its `Server-Timing` steps ([ADR-0059](../../docs/adr/0059-faster-job-list.md)). Do not compress a route that holds a secret or personal data or answers typed input. A step added to the list gets its own name in `Server-Timing`. The body must be the same bytes for the same state. The list computes a posting's mark only for text it has not marked, so keep whole-description work out of that read.

A job is `remote` in the API when its stored location says so ([ADR-0053](../../docs/adr/0053-places-the-boards-state.md)).

`pull.rs` reads the company boards three times a day when `AXOFLOW_PULL_JOBS` is `on` ([ADR-0051](../../docs/adr/0051-job-ingest.md)). The feed read is a function passed in (`ReadFeed`), so a test never reaches a real board: keep it so. Each board is read and judged on its own thread, which a stop signal does not wait for, and saved in one transaction, one board at a time. A pull that a fault stopped can leave such a thread reading: `OpenReads` counts them, and the pull that is tried next waits for them, so pass the same value to every `check` of one server. The time of a board's try is when its read began. The read function takes which postings are worth reading the details of; they are judged again with what the details say, and saved with the wanted places first ([ADR-0052](../../docs/adr/0052-places-in-locations.md)).

`answers.rs` holds the two `/api/answers` routes ([ADR-0046](../../docs/adr/0046-application-answers.md)), and `writes.rs` the checks on every write (own `Origin`, JSON, size, strict body) and the refusals. No log line or error body holds an answer, and no MCP tool returns one.

`profile.rs` holds the `/api/profile` routes, the résumé download among them, and `resume.rs` the `ResumeParser` trait ([ADR-0044](../../docs/adr/0044-resume-reading-and-profile.md)). No log line or error body holds a profile value, a file name, the API key or the SDK's text. No MCP tool returns profile data.

Résumé files are in MinIO, through `axoflow-storage` ([ADR-0049](../../docs/adr/0049-resume-files-in-minio.md)). The four `AXOFLOW_STORAGE_*` settings are all set or all unset; without them uploads and downloads are not set up and everything else works. A file is put and read back before its row is written, its size and SHA-256 are checked before it is sent, and the backend never deletes one. No log line or error body holds the credentials, a stored file's name or its bytes. `move_resumes.rs` moves the PDFs still in Postgres.

Each model call is traced to Langfuse ([ADR-0055](../../docs/adr/0055-langfuse-traces.md)). `tracing.rs` starts a record before a call and finishes it after; a dropped one is sent as `cancelled`. It is off unless the three `AXOFLOW_LANGFUSE_*` settings are set, and it never slows or fails a request. A new model call uses the same two steps with its own adapter's `ModelCall`, and passes the `Account` of the signed-in person: the email, which is the user ID, and `session::trace_session_id` of the sign-in ([ADR-0056](../../docs/adr/0056-trace-users-and-sessions.md)). Contact details are still removed from the instruction and answer. `AXOFLOW_RELEASE`, set by the image, is each trace's release when it is a full commit. No log line holds the key, the address, an input, an output, the email or the session ID.

Found jobs are scored by `scoring.rs`, a task beside the pull that runs when `ANTHROPIC_API_KEY` is set and `AXOFLOW_PULL_JOBS` is on ([ADR-0058](../../docs/adr/0058-match-scores.md)). `scores.rs` gives the API its score fields and takes `POST /api/scores/refresh`. Tests use a fake `Scorer`; none reaches Claude.

Errors and page views are reported through `axoflow-reporting` ([ADR-0057](../../docs/adr/0057-reporting-through-the-backend.md)). `reports.rs` holds `POST /api/reports`, the middleware that reports a dashboard answer of 500 to 599 by its route's pattern, the panic hook and `check-reporting`; the lease sweep and the job pull report a fixed code. A report holds no error text, real path, account or typed value, and the email that traces carry never goes into one. A wrong setting turns that service off and does not stop `serve`.

The tools server: the MCP endpoint that agent loops call (`board` and `step`), the step runner that runs one station and reports it through the core's rules, the stand-in stations, and the commands. It is the crate `axoflow-backend`, layer `app` (`Cargo.toml`). It connects the core (`axoflow-pipeline`) and the adapters (`axoflow-db`, `axoflow-feeds`, `axoflow-resume`, `axoflow-storage`, `axoflow-langfuse`, `axoflow-reporting`) and nothing else. The design is in [ADR-0036](../../docs/adr/0036-job-leases.md) (leases) and [ADR-0037](../../docs/adr/0037-tools-server-and-grpc.md) (the endpoint and gRPC).

- `src/settings.rs`: the settings from the environment, read in one place. `serve` refuses a missing or invalid one and names it without its value. `AXOFLOW_TOOLS_HOSTS` adds `Host` names to the loopback names; an empty entry, a scheme, a path, a wildcard or a bad port is refused.
- `src/http.rs`: the endpoint at `/mcp`, the `Host` check (the loopback names plus the configured ones; the SDK's list is replaced, so it cannot be emptied) and the bearer-token check (constant time).
- `src/tools.rs`: the two MCP tools. Nothing else is exposed. Untrusted text (company, title, platform, reason) is cleaned and cut before it is returned, and a job's description is never returned.
- `src/runner.rs`: runs one station on a claim with a time limit, renews the claim at the renewal interval while it works, and reports the result as one move. A refused renewal stops the station and returns `claim_lost`.
- `src/stations/`: the station trait, and `stand_in.rs`, the three stand-ins (Scout, Writer, Reviewer) that answer the same way every time. Their history names start with `stand-in-`.
- `src/server.rs`: `serve`. It migrates the database, listens on loopback, sweeps the leases that run out once per renewal interval, and on Ctrl-C or SIGTERM lets running steps finish for up to 10 seconds.
- `src/commands.rs`: `add`, `pause`, `resume`, `cap`, `reset-code`, `move-resumes`, `check-storage`, `check-tracing` and `check-reporting`.
- `tests/`: the endpoint over HTTP, the runner with scripted stations, the server (the sweep on its timer, the stop grace, SIGTERM and SIGINT), and the commands and settings. `tests/support/mod.rs` reuses the adapter's test support by path.

## Rules

- Stage moves go through the core's `decide`, by way of the adapter. This crate never writes a stage itself.
- A station reports under its claim. Your actions go through `Store::act`, which ends the claim.
- No tool approves, submits, pauses or changes the cap. Those are the commands and, later, the dashboard.
- Errors that reach a client carry no detail. The detail goes to stderr, which holds no password or token.
- `std::env::var` is read in `src/settings.rs` only (`clippy.toml` refuses it elsewhere).
- Tests run on the throwaway database and file store: `node scripts/with-test-db.mjs -- cargo test -p axoflow-backend --locked`, or `npm run check`.
