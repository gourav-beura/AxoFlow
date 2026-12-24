# Database

Postgres schema, migrations and seed data.

- The only source of truth for jobs, applications, answers and status.
- `account.rs` holds the accounts, sessions and reset codes (migration 0005, [ADR-0047](../../docs/adr/0047-accounts.md)). The adapter stores hashes only. A write for an account checks its session again inside its transaction.
- `profile.rs` holds one profile for each account and its uploaded résumés (migration 0003, [ADR-0044](../../docs/adr/0044-resume-reading-and-profile.md)). The details go through the core's `check_details` on every save and are read back through its types. Every write takes one advisory lock. Since migration 0006 a résumé row holds either the PDF (from before) or the name, size and SHA-256 of its file in the object store ([ADR-0049](../../docs/adr/0049-resume-files-in-minio.md)). The adapter does not reach the store: the app puts the file and reads it back first. A row is switched by one statement that changes nothing unless the PDF is still the bytes that were stored.
- `answers.rs` holds the application answers (migration 0004, [ADR-0046](../../docs/adr/0046-application-answers.md)): one row for each account, answered or declined question and country. A save takes one advisory lock, compares each change with what is stored, and writes all or nothing. Every reply passes the core's rules on read and write.
- `listing.rs` holds the two reads the dashboard API uses: the board list (no description, one query) and one job with its history (read in one read-only transaction). A job that the stage rules cannot read is listed as unreadable, not dropped silently.
- One row per job, unique on platform, company and requisition ID.
- Change the schema through a new migration. Never edit an applied one. `sqlx` refuses to run when an applied file's checksum has changed.
- The claims, the settings row and the board are in `src/claim.rs`, `src/settings.rs` and `src/board.rs` ([ADR-0036](../../docs/adr/0036-job-leases.md)). A claim takes a row lock in the order settings, job, work row, and the pickups and the expiry sweep skip rows they cannot lock. The work row is created by a trigger, so every stored job has one.
- The stage is written by one statement only (`UPDATE_STAGE` in `src/store.rs`), with the values of a change from `axoflow_pipeline::stage::decide`. Add no other statement that writes a stage.
- The adapter's own code reads no environment variable. The connection URL is `postgres://user:password@ip-address:port/database` with no parameters, a database name of ASCII letters, digits, `_` or `-`, and no `?`, `#` or white space. `Store::connect_options` checks that against the same text sqlx parses. sqlx also reads `PGOPTIONS` (refused), `PGSSLMODE` and `PGAPPNAME` (overridden) and the TLS files from the environment; the ADR says so. Only `tests/support` reads `AXOFLOW_TEST_DATABASE_URL`, and only on loopback.
- A leftover test container from a killed gate is removed by name, once you have checked that no gate is still running: the listing cannot show that, because a killed gate's container still shows as running (see the root [AGENTS.md](../../AGENTS.md)).
- The tests run on the throwaway container from `node scripts/with-test-db.mjs -- cargo test -p axoflow-db --locked`. Run them through the script, or `npm run check` does it. Plain `cargo test` fails and names the script.
- Postgres 18 is the only tested version ([ADR-0033](../../docs/adr/0033-postgres-adapter-and-stage-rules.md)).
- `seed/job-boards.csv` is the starting company list (see [job sources](../../docs/job-sources.md)).
