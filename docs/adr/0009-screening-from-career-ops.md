# ADR-0009: Screening adapted from career-ops

Status: Accepted (2026-12-21)

## Decision

Postings are screened before any model reads one: hard filters, a model-free pre-score, then the Scout. The rules are adapted from career-ops into `packages/pipeline`, not called from it.

## Why

It is the most thoroughly worked set of rules found. Its own code is thousands of lines tied to its file layout and CV format.

## Consequences

- Ours is simpler and misses some of its edge cases. [Screening](../screening.md) lists them.
- The MIT notice is kept in `packages/pipeline/THIRD_PARTY_NOTICES.md`.
