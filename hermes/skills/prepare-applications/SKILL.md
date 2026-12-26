---
name: prepare-applications
description: Run one tick of the prepare loop, taking found and shortlisted jobs through scouting, writing and review. Use for the scheduled prepare job or when the user asks to prepare applications.
---

# Prepare

Status: `board` and `step` are built. Jobs you pressed Apply on are worked by the real Writer and Reviewer ([ADR-0061](../../../docs/adr/0061-writer-and-reviewer.md)); other jobs by stand-in stations. `sync_sheet` is not built yet.

1. `board` for the prepare queue. If `pause_all` is true or `waiting` is 0, reply `[SILENT]`. `paused` counts single paused jobs, and the others still run.
2. Call `step` on the prepare queue, and call it again after each `moved` answer. A job is moved until it reaches `awaiting_approval`, `skipped`, `needs_you` or `failed`, and the queue hands out the next one. Stop at the first answer that is not `moved`: `nothing_waiting`, `paused`, `cap_reached` or `claim_lost` end the run, and so do the writing answers `no_profile`, `no_description`, `no_key`, `no_letter`, `limit_reached`, `writing_unavailable`, `try_again` and `store_failed`: each gives the claim back and moves nothing. Do not call `step` by `job_id` for a job that answered `paused` or `already_claimed`; the queue skips it.
3. `sync_sheet`.
4. Report the briefs waiting for approval and anything that needs the user.

Rules: the stage rules decide what comes next, so do not work around a refusal. Do not write or edit answers yourself.
