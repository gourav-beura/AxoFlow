# Pipeline

Stage rules, screening and station prompts. Today only screening exists.

- `src/screen/`: the model-free screen. Hard filters, a pre-score, and the checks on the Scout's verdict.
- `prompts/`: the instructions for each agent station.
- `scripts/try-feed.ts`: runs the screen over a public company feed to show what your criteria keep and drop.
- `criteria.example.json`: an example. Real criteria and profile go in `private/`, never here.

## Rules

- Only stated facts rule a job out. A missing location, date, salary or description never does.
- Every rule returns a reason a person can read.
- A signal with no evidence counts in the job's favor. Pay alone never rejects.
- When you add or change a rule, run `try-feed.ts` on two or three real feeds, read what it drops, and add a test for anything it got wrong. Note surprises in `MEMORIES.md`.
- TypeScript runs directly in Node, with no build step: import with the `.ts` extension, use `import type` for types and avoid syntax Node cannot strip (enums, namespaces). Nothing type-checks it yet.
- Do not add a dependency without asking.
- Logic adapted from career-ops keeps its notice in `THIRD_PARTY_NOTICES.md`.
