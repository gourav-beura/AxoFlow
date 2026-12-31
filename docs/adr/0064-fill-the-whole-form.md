# ADR-0064: Apply fills the whole form, checks it and says what still needs you

Status: Accepted (2026-12-27). Changed by [ADR-0065](0065-take-over.md): the finished form is held for you, and you can take it over and submit it. Changed by [ADR-0069](0069-fill-missing-answers.md): you can fill the empty text and choice fields on that held form. Changed by [the search-picks ADR](pick-search-results.md): you can pick a search result on that held form. Changed by [ADR-0072](0072-share-live-control.md): after the first read you can take shared control of the live page. Changed by [ADR-0070](0070-location-address-by-code.md): code also places street, a bare address and the postal code, chooses one matching city on a location select or a shown location list, and still keeps street and postal code from the models.

## Context

[ADR-0062](0062-live-filling.md) typed the contact details only. Every menu, file and written question was left for the person. The person wants Apply to fill what can be answered truthfully, to have it checked, and to see the result on the job page. Nothing may be submitted.

## Decision

1. **Code places what is known.** Contact details, location, street, a bare address, the postal code, the résumé file and saved answers are placed by the core (`packages/pipeline/src/formfill.rs`). A native location select chooses the city when exactly one option matches. A location combobox that already shows options chooses that one match, or else searches; if the search finds nothing, the Writer may still answer from the shown options. Models see no street and no postal code. Two answers are AxoFlow's own, with the source `rule`: "How did you hear about this job?" takes the option that means the company's own careers site, and a request to send a newsletter, job alerts, a subscription or marketing takes no. The label must read as that request from its first word. Any other wording, a question about experience, ability or willingness among them, is not answered by rule. A consent, acknowledgement or signature box stays the person's, and so does a required question with nothing to answer it from. An optional question with no saved answer is left empty. "Now or in the future" sponsorship is yes if either saved answer is yes, and no only if both are no.
2. **Models do the rest, and see no contact value, no street, no postal code and no saved answer.** The Reviewer reads the questions and says what each one asks and what the options mean. The Writer answers what is left from the profile and must cite words that the profile holds, or nothing is typed. The Reviewer checks the written texts, and the Approver passes or fails every filled field. A field that fails goes back to the Writer once: there are at most two rounds. A required field that only the person can answer ends the fill without a second round. The Reviewer and Approver are Opus 5.6 and the Writer Sonnet 5.6, at medium effort. A written answer has at most 600 characters, or what the box takes. A cover letter box takes a letter that passed its checks, approved or not, and the fill waits up to 15 minutes for one.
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

Its item 1 (contact details only; menus, files and questions left), item 6 (no database change, no Claude call), the first item of "AxoFlow does not submit" (no click) and, for the one upload above, the second are replaced. The rest stands. AxoFlow still does not submit; you can take over and submit it yourself ([ADR-0065](0065-take-over.md)).

## Consequences

- The form's questions and the profile fields a model may use go to Claude, and the employer's page can see what is typed and receives the résumé file. The line beside Apply says so.
- A required consent box means most such forms end as "Needs you".
- Not verified when this was written: no model call was made with a real key, and apart from the one probe no real employer's form was filled. The upload and search rules are tested on fixture pages.

## Fixes after the first real fill (2026-12-27)

The first fill of a real Greenhouse form filled 8 of 20 fields. The fixes keep every rule above and add these.

- **The job's country answers an authority question that names none** ("in the country where this job is located", or none at all), with the saved answer for that country. The country comes from the job's location (`job_country` in `formfill.rs`), which reads only what it fully understands. Places are parted by "·", ";", "|" or a line break, and each must give the same country. A place is a country, a state or known city, "Town, State", "Town, Country", "State, Country", "Country, State", or a town, state and country. "Remote" and "Hybrid" say nothing about the country. Anything else leaves the job with no country: a dash, "/", "&", "+", "to", "or", a bracket, a town with no state or country ("New York, London"), or two countries. So does a name that may be a second place ("London, New York", "Tbilisi, Georgia", "TX, ON", "Israel, NY", "Perth, WA"), which also leaves a few real towns to the person. "Town, Country" counts only for a city the code knows to be there, so "Boston, USA" is left. The lists of countries, world regions and world cities are written by hand: a second place that is in none of them, written before a state code, is still read as a town. A two-letter code that is also a country's code ("Berlin, DE") is no sign of a country, unless the place's town is one of the saved target locations, saved alone or with that state or country. An H-1B question is left for a job outside the United States. A label that names another country, or "in" any other place, is left.
- **The three voluntary headings** (race and ethnicity, gender and gender identity, veteran status) take the saved answer, by the same option reading as before. Two options that mean the same answer leave the field to the person.
- **The talent community request** "Select 'Yes' to join <this company>'s Talent Community ..." is answered "No" by rule, as a subscription. Another company's name, or a request that is not a subscription, is left.
- **The school** is typed from the first education entry that has one, and the one option with that exact name (letter case and spaces aside) is chosen, whether or not the menu already shows options. Two options with that name, or none, leave the box with the person and say so. A name with commas is matched whole. This needs no network rule: the list is read from the host already allowed, and the probe showed no request was refused. A list's campus names need the list's own spelling, or the box stays with the person. The plan says so with `exact` (`Value::Exact` in `formfill.rs`).
- **The city** is searched as before, with a longer wait for the results (`searchWait`, 5 seconds). When no result matches the city alone, or none comes in time, the city and the region are typed once more and the same match on city, region and country is used. The first comma-separated part may be the city or `City of` that city; when both forms appear, the exact city wins; two equal variants choose nothing. The region is not typed after more than one match or a refused click. Each failure has its own reason on the job page: no match (a list with options of which none passes, or a shown list that says there is no result, such as "No options"; the region is typed after it), more than one match, and no result in time (no option and no such words by the wait's end; the region is typed after it too). A box that says it is open has not answered: the real boxes say so before any result. The probe saw no empty answer, so the words that a real box shows for one are not verified; if they differ, the reason given is no result in time. A result that the page does not let a click reach leaves no reason. A slow result within the wait is chosen. The cause of the first real failure is not known and is not claimed here; the record is [apps/worker/probe/greenhouse.md](../../apps/worker/probe/greenhouse.md).
- **A follow-up box whose condition does not hold** ("If you chose X, Y or Z, please specify") is left empty and reads "Not needed" (`not_needed`). It is decided by code, when the nearest earlier menu that has every named option chose none of them, and it is in neither count. A required box, an earlier field that was not placed by code, or a named option that was chosen, keeps the box counted as left. Once the form is checked, the box stays not needed only while that menu is in the form and passed the check; otherwise it is counted as left, with its planned note replaced.

Limit: a follow-up box is judged when the form is read and again when it is checked, so a box that the earlier field's failure leaves open is counted. A box that became counted is not judged not needed again in the same fill.
