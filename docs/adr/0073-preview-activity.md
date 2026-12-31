# ADR-0073: Activity is a labelled invented preview

Status: Accepted (2026-12-31)

## Context

[ADR-0067](0067-preview-dashboard-pages.md) lets Review, Today, Sources, Activity, Outreach, and Controls show labelled preview data. Foundation left Activity as a stub. No existing API read fits a year calendar of found, applied, and replied counts.

## Decision

- `/activity` shows invented history only: a year calendar, applied-per-day bars, a daily goal, range tiles, a funnel, outcomes, and tables by source and by week.
- The persistent **Preview, sample data** label stays while the page is open. It is not the sample-site chip `Sample data`.
- Day, metric, bar range, date range, and outcome stay in page memory. The page does not record an outcome, open a real job, write, or send.
- Phone layout follows option 1: keep the prototype structure, stack bars above the goal card, keep a horizontal year strip with 44px cells, stack funnel labels above the bar, and let tables scroll inside the card.
- Home, Jobs, Profile, and the job page still show no preview label and no Activity fixtures.

## Consequences

- A later backend job replaces the invented source and removes the preview label when Activity shows only real data.
- Sources, Outreach, and Controls stay stubs until their own jobs land.
