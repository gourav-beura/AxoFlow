# 13. Approve mode and automatic mode, batch approval

**Status:** Accepted, 2026-12-21

## Decision

There are two modes, approve and automatic, and the user picks one for each platform. In approve mode, applications are approved in batches of 10 to 20. Flagged briefs (new answer, review finding, lower score) are reviewed one by one, and wait for the user in both modes.

A platform's approval record counts confirmed submissions with no errors, not clicks on approve, and resets on a send-back or a failed check. The user can edit answers directly; the edit is fact-checked and saved.

## Why

At 50 to 60 a day ([ADR-0012](0012-daily-volume.md)), opening each brief is too slow.

## Consequences

The flags (new answer, review finding, lower score) have to be reliable, because unflagged briefs get less attention.
