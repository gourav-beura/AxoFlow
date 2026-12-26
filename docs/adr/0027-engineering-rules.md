# ADR-0027: Engineering rules, enforced by the gate

Status: Accepted (2026-12-21)

## Decision

- The design rules for Rust and TypeScript are in [engineering-rules.md](../engineering-rules.md). Every code change follows them, and a reviewer fails a change that breaks one.
- `packages/pipeline` (the crate `axoflow-pipeline`) is the core crate. Stage rules live there, and the backend calls them. No crate is created, renamed or moved by this decision.
- Crates have three kinds: core, adapter and app. Each crate declares its kind, and the gate checks the directions between them.
- The dashboard has four folders under `src/`: `app`, `features`, `components` and `api`. Their import directions are enforced by its check.
- The dashboard's dev tools are pinned exactly. TypeScript is 6.0, not 7.1, because typescript-eslint 8.77.0 supports only versions below 6.1.
- `cargo-deny` checks advisories in its own command, `npm run advisories`, not in `npm run check`. It needs the network, and a new advisory would otherwise fail jobs that changed nothing. Its rules say to run it whenever `Cargo.lock` changes.

## Why

The repo had no written rules for how code is structured, and the next jobs (database, stage rules, tools server, dashboard) would each have chosen their own. Writing the rules down and having the gate fail a break keeps the code modular and the dependencies one-way from the start.

## Consequences

- `npm run check` checks crate layers, crate dependencies, and, from the first dashboard file, types, lint and folder imports.
- An advisory found between dependency changes is noticed only when someone runs `npm run advisories`.
- A new crate is added when a job needs it ([ARCHITECTURE.md](../../ARCHITECTURE.md)). A new dashboard folder changes the folder table in [engineering-rules.md](../engineering-rules.md) and the boundaries config in `apps/dashboard/eslint.config.js`.
- The rules and the table that says what checks each one are in [engineering-rules.md](../engineering-rules.md); this ADR does not repeat them.
