# ADR-0018: React dashboard, Rust backend

Status: Accepted (2026-12-21)

## Decision

The dashboard is React. The backend is Rust.

## Why

The user chose this stack.

## Consequences

- The dashboard reads and writes through the backend's API, not Postgres.
- `npm run check` covers only JavaScript. Rust checks must join the gate with the first Rust code.
- Replaces [ADR-0004](0004-typescript-monorepo.md). The worker's language is [ADR-0019](0019-typescript-worker.md).
