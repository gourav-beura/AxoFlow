# ADR-0002: Hermes orchestrates, Postgres stores

Status: Accepted (2026-12-21)

## Decision

A Hermes agent orchestrates the pipeline and Postgres holds all state. n8n and NocoDB are dropped, and the FastAPI and React prototype is removed.

## Consequences

The prototype remains in Git history at commit `636f44e`.
