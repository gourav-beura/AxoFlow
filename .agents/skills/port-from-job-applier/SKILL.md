---
name: port-from-job-applier
description: Bring a module from the earlier Job-Applier project into this repo safely. Use when porting browser, form-filling, submit-gate, CAPTCHA or job-feed code.
---

# Port from Job-Applier

1. Read `docs/reuse-job-applier.md`. Ask where the project is checked out if you do not know.
2. Port one module at a time, with only what it needs.
3. Remove applicant details, visa rules and preferences from code. They come from the profile in Postgres.
4. Do not port the instruction to claim experience, or the self-patching loop.
5. Replace SQLite access at the module's boundary with `packages/db`.
6. Add a `check` script and tests that use saved pages. Never submit to a real employer.
7. Note in `docs/reuse-job-applier.md` what was ported and what was tested.
