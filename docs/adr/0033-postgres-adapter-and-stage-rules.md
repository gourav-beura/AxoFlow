# ADR-0033: Postgres adapter and stage rules

Status: Accepted (2026-12-22)

Note: [ADR-0051](0051-job-ingest.md) moves the posting to its own table and gives each job an owner. The first sign-up's claim of unowned jobs is a second `UPDATE` of `jobs`; it writes no stage.

## Decision

- The stage rules are in the core crate, `packages/pipeline/src/stage/`. A function `decide` takes the job's state, an action and the time in epoch milliseconds. It returns a change or a typed refusal. The table of moves is below. [ARCHITECTURE.md](../../ARCHITECTURE.md#stages) describes the stages and points here.
- The adapter crate `axoflow-db` in `packages/db` stores jobs and their history in Postgres. It asks `decide` for each move, and writes the new stage, the history row and the database time in one transaction. Its one SQL statement that updates a stage takes its values from the core's change.
- The database client is `sqlx` 0.9.1, with default features off and only `runtime-tokio`, `postgres`, `migrate` and `macros` (for `migrate!`). It has no TLS feature, and no MySQL or SQLite part is built. The async tests use `tokio` 1 with `macros` and `rt-multi-thread`; it is a dev dependency only.
- The tests run on a throwaway `postgres:18.7-bookworm`, pinned by digest, started by `scripts/with-test-db.mjs`. The container has a random name, a random password, the label `axoflow-test`, data in memory only, and a random port on 127.0.0.1. It is removed when the command ends. The gate runs `node scripts/with-test-db.mjs -- cargo test --workspace --locked`. Docker must be running for `npm run check`.
- Five rules proposed for restoring jobs are accepted as written:
  1. A job that had been approved goes to `awaiting_approval` when restored or brought back, not to the stage it left.
  2. A job that a screening rule stopped is not stopped again by that same rule after you restore it. Other rules still apply. The rules are company, title, location, age, sponsorship, experience, pre-score and Scout.
  3. A guided job (`with_you`) you skipped can be restored, and it asks for approval again.
  4. `needs_you` is entered only from `found`, `shortlisted`, `drafted`, `awaiting_approval`, `ready`, `submitting`, `waiting_code` or `with_you`.
  5. A failure during `submitting` or `waiting_code` becomes `needs_you`, never `failed`.

### The table of moves

A move marked "you" is yours. A station that asks for one is refused with `NotYou`, and the state does not change. Every other pair is refused too.

| Action | Who | Allowed from | Result |
|---|---|---|---|
| Stopped by a rule | station | `found` | `skipped`; `needs_you` if you sent the link |
| Shortlist | station, or you ([ADR-0060](0060-apply-queue.md)) | `found` | `shortlisted` |
| Take back | you | `shortlisted` | `found` |
| Draft written | station | `shortlisted` | `drafted` |
| Review passed | station | `drafted` | `awaiting_approval` |
| Review findings | station | `drafted` | `shortlisted`; on the third round in a row, `needs_you` |
| Approve | you | `awaiting_approval` | `ready`, or `with_you` if guided |
| Send back, with your comment | you | `awaiting_approval` | `shortlisted` |
| Waited too long | station | `awaiting_approval`, 7 days or more after entering it | `skipped` |
| Posting closed | station | `shortlisted`, `ready` | `skipped` |
| New question | station | `ready` | `shortlisted` |
| Filled in dry run | station | `ready` | `filled` |
| Dry run turned off | station | `filled` | `awaiting_approval` |
| Start submitting (gate passed) | station | `ready` | `submitting`, marked maybe submitted |
| Code needed / code found | station | `submitting` / `waiting_code` | `waiting_code` / `submitting` |
| Confirmation seen | station | `submitting` | `submitted` |
| You submitted it | you | `with_you` | `submitted`, marked maybe submitted |
| You submitted the form ([ADR-0065](0065-take-over.md)) | you | `shortlisted`, `drafted`, `awaiting_approval`, `ready`, `needs_you` | `submitted`, marked maybe submitted |
| Confirmation email | station | `submitted` | `confirmed` |
| Needs you | station | `found`, `shortlisted`, `drafted`, `awaiting_approval`, `ready`, `submitting`, `waiting_code`, `with_you` | `needs_you` |
| Put back, after your reply | you | `needs_you`, not maybe submitted | the stage it left |
| It was not sent (you confirm) | you | `needs_you`, maybe submitted | `ready`, and the mark is cleared |
| Skip | you | `found`, `shortlisted`, `drafted`, `awaiting_approval`, `ready`, `filled`, `with_you`, `needs_you`, `saved` | `skipped` |
| Save | you | the same as skip, except `saved`; not if maybe submitted | `saved` |
| Bring back | you | `saved` | the stage it left, or `awaiting_approval` if it had been approved |
| Fail | station | `found`, `shortlisted`, `drafted`, `ready` | `failed` |
| Restore | you | `skipped`, `failed`; not if maybe submitted | the stage it left, or `awaiting_approval` if it had been approved |

- **Had been approved** means the job left `ready`, `filled` or `with_you`, directly or through `needs_you` or `saved`. A new question or a send back clears it, so the job is offered for approval only after the rewrite and review.
- **Maybe submitted** is set on entering `submitting` and stays set until you confirm the application was not sent. Skipping the job does not clear it.
- **Overruled rules:** when a job a rule stopped goes back to `found`, by restore or put back, that rule is overruled. Stopping it again by that rule is refused.

Since [ADR-0061](0061-writer-and-reviewer.md), `take_back` also leaves `drafted`, `awaiting_approval`, `ready` and `needs_you`, and `send_back` also leaves `ready`, and `needs_you` when the job left `shortlisted` or `drafted` for it. Neither touches a job that may have been submitted.

## Why

AxoFlow has no database code and no stage rules, and the stages were only described. A move must be decided in one place, so the rules are in the core, which does no input or output ([ADR-0028](0028-core-without-std.md)). The adapter holds the storage and the transaction and does not decide anything ([ADR-0027](0027-engineering-rules.md)).

`sqlx` is chosen over `postgres` with `refinery` because the backend will serve gRPC and live events, which are async. It brings a connection pool and embedded migrations in one crate. Its checksum on each applied migration stops an edited file from running.

Testing against a real Postgres, in a container that is always the same version, is the only way to check the constraints and the locking. The container is in memory, so nothing is left on disk, and the script refuses any Docker endpoint that is not on this machine, so the container never starts on the second server ([ADR-0025](0025-two-hosts-grpc-nginx.md)).

The restore rules follow [ADR-0032](0032-restoring-jobs.md). Rule 1 keeps an approved job from skipping the approval it has not had. Rule 2 stops a rule from stopping a job the user already restored past. Rules 4 and 5 keep `needs_you` to the stages where work is going on, so a failure during a submit cannot hide as a failure.

## Consequences

- From this change on, `npm run check` needs a running Docker, for every job, including dashboard-only ones. The CI workflow that runs `npm run check` needs a runner with Docker.
- `Cargo.lock` gains about 100 packages. `npm run advisories` passes.
- The connection URL must be `postgres://user:password@ip-address:port/database` with no parameters, a database name of ASCII letters, digits, `_` or `-`, and no `?`, `#` or white space. `Store::connect_options` reads it with sqlx's own parser, the one that connects, and checks the shape of the same text, so the two cannot read it differently. It pins the dialled address to the host, so `PGHOSTADDR` cannot move it. sqlx still takes `PGOPTIONS`, `PGSSLMODE` and `PGAPPNAME` from the environment, and `PGSSLROOTCERT`, `PGSSLCERT` and `PGSSLKEY` for TLS, which this crate does not enable. So `connect_options` refuses `PGOPTIONS` (a URL cannot set session options, so the environment did) and sets the TLS mode to `prefer` and the application name to `axoflow`. The adapter's own code reads no environment variable, and the tests read only `AXOFLOW_TEST_DATABASE_URL`.
- Field limits, checked before a save: URL and posting key 2,048 bytes; platform, company and requisition ID 200 characters; title and location 500 characters; description 200,000 characters; salary currency 10 characters; reason 2,000 characters. NUL characters are removed from text before the check.
- Only Postgres 18 is tested. AxoFlow's own database should be Postgres 18 too.
- The second server needs its own database and deployment. This decision does not create it ([ADR-0025](0025-two-hosts-grpc-nginx.md)).
- A change to a migration that has been applied is refused. The schema changes through a new migration ([packages/db/AGENTS.md](../../packages/db/AGENTS.md)).
