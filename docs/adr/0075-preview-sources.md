# ADR-0075: Sources is a labelled preview with a real search line

Status: Accepted (2026-12-31)

## Context

[ADR-0067](0067-preview-dashboard-pages.md) lets Review, Today, Sources, Activity, Outreach, and Controls show labelled preview data. Foundation left Sources as a stub. `GET /api/jobs` already returns `pull`, the company-board search line Home uses. There is no API for per-source coverage, source switches, or run settings.

## Decision

- `/sources` shows the real `pull` line from `GET /api/jobs`, apart from invented coverage, four source cards, and read-only run settings.
- Greenhouse is the platform the worker fills. Ashby, Lever, and Workday say Guided. There is no web-search card.
- The persistent **Preview, sample data** label stays while the page is open. It is not the sample-site chip `Sample data`.
- A source switch, coverage select, or week change stays in page memory and says the real source or setting did not change. The page does not write, offer Run now, or add a source.
- Phone layout follows option 2: keep the 560px-min coverage table in a horizontal scroller with day cells in a row, show a swipe hint and edge fade, and scroll today's column into view.
- Home, Jobs, Profile, and the job page still show no preview label and no Sources fixtures.

## Consequences

- A later backend job replaces the invented source and removes the preview label when Sources shows only real data.
- Controls stays a stub until its own job lands.
