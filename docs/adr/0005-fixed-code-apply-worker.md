# ADR-0005: Forms are filled by fixed code

Status: Proposed (2026-12-21)

## Decision

A separate worker fills and submits forms with code ported from Job-Applier. An agent is used only for forms the code cannot handle. Hermes does not click through forms itself.

## Why

- The per-platform form handling already exists.
- Submits can be forced through one gate.
- A job page has much less influence over fixed code than over an agent.
