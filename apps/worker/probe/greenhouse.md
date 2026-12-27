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
