# ADR-0008: Code moves jobs between stages

Status: Proposed (2026-12-21)

## Decision

- Stage rules live in code. Hermes calls `step` for a job and has no tool to approve or submit.
- Only judgment steps are agents. Status updates, the Sheet, the gate and the code lookup are code.
- The user approves a brief before the browser opens, and the filler enters only what it holds.

## Why

A model can skip or reorder steps, and job pages are untrusted. Fixed rules make both harmless to the submit decision.

## Consequences

- Status updates happen inside `step`, not as a separate tool as [ADR-0006](0006-orchestrator-tool-loop.md) listed.
- The dashboard's approval screen is needed before the first real submission.
