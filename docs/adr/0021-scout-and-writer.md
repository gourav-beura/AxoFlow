# ADR-0021: Scout and Writer are separate agents

Status: Accepted (2026-12-21)

## Decision

Scoring a job (Scout) and writing its answers (Writer) are two agents, not one.

## Why

The user chose to keep them apart. In the design, this means answers are written only for jobs Scout shortlists, and each agent can use its own model.

## Consequences

`found` and `shortlisted` stay separate stages.
