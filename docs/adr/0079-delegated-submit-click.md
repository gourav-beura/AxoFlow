# ADR-0079: AxoFlow clicks Submit once after the gate, and records `submitting` first

Status: Accepted (2026-12-31)

## Context

[ADR-0078](0078-delegated-submit-gate.md) added Ask, the snapshot gate and the dry-run check. Blocks stayed on and Submit was never clicked. [ADR-0020](0020-submitting-stage.md) requires `submitting` to be saved before any click that submits. The master switch still ships off.

## Decision

1. **Record before the click.** On a confirmed Ask, with master on and account `on`, and after the gate passes, `start_submitting` is saved (`ready` → `submitting`, maybe submitted) before any lift or click. A failed write lifts nothing and clicks nothing.
2. **One click, 30-second lift.** The click lives in `apps/worker/src/submit.ts`. `choose.ts` still never clicks Submit. Filling code does not import `submit.ts` or `hands.ts`. The lift uses take-over's send table for this browser only, and ends by 30 seconds unless finish-by-hand needs the person's lease. There is one agent click and no retry.
3. **Finish by hand.** If the page asks for a code or shows a CAPTCHA after the click, the browser stays open, the person can finish by hand, and the agent does not click again or type the code. A code moves the job to `waiting_code`.
4. **Not sent.** If `start_submitting` is saved and the worker proves nothing left the browser, the job goes to `needs_you`, stays maybe submitted, Ask is not offered again, and the person may still take the form over.
5. **Outcome wording.** If a send left or the outcome is unknown, the Live tab asks **"Did the application go through?"**. Fill again and a second Ask are refused while that question is open. The stage stays maybe submitted until Outlook confirms. This job does not read Outlook.
6. **Master stays off.** Landing this job does not turn `AXOFLOW_DELEGATED_SUBMIT_MASTER` on. Tests use loopback fixtures only.

## Consequences

A real click still needs Gourav's separate approval to turn the master switch on. Take-over remains the person submit path. Outlook confirmation is a later job.
