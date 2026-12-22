---
name: apply-job
description: Run one tick of the apply loop, filling and submitting approved applications one at a time. Use for the scheduled apply job or when the user asks to apply.
---

# Apply

Status: `board` is built. `step` on the apply queue answers `no_apply_worker` until the apply worker exists, and claims nothing, so no job leaves the queue from this loop yet.

1. `board` for the apply queue. If paused, empty or at the daily cap, reply `[SILENT]`. The daily run takes the whole queue. A wake for a job the user sent takes only that job.
2. Call `step` once per job, by queue or by `job_id`. Read the answer and move on: `no_apply_worker` ends the run for that job, and `paused`, `cap_reached` or `already_claimed` mean it waits. Never call `step` again for the same job in this run.
3. `sync_sheet`.
4. Report what was submitted, with its proof, and what needs the user.

Rules: never fill or submit a form yourself. Never retry a job that may already have been submitted.
