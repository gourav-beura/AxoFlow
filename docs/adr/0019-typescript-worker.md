# ADR-0019: TypeScript apply worker, one writer of the stage

Status: Accepted (2026-12-21)

## Decision

- The apply worker stays TypeScript.
- Everything else behind the dashboard is Rust: stage rules, the tools server Hermes connects to, the station adapter, the dashboard API, ingest, screening, Reply watch and Sheet sync.
- Only the Rust backend writes a job's stage. The worker reports what happened, and before a click that submits it waits for the backend to confirm that `submitting` is saved.
- The screening rules in `packages/pipeline` are rewritten in Rust, keeping their test cases.

## Why

CloakBrowser has no Rust wrapper, and the form-filling code to reuse is JavaScript. A second writer of the stage would mean two copies of the stage rules. Screening is small and tested, so porting it now is cheaper than running a second service for it.

## Consequences

The repo needs both an npm and a Cargo workspace, and a contract between backend and worker.
