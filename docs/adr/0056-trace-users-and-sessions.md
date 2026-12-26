# ADR-0056: A trace names its user, its sign-in and the version that made it

Status: Accepted (2026-12-25)

## Context

The self-hosted Langfuse of [ADR-0055](0055-langfuse-traces.md) showed no users and no sessions, because the backend sent neither. A trace also did not say which commit or which wording of the instruction made it.

## Decision

The person decided the first three points.

- **The user ID is the account's email address**, sent unchanged as `langfuse.user.id`. They chose it over an opaque account number, knowing that it puts personal data into traces kept for 30 days. It is sent in that attribute only: contact details are still removed from the instruction and the answer.
- **A session is one sign-in.** `langfuse.session.id` is the hex SHA-256 of the label `axoflow-trace-session-v1:` and the stored hash of the session token. Nothing new is stored, and the ID opens nothing.
- **The extras are the release, tags and the instruction's version.** `langfuse.release` is the image's commit, from `AXOFLOW_RELEASE`, and is left out unless it is 40 lower-case hex characters, so a rollback reports the older image's own commit. `langfuse.trace.tags` is fixed in the code: `profile` for `read-resume`, `check` for `check-tracing`. `langfuse.version` is a number beside the instruction, raised by hand when its text changes; a test holds the two together.
- **A call with no account, such as `check-tracing`, sends no user, session or version**, and no placeholder.
- **ClickHouse's `system.query_log` is kept for 30 days**, because filtering by a user in Langfuse writes the email into the logged query. The table is kept, because Langfuse reads it. Setup flushes it, reads its TTL back and drops the older copies `system.query_log_<number>`.

No log line, error or `Debug` output of the backend holds the email or the session ID.

## Why

A user and a session let the person follow one candidate's calls through one sign-in, and the release and version say which code and wording to look at when a reading goes wrong. Sources: Langfuse's [OpenTelemetry](https://langfuse.com/integrations/native/opentelemetry), [users](https://langfuse.com/docs/observability/features/users), [sessions](https://langfuse.com/docs/observability/features/sessions) and [retention](https://langfuse.com/faq/all/self-hosted-delete-old-data-without-license) pages.

## Retention of the email

The 30 days do not cover every place that can hold the email.

| Place | Covered |
|---|---|
| ClickHouse `traces`, `events_full`, `events_core` | Yes, by their TTL. ClickHouse deletes in the background, so a row can stay a little past day 30 |
| MinIO `events/`, which holds the raw request | Yes, by the expiry rule |
| ClickHouse `system.query_log` | Yes, by the TTL above |
| Redis | No 30-day rule. It holds passing queue data only |
| The shared nginx's access log | No. Langfuse's page for one user has the email in its address. The log belongs to the Forgejo setup |
| Logs of the Langfuse containers and ClickHouse's log files | No. A failed query can be written there. They are limited by size, not by age |
| What a person saves in Langfuse, such as a view filtered by user, a comment or a dataset | No. It stays in Langfuse's Postgres until it is deleted there |

## Accepted risks

- The places marked "No" above can keep the email for longer than 30 days.
- Everyone who can sign in to Langfuse sees which account made each call, and the risks of ADR-0055 about who can reach Langfuse now cover those emails.
- Bookmarking or sharing a session keeps its session ID in Langfuse's Postgres. The ID is not personal data by itself.
- A sign-in lasts up to 30 days, so its session can lose its oldest traces before it ends.
- Traces made before this change have no user, session or version. One user's traces cannot be deleted on request by AxoFlow.

## Later

A scoring trace ([ADR-0058](0058-match-scores.md)) has the account's email as user and no session, because no sign-in made the call.
