# ADR-0066: A city search retries after a timeout and accepts a clear "City of" form

Status: Accepted (2026-12-30)

## Context

[ADR-0064](0064-fill-the-whole-form.md) searches the city, waits `searchWait`, and types the city and the region once more only when the first list has no matching place. A silent or busy box ends as `no_result_in_time` and never types the region. The match requires the first comma-separated part to equal the city, so `City of Chicago, Illinois, United States` is no match. The Braze probe listed both that form and `Chicago, Illinois, United States`; accepting both without a preference would turn today's unique match into several matches.

## Decision

1. **Timeout retries once.** When a city search ends with `no_match` or `no_result_in_time` and the plan has a `retry` string, the worker types that retry once. It does not retry after `several_matches` or a refused click. A school search is not retried.
2. **A clear `City of` form can pass.** The first part may be the city, or `City of` and that city, letter case and spaces aside. Each other group (region, country) still has to match some part. Near names such as `North Chicago` fail. Prefixes other than `City of ` fail.
3. **The exact city wins.** When both the exact city and the `City of` form appear, the exact city is chosen. If only the `City of` form has appeared, the search keeps waiting within `searchWait` in case the exact city arrives. Two equal `City of` variants choose nothing.
4. **Late results keep the same rule.** Results of the first query that arrive during the retry still have to pass this match.

Clicks, ARIA option reads, host lists, Enter, and JavaScript value setting stay as ADR-0064 left them.

## Why

A box that never answers is exactly when the second query might still land. A lone `City of Chicago` result is the person's city. Preferring the exact city keeps the Braze list a unique match.

## Consequences

- ADR-0064's city paragraph now records the timeout retry and the `City of` match.
- Unique match stays: zero or two remaining places choose nothing and clear the box.
