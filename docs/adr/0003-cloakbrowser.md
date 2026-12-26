# ADR-0003: CloakBrowser

Status: Accepted (2026-12-21)

## Decision

Browser work runs in CloakBrowser.

## Why

It scored highest on overall website success among the three open-source options compared in a ScrapeOps test dated 2026-12-02: 47.8%, against 44.5% for Camofox and 24.7% for Patchright.

## Consequences

- It still failed on more than half of the test sites, so handing off to the user must work well.
- The binary is proprietary. The free key allows one session, so applications run one at a time.
- The daily run, a link filled together, the live view and guided page reads share that one session through a browser lease. See [ARCHITECTURE.md](../../ARCHITECTURE.md).
