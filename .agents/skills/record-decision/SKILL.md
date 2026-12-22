---
name: record-decision
description: Record a decision or a hard-won fact in this repo. Use when a choice is made about the stack, architecture or rules, or when you learn something the code does not show.
---

# Record a decision or memory

**A decision** (a choice between options that someone could later question):

1. Add `docs/adr/NNNN-short-title.md` with the next number.
2. Include Status (Proposed, Accepted or Superseded), Decision, and Why. Add Consequences if they matter.
3. Mark it Accepted only if the user decided it.
4. To change an accepted decision, write a new ADR and mark the old one Superseded.

**A fact or pitfall:** add one dated bullet to `MEMORIES.md`. Update or delete bullets that have become wrong.

If the decision changes how the system works, update `ARCHITECTURE.md` too. Then run `npm run check`.
