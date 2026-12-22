---
name: apply-job
description: Run one tick of the apply loop, filling and submitting approved applications one at a time. Use for the scheduled apply job or when the user asks to apply.
---

# Apply

Status: `board` is built. `step` on the apply queue answers `no_apply_worker` until the apply worker exists, and claims nothing.

1. `board` for the apply queue. If paused, empty or at the daily cap, reply `[SILENT]`. The daily run takes the whole queue. A wake for a job the user sent takes only that job.
2. Take one job at a time and `step` it until it leaves the queue. `waiting_code` needs one more step.
3. `sync_sheet`.
4. Report what was submitted, with its proof, and what needs the user.

Rules: never fill or submit a form yourself. Never retry a job that may already have been submitted.
