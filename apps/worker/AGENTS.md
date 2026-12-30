# Apply worker

The program that fills employers' forms in plain Chromium ([ADR-0062](../../docs/adr/0062-live-filling.md)). It has one platform, Greenhouse, fills only the values the backend gives it, and cannot submit by itself ([ADR-0064](../../docs/adr/0064-fill-the-whole-form.md)). A person can take a fill over and submit it ([ADR-0065](../../docs/adr/0065-take-over.md)). It runs in a container of its own on cephi-server (`deploy/worker.Dockerfile`), where the backend calls its HTTP API on `127.0.0.1:8161` with a token. It never calls the backend.

- `src/server.ts` is the API, `src/fills.ts` holds up to five fills, `src/fill.ts` is one fill (its browser, its blocks and its states), `src/page.ts` reads the form, `src/choose.ts` is the only code that clicks, selects or attaches a file, `src/browser.ts` and `src/display.ts` start Chromium on a virtual screen, `src/hosts.ts` is the host lists, `src/walls.ts` checks both walls, and `src/main.ts` is the only reader of the environment.
- A browser API that sends without passing the request check is switched off in `SWITCHES` (`src/browser.ts`) and tried in `test/escapes.test.mjs`. When `playwright-core` changes, copy its disabled features into that list (a test compares them) and look for new ways to send.
- Only three things are clicked: a menu's input, an option of the list that input names, and a radio button or checkbox or its label, never one that is, holds or is inside a button or link. All of it is in `src/choose.ts`. Nothing presses Enter or forces a click. A test reads the source.
- The only posts beside a CAPTCHA's are the upload of the attached file (`UploadWindow` in `src/hosts.ts`), and both checks apply it. A host of a narrow rule is on no list, and both checks refuse everything else to it.
- A search box takes one result that passes its test. When none does, the city's `retry` text (the city and the region) is typed once. A search that chooses nothing leaves its field with the reason it gave: `no_match` (a list with options of which none passes, or a shown list that says there is no result, such as "No options"), `several_matches`, or `no_result_in_time` (no option and no such words at the wait's end; a box that is only open has not answered); a result that cannot be clicked leaves no note. An option that was drawn again or moved after the list was read is not clicked: the list is read again, within the wait, in a search and in a menu. An `exact` value (a school) is typed and chooses the one option whose whole text is the name: `school` when none has it, `school_several` when two do, `no_result_in_time` as above.
- A fill planned with `hold` reads the form again after filling and waits in `filled` for another plan or `finish`. A box that holds text the worker did not put there is never overwritten.
- A held finished fill that is not taken over accepts the person's answers (`PUT /fills/{id}/answers`), fills only those keys, rereads, and returns to `done`. Take-over and that person fill cannot both enter: the fill leaves `done` before the first await. While that fill is running, take-over answers 409 `busy`. Search values are refused in this job. The body is at most 256 KiB.
- `probe/greenhouse.md` is what one real form asked for, and the two narrow rules come from it. `scripts/probe-form.ts` made it. Do not run it again without the owner's yes.
- A block must be on before a new window or frame can run script, so put it on the whole browser (`src/gate.ts`) or in the browser's switches, not on a page after it appears. A new window is held before it runs, and never let go unless a CAPTCHA frame opened it (then it is closed). Add no header or `sandbox` to the employer's page: CAPTCHA frames inherit it.
- Never ask a browser to close. `Launched.close` kills its process group; `browser.close()` alone takes the checks off while the page still runs.
- A test of a block reads what the server received after the browser has gone, and repeats the attack (`test/closing.test.mjs`).
- Keep every block on from before the page opens until the browser closes. The one exception is `Lift` (`src/hosts.ts`), for a browser a person took over, while their page renews it. No setting turns a block off, and no variable widens a host list.
- `src/hands.ts` is the only code that forwards a person's input, and only `src/server.ts` imports it. Nothing it is given is logged. `test/takeover.test.mjs` reads the source for this.
- No log line holds a typed value or the token. A report holds the fields and their options, and no value.
- Values are data, never code: they are passed to the page as arguments.
- The samples in `samples/` are read by these tests and by `packages/worker-client`'s. Change both sides together.
- Tests use fixture pages on loopback only. No test opens an employer's page. They need the Chromium of the pinned `playwright-core` (`npx playwright-core install chromium-headless-shell`, or `chromium` and `xvfb` on Linux).
- Node runs the TypeScript directly: import with the `.ts` extension, use `import type` for types and avoid syntax Node cannot strip.

## Later parts, not built

Submitting by AxoFlow, CAPTCHA solving, verification codes and other platforms come with their own jobs. Their rules:

- Before a click that submits, wait until the backend confirms `submitting` is saved. Every submit and next click goes through the gate. Dry run unless the job is marked for submission.
- Fill only what the approved brief holds. A field it does not cover sends the job back to the Writer.
- When a form asks for a verification code, keep the tab open and report it; the job moves to `waiting_code`.
- Saved application answers ([ADR-0046](../../docs/adr/0046-application-answers.md)), which the core applies for the backend: answered, fill it only when one of the form's options clearly means the saved answer, for the same question and country; declined, choose the form's "prefer not to say" option; anything else, including no entry, no clear match, or a declined question with no such option, stop, and the job goes to `needs_you`. Never infer one answer from another.
- Before porting from Job-Applier, use the `port-from-job-applier` skill.
