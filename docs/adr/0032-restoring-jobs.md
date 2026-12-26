# ADR-0032: A skipped or failed job can be restored

Status: Accepted (2026-12-22)

## Decision

You can restore any `skipped` or `failed` job to the stage it left, except a job that may already have been submitted.

## Why

A rule or a fault can end a job you still want. Restoring a job that may already have gone could send a second application, which [ADR-0020](0020-submitting-stage.md) is there to prevent.

## Consequences

- The database keeps the stage each job left.
- The dashboard API needs a restore action. It is not in the description yet ([ADR-0026](0026-dashboard-api.md)).
- The stage rules refuse to restore a job that may already have been submitted.
