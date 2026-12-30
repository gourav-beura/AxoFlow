# ADR-0067: Six dashboard pages may show labelled preview data

Status: Accepted (2026-12-30)

## Context

[ADR-0045](0045-dashboard-follows-the-prototype.md) says the dashboard shows only real data, and leaves out a prototype part that has no real data or action. Review, Today, Sources, Activity, Outreach, and Controls were placeholders. The owner asked for presentational front ends for those six pages ahead of their backends, so the layout can be used and reviewed before the missing reads exist.

## Decision

- **Scoped exception.** Review, Today, Sources, Activity, Outreach, and Controls may show invented preview data. Each of those pages carries a persistent **Preview, sample data** label. The label is not the sample-site chip `Sample data` ([ADR-0042](0042-dashboard-reads-the-api.md)).
- **Where ADR-0045 still holds.** Home, Jobs, Profile, the job page, and the Live tab still show only real data. Preview fixtures stay on the six preview routes.
- **Sample-site setting.** ADR-0042 still holds. A live build still has no `packages/api` sample jobs. A sample-site build still labels every page `Sample data`.
- **Real and invented stay apart.** A count or list on a preview page is all real or all invented. Review lists invented jobs only, and one real line that counts jobs waiting on the Jobs board. Today keeps real sections and preview sections visually separate. The cap ring is preview.
- **No writes.** Preview interactions stay in page memory. They do not approve a letter, pause a run, change a cap, send mail, or write to the backend.
- **Later work.** A later backend job replaces a page's data source and removes the preview label when that page shows only real data.

## Consequences

- A change to Home, the board, Profile, the job page, or the Live tab still follows ADR-0045.
- The default production build may contain the preview label. It still holds no sample-site job and no sample-site chip.
