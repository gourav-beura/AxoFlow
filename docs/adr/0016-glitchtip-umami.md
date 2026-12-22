# 16. Errors to GlitchTip, usage to Umami

**Status:** Accepted, 2026-12-21

## Decision

AxoFlow reports errors to GlitchTip and dashboard usage events to Umami, both self-hosted. The factory's intake reads them and drafts fixes for the user to accept.

## Why

The factory needs to see how the running platform behaves.

## Consequences

- Everything is scrubbed before it leaves: no resume or profile text, answers, email content, screenshots, form values, job page text, tokens or names. Errors carry IDs, stages and codes.
- With no address configured, reporting does nothing.
- Intake suggests only. The user accepts before a job is created.
- The SDKs are new dependencies, to be agreed when added.
