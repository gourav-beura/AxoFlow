# Greenhouse probe

- Date: 2026-12-27.
- Job: Braze, "People Data Analyst" (https://job-boards.greenhouse.io/braze/jobs/8400152).
- Form address opened, as the worker builds it: `https://job-boards.greenhouse.io/embed/job_app?for=braze&token=8400152`
- Script: `apps/worker/scripts/probe-form.ts`, run once against the real page (1 load), after a loopback fixture. Chromium 161.0.8219.4 on a virtual screen.
- Put into the page: an invented one-page PDF (`probe-invented.pdf`) and the city "Chicago". Nothing was clicked, Enter was not pressed, no CAPTCHA was touched.

## Which blocks were on

The worker's launch switches, resolver rules, browser-wide gate, page guard and request check were all on, and the browser's wall check passed. **The outer network wall was not**: `deploy/worker-firewall.sh` belongs to the worker's container on cephi-server, and this run was not in it.

## Observed

- The form was read: 21 fields.
- CAPTCHA: reCAPTCHA Enterprise from `www.recaptcha.net`, one frame. No visible, unsolved CAPTCHA after load or at the end.
- Résumé file box: yes. The file was set on it. Its name was not shown on the page afterwards, as expected with the upload aborted.
- Location box: yes. The city was typed. No option appeared, as expected with the search aborted.

## Requests by step

Each line is method, scheme, host, path, resource type, and whether the request was aborted. `xN` means seen N times. A request's step is the one under way when it started.

### load

```
GET https job-boards.greenhouse.io /embed/job_app document sent
GET https job-boards.cdn.greenhouse.io /assets/entry-BQ6Vic_z.css stylesheet sent
GET https job-boards.cdn.greenhouse.io /assets/manifest-cd715820.js script sent
GET https job-boards.cdn.greenhouse.io /assets/entry.client-BGQE84Gj.js script sent
GET https job-boards.cdn.greenhouse.io /assets/vendor-kUahuKZC.js script sent
GET https job-boards.cdn.greenhouse.io /assets/root-CjTorLq8.js script sent
GET https job-boards.cdn.greenhouse.io /assets/embed.job_app-Cw_rsGqh.js script sent
GET https job-boards.cdn.greenhouse.io /assets/vendor-CKKDukwa.css stylesheet sent
GET https recruiting.cdn.greenhouse.io /external_greenhouse_job_boards/logos/000/001/452/original/Braze_Primary_logo_BLACK-(3).png image sent
GET https job-boards.cdn.greenhouse.io /fonts/UntitledSansWeb-Regular.woff font sent
GET https job-boards.cdn.greenhouse.io /fonts/UntitledSansWeb-Bold.woff font sent
GET https job-boards.cdn.greenhouse.io /fonts/UntitledSansWeb-RegularItalic.woff font sent
GET https job-boards.cdn.greenhouse.io /locales/en/job_post.Ra-y6xbf2YboU4ZDdVRIK-YXJu06TL2OHb-TBDzXnWc.json fetch sent
GET https job-boards.cdn.greenhouse.io /locales/en/common.JhgW1MtlxQMWLxqjNtT6nMMubUGRVw8hHuLsUmHD0-8.json fetch sent
GET https click.appcast.io /pixels/greenhouse1-18326.js script ABORTED
GET https www.recaptcha.net /recaptcha/enterprise.js script sent
GET https apis.google.com /js/api.js script ABORTED
GET https accounts.google.com /gsi/client script ABORTED
GET https www.dropbox.com /static/api/2/dropins.js script ABORTED
GET https my.greenhouse.io /users/self fetch ABORTED
GET https boards.greenhouse.io /uncacheable_attributes/presigned_fields fetch sent
POST https c.spl.greenhouse.io /com.snowplowanalytics.snowplow/tp2 fetch ABORTED
GET https www.gstatic.com /recaptcha/releases/HzvUlBBhftrPtgXS-eyBM8Au/recaptcha__en.js script sent x2
GET https www.recaptcha.net /recaptcha/enterprise/anchor document sent
GET https www.gstatic.com /recaptcha/releases/HzvUlBBhftrPtgXS-eyBM8Au/styles__ltr.css stylesheet sent
GET https www.recaptcha.net /recaptcha/enterprise/webworker.js script sent
GET https www.gstatic.com /recaptcha/api2/logo_48.png image sent
GET https fonts.gstatic.com /s/roboto/v48/KFO7CnqEu92Fr1ME7kSn66aGLdTylUAMa3yUBA.woff2 font sent
GET https www.gstatic.com /recaptcha/releases/HzvUlBBhftrPtgXS-eyBM8Au/recaptcha__en.js other sent
```

### attach

```
POST https grnhse-prod-jben-us-east-1.s3.amazonaws.com / xhr ABORTED
```

### type location

```
GET https my.greenhouse.io /users/self fetch ABORTED
GET https api-geocode-earth-proxy.greenhouse.io /v1/autocomplete fetch ABORTED x2
```

## The two narrow exceptions

**Upload: fits, with one thing the spec does not say.**
- The rule would be: host `grnhse-prod-jben-us-east-1.s3.amazonaws.com`, path `/` exactly, POST only, at most 1 request.
- The host is not on the worker's list, so it does not resolve today. The exception has to make it resolve. Adding it to `allowed` as the list works now would also permit GET, HEAD and OPTIONS to it at any time, which is wider than "POST only". The implementation has to prevent that.
- The path is `/`, so the path does not narrow anything within that host. The file-bytes condition and the time window do the narrowing.
- The signed fields for the upload come from a GET to `boards.greenhouse.io/uncacheable_attributes/presigned_fields` at load, which is already allowed.

**Location search: fits.**
- The search is a GET to `api-geocode-earth-proxy.greenhouse.io`, path `/v1/autocomplete`, so the host can be added for GET only. It is not on the list today.

**Other aborted requests** need no exception to read the form, attach the file or type the city: `click.appcast.io`, `apis.google.com`, `accounts.google.com`, `www.dropbox.com`, `my.greenhouse.io/users/self` and a POST to `c.spl.greenhouse.io` (Snowplow). They stay blocked.

## What this run does not show

- Anything that follows a successful upload or search, because both were aborted. Choosing a location result was not tried, since nothing is clicked.
- Whether the upload's body holds the file's bytes (no body is recorded) or which frame sent it.
- CORS preflight (`OPTIONS`) requests, which the recording does not list.
- What the page guard stops inside the page before it becomes a request: `sendBeacon`, form submission and the page's own workers. `data:` addresses are not listed either.

# Second probe: the city and school boxes

- Date: 2026-12-27. Same job and form address as above.
- Script: `apps/worker/scripts/probe-form.ts`, rewritten for this run. It no longer attaches a file, and it switches off the worker's reading of menus, which clicks each one. Tried on a loopback fixture, then run against the real page: **1 load** of the 2 approved. The second load was for a school request that had been aborted, and none was.
- Put into the page: "Chicago" in the city box and "University of Michigan" in the school box, one character at a time with the worker's delay. Nothing was clicked, Enter was not pressed, nothing was attached or submitted, no CAPTCHA was touched.
- Blocks: as in the first probe, the worker's own were on and the outer network wall (`deploy/worker-firewall.sh`) was not. No rule was added or changed. Chromium 161.0.8219.4 on a virtual screen.
- The form had 21 fields, one CAPTCHA frame and no visible CAPTCHA.

## Requests

Method, scheme, host, path, resource type, sent or aborted, status and the time it took, and the time from the start of the step. No query, header or body was recorded.

A preflight shown as `204` here was answered by Playwright inside the browser: on the loopback fixture the server never received it. So it says nothing about what the real host would answer.

### Load

```
GET https job-boards.greenhouse.io /embed/job_app document sent, 200 after 240 ms, at 9 ms
GET https job-boards.cdn.greenhouse.io /assets/entry-BQ6Vic_z.css stylesheet sent, 200 after 99 ms, at 254 ms
GET https job-boards.cdn.greenhouse.io /assets/vendor-CKKDukwa.css stylesheet sent, 200 after 100 ms, at 255 ms
GET https recruiting.cdn.greenhouse.io /external_greenhouse_job_boards/logos/000/001/452/original/Braze_Primary_logo_BLACK-(3).png image sent, 200 after 97 ms, at 256 ms
GET https job-boards.cdn.greenhouse.io /assets/manifest-cd715820.js script sent, 200 after 88 ms, at 257 ms
GET https job-boards.cdn.greenhouse.io /assets/entry.client-BGQE84Gj.js script sent, 200 after 118 ms, at 257 ms
GET https job-boards.cdn.greenhouse.io /assets/vendor-kUahuKZC.js script sent, 200 after 122 ms, at 257 ms
GET https job-boards.cdn.greenhouse.io /assets/root-CjTorLq8.js script sent, 200 after 88 ms, at 258 ms
GET https job-boards.cdn.greenhouse.io /assets/embed.job_app-Cw_rsGqh.js script sent, 200 after 86 ms, at 259 ms
GET https job-boards.cdn.greenhouse.io /fonts/UntitledSansWeb-Regular.woff font sent, 200 after 22 ms, at 373 ms
GET https job-boards.cdn.greenhouse.io /fonts/UntitledSansWeb-Bold.woff font sent, 200 after 22 ms, at 374 ms
GET https job-boards.cdn.greenhouse.io /fonts/UntitledSansWeb-RegularItalic.woff font sent, 200 after 22 ms, at 374 ms
GET https job-boards.cdn.greenhouse.io /locales/en/job_post.Ra-y6xbf2YboU4ZDdVRIK-YXJu06TL2OHb-TBDzXnWc.json fetch sent, 200 after 15 ms, at 411 ms
GET https job-boards.cdn.greenhouse.io /locales/en/common.JhgW1MtlxQMWLxqjNtT6nMMubUGRVw8hHuLsUmHD0-8.json fetch sent, 200 after 8 ms, at 434 ms
GET https click.appcast.io /pixels/greenhouse1-18326.js script ABORTED, no status, at 451 ms
GET https www.recaptcha.net /recaptcha/enterprise.js script sent, 200 after 127 ms, at 457 ms
GET https www.dropbox.com /static/api/2/dropins.js script ABORTED, no status, at 488 ms
GET https my.greenhouse.io /users/self fetch ABORTED, no status, at 489 ms
GET https boards.greenhouse.io /uncacheable_attributes/presigned_fields fetch sent, 200 after 121 ms, at 489 ms
OPTIONS https c.spl.greenhouse.io /com.snowplowanalytics.snowplow/tp2 preflight sent, 204 after 1 ms, at 489 ms
POST https c.spl.greenhouse.io /com.snowplowanalytics.snowplow/tp2 fetch ABORTED, no status, at 490 ms
GET https apis.google.com /js/api.js script ABORTED, no status, at 508 ms
GET https accounts.google.com /gsi/client script ABORTED, no status, at 509 ms
GET https www.gstatic.com /recaptcha/releases/HzvUlBBhftrPtgXS-eyBM8Au/recaptcha__en.js script sent, 200 after 155 ms, at 584 ms
GET https www.recaptcha.net /recaptcha/enterprise/anchor document sent, 200 after 374 ms, at 758 ms
GET https www.gstatic.com /recaptcha/releases/HzvUlBBhftrPtgXS-eyBM8Au/styles__ltr.css stylesheet sent, 200 after 56 ms, at 1140 ms
GET https www.gstatic.com /recaptcha/releases/HzvUlBBhftrPtgXS-eyBM8Au/recaptcha__en.js script sent, 200 after 124 ms, at 1140 ms
GET https www.recaptcha.net /recaptcha/enterprise/webworker.js script sent, 200 after 45 ms, at 1285 ms
GET https www.gstatic.com /recaptcha/api2/logo_48.png image sent, 200 after 15 ms, at 1294 ms
GET https fonts.gstatic.com /s/roboto/v48/KFO7CnqEu92Fr1ME7kSn66aGLdTylUAMa3yUBA.woff2 font sent, 200 after 142 ms, at 1295 ms
GET https www.gstatic.com /recaptcha/releases/HzvUlBBhftrPtgXS-eyBM8Au/recaptcha__en.js other sent, 200 after 55 ms, at 1331 ms
```

### Typing the city

```
GET https my.greenhouse.io /users/self fetch ABORTED, no status, at 37 ms
GET https api-geocode-earth-proxy.greenhouse.io /v1/autocomplete fetch sent, 200 after 121 ms, at 635 ms
```

### Typing the school

```
GET https boards.greenhouse.io /v1/boards/braze/education/schools fetch sent, 200 after 96 ms, at 14 ms
GET https boards.greenhouse.io /v1/boards/braze/education/schools fetch sent, 200 after 93 ms, at 1329 ms
```

## Shown

Both boxes are menus (`role="combobox"`), were empty before, could be typed into without a click, and then said they were open and named their list.

**City:** 10 options, 436 ms after the last character, with no change after that.

```
Chicago, Illinois, United States
City of Chicago, Illinois, United States
North Chicago, Illinois, United States
Chicago Heights, Illinois, United States
East Chicago, Indiana, United States
West Chicago, Illinois, United States
Chicago Ridge, Illinois, United States
South Chicago Heights, Illinois, United States
New Chicago, Indiana, United States
Case Chicago, Ravenna, Italy
```

**School:** 3 options, 354 ms after the last character, with no change after that.

```
University of Michigan - Ann Arbor
University of Michigan - Dearborn
University of Michigan - Flint
```

## Causes

**City: not established.** Nothing tried here fails. The search is one `GET`, already let through, with no preflight; it answered in 121 ms; the list was there well within the worker's 2 s (`menuWait`); and the worker's match (`isPlace` in `src/choose.ts`, with the groups from `location` in `packages/pipeline/src/formfill.rs`) would accept exactly one of these, "Chicago, Illinois, United States". The server's outer wall drops only private, tailnet and server addresses, so it should not stop this host (read from the script, not tried).

What remains possible, none of it observed:

- The search is for the city's name alone and shows 10 results, so the person's city may not be among them, or may be written another way (the first part must equal the city exactly).
- Two results may pass the match.
- The results may have taken more than 2 s in that fill.
- Something that only happens with a click: the worker clicks the box before typing and then clicks the result, and this probe did neither.

The worker gives the same reason, "No search result is your city, region and country", for all of these. No loopback test can reproduce a cause that is not known.

**School: no rule types it.** This comes from the code, and the probe shows that nothing else is in the way. `decide_one` has no rule for a school, so the worker is never told to type one: a menu with no options on opening is left to the person, and one with some goes to the model, which can only pick among those. Which of the two happened in the first fill was not observed, since opening a menu takes a click. The list comes from `boards.greenhouse.io`, which is already allowed, with no preflight, and it answered in under 100 ms. It showed only names that hold the typed text.

## What fix fits

- **School:** a code rule that gives the school box a search with the school's name and a whole-name match. No network rule has to change. The typed name goes to `boards.greenhouse.io`. **The list names campuses**, so with a whole-name match "University of Michigan" chooses nothing: the profile has to hold the list's own spelling, such as "University of Michigan - Ann Arbor", or the box stays with the person.
- **City:** there is no fix for a known cause. A separate reason for no result, two results and a slow search would show which it is at the next fill. Typing the region with the city might bring the right result into the 10, but that was not tried.
