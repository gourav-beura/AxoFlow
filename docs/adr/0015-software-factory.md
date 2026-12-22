# 15. Build with the software factory

**Status:** Accepted, 2026-12-21

## Decision

AxoFlow is built with the user's Cephi software factory: a spec the user accepts, a builder, the check command as a gate, and separate reviewers.

## Why

The user's choice.

## Consequences

- The repo needs commits, since each job builds on its own branch.
- Job files stay local in `.cephi/`.
- `npm run check` has to cover each new package.
