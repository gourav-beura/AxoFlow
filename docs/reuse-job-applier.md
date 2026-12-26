# Reusing Job-Applier

An earlier project for automated job applications. Read on 2026-12-21; none of it has been run here.

## Take

| What | From |
|---|---|
| Attach to a running browser, retry, reconnect | `worker/browser.mjs` |
| Screenshot check before every submit | `worker/gate.mjs`, `worker/vision-blocker.mjs` |
| Form filling per platform | `worker/engine.mjs`, `form-helpers.mjs`, `form-recipe.mjs`, `field-router.mjs` |
| CAPTCHA handoff, emailed verification codes | `worker/captcha.mjs`, `worker/outlook-codes.mjs` |
| Job feeds | `worker/ats-feeds.mjs` |
| Screenshot and audit views | `components/ApplicationList.tsx` |

## Leave behind

- The loop where an agent patches the engine and commits on its own.
- The two-lane supervisor: the worker holds its own fills, up to five at once ([ADR-0062](adr/0062-live-filling.md)).
- The instruction in `worker/llm-answer.mjs` to claim experience and invent examples.

## Work needed

- Move applicant details and visa rules out of the code into a profile in Postgres.
- It stores data in SQLite. At first, pass one job from Postgres to the worker and copy the result back.
- It calls the Claude Code CLI for screenshots and answers. Keep that on the host or switch to Hermes' model.
- Review saved answers before importing any.
