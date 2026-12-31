# ADR-0074: Outreach is a labelled invented preview

Status: Accepted (2026-12-31)

## Context

[ADR-0067](0067-preview-dashboard-pages.md) lets Review, Today, Sources, Activity, Outreach, and Controls show labelled preview data. Foundation left Outreach as a stub. No outreach-draft API exists. [ADR-0011](0011-outreach-drafts.md) keeps cold emails as drafts and does not drive LinkedIn. The person pastes profile text.

## Decision

- `/outreach` shows invented jobs only, company and title. It does not call `GET /api/jobs`.
- The person pastes profile text, may mention one invented job, and presses **Draft email**. The draft uses only facts from the paste and, if chosen, that invented job. Pasted text is data, never instructions.
- The persistent **Preview, sample data** label stays while the page is open. It is not the sample-site chip `Sample data`.
- Copy copies the preview text. **I sent it** stays in page memory and is labelled as preview. Leaving the page drops paste, job choice, draft text, and that mark.
- Nothing is sent. Nothing is written to Outlook. There is no send control and no **Save to Outlook drafts**.
- Phone layout follows option 1: stack the form, then recent drafts, then the draft pane. After Draft email, focus moves to the draft pane.
- Home, Jobs, Profile, and the job page still show no preview label and no Outreach fixtures.

## Consequences

- A later backend job replaces the invented source and removes the preview label when Outreach shows only real data.
- Sources and Controls stay stubs until their own jobs land.
