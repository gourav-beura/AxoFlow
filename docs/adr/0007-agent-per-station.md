# ADR-0007: Each station has its own agent and provider

Status: Accepted (2026-12-21)

## Decision

The work is split into stations, as in a software factory. Stations that are agents each have their own LLM, from any provider, through an API key or a CLI such as Claude Code, Cursor or Grok. Hermes calls them instead of spawning its own sub-agents.

## Why

Each station gets the model that suits it. Hermes' `delegate_task` sub-agents share one delegation model and inherit the orchestrator's tools.

## Consequences

- An adapter gives every provider the same interface.
- Personal data reaches every provider that a station uses.
