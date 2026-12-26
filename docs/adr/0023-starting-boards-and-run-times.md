# ADR-0023: Starting boards and run times

Status: Accepted (2026-12-21)

Note: [ADR-0051](0051-job-ingest.md) builds these runs. A board written again in another letter case is read once: 1,068 boards.

## Decision

- Ingest starts with the 1,081 boards in `packages/db/seed/job-boards.csv`.
- Ingest runs at 6 AM, 12 PM and 6 PM. Web search runs with the 6 AM run.
- The daily Apply run starts at 9 AM.
- All times are US Central Time (`America/Chicago`), following daylight saving.

## Why

The boards are already on hand, and the list can widen once we see how many openings match. Running Apply after the morning ingest lets it use that day's jobs.

## Consequences

The times are starting values: the schedule and the start time stay changeable.
