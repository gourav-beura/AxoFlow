# 17. Cognee for agent memory

**Status:** Accepted, 2026-12-21

## Decision

[Cognee](https://github.com/topoteretes/cognee) is part of the stack, as memory the agents can refer to.

Postgres holds job state. Cognee is only agent memory, and no decision about a job's stage is read from it.

## Why

The user wants agents to be able to look up past actions and the task in progress.

## Open

What goes into it, and which agents read and write it.
