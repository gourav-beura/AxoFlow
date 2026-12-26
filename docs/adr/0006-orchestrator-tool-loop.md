# ADR-0006: Hermes runs a queue loop and calls tools

Status: Accepted (2026-12-21)

## Decision

Jobs are ingested at set times into Postgres and queued. Hermes takes them from the queue and calls tools: form filling, status update, mail check for a verification code, and Google Sheet update. Follow-ups use the same loop.

## Why

Hermes can choose the next step from what actually happened, such as fetching a code only when a form asks for one.

## Consequences

- Each tool records its own outcome in Postgres, so the record stays right if Hermes skips a step.
- The dashboard reads Postgres, so it needs no update call.
- The browser tab must stay open while a code is fetched.
