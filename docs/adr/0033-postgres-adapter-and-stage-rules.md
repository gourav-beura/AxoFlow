# ADR-0033: Postgres adapter and stage rules

Status: Accepted (2026-12-22)

## Decision

- The stage rules are in the core crate, `packages/pipeline/src/stage/`. A function `decide` takes the job's state, an action and the time in epoch milliseconds. It returns a change or a typed refusal. The table of moves is in [ARCHITECTURE.md](../../ARCHITECTURE.md#stages).
- The adapter crate `axoflow-db` in `packages/db` stores jobs and their history in Postgres. It asks `decide` for each move, and writes the new stage, the history row and the database time in one transaction. Its one SQL statement that updates a stage takes its values from the core's change.
- The database client is `sqlx` 0.9.1, with default features off and only `runtime-tokio`, `postgres`, `migrate` and `macros` (for `migrate!`). It has no TLS feature, and no MySQL or SQLite part is built. The async tests use `tokio` 1 with `macros` and `rt-multi-thread`; it is a dev dependency only.
- The tests run on a throwaway `postgres:18.7-bookworm`, pinned by digest, started by `scripts/with-test-db.mjs`. The container has a random name, a random password, the label `axoflow-test`, data in memory only, and a random port on 127.0.0.1. It is removed when the command ends. The gate runs `node scripts/with-test-db.mjs -- cargo test --workspace --locked`. Docker must be running for `npm run check`.
- Five rules proposed for restoring jobs are accepted as written:
  1. A job that had been approved goes to `awaiting_approval` when restored or brought back, not to the stage it left.
  2. A job that a screening rule stopped is not stopped again by that same rule after you restore it. Other rules still apply. The rules are company, title, location, age, sponsorship, experience, pre-score and Scout.
  3. A guided job (`with_you`) you skipped can be restored, and it asks for approval again.
  4. `needs_you` is entered only from `found`, `shortlisted`, `drafted`, `awaiting_approval`, `ready`, `submitting`, `waiting_code` or `with_you`.
  5. A failure during `submitting` or `waiting_code` becomes `needs_you`, never `failed`.

## Why

AxoFlow has no database code and no stage rules, and the stages were only described. A move must be decided in one place, so the rules are in the core, which does no input or output ([ADR-0028](0028-core-without-std.md)). The adapter holds the storage and the transaction and does not decide anything ([ADR-0027](0027-engineering-rules.md)).

`sqlx` is chosen over `postgres` with `refinery` because the backend will serve gRPC and live events, which are async. It brings a connection pool and embedded migrations in one crate. Its checksum on each applied migration stops an edited file from running.

Testing against a real Postgres, in a container that is always the same version, is the only way to check the constraints and the locking. The container is in memory, so nothing is left on disk, and the script refuses any Docker endpoint that is not on this machine, so the container never starts on the second server ([ADR-0025](0025-two-hosts-grpc-nginx.md)).

The restore rules follow [ADR-0032](0032-restoring-jobs.md). Rule 1 keeps an approved job from skipping the approval it has not had. Rule 2 stops a rule from stopping a job the user already restored past. Rules 4 and 5 keep `needs_you` to the stages where work is going on, so a failure during a submit cannot hide as a failure.

## Consequences

- From this change on, `npm run check` needs a running Docker, for every job, including dashboard-only ones. The CI workflow that runs `npm run check` needs a runner with Docker.
- `Cargo.lock` gains about 100 packages. `npm run advisories` passes.
- The database connects only to the address the caller gives. The adapter reads no environment variable, and the tests read only `AXOFLOW_TEST_DATABASE_URL`.
- Only Postgres 18 is tested. AxoFlow's own database should be Postgres 18 too.
- The second server needs its own database and deployment. This decision does not create it ([ADR-0025](0025-two-hosts-grpc-nginx.md)).
- A change to a migration that has been applied is refused. The schema changes through a new migration ([packages/db/AGENTS.md](../../packages/db/AGENTS.md)).
