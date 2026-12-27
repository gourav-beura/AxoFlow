# ADR-0064: Apply fills the whole form, checks it and says what still needs you

Status: Accepted (2026-12-27)

## Context

[ADR-0062](0062-live-filling.md) typed the contact details only. Every menu, file and written question was left for the person. The person wants Apply to fill what can be answered truthfully, to have it checked, and to see the result on the job page. Nothing may be submitted.

## Decision

1. **Code places what is known.** Contact details, location, the résumé file and saved answers are placed by the core (`packages/pipeline/src/formfill.rs`). Two answers are AxoFlow's own, with the source `rule`: "How did you hear about this job?" takes the option that means the company's own careers site, and a request to send a newsletter, job alerts, a subscription or marketing takes no. The label must read as that request from its first word. Any other wording, a question about experience, ability or willingness among them, is not answered by rule. A consent, acknowledgement or signature box stays the person's, and so does a required question with nothing to answer it from. An optional question with no saved answer is left empty. "Now or in the future" sponsorship is yes if either saved answer is yes, and no only if both are no.
2. **Models do the rest, and see no contact value and no saved answer.** The Reviewer reads the questions and says what each one asks and what the options mean. The Writer answers what is left from the profile and must cite words that the profile holds, or nothing is typed. The Reviewer checks the written texts, and the Approver passes or fails every filled field. A field that fails goes back to the Writer once: there are at most two rounds. A required field that only the person can answer ends the fill without a second round. The Reviewer and Approver are Opus 5.6 and the Writer Sonnet 5.6, at medium effort. A written answer has at most 600 characters, or what the box takes. A cover letter box takes a letter that passed its checks, approved or not, and the fill waits up to 15 minutes for one.
3. **Money.** The calls share the writing day's limit of 3 US dollars ([ADR-0061](0061-writer-and-reviewer.md)), recorded in `form_calls` (migration 0010). With no key, at the limit or with a call refused, code still fills what it placed, nothing is approved and the page says why.
4. **The verdict** is "Filled and approved" or "Needs you". It is a finished fill: the browser is closed for one that needs you, and the job's stage does not move.
5. **The API returns the typed answers** to the job's own account, on `GET /api/jobs/{id}/fill`, with each field's source, round and reason, and the failed fields on `GET /api/fills`. They stay in the backend's memory, as the fill does.
6. **Apply and Take back are on the job page too**, and the Live tab shows the step, the round, the answers and a picture of the whole form.

## What the worker may now press

The worker had no code that clicks. It now has one file, `apps/worker/src/choose.ts`, and a test reads the source for it. It clicks three targets only: a menu's input (`role=combobox`), an option (`role=option`) inside the list that input names, and a native radio or checkbox or its own label. It never clicks anything that is, holds or sits inside a button, a link or a submit control. A plain menu uses `selectOption` and a file uses `setInputFiles`. It presses no Enter and forces nothing.

A box whose text is not what the worker put there is never overwritten.

## One upload

A Greenhouse form sends the résumé to its own storage as soon as it is attached, before anything is submitted. This is accepted. It is the one exception to ADR-0062's rule that only `GET`, `HEAD` and `OPTIONS` leave the page:

- one host and path, `POST https://grnhse-prod-jben-us-east-1.s3.amazonaws.com/`;
- open from the attaching of the file until that upload ends, or 30 seconds;
- from the main frame only, with the file's own bytes in the body;
- no more requests than the probe saw, which is one.

Both checks apply it (`fill.ts` and `gate.ts`). That host takes no other request. The location search asks `api-geocode-earth-proxy.greenhouse.io/v1/autocomplete`, with `GET` only. The record of the probe is [apps/worker/probe/greenhouse.md](../../apps/worker/probe/greenhouse.md).

## Changes to ADR-0062

Its item 1 (contact details only; menus, files and questions left), item 6 (no database change, no Claude call), the first item of "Nothing can be submitted" (no click) and, for the one upload above, the second are replaced. The rest stands, and nothing still submits.

## Consequences

- The form's questions and the profile fields a model may use go to Claude, and the employer's page can see what is typed and receives the résumé file. The line beside Apply says so.
- A required consent box means most such forms end as "Needs you".
- Not verified when this was written: no model call was made with a real key, and apart from the one probe no real employer's form was filled. The upload and search rules are tested on fixture pages.
