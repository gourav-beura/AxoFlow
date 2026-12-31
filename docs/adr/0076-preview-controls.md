# ADR-0076: Controls is a labelled preview of run settings

Status: Accepted (2026-12-31)

## Context

[ADR-0067](0067-preview-dashboard-pages.md) lets Review, Today, Sources, Activity, Outreach, and Controls show labelled preview data. Foundation left Controls as a stub. There is no API for pause, daily start time, daily cap, dry run, or mode by platform. The real company-board search still runs at 6 AM, 12 PM, and 6 PM ([ADR-0051](0051-job-ingest.md)).

## Decision

- `/controls` shows invented run settings only: pause all, daily start time, daily cap, dry run, and approval mode by platform. It does not call `GET /api/jobs`.
- The persistent **Preview, sample data** label stays while the page is open. It is not the sample-site chip `Sample data`.
- A press updates page memory and says the real setting did not change. Leaving the page drops that memory, including a preview pause. Home still shows no paused banner.
- Greenhouse is the platform the worker fills. Ashby, Lever, and Workday stay Guided and have no Automatic mode. Flagged applications always wait.
- Appearance names the toolbar theme button. It does not add a second theme control. **Open** goes to `/profile`.
- Phone layout follows option 2: run settings in the first card, mode and appearance in the next.
- Home, Jobs, Profile, and the job page still show no preview label and no Controls fixtures.

## Consequences

- A later backend job replaces the invented settings and removes the preview label when Controls shows only real data.
- The page does not pause a real run, change a real cap, or offer Run now.
