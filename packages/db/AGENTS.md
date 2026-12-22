# Database

Postgres schema, migrations and seed data.

- The only source of truth for jobs, applications, answers and status.
- One row per job, unique on platform, company and requisition ID.
- Change the schema through a new migration. Never edit an applied one.
- `seed/job-boards.csv` is the starting company list (see [job sources](../../docs/job-sources.md)).
