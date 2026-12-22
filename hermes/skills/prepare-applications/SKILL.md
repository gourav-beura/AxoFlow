---
name: prepare-applications
description: Run one tick of the prepare loop, taking found and shortlisted jobs through scouting, writing and review. Use for the scheduled prepare job or when the user asks to prepare applications.
---

# Prepare

Status: `board` and `step` are built, with stand-in stations. `sync_sheet` is not built yet.

1. `board` for the prepare queue. If paused or empty, reply `[SILENT]`.
2. `step` each job until it is `awaiting_approval`, `skipped`, `needs_you` or `failed`.
3. `sync_sheet`.
4. Report the briefs waiting for approval and anything that needs the user.

Rules: the stage rules decide what comes next, so do not work around a refusal. Do not write or edit answers yourself.
