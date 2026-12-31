# ADR-0072: You can take shared control of the live form after the first read

Status: Accepted (2026-12-31)

## Context

[ADR-0065](0065-take-over.md) lets you take a held form over and submit it, one way. [ADR-0069](0069-fill-missing-answers.md) lets you fill empty fields on that held form without operating the page. The person also needs to click into the live page mid-fill, edit it, and hand control back, with Submit still locked.

## Decision

1. **Shared control starts after the first read.** A click or tap into the live picture, or **Take control**, gives the person the page. Keyboard focus alone never takes control. Opening and the initial read refuse it.
2. **The pause is clean.** The worker sets the controller to the person in one step, stops typing, empties the queue, and clears resume timers. Only then may input be forwarded. If the page scrolled or changed during the pause, the taking click is dropped and control is still given.
3. **Blocks stay on.** Shared editing never calls `Lift`. Submit and Enter do not send the form. **Take over** remains the submit path in this job. **Submit it myself** is a later job. [ADR-0081](0081-submit-it-myself.md) adds **Submit it myself** as take-over with confirmation, and records `submitting` before any lift.
4. **Hand-back keeps edits for the whole fill.** The worker rereads, never overwrites a person-edited or foreign field, and the agent continues. Person-typed values are not sent to a model. A complete fill with person edits is labelled complete, not Approver-approved.
5. **One controller.** Agent fill, shared editing, take-over, and Fill these never overlap on one browser.
6. **History** writes grouped same-stage rows: `took_control`, `kept_edits`, `handed_back`, and `filled_fields` when AxoFlow fills afterward. Labels are capped. Values are not stored.
7. **No schema change.** Migration 0011 stays. Shared editing does not write `job_work.take_over`.

## Consequences

The Live tab can operate the employer's page without unlocking Submit. Search result picks are [ADR-0077](0077-pick-search-results.md). Job 2 is [ADR-0081](0081-submit-it-myself.md).
