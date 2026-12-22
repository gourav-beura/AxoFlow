# Reference: career-ops

[career-ops](https://github.com/career-ops-hq/career-ops) is an open-source job search tool run through AI coding CLIs, including Hermes. Read on 2026-12-21 at commit `6a45bb6`; none of its code has been run here.

It does **not** submit applications. It finds, scores, tailors and drafts, and the person presses Submit.

## Worth taking

| What | From | Use here |
|---|---|---|
| 208 job source adapters that return one job shape | `providers/` | Ingest |
| Registry of 60,181 company job boards on 29 platforms | `employers/boards/` | Widening the company list |
| Flags hidden text and instruction-like lines in postings | `posting-guard.mjs` | Before any agent reads a posting |
| Checks drafted text against the CV, without a model | `verify-cv-facts.mjs` | Before the Reviewer |
| Heuristic pre-score, without a model | `prescore.mjs` | Adapted: [screening](screening.md) |
| Posting key and repost detection | `url-key.mjs`, `detect-reposts.mjs` | Deduplication |
| Is the posting still open | `check-liveness.mjs` | Before preparing and before applying |
| Sorting employer replies | `reply-watch.mjs` | Tracker |
| Scoring rubric | `modes/_shared.md` | Adapted into the Scout prompt |
| Form answer and follow-up prompts | `modes/apply.md`, `followup.md` | Station prompts, trimmed |

Its Hermes guide puts one evaluation at about 25,000 tokens of instructions, plus CV and posting, so do not copy the scoring prompt whole.

## Not taking

- Its data layer: files are the source of truth there, and Postgres is here.
- Its form filling: an agent drives the browser and stops before Submit. The filler here comes from [Job-Applier](reuse-job-applier.md).
- Its self-updater and web app, which work on its own files.

## How to reuse

The filters, pre-score and Scout rubric are adapted into `packages/pipeline` ([ADR-0009](adr/0009-screening-from-career-ops.md)).

The source adapters run later as a separate process that only returns jobs; the backend saves them ([ADR-0022](adr/0022-job-source-ingest.md)).

For the rest (proposed), the scripts import the project's own helpers and it is not set up as a library, so keep a pinned copy as a git submodule and call into it instead of copying single files. It needs Node 22.19 or later. The fact check reads Markdown, so export the profile to Markdown for it.

## Licenses

Code is MIT: keep the copyright notice with anything copied. The company registry is CC BY 4.0: credit it wherever data from it is shared.
