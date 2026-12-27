# Apply worker

The program that fills employers' forms in plain Chromium ([ADR-0062](../../docs/adr/0062-live-filling.md)). It has one platform, Greenhouse, types only the values the backend gives it, and cannot submit. It runs in a container of its own on cephi-server (`deploy/worker.Dockerfile`), where the backend calls its HTTP API on `127.0.0.1:8161` with a token. It never calls the backend.

- `src/server.ts` is the API, `src/fills.ts` holds up to five fills, `src/fill.ts` is one fill (its browser, its blocks and its states), `src/page.ts` reads the form and types into it, `src/browser.ts` and `src/display.ts` start Chromium on a virtual screen, `src/hosts.ts` is the host lists, `src/walls.ts` checks both walls, and `src/main.ts` is the only reader of the environment.
- A browser API that sends without passing the request check is switched off in `SWITCHES` (`src/browser.ts`) and tried in `test/escapes.test.mjs`. When `playwright-core` changes, copy its disabled features into that list (a test compares them) and look for new ways to send.
- Nothing clicks a button or presses Enter. Keep it so: a test reads the source.
- A block must be on before a new window or frame can run script, so put it on the whole browser (`src/gate.ts`) or in the browser's switches, not on a page after it appears. A new window is held before it runs, and never let go unless a CAPTCHA frame opened it (then it is closed). Add no header or `sandbox` to the employer's page: CAPTCHA frames inherit it.
- Never ask a browser to close. `Launched.close` kills its process group; `browser.close()` alone takes the checks off while the page still runs.
- A test of a block reads what the server received after the browser has gone, and repeats the attack (`test/closing.test.mjs`).
- Keep every block on from before the page opens until the browser closes. No setting turns one off, and no variable widens a host list.
- No answer and no log line holds a typed value or the token.
- Values are data, never code: they are passed to the page as arguments.
- The samples in `samples/` are read by these tests and by `packages/worker-client`'s. Change both sides together.
- Tests use fixture pages on loopback only. No test opens an employer's page. They need the Chromium of the pinned `playwright-core` (`npx playwright-core install chromium-headless-shell`, or `chromium` and `xvfb` on Linux).
- Node runs the TypeScript directly: import with the `.ts` extension, use `import type` for types and avoid syntax Node cannot strip.

## Later parts, not built

Submitting, take-over, CAPTCHA solving, verification codes and other platforms come with their own jobs. Their rules:

- Before a click that submits, wait until the backend confirms `submitting` is saved. Every submit and next click goes through the gate. Dry run unless the job is marked for submission.
- Fill only what the approved brief holds. A field it does not cover sends the job back to the Writer.
- When a form asks for a verification code, keep the tab open and report it; the job moves to `waiting_code`.
- Saved application answers ([ADR-0046](../../docs/adr/0046-application-answers.md); no code follows these rules yet): answered, fill it only when one of the form's options clearly means the saved answer, for the same question and country; declined, choose the form's "prefer not to say" option; anything else, including no entry, no clear match, or a declined question with no such option, stop, and the job goes to `needs_you`. Never infer one answer from another.
- Before porting from Job-Applier, use the `port-from-job-applier` skill.
