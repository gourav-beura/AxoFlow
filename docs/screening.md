# Screening

Most postings are plainly wrong for you, so rules drop them before any model reads one. What is left is scored by the Scout. The rules are in Rust, in the crate `axoflow-pipeline` under [`packages/pipeline`](../packages/pipeline/AGENTS.md). They are the same rules that were TypeScript before, with the same test cases. `npm run check` runs the Rust checks too (fmt, clippy and tests), so Cargo is needed for the gate as well as for the script.

```
posting ─▶ hard filters ─▶ pre-score ─▶ Scout (model) ─▶ shortlist / ask you / skip
```

The backend's pull uses the hard filters only, per candidate, with criteria built from the application answers ([ADR-0051](adr/0051-job-ingest.md)). A posting needs one of the saved job titles as whole words. Company exclusions compare letters and digits only. A posting 30 days old or older is dropped, and one with no date is kept. A refusal to sponsor drops it only when every country with a sponsorship answer needs sponsorship. Skills drop nothing and there is no pre-score or Scout. A posting that matches nobody is counted and not saved. The jobs it saves are then scored by Claude for ordering only ([ADR-0058](adr/0058-match-scores.md)); that score drops and moves nothing, and is not the Scout below.

## 1. Hard filters

Each returns the reason it dropped a job.

| Filter | Drops a job when |
|---|---|
| Company | It is on your exclude list |
| Title | It has an excluded word, or none of the wanted words |
| Location | It is blocked, or not in your allowed list (always-allow wins over block) |
| Age | It was posted before your limit |
| Sponsorship | You need it and the posting refuses it |
| Experience | It requires more years than your limit |

A location can name several places, parted by ` · `, `;`, `|` or line breaks. Each is judged alone, and the job passes when one is allowed and not blocked. Places are compared without letter case, accents or punctuation ([ADR-0052](adr/0052-places-in-locations.md)):

| Saved place | Matches |
|---|---|
| City and state: "Santa Clara, CA" | The city with the state as code or name, in any order. Also the city alone, beside only its country or: remote, hybrid, office, hq, city, area, greater, metro. An excluded place needs the state |
| "New York", with or without the country | Its words, and "NYC". The city is meant, so not "Buffalo, NY" |
| A state: "Texas", "TX" | Any place in that state |
| A country: "United States", "USA", "US", or "Canada" | Any of its names, and any place in one of its states or provinces |
| "Remote, United States" | A place that says remote and is in that country |
| Anything else: "Berlin", "Remote" | Its words |

A state or province and a country are read from a place's own words only. For that, one place is read as several where "or", "and", "/", "&" or "+" join them ("San Francisco, CA or Vancouver, BC"), and where a list by punctuation starts the next one ("San Francisco, CA, Vancouver, BC", "US-CA-Santa-Clara, US-TX-Austin"). A part joined by a sign that names no state or country goes with the next one ("Dallas/Fort Worth, TX").

- A state code counts only in capitals. As the first word of the whole place, with no country named, a code that is also a country's code is that country ("IN-Bangalore"), unless the saved city confirms the state ("CA-San-Diego"). After "or", "and", "/", "&", "+" or a list comma it is the state ("Remote in NY or CA").
- "CA" is Canada beside a province's code ("Richmond, BC, CA"), after Canada's name, before a province's name ("CA-Ontario-Toronto"), or after a town and its province ("Toronto, Ontario, CA"). The United States or a five-digit postal code in the place makes it California, so "Greater Ontario, CA" and "Ontario, CA 91761" are California.
- A state's code set apart by punctuation decides over a state's name, which is then a town ("Kansas City, MO"). A name before "City" is a town, except the few the rules know, such as "Oklahoma City" and "NYC". "Baja California" and "La Canada" are not in California or Canada.
- Saved words that stand in a place as written match it, unless they would mean another country there: "Ontario, CA" is not in "Toronto, Ontario, CA".
- "DC" drops only the name "Washington": "Remote - CA, DC, NY, WA" is in Washington State.
- Of state names in two countries with neither country named, the last counts: "Ontario, California" is in California.

Only the first 20,000 characters of a location, and the first 500 of each place, are read.

Before these rules read an Ashby or Lever job, its reader completes each place from what the board states ([ADR-0053](adr/0053-places-the-boards-state.md)). A single place in the United States or Canada that names no state or country gets the state's code, or else the country: "San Francisco" becomes "San Francisco, CA", and "Remote" becomes "Remote, United States". A job the board marks as remote gets " (Remote)" on each place that does not say it, so a saved "Remote" matches it and an excluded "Remote" drops it.

### Known limits

- A province's name can be lost when a United States place follows it in the same comma list.
- "San Francisco, CA, New York" is not found by "NY" or "New York, NY".
- "CA" is not read as California in "Remote - CA, WA, BC".
- "Cambridge or London, UK" matches a saved "Cambridge, MA". This is kept: the same rule finds "San Francisco or Seattle" for "Seattle, WA".
- A list of bare cities, such as "San Francisco, Seattle, New York", is not found by a saved "Seattle, WA". Saving "Seattle" too finds it, and any other place of that name.
- "Not remote" counts as remote.

Words match whole words only, so "AI" does not match "maintain", and `engineer*` also matches "engineering". A missing or placeholder location, date, salary or description never drops a job.

Each stop names its rule (company, title, location, age, sponsorship, experience, pre-score or Scout), and the job keeps that rule until it is restored. A restored job is screened with the rules it was restored past left out, so the same rule does not stop it again; the other rules still apply ([ADR-0033](adr/0033-postgres-adapter-and-stage-rules.md)).

## 2. Pre-score

Four signals from 1 to 5, weighted: title 35%, skills 35%, experience 10%, pay 20%. A signal with no evidence scores 4, so a posting is never dropped for what it leaves out. The default threshold is 3.0.

Two rules hold at any threshold: a job is only dropped when at least one signal with evidence counts against it, and pay alone never drops one.

## 3. Scout

A model scores five dimensions (CV match, direction, pay, culture, red flags) and gives one overall score from 1 to 5, using [the Scout prompt](../packages/pipeline/prompts/scout.md). Code checks the reply and applies the bands:

| Score | Action |
|---|---|
| 4.0 and above | Shortlist, unless the evidence is thin, then ask you |
| 3.0 to 3.9 | Ask you |
| Below 3.0, or any hard stop | Skip |

A link you send is never skipped silently: it is shortlisted, or comes back to you if it hits a hard stop.

## Using it

```bash
node packages/pipeline/scripts/try-feed.ts greenhouse stripe
node packages/pipeline/scripts/try-feed.ts ashby linear private/criteria.json
node packages/pipeline/scripts/try-feed.ts workday acme.wd5.myworkdayjobs.com/Careers private/criteria.json
```

The first form uses the example criteria. Copy `packages/pipeline/criteria.example.json` to `private/criteria.json` and edit it. The script needs Cargo, because the feed is read and screened by the Rust crate `packages/feeds` (its example `try-feed`, [ADR-0031](adr/0031-feed-reader.md)). The example reads the criteria file first, so a wrong file stops the run before any job board is contacted, and it names the setting that is wrong. It writes one result per posting as JSON, and the script turns them into the report.

## Where it came from

Adapted from [career-ops](reference-career-ops.md): the filter set, the pre-score weights and its unknown-counts-in-favor rules, the Scout's dimensions and score bands. It is simpler than the original:

- Location matching knows the states of the United States, the provinces of Canada and those two countries. It has no list of cities and measures no distance.
- The skills signal counts how many of your skills the posting names. career-ops extracts the posting's must-haves and checks your CV against them.
- There is no check yet for reposts or closed postings.

Lessons from running it on real feeds are in [MEMORIES.md](../MEMORIES.md).
