# ADR-0026: Dashboard to backend contract

Status: Accepted (2026-12-21)

## Decision

- The dashboard talks to the backend with JSON over HTTP.
- It reads `GET /api/jobs` for cards and `GET /api/jobs/{id}` for one application.
- It sends what the user did, never a stage: add a link (`POST /api/jobs`), approve one or a batch (`POST /api/approvals`), send back with a comment (`POST /api/jobs/{id}/send-back`), and skip, save, pause or resume (`POST /api/jobs/{id}/...`). The stage rules decide the result and may refuse. No request submits an application.
- An approval names the brief version the user read. The backend refuses it if the brief has changed.
- Changes arrive on `GET /api/events` as Server-Sent Events that name the job that changed. The dashboard fetches it again, and reloads the board after a dropped connection.
- The contract lives in the repo as an API description file that both sides build and test against.

## Why

A browser cannot call gRPC directly. The dashboard's actions are ordinary requests, so only the change notices need a stream.

## Consequences

The first contract covers the board, the job page and these actions. Review, Today, Sources, Activity and Controls are added with their own jobs.
