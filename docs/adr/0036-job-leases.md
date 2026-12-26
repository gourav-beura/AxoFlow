# ADR-0036: Job leases

Status: Accepted (2026-12-22)

Note: [ADR-0051](0051-job-ingest.md) adds held jobs, which no pickup takes and `board` does not count.

## Context

Agent loops have nothing to call until the tools server exists ([ADR-0037](0037-tools-server-and-grpc.md)). Nothing recorded who was working on a job, so two loops could take the same job, and a loop that died could leave a job stuck. Pause, pause all and the daily cap existed only in the docs.

## Decision

A loop holds a job under a lease. The rules are in the core (`axoflow_pipeline::claim`, which reads no clock); the store and its clock are in the adapter (`packages/db`, migration `0002_claims.sql`).

- **Claim numbers.** Every pickup gets a new claim number for the job. A report, a renewal or a release with an old number is refused. Numbers are never reused.
- **The lease.** A claim lasts 10 minutes and the holder renews it every minute while it works. Both values are in the settings row, so they change without a code change. A renewal interval must be at least 1 second and at most half the lease.
- **Two loops, two jobs.** A pickup takes the next job that no loop holds. A job being claimed by another transaction is skipped, not waited on.
- **Expiry before submit.** A job whose lease runs out in `found`, `shortlisted`, `drafted` or `ready` is available again. Its stage does not change.
- **Expiry during a submit.** A lease that runs out in `submitting` or `waiting_code` sends the job to `needs_you`, marked maybe submitted. No pickup hands it out again on its own.
- **Third expiry.** After three expiries of the same job it goes to `needs_you`.
- **Submit needs a claim.** A job moves to `submitting` only when the worker holds a current claim, the cap has a place and the job is not paused. The worker does not click Submit without that move saved.
- **Trade-off, accepted.** A worker that freezes after the go-ahead may click late. The job is in `needs_you` by then, so it is not sent twice.

The details below are Claude's proposals, accepted with the spec.

1. One `step` call is one pickup. The server holds the claim and renews it. Hermes never sees a claim number, because a model could mix them up.
2. A claim ends when a report moves the job out of the stage it was picked up in. The exception is `submitting` and `waiting_code`, where the same worker keeps the job, because the browser tab must stay open.
3. Expiries count over the job's life, not in a row. The count returns to 0 when an action of yours is accepted, such as Put back.
4. Any accepted action of yours ends the current claim, so the station's late report is refused. Your action cannot move a job into `submitting` or `waiting_code`: only the start of submitting, under a claim, and the claim holder's report do that. Otherwise a claimed submit could drop its claim with no lease to end it.
5. The cap counts the starts of submitting today, in the time zone set for the run (`America/Chicago` to begin with). A job you later confirm was not sent still counts that day. A guided job you submit yourself does not count.
6. Pausing a job does not discard a prepare step already running. Its result is saved. Pausing stops the next pickup and the start of submitting. A job in `submitting` or `waiting_code` cannot be paused.
7. A station that fails, or runs longer than 4 minutes, moves the job to `failed`, which you can restore. Four minutes stays under Hermes' 300-second default for an MCP call.

### Stages handed out

| Queue | Stages |
|---|---|
| `prepare` | `found`, `shortlisted`, `drafted` |
| `apply` | `ready` |

`waiting_code` is not handed out. Its worker still holds it, and if that worker dies the job goes to `needs_you`.

### Storage

- `job_work` has one row per job, created by a trigger in the same statement that adds the job. It holds the paused flag, the last claim number, who holds the claim, when the lease ends, and the expiry count.
- `settings` has exactly one row: pause all (off), daily cap (60), time zone (`America/Chicago`), lease (600 seconds) and renewal (60 seconds). The database refuses a negative cap and a renewal above half the lease. The store checks a time zone name before it is set.
- Lock order is settings, then the job, then its work row. Pickups and the expiry sweep skip rows they cannot lock, so they never wait.
- The cap check and the move into `submitting` run in one transaction that locks the settings row first, so two starts cannot both take the last place.
- `UPDATE_STAGE` stays the only statement that writes a stage. Expiries that need `needs_you` go through the core's `decide`, with a history row and a reason a person can read. Your actions cannot move a job into `submitting` or `waiting_code`. A job first enters `submitting` only through `start_submitting`, under a claim; after that, the reports of the worker holding the claim move it between `submitting` and `waiting_code`.

### When a lease runs out

The sweep runs before every pickup and every board read, and on the server at the renewal interval. A lease is judged by the database clock, so a report is refused even before the sweep has processed the expiry.

## Consequences

- The tools server and the adapter need no other coordination for one job: the claim number and the database decide.
- A stored job that the core's rules do not accept is skipped and logged. It does not block its queue. The same holds for an expired lease on such a job: the sweep lists it and goes on to the next expired job.
- The tests cover the rules in `packages/pipeline/tests/claim.rs`, the store in `packages/db/tests/claims.rs` and `limits.rs`, and the runner in `apps/backend/tests/runner.rs`.
