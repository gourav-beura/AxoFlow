# Job posting sources

Pulled from the earlier Job-Applier project on 2026-12-21. Reference only: no code was copied.

## 1. Company job feeds (use first)

Public JSON feeds, one per company board. No key or login.

| Platform | Request | Posting date field | Checked 2026-12-21 |
|---|---|---|---|
| Greenhouse | `GET https://boards-api.greenhouse.io/v1/boards/{token}/jobs` | `first_published` | stripe: 732 postings |
| Lever | `GET https://api.lever.co/v0/postings/{company}?mode=json` | `createdAt` (epoch ms) | palantir: 315 postings |
| Ashby | `GET https://api.ashbyhq.com/posting-api/job-board/{org}` | `publishedAt` | linear: 33 postings |
| Workday | `POST https://{host}/wday/cxs/{tenant}/{site}/jobs` | `postedOn` (words, e.g. "Posted 7 Days Ago") | genpact: first page of 20 |

- The Workday request is the one its own career sites make, not a documented public API, so it may change. It returns 20 postings per page. The reader reads pages until a short one, or the first page's total, and stops at 100 pages (2,000 postings), saying so when it does.
- Workday's `postedOn` is read as "Posted Today", "Posted Yesterday", "Posted N Days Ago" for any whole N, and "Posted N+ Days Ago" (counted as N). Any other wording gives no date. A location such as "3 Locations" says only how many, so it counts as not stated.
- `GET https://{host}/wday/cxs/{tenant}/{site}{externalPath}` gives one job's details: `jobPostingInfo.location`, `additionalLocations` (a list of texts) and `jobDescription` (HTML). Checked 2026-12-24 on one job. A reply over 1 MiB is a failed read, and a description is kept to 200,000 characters and the places to 500 each and 20,000 together. The reader asks for it only for a posting the caller wants, and otherwise takes the place in the link when the list states none ([ADR-0052](adr/0052-places-in-locations.md)).
- Ashby: `location` with `address.postalAddress` (`addressRegion`, `addressCountry`), `secondaryLocations` (each a `location` and an `address`, which Ashby's documentation shows without the `postalAddress` wrapper) and `workplaceType`. `isRemote` is not used, because it is true for hybrid jobs too. Lever: `categories.location`, `categories.allLocations`, `country` (two letters, for the main location only) and `workplaceType`. Fields checked 2026-12-25 on one board of each ([ADR-0053](adr/0053-places-the-boards-state.md)). Places are cut to 500 characters each and 20,000 together.
- A board can answer with an empty list (Lever `spotify` did), so an empty result does not always mean an error.
- Company names: Greenhouse's job may carry `company_name`, which the reader keeps as the sent name when it is plain text of 1 to 200 characters, with no link, email address, phone number, placeholder or hidden character (a one-word brand written like a domain, such as `Booking.com`, is kept) ([ADR-0064](adr/0064-readable-company-names.md)). Lever and Ashby send none in what the reader reads, and Workday's name is not used. The stored company stays the board's web name.

## 2. Company list

[`job-boards.csv`](../packages/db/seed/job-boards.csv) has 1,081 boards: 490 Greenhouse, 227 Lever, 198 Ashby and 166 Workday.

Apart from the four examples above, these boards have not been re-checked, so some may be empty or gone.

The backend reads these boards three times a day ([ADR-0051](adr/0051-job-ingest.md)). A board written again in another letter case is read once, so the list holds 1,068 boards.

## 3. Google search across 36 platforms

The old web app runs one Google query per platform through [Serper.dev](https://serper.dev) (needs `SERPER_API_KEY`; the old README lists 2,500 free searches, then paid). This is how new companies get found.

AxoFlow searches only the application-system platforms, the rows from Greenhouse to CareerPuck, once a day ([ADR-0022](adr/0022-job-source-ingest.md)). The other rows are kept for reference.

| Platform | Query fragment |
|---|---|
| Greenhouse | `site:greenhouse.io` |
| Lever | `site:lever.co` |
| Ashby | `site:ashbyhq.com` |
| Workday | `site:myworkdayjobs.com` |
| Workable | `site:jobs.workable.com` |
| SmartRecruiters | `site:jobs.smartrecruiters.com` |
| Oracle Cloud | `site:oraclecloud.com` |
| iCIMS | `site:icims.com` |
| Jobvite | `site:jobvite.com` |
| JazzHR | `site:applytojob.com` |
| ADP | `(site:workforcenow.adp.com OR site:myjobs.adp.com)` |
| Rippling | `(site:rippling.com OR site:rippling-ats.com)` |
| Paylocity | `site:recruiting.paylocity.com` |
| Teamtailor | `site:teamtailor.com` |
| Recruitee | `site:recruitee.com` |
| Pinpoint | `site:pinpointhq.com` |
| Gusto | `site:jobs.gusto.com` |
| Keka | `site:keka.com` |
| Gem | `site:gem.com` |
| Dover | `site:dover.io` |
| Trakstar | `site:trakstar.com` |
| Cats | `site:catsone.com` |
| Homerun | `site:homerun.co` |
| Factorial | `site:factorialhr.com` |
| TriNet Hire | `site:trinethire.com` |
| TalentReef | `site:jobappnetwork.com` |
| CareerPuck | `site:careerpuck.com` |
| LinkedIn | `site:linkedin.com/jobs/view` |
| Glassdoor | `site:glassdoor.com/job-listing/` |
| Builtin | `site:builtin.com/job/` |
| Wellfound | `site:wellfound.com` |
| Y Combinator | `site:workatastartup.com` |
| Remotive | `site:remotive.com` |
| Remote Rocketship | `site:remoterocketship.com` |
| Careers pages | `(site:careers.* OR site:*/careers/* OR site:*/career/*)` |
| Openings pages | `(site:*/employment/* OR site:*/opportunities/* OR site:*/openings/* OR site:*/join-us/* OR site:*/work-with-us/*)` |

## 4. JobSpy (scraper)

`python-jobspy` searches Indeed, LinkedIn, ZipRecruiter, Google and Glassdoor. It scrapes rather than using a public feed, and the old code calls it ban-prone. Consider leaving it off, and using job alert emails for LinkedIn instead.

## 5. Visa sponsorship data

In `ai-job-agent/discovery/data/`:

- `h1b_sponsors.csv`: 192 companies.
- `everify_employers.csv`: header only, no companies, so the old E-Verify filter could not confirm anyone.

## Lessons carried over from the old code

- Google's date filter reflects when Google crawled a page, not when the job was posted. Filter on the feed's posting date instead.
- One job often appears under several URLs (`/apply` suffixes, Workday locale or city segments). Deduplicate on platform, company and requisition ID.

## Where this came from

| Topic | File in `Job-Applier` |
|---|---|
| Platform queries | `lib/platforms.ts`, `lib/search.ts` |
| Company feeds | `worker/ats-feeds.mjs`, `ai-job-agent/discovery/ats_feed.py` |
| JobSpy | `ai-job-agent/discovery/job_discovery.py` |
| Seed companies and title filters | `ai-job-agent/discovery/config/search_config.json` |

## career-ops

[career-ops](reference-career-ops.md) has 208 source adapters and a registry of 60,181 company boards, far wider than the list here. Ingest starts with the 1,081 boards in `job-boards.csv` ([ADR-0023](adr/0023-starting-boards-and-run-times.md)); use the registry to widen it later. The adapters come later, as a separate process that returns jobs for the backend to save ([ADR-0022](adr/0022-job-source-ingest.md)).

## LinkedIn

LinkedIn is a minor source at most. Postings may turn up through the Google search above, and those jobs are guided, because applying needs your account. Nothing here logs into LinkedIn or drives it ([ADR-0011](adr/0011-outreach-drafts.md)). Direct scraping through `python-jobspy` is not planned.
