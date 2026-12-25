# ADR-0047: Accounts with a password and a session cookie, and data that belongs to one account

Status: Accepted (2026-12-24)

Note: [ADR-0049](0049-resume-files-in-minio.md) adds `GET /api/profile/resume`, which sends only the résumé of the session's account.

Note: [ADR-0051](0051-job-ingest.md) replaces "Jobs stay with the first account": every account has its own jobs, and `Session` no longer says whether an account has any.

## Context

AxoFlow had one user. The dashboard let one Tailscale login in ([ADR-0041](0041-dashboard-address-and-login.md)), `profile` held one row, and no résumé or answer had an owner. A second candidate could not use it without seeing and overwriting the first one's data.

## Decision

- **Tailscale stays as the outer check.** Serve on port 8446, the device rule, the `Host` check, the `Origin` check on writes, and exactly one `Tailscale-User-Login` header on every request. The header no longer has to equal one login, and it no longer says who you are.
- **First account.** While no account exists, only a request whose Tailscale login equals `AXOFLOW_DASHBOARD_LOGIN` may sign up. That account takes all stored profiles, résumés and answers, in the transaction that creates it. After that, anyone who can reach the port may sign up.
- **Password.** 15 to 200 characters, any characters, no composition rules (NIST SP 800-63B-4 asks for 15 when a password is the only factor). Refused: the email itself, one repeated character and a short list of common passwords in the core. Stored as an Argon2id PHC string: 19 MiB, 2 passes, 1 lane (the OWASP minimum), random salt. Two hashes run at once at most, off the async threads.
- **Repeated guesses.** After 10 failed logins in a row for one email, known or not, further tries within 15 minutes of the last failure are refused without a check. The counts are in memory, bounded, and a restart clears them.
- **Session.** A random 256-bit token in the cookie `__Host-axoflow_session` (`Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/`, no `Domain`). Postgres holds its SHA-256 only. It ends 30 days after login, at logout, or at a password reset. A write checks it again inside its own transaction.
- **The account a page is for.** The cookie is the browser's, and a login in another tab replaces it under a page that still shows the first account. So each request of a page names its account in the `AxoFlow-Account` header (the email in base64url). A write must name it, a read that names it is checked, and a session for another account is 401 `signed_out`. Logout is not asked, because it ends whatever session the browser holds. Asking for the session again when the tab gets the focus was not enough: a click can send a save before that answers.
- **Forgotten password.** The owner checks who is asking and runs `axoflow-backend reset-code <email>`. It prints a one-use code of 80 random bits that works for 1 hour. The candidate sets the new password with it, so the owner never learns it. There is no email.
- **Ownership.** Migration 0005 adds `accounts`, `sessions` and `reset_codes`, and an owner to `profile`, `resumes` and `application_answers`. The database refuses a profile linked to another account's résumé.
- **Jobs stay with the first account.** The `jobs` tables do not change. Every job, the Hermes tools and the commands act for the first account; another account sees an empty board that says so. `job-ingest` will own saving a posting once and splitting the progress per candidate, and `scout-live` the match per candidate and the candidate a Hermes step acts for.
- **New dependencies**, in `apps/backend` only: `argon2` 0.6 (new), `getrandom` 0.4 and `sha2` 0.11 (both already in `Cargo.lock`).

## Accepted risk: a shared host name

Browsers do not separate cookies by port, so the session cookie is also sent to Forgejo, GlitchTip and Umami on the same host name. Page scripts cannot read it, but those servers receive it, and one of them could use it from the tailnet. The job that makes the dashboard public must give it its own host name first.

## Consequences

- Between the deploy and the owner's sign-up, nobody can open the stored data. It is not lost.
- A backup restored after a reset or a logout brings back the old password and the sessions that had not expired. Delete every session after a restore ([deploy](../deploy.md)).
- Changing a password while logged in, changing an email, deleting an account, roles and two-factor login are not built.
