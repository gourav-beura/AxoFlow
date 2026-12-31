# Roadmap

Target: a working first version in 2 to 3 days.

## Build order

- [x] **Done:** job screening rules, tested on real feeds ([screening](screening.md)).
- [x] **Day 1, done:** the Cargo workspace and its checks in the gate, and screening in Rust.
- [x] **Day 1, done:** the dashboard API description and its samples ([packages/api](../packages/api/AGENTS.md)).
- [x] **Day 1, done:** engineering rules for the Rust and TypeScript code, with the checks that enforce them ([rules](engineering-rules.md), [ADR-0027](adr/0027-engineering-rules.md)).
- [x] **Day 1, done:** the four company feeds read in Rust, in an adapter crate ([feeds](../packages/feeds/AGENTS.md), [ADR-0031](adr/0031-feed-reader.md)).
- [x] **Day 1, done:** the Postgres adapter and the stage rules, with restore of skipped and failed jobs ([ADR-0033](adr/0033-postgres-adapter-and-stage-rules.md), [ADR-0032](adr/0032-restoring-jobs.md)).
- [x] **Day 1, done:** the tools server (`board` and `step` over MCP), job leases, and the prepare loop run with stand-in stations to `awaiting_approval` ([ADR-0036](adr/0036-job-leases.md), [ADR-0037](adr/0037-tools-server-and-grpc.md)).
- [x] **Day 1, done:** the dev backend on cephi-server, with its Postgres, nightly backups and a deploy from `dev`, reachable from Hermes on tailnet port 8444 ([ADR-0040](adr/0040-backend-on-cephi-server.md)). The user's one-time setup on the server, the Tailscale rule and the Hermes token are done ([deploy](deploy.md)).
- [x] **Day 1, built:** the job list API on its own tailnet address, 8446, with one login, and the dashboard served from the same origin ([ADR-0041](adr/0041-dashboard-address-and-login.md), [API guide](../packages/api/README.md)). Test jobs come from `axoflow-backend add-test-jobs`. The server setup and Tailscale rule for 8446 are the user's steps ([deploy](deploy.md)).
- [x] **Day 1, built:** the dashboard reads the API instead of the samples, and refreshes every 30 seconds ([ADR-0042](adr/0042-dashboard-reads-the-api.md)). The samples stay only on the prod sample site ([ADR-0050](adr/0050-job-dev-redirects-to-the-dev-app.md)).
- [x] **Built:** the Profile page: upload a PDF résumé, have Claude read it, check and save it ([ADR-0044](adr/0044-resume-reading-and-profile.md)). Adding the API key to `backend.env` is the user's step ([deploy](deploy.md)). 
- [x] **Built:** application answers on the Profile page: visa and sponsorship per country, work preferences, target titles and exclusions, and the voluntary US questions ([ADR-0046](adr/0046-application-answers.md)). Nothing uses them yet. Next, screening can read the saved titles and exclusions, and the apply worker the rest.
- [x] **Built:** the dashboard looks and moves like the prototype: its shell, cards, job page, mascot and theme button ([ADR-0045](adr/0045-dashboard-follows-the-prototype.md)). The parts that need data the API does not have are left out.
- [x] **Built:** accounts: sign up, log in, log out and a reset code, with the profile, résumés and answers owned by an account ([ADR-0047](adr/0047-accounts.md)). Turning them on is the user's step ([deploy](deploy.md#turning-on-accounts)).
- [x] **Built:** résumé files in MinIO, backed up with the database, with preview and download on the Profile page ([ADR-0049](adr/0049-resume-files-in-minio.md)). Running setup before the merge is the user's step ([deploy](deploy.md#turning-on-the-file-store)).
- [x] **Built:** `job-ingest`: the backend pulls the company boards three times a day, saves each matching posting once and shows each candidate their own matches ([ADR-0051](adr/0051-job-ingest.md)).
- [x] **Built:** `job-ingest-2`: Workday jobs are matched on their real locations and carry their descriptions, and places are compared as places, states and countries included ([ADR-0052](adr/0052-places-in-locations.md)).
- [x] **Built:** `job-ingest-3`: Ashby and Lever jobs are matched on every location their boards state, and remote jobs are marked on the board and in the API ([ADR-0053](adr/0053-places-the-boards-state.md)).
- [x] **Built:** `home-page`: Home opens first, with search, filters by source, location and remote, newest first, and cards and list ([ADR-0054](adr/0054-home-opens-first.md)). The location filter searches the text.
- [x] **Built:** `langfuse`: each model call is traced, with its tokens and cost, to a self-hosted Langfuse at `/llmops` ([ADR-0055](adr/0055-langfuse-traces.md)). Setting it up on the server is the user's step ([deploy](deploy.md#langfuse)).
- [x] **Built:** `trace-context`: each trace names the account's email as the user, the sign-in as the session, the deployed commit, tags and the instruction's version ([ADR-0056](adr/0056-trace-users-and-sessions.md)). Running setup before the merge is the user's step ([deploy](deploy.md#users-sessions-and-versions)).
- [x] **Built:** `observability`: the backend's failures and the dashboard's errors reach GlitchTip, and page views reach Umami, with no personal data ([ADR-0057](adr/0057-reporting-through-the-backend.md)). Adding the settings on the server is the user's step ([deploy](deploy.md#error-and-usage-reports)).
- [ ] **After Home, in order:** the Sources page with per-board results, readable company names, hybrid, on-site, employment type and pay, and a warning when a job you are applying to has closed.
- [x] **Built:** `fill-fixes`: the first real fill's misses are answered: the job's country for work authorization, the three voluntary headings, the talent community "No", the school, the city with its region, and follow-up boxes that do not apply are "Not needed" ([ADR-0064](adr/0064-fill-the-whole-form.md)). The city's first failure has no known cause yet.
- [x] **Built:** `run-now`: "Run now" on Home starts the company board search, and Home says when it finished and how many new jobs matched ([ADR-0063](adr/0063-run-now.md)).
- [x] `scout-live`: each found job is scored against the candidate's profile, and Home shows the best matches first ([ADR-0058](adr/0058-match-scores.md)).
- [x] **Built:** `apply-queue`: Apply on a found job's card adds it to your apply queue, and Take back removes it. Nothing is applied yet ([ADR-0060](adr/0060-apply-queue.md)).
- [ ] **Next, for more candidates:** release the held jobs by their score, and name the candidate a Hermes step acts for. Before the dashboard is public, it needs its own host name.
- [ ] **Day 1, still open:** the rest of the contract (approvals, send-back, skip, save, pause, resume, events) is built.
- [x] **Built:** `write-review`: Apply writes a cover letter, code and the Reviewer check it, and you approve it, ask again or take the job back. Nothing is sent ([ADR-0061](adr/0061-writer-and-reviewer.md)).
- [x] **Built:** `live-fill`: Apply on a Greenhouse job types your contact details into the employer's form, up to five at once, and you watch on the job page. AxoFlow does not submit; you can take over and submit it yourself ([ADR-0062](adr/0062-live-filling.md), [ADR-0065](adr/0065-take-over.md)).
- [x] **Built:** `fill-whole-form`: the menus, choices, file and written questions are filled too, checked and approved, and the job page says what still needs you. AxoFlow does not submit; you can take over and submit it yourself ([ADR-0064](adr/0064-fill-the-whole-form.md), [ADR-0065](adr/0065-take-over.md)).
- [x] **Built:** `take-over`: you take over a held form from the dashboard, on a phone or a desktop, solve its CAPTCHA, finish it and submit it yourself ([ADR-0065](adr/0065-take-over.md)). The send hosts are not verified against a real submit.
- [x] **Built:** `fill-missing-answers`: on a held Needs-you fill the Live tab can put the person's missing text and choice answers into that same form. Search pick is [ADR-0077](adr/0077-pick-search-results.md). Nothing is saved, and take-over stays one-way ([ADR-0069](adr/0069-fill-missing-answers.md)).
- [x] **Built:** `share-live-control`: after the first read you can take shared control of the live form, edit it with Submit locked, and hand control back ([ADR-0072](adr/0072-share-live-control.md)).
- [x] **Built:** `pick-search-results`: on a held Needs-you fill you can Show matches for a left search box and pick one of the live results ([ADR-0077](adr/0077-pick-search-results.md)).
- [x] **Built:** `delegated-submit-gate`: Ask and the dry-run check, with the master switch off ([ADR-0078](adr/0078-delegated-submit-gate.md)).
- [ ] **On this branch, not landed:** `delegated-submit-click`: one Submit click after the gate, with the master switch off ([ADR-0079](adr/0079-delegated-submit-click.md)).
- [ ] **Later parts of filling:** review in batches, more platforms.
- [ ] **Later parts of preparing:** the Review page with batch approval, editing by hand, the résumé order with a PDF, reading and answering form questions.
- [ ] **Day 2:** the writing, answering and review [skills](skills.md), web search, Scout, Writer and Reviewer on real providers, brief approval in the dashboard, link intake with guided mode, cold-email drafts, Sheet sync.
- [ ] **Day 3:** filler and gate for Greenhouse in dry run, the live card, then the first real submissions.
- [ ] **After:** career-ops source adapters as a separate process, Ashby, reply watch and the daily digest, saving your profile from LinkedIn's PDF.

The story in [product](product.md) is wider than two or three days of work. Guided mode and cold emails need no browser, so they come early and are useful before any filler works. The live view and a first filler are built ([ADR-0062](adr/0062-live-filling.md)).

The target of 50 to 60 applications a day ([PRD](prd.md)) comes after the first real submission, by ramping up. Measure early how many openings match on Greenhouse and Ashby.

Biggest risk: separating the old apply engine from its database and its applicant.

## Which platforms first

Start with Greenhouse and Ashby. Then Lever (the old notes say it puts a CAPTCHA before submit) and Workable. LinkedIn jobs are guided, since applying needs your account.

## Open questions

- How the right code email is picked when several arrive.
- How a hostile posting is kept from influencing results in automatic mode.
- Which providers have API keys, and which only a subscription.
- The first candidate's target roles and locations.
- The Google Sheet, shared with the service account once it exists.
- The Outlook account, and whether it is personal or work.
- Whether Hermes' local model calls tools reliably enough to run the loops.
- Where cold-email addresses come from: you give them, or a lookup service (a paid service, so ask first).
- Other job portals beyond the earlier project's sources.
- How web search stays within budget: once a day, 3 titles use the free searches in about a month.
