# ADR-0078: Ask AxoFlow to submit is a gated check, and the master switch ships off

Status: Accepted (2026-12-31)

## Context

[ADR-0065](0065-take-over.md) lets you take a form over and submit it yourself. [ADR-0072](0072-share-live-control.md) added shared control with Submit still locked. **Submit it myself** is not on `dev` yet, so take-over remains the person submit path. The person also needs an explicit per-job check before any later agent click.

## Decision

1. **Two switches.** `accounts.delegated_submit` is `off`, `dry_run` or `on`, default `off`. The server master switch is `AXOFLOW_DELEGATED_SUBMIT_MASTER`. Unset or any value other than `on` means off. Landing this job does not turn it on. Turning it on needs Gourav's separate approval.
2. **Modes.** Account `off` shows no Ask and no dry-run check. Account `dry_run` shows **Check the form (dry run)** whether master is on or off. Account `on` shows **Ask AxoFlow to submit** only when master is on.
3. **The setting is real.** Controls is a preview page, so the setting sits on Profile in its own section. It is not labelled preview.
4. **Confirm is bound to a snapshot ID.** The snapshot holds live values, file hashes, cover letter and Submit control count, in memory only. A mismatch refuses. Exactly one Submit control is required. A cover letter field must match the approved letter exactly. A page-prefilled value passes only when shown and marked as prefilled by the page.
5. **Ask from shared control** hands back, rereads, and holds the agent. Cancel restores shared control. Blocks stay on. This job never lifts a block and never clicks Submit.
6. **Dry run** writes same-stage history `dry_run_checked` and does not move the stage. Pause-all does not hide the dry-run check. A real Ask needs `ready` and an approved letter.
7. **Person-typed values never go to a model.** Hermes cannot change the setting or Ask. A sample build has none of these controls.
8. **Schema.** Migration 0012 adds only `accounts.delegated_submit`. Migration 0011 stays.

## Consequences

The Live tab can check a held form. The later click job records `submitting` before any lift. The master switch stays off.
