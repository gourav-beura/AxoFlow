# ADR-0034: Develop on the Mac, run on the server

Status: Replaced by [ADR-0043](0043-remote-check.md) (2026-12-23)

## Decision

Development and throwaway work use Docker on the Mac. The real system runs on the second server, as [ADR-0025](0025-two-hosts-grpc-nginx.md) places it.

## Why

Experiments and test databases stay away from the machine that will hold real applications.

## Consequences

- Test databases are containers on the Mac, removed after each run ([ADR-0033](0033-postgres-adapter-and-stage-rules.md)).
- Setting up the real Postgres database and the backend on the server is its own job, with backups. Nothing on the server changes without the owner's approval.
