# ADR-0053: The boards' own place fields are used, and remote jobs are marked

Status: Accepted (2026-12-25)

## Context

The Ashby and Lever readers kept one line of location text. Both boards also send other locations, a state or country, and whether the job is remote. A bare "San Francisco" matched no saved state, a second location was missed, and nothing said which jobs are remote. Reading places from text alone ([ADR-0052](0052-places-in-locations.md)) had been rewritten more than once and each rewrite brought new faults.

## Decision

- **The boards' fields come before the text rules.** Ashby's main and secondary locations are each completed with their own address. Lever's main location is completed with `country`, and `categories.allLocations` is added as written.
- **A place is completed only when it is plainly one place with no state or country of its own**, in the United States or Canada: the state's code is added, or else the country.
- **Remote comes from `workplaceType`** and is written into the location as " (Remote)". A job is remote when its location has the word "remote". The API's `remote` is true then and null otherwise, and the dashboard shows it on Found cards and the job page. No column is added.
- **Only two faults are fixed in the text rules**: a code that is also a country's is that country only as the first word of the whole place, and "DC" drops the name "Washington" but not the code "WA".

## Why

The stored location stays the one thing that matching, the board and the job page read, so no database change, new request or setting is needed. Greenhouse and Workday give no dependable state or country for each job, so they still depend on the text rules. Extending those rules further costs more than it finds.

## Consequences

- A job already saved changes when its board is next read. Nothing is rewritten at a deploy.
- "Not remote" in a location counts as remote, because only the word is read.
- Ashby's documentation shows a secondary location's address without the `postalAddress` wrapper of the main one, so both shapes are read.
- Known misreadings are listed in [screening](../screening.md#known-limits).
