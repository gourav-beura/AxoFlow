# ADR-0081: Submit it myself is take-over, and `submitting` is saved before any lift

Status: Accepted (2026-12-31)

## Context

[ADR-0072](0072-share-live-control.md) lets you edit the live form with Submit locked. [ADR-0065](0065-take-over.md) is the one-way person submit path, still labelled Take over. [ADR-0078](0078-delegated-submit-gate.md) and [ADR-0079](0079-delegated-submit-click.md) record `submitting` before an agent click. [ADR-0020](0020-submitting-stage.md) requires that record before any submit.

## Decision

1. **Submit it myself** replaces Take over. Every press asks: "Submit unlocks for this form. AxoFlow will not take the form back." Cancel leaves the fill as it is.
2. **It is take-over.** From shared control the worker rereads and keeps person edits, then ADR-0065 applies: one-way, lift only while the lease holds, "Did you submit it?".
3. **Record before the lift.** `job_work.take_over` and `submitting`, marked maybe submitted, are saved before the worker lifts. A failed write lifts nothing.
4. **Maybe submitted until Outlook.** A yes moves the job to `submitted`, still maybe submitted. This job does not read Outlook.
5. **Shared editing still never lifts.** The agent still cannot submit. Tests use fixture pages only. `AXOFLOW_DELEGATED_SUBMIT_MASTER` stays off.

## Consequences

The person can submit from shared control. Outlook confirmation is a later job.
