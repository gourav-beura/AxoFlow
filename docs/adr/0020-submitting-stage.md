# ADR-0020: Record `submitting` before the click

Status: Accepted (2026-12-21)

## Decision

- `submitting` is saved to Postgres before any click that submits.
- A job found in `submitting` after a restart is checked against Outlook for a confirmation.
- With no confirmation it becomes `needs_you`, and is never submitted again until the user confirms it did not go.

## Why

A click cannot be undone, so the intent is recorded first. A missing email does not prove that nothing was sent.
