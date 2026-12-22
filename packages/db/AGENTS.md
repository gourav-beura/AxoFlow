# Database

Postgres schema, migrations and seed data.

- The only source of truth for jobs, applications, answers and status.
- One row per job, unique on platform, company and requisition ID.
- Change the schema through a new migration. Never edit an applied one. `sqlx` refuses to run when an applied file's checksum has changed.
- The stage is written by one statement only (`UPDATE_STAGE` in `src/store.rs`), with the values of a change from `axoflow_pipeline::stage::decide`. Add no other statement that writes a stage.
- The adapter reads no environment variable. It takes its connection from the caller. Only `tests/support` reads `AXOFLOW_TEST_DATABASE_URL`, and only on loopback.
- The tests run on the throwaway container from `node scripts/with-test-db.mjs -- cargo test -p axoflow-db --locked`. Run them through the script, or `npm run check` does it. Plain `cargo test` fails and names the script.
- Postgres 18 is the only tested version ([ADR-0033](../../docs/adr/0033-postgres-adapter-and-stage-rules.md)).
- `seed/job-boards.csv` is the starting company list (see [job sources](../../docs/job-sources.md)).
