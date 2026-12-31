# Memories

Facts and pitfalls learned while working here that the code does not show. Newest first, one item per bullet, with a date. Decisions go in [docs/adr/](docs/adr/) instead.

## 2026-12-31

**Delegated submit click**
- Filling jobs have no claim, so the click path writes `start_submitting` through `Store::delegated_start_submitting`, not `Store::start_submitting`. The master switch stays off.
- The Submit click lives in `apps/worker/src/submit.ts`. `choose.ts` still never clicks Submit.

**Delegated submit gate**
- Controls is a preview page, so the real `accounts.delegated_submit` setting sits on Profile. The master switch ships off. **Submit it myself** is not on `dev`; take-over remains the person submit path.
- The gate snapshot stays in memory. Inspect returns live values to the backend only. Job 1 never lifts or clicks.

**Search picks**
- Show matches types a query and returns option texts. Fill these then sends `{ key, picked }` only after that list. A guessed string is refused. The worker pick path is `{ key, pick: { query, text } }`. City-search match rules stay for the agent.

**Shared control**
- Shared control reuses the take-over input door. `hands.ts` still does not lift a block. A fill report now names `formRead`, `share` and `personEdits`; worker-client refuses unknown report fields, so both sides change together.

## 2026-12-30

**Disposable loopback test environment**
- `npm run test-env -- start` uses container names `axoflow-env-*` and label `axoflow-env`, not `axoflow-test-*`, so it can run beside `npm run check`. Stop removes only those names, from a state file it owns, and kills each recorded process group so the Vite child of `npm run dev` goes too. `seed-test-env` refuses unless `AXOFLOW_TEST_ENV=1`, `AXOFLOW_STATIONS=stand-in` and the database and storage addresses are literal loopback IPs, and never reads `ANTHROPIC_API_KEY`. Stand-in plus loopback is also the server `backend.env`. Production `serve` still builds Claude clients with `Client::new` only. The invented PDF is generated at runtime because `*.pdf` is gitignored.
- rustup reads its default toolchain from `RUSTUP_HOME`, or from `$HOME/.rustup`. The live harness test overrides `HOME`, and GitHub's JavaScript job may leave `RUSTUP_HOME` unset, so start must pin `RUSTUP_HOME` from the passwd home or `/usr/local/rustup` before it runs `cargo`.

**Closing floods**
- An endless hostile flood in `closing.test.mjs` kept the request check busy, so a fill of that page missed the 30 s wait for `done`. A fixed count of keepalives, timer posts or frame posts lets the same fill finish in about 2.2 s on this VM. The test then asserts that the server received nothing and that the browser closed.

**Take-over**
- `closing.test.mjs` waits 30 seconds for a fill of a page that posts on a 1 ms timer. Parsing the lift on every blocked request, a window listener for the take-over toggle, and `Reflect.apply` on the guarded `submit` methods made that fill miss the wait on this VM, while `dev` still finished in time. The lift is asked only after take-over, the toggle is a window property, and the guarded methods call the native ones directly.

**Missing answers on a held form**
- A person fill and take-over share one held browser. The worker leaves `done` before the first await of a person fill, so take-over and Fill these cannot both enter. The person-fill body is capped at 256 KiB.
- A CAPTCHA during Fill these is not the earlier fill's `planned` flag. Clearing that check must not call `type()` or move the fill to opening. `personFill` does not queue a combobox that has no options.

## 2026-12-28

**Take-over**
- The dashboard's fake DOM has no `matchMedia`, `visualViewport`, `ResizeObserver`, `setPointerCapture` or `animate`, so the take-over view guards each. The phone view is checked in a real browser only.
- A test that reads the source for input calls (`takeover.test.mjs`, `tests/take_over.rs`) fails on a new use of `.keyboard`, `.mouse`, `insertText`, `setFiles` or a worker input call outside their files.
- A database test allows one `UPDATE jobs` statement in the adapter, so the take-over's columns are on `job_work`.
- Taking over does not un-release the job. Pickup skips `take_over` other than `not_submitted`. Shift+Escape focuses a control in the take-over bar (`data-focus-home` on Leave or Keyboard), not the Live tab behind a full-screen phone view.


**Search boxes that draw their list again**
- Playwright's click on an element handle fails with "Element is not attached to the DOM" when the page drew the option again after it was read. A fixture that shows its results on a timer per keystroke does this under load: it passed on the Mac and failed on a 2-core runner. To repeat such a failure, pin the test and a few busy loops to two cores with `taskset -c 0,1`.

## 2026-12-27

**Filling fixes (Braze form)**
- A worker test page for a search box needs the contact fields too (`First Name`, `Email`): without them the worker never reads the form, and the test waits for its reading until the limit.
- A search is `no_match` only with options of which none passes, or a shown list that says so ("No options"). `aria-expanded` and a shown list prove nothing: the real boxes say they are open before any result. A fixture for an empty answer must show those words. What a real Greenhouse box shows for an empty answer was not observed.
- `job_country` accepts whole shapes only. A test of a new location wording must expect no country unless the shape is listed in `place_country`.
- The Braze probe: the city search answered in 121 ms and its list was there within the 2 s wait, so the first failure's cause is not established. The school list names campuses, so "University of Michigan" alone matches nothing exactly.
- Two-letter codes that are also country codes (DE, IN, IL, CA) read as a place's country only with a saved target location for its city. "Berlin, DE" is left.

**Filling the whole form**
- A worker test's `DELETE` with `finished` closes only a `done` fill. One left `filled` keeps a browser place, and the sixth start later in the file answers 409. Use `stopped`.
- `an_event_has_only_the_listed_fields_and_the_key_is_in_a_header` in `packages/reporting` failed once in a full check with no `release` in the event, and passed on the next run.
- A file upload's bytes show in CDP's `postDataEntries` and Playwright's `postDataBuffer`, so a check can require them. A refused upload must not close the upload window.
- The job page's sections each have an `aria-live` region, and the dashboard tests read the first one, so a new region goes after the sections.
- `useLiveResource` keeps the old key's state until the new key's answer, so the Live tab comes a moment after Apply on the job page.
- A second `vite` for one project refuses to start while the first runs, and killing `npx` can leave the first running.

**Live filling: windows and closing**
- A check set with `context.route` or an init script reaches a `noopener` popup after its script may have run. A `Fetch.enable` on a browser CDP session covers it from the first request.
- A CSP header added with `Fetch.continueResponse` is not enforced. Only one given with `Fetch.fulfillRequest` is.
- `--block-new-web-contents` and `supportsMultipleWindows=false` do not stop popups in this Chromium.
- `Target.setAutoAttach` with `waitForDebuggerOnStart` on a browser CDP session holds a new window before it loads, even while Playwright lets its own session go on. Playwright reports no page for it. Every popup has an `openerId`, and the worker's own page has none. A window that keeps its opener stops the opener's script while held; `_blank` links and forms keep none.
- A CSP `sandbox` on a page is inherited by its frames from other sites too.
- A document answered with `Fetch.fulfillRequest` has no IP address space, so Local Network Access refuses its loopback requests. Only a test against loopback sees this.
- Closing a browser gracefully sends what it was holding: a removed frame's `keepalive` POSTs arrived at every close.
- Where PID 1 does not collect dead processes, browser tests fill the process limit with zombies, and every later launch fails (`EAGAIN`). Run them with `docker run --init` or under a shell that reaps.

**Run now**
- A pressed search is a `pulls` row whose `scheduled_at_ms` is the press time, so it is not a slot of the schedule. `begin_pull` tells the three apart by the database clock: a row newer than the clock is a clock that went back, one newer than the scheduled time is a press, and one at or before it is that time's own pull.
- The sample build's bundle holds the bundled contract, which names every route, so a check for "/api/pull/start" finds it there. The request itself is the string with backticks followed by `,{}`; `vite-config.test.mjs` looks for that.
- Tests that need a press at a fixed time use `press_pull_at`. Tests that use the clock directly are right only away from a scheduled time, since the 20 minutes before one refuse a press.
- `Pull.againAt` during the 20 minutes before a scheduled search is that search's start. The dashboard shows it as "The next search starts at …" when it equals `nextAt`, and as "You can search again at …" otherwise.
- The dashboard's `RunNow` reads `pull.againAt`. A fixture of the list that lacks `againAt` throws in the component, so a test fixture needs it and `newJobs` too.

## 2026-12-26

**Live filling: what the request check does not see**
- `context.route` and `routeWebSocket` miss `fetchLater`, `WebSocketStream`, sockets in workers, Reporting API and Network Error Logging posts, and everything from a `sandbox="allow-scripts"` frame, which got no init script either. Launch switches close these (`apps/worker/src/browser.ts`).
- Chromium keeps only the last `--disable-features`, so a list of our own must repeat Playwright's.
- The headless shell has no `fetchLater` and sends no report, so those tests show nothing under `AXOFLOW_TEST_HEADLESS=1`. The virtual screen uses full Chromium.

**Letters**
- The Reviewer reads redacted text, so a sentence that redaction would change is failed in code and never sent; a verdict on changed text would pass words nobody read.
- The dashboard's fake DOM (`test/fakeDom.mjs`) reads compound selectors only, with no descendant selectors. A failing `assert.equal` on two of its elements takes about a minute to print, so compare them with `assert.ok`.
- `check:rust` stops at the first failing test binary. To see every guard test fail at once, run it with `--no-fail-fast`.

## 2026-12-26

**Letters and remote checks**
- `npm run check:remote` checks only committed work, and its task exit code can be the wrapper's. Read the `exit N` line the command writes to its log.
- `cargo test` stops at the first failing test binary. To see every failure in one remote run, add `--no-fail-fast` to `check:rust` in a temporary commit and drop it after.
- The sample site build must hold no API write. A hook that imports the client, such as `useLetterPresses`, is used only by the live page's own component.
- A headless Chrome started by a screenshot script can leave a helper process after its main process is killed. Look for its `--user-data-dir` in `ps`.

**Dashboard layout**
- `.sr` text is positioned absolutely, so the `#content` scroller has `position: relative`. Without it the hidden text of a card far down the list lengthens the document, and at 390px the page scrolls past the tab bar. The fake DOM has no layout, so measure it in a browser.

**Apply queue**
- A toast at the bottom covers the last card's button, so Home gets extra bottom padding while it shows.
- The dashboard's save gives up through `AbortSignal.timeout`, which the fake timers do not drive. A test mocks `AbortSignal.timeout` and aborts its own signal.

## 2026-12-25

**Match scoring**
- The remote check's test Postgres keeps its data in memory, capped at 2 GB. Each test makes a database, and enough of them killed the server: every later test then failed with `UnexpectedEof` while migrating. `fresh()` now drops the databases that earlier test programs left.

**Reporting**
- Umami drops a sender its `isbot` check takes for a bot, and answers 200 `{"beep":"boop"}`. `AxoFlow` alone is one; the `User-Agent` in `packages/reporting/src/umami.rs` is not.
- The image sets `AXOFLOW_RELEASE` to the commit. Setting it in Compose to the image's name would leave traces with no release, which take a full commit only.

**Langfuse users and ClickHouse**
- ClickHouse's `system.query_log` takes a `<ttl>` from `config.d` only at the first flush after a restart, and renames the table as it was to `query_log_<number>`, which has no TTL. Setup flushes, checks and drops those copies. Compose recreates ClickHouse when the config file changes, through the `axoflow.langfuse.config` label.

**Dashboard Home**
- Safari and iOS before the April 2026 WebKit fix ignore `position: relative` on a table row (bugs.webkit.org 240961). An overlay stretched from a row link then covers the whole page, and current browsers do not show it. Home's list presses the link from the row's click instead.
- The app's scroller is `#content`, not the window, so keeping a scroll position means saving and setting its `scrollTop`.
- The app's `.chip` may break anywhere, so a short status in a table column breaks mid-word unless the column is given a width. A test forbids `white-space: nowrap` on chips.

**Places**
- Ashby's documentation wraps only the main job's address in `postalAddress`; a `secondaryLocations` entry's `address` holds `addressRegion` and `addressCountry` itself. The reader takes both shapes. The real reply's secondary shape was not checked.
- "New York City" is in the state list for matching, so `complete_place` treats it as a city, or it would never get ", NY".

## 2026-12-24

**Job ingest**
- A removed application answer leaves no row and no time (`save_answers` deletes it), so `saved_at_ms` cannot tell whether the answers changed after a pull began. The pull keeps a digest of each candidate's answers that decide a match instead (`pull_accounts.answers_mark`).
- A posting's `board` is NULL again once a full read of that board no longer holds it. Only then can another company's board that lists the same link take the posting.
- The dashboard names a job the pull found by its source, `company board` (`PULLED_SOURCE` in the backend, `FOUND_SOURCE` in the dashboard).
- `pull` in `JobsResponse` is required, so dashboard tests of the API build send it.
- A test that opens `/` or `/home` and then navigates to `/profile` sees two profile requests (`FirstOpen`'s and the page's), and answers both. One that starts at `/jobs` sees one.
- A browser mock that routes `**/api/**` also catches the development server's own `/src/api/*.ts` modules, and the page stays blank. Route on the address's path (`/api/` right after the port).
- The API sends a platform in lower case (`workday`) and the samples in title case, so the dashboard compares it in lower case.
- Postgres `LEAST` leaves out a NULL, so `LEAST(posted, found)` is the time found for an undated posting. A `COALESCE` inside it changes nothing, and no test can tell it is there.
- The API names `company board` as the source of every held job, from `job_work.held`. The posting's own source can be another account's, since a posting is shared.
- A feed read runs on a thread the runtime does not wait for, so it outlives a pull that a fault stops. `OpenReads` in `pull.rs` is what makes the next try wait; one value has to be passed to every `check` of a server.
- To see a Rust test fail without building on the Mac: clone the checkout into a temp folder, put the bug back there, set `check` in that clone's `package.json` to `npm run check:rust` with `--no-fail-fast`, commit, and run `node scripts/check-remote.mjs` in the clone. Nothing of it reaches the branch.
- `assert.equal` on two fake-DOM elements that differ takes over a minute to print them, and the test file is cut off. Compare with `===` inside `assert.ok`.
- A found card's chip and "Found May 20" need 152px on one line, which a 172px column does not have. The board's first column is 196px at least for that.

**Résumé profile**
- A Playwright route glob such as `**/api/**` also catches Vite's `/src/api/*.ts` modules, and the page stays blank. Match on the URL's path starting with `/api/`.
- `BetaMessage::parse_output` in the `anthropic` crate reads the model's JSON, so the adapter needs `serde_json` in tests only.
- schemars leaves an `Option` field out of `required`. The adapter lists every property with a `transform`, which also keeps `null` allowed.

## 2026-12-24

**Application answers**
- The fake DOM renders a controlled `<select>` only because `FakeElement.options` exists; react-dom reads it.
- A rolling `Counter` has both the old and new digits in `textContent`, so a test ticks 400 ms before it reads a count.
- `assert.equal` on two fake DOM elements that differ takes tens of seconds to print, so a test run looks hung.
- serde ignores unknown fields beside an internally tagged unit variant, even with `deny_unknown_fields`, so `Reply::Declined {}` has braces.

## 2026-12-24

**Accounts**
- `npm run check:remote | tail` hides the exit code. Redirect to a file and read `$?`.
- `cargo test` stops at the first test binary that fails, so a failure in the backend leaves the later crates untested.
- A test that inserts a row by hand has to name the owner now: `profile` has no `id` column after migration 0005.
- The profile page's answers section unmounts when the form opens, which cancels its request. A dashboard test of a 401 during an edit has to make the save fail instead.

## 2026-12-24

**Résumé files and MinIO**
- `mc find` on a prefix that holds nothing fails with "Object does not exist", so a script treats a failed listing as nothing to remove.
- A fresh anonymous volume of the pinned Chainguard MinIO image is writable by its non-root user with every capability dropped. The image has `sh`, `mc` and `sha256sum`.
- `pdfjs-dist` 6 has no `isEvalSupported` option and no `eval` in its build. Text selection needs `TextLayer` and the CSS variables `--total-scale-factor`, `--scale-round-x` and `--scale-round-y`.
- The API contract check expects a 409 on job action routes only (`/api/jobs/{id}/<action>`).

## 2026-12-24

**Workday locations**
- A job's details are at `GET https://{host}/wday/cxs/{tenant}/{site}{externalPath}`: `jobPostingInfo` holds `location`, `additionalLocations` (texts) and `jobDescription`. One probe of one public board on 2026-12-24 showed it; NVIDIA's and Autodesk's lists answered 429 to a single request from the Mac.
- Boards write places many ways: "USA, UT, Salt Lake City", "CAN, BC, Remote", "IND.DEL.Home Office", "USA.VA.Reston". The link's place (`/job/USA-IL-Chicago/...`) is the main location with punctuation turned into hyphens or dropped.

## 2026-12-25

**Langfuse**
- The published `langfuse/langfuse` web image cannot run under a path. A base path needs `web/Dockerfile` built with `NEXT_PUBLIC_BASE_PATH`, and `NEXTAUTH_URL` then ends in `<path>/api/auth`. The worker's published image works unchanged.
- Langfuse reads the quotes of a quoted `LANGFUSE_INIT_*` value as part of it.
- Its start-up creates the project's API key only when the public key is new, so replacing a key means replacing both halves.
- Its retention setting needs a paid licence, so a ClickHouse TTL and a MinIO expiry rule do it.
- Its OTLP endpoint rejects a span with a bad ID with 400, and reports other rejected spans in a 200 answer's `partialSuccess`.

## 2026-12-25

**Match scores**
- The Claude API bills no errored, canceled or expired batch request. A `refusal` reports usage whether or not it is billed, so the reported usage is charged ([ADR-0058](docs/adr/0058-match-scores.md)).
- `anthropic` 0.5 retries a call by default. The batch create sets `max_retries(0)`, or one reservation could pay for two batches.

## 2026-12-26

**Apply worker**
- Chromium's own sandbox does not start in a container with every capability dropped and `no-new-privileges` ("Chromium sandboxing failed!"), so the worker launches it without one.
- `cpus: 6` in Compose fails to start on a machine with fewer processors, so the container check sets `AXOFLOW_WORKER_CPUS` lower.
- A service with a Compose `profiles` entry is left alone by a plain `up`, which is how a failing worker cannot fail the backend's deploy.

## 2026-12-23

**Dashboard API**
- `Tailscale-User-Login` must be exactly one header with a Tailscale login in it. A second copy is refused, so a proxy that appends a header cannot get a request through. Since accounts, any one login passes; `AXOFLOW_DASHBOARD_LOGIN` only says who may create the first account.
- The setup script's `crontab -l` stub in tests must exit after listing. A stub that reads standard input swallows the login that setup reads from the same stream.
- The deploy test fixture's `backend.env` needs `AXOFLOW_DASHBOARD_LOGIN`, or the dashboard check fails and every deploy test waits for its probe limit.
- Setup prompts must not print an example that is the test login, or a test that checks the login is in no output fails.
- Vite 8 is hoisted to the repo root `node_modules`, so `apps/dashboard/node_modules/vite` does not exist; resolve `vite/package.json` with `createRequire`.

## 2026-12-22

**Tools server**
- Context7 hit its monthly quota during the tools-server job. The rmcp and axum APIs were read from the fetched crate source in `~/.cargo/registry`, so check those files, not memory, when they change.
- rmcp 3.17 `#[tool_handler]` builds the tool router again on every call unless it is given `router = self.tool_router`. The field is then read, and Clippy's dead-code check stays quiet.
- `StreamableHttpServerConfig::default()` keeps a session per client. `with_legacy_session_mode(false)` with `with_json_response(true)` answers each request on its own with a JSON body, which is what the endpoint uses.
- A tool returns `Json<T>` for structured content. `ErrorData::invalid_params` is the invalid-parameters error the spec names.
- The company column takes 200 characters, so a longer feed name never reaches the tools, and the cleanup test has to stay under that.
- A released job you sent still sorts first in the queue, because the sent flag ranks before the stage age. A test that expects another job after a release fails for that reason.
- `Pickup::Claimed` holds the claim in a `Box`, because clippy's `large_enum_variant` fires on the 400-byte claim.
- The migration test that starts at 0001 creates `_sqlx_migrations` by hand, and writes the 0001 checksum from `MIGRATOR`. `Store::migrate` then applies only 0002.
- macOS has no `timeout` command. Use the Bash tool's timeout, or redirect the output to a file in the scratchpad and read it after.

**Deploy**
- `cat dump | docker exec -i ... pg_restore --list` fails under `pipefail` once the dump is larger than a pipe holds, because `pg_restore` reads only the head and `cat` dies of SIGPIPE. Redirect the file instead (`<"$file"`). A stub that reads all of stdin hides this.
- Docker Compose can quote lines of an env file in its errors and warnings, so the scripts show its stderr only in a terminal.
- A test that closes a script's output before its first message passes without testing anything. Close it after the step under test.
- The shape of `tailscale serve status --json` in `backend-setup.sh` was written from memory of Tailscale's `ServeConfig` (Context7 quota was used up). Setup stops when it cannot parse it.
- rmcp's `StreamableHttpServerConfig::default()` accepts only `localhost`, `127.0.0.1` and `::1` as `Host`. `with_allowed_hosts` replaces that list, so `router` always adds the loopback names back. An empty list turns the check off in rmcp.
- `docker buildx imagetools inspect <image>` reads a registry's digests without pulling, which is how the pinned base images in `deploy/backend.Dockerfile` were found.
- Docker Desktop's `--network host` is not the server's host networking, so the container check uses `network_mode: container:<database>` instead. Its backend cannot reach the host's loopback, so the health probe runs `curl` inside the backend container; the image installs `curl` for that.
- The probe hands the token to `curl --config -` on stdin, and the deploy script does the same, so the token is in no command's arguments.
- macOS has no `flock` and no `sha256sum` by default. The lock is a `mkdir` folder, and the manifest check falls back to `shasum -a 256 -c`.
- Each deploy needs the image archive and the manifest sent again: the deploy script removes both when it finishes.
- A Docker stub in a fast test must have its own file name. A later stub written under the same name replaces the earlier one that a test still runs.
- Forgejo nginx also strips `/jobs/` before the prod container, which serves files from `/`. A prod React pack therefore sets Vite `base` to `/jobs/` so the browser still requests `/jobs/assets/...`. Client routes use React Router `basename` from that same `BASE_URL`; `useLocation().pathname` stays `/` and `/jobs/:id`. A prod job page is `/jobs/jobs/:id`.
- `/job-dev` on the `:443` address is a redirect to port 8446 ([ADR-0050](docs/adr/0050-job-dev-redirects-to-the-dev-app.md)). Its nginx location copies `$request_uri`, not `$1` of a location or rewrite match, which holds the decoded path. nginx looks up a `proxy_pass` container name when it loads its config, so remove a container only after its location is gone.
- A `tag:ci` grant of TCP 22 alone lets a deploy SSH in and then fail its last check, because that check is HTTPS on TCP 443: the dev deploy's `curl` of the `/job-dev/` redirect, and the prod deploy's `curl` of `/jobs/release.json`. The grant needs both ports.
- The second server is cephi-server, Tailscale name `cephilab`. Its `:443` address already serves Forgejo, GlitchTip and Umami, so AxoFlow uses `/jobs/`, and the `/job-dev/` redirect, on that same address.
- Forgejo nginx runs in Docker, so it reaches the AxoFlow sites by container name on the `forgejo_forgejo` network. A proxy to `127.0.0.1` from that container would miss the host.
- cephi-server has Docker and Tailscale Serve. It has no GitHub Actions runner; the Anydea runners there are Forgejo runners.
- The GitHub repo is public, so CI uses GitHub-hosted runners.
- `npm run check` starts a throwaway Postgres container, so the CI Rust test and container check jobs need Docker on the GitHub-hosted runner.

**Database and stage rules**
- A `CHECK` constraint passes when it evaluates to NULL. `left_for_saved = 'needs_you'` is NULL when the column is NULL, so a check written that way passes a bad row. The migration writes these with `IS NOT DISTINCT FROM`.
- `sqlx` 0.9 takes a query string only as a `'static` literal, or wrapped in `AssertSqlSafe` for a built string. The built statements are `CREATE DATABASE` in the test support and the two job reads in `packages/db/src/listing.rs`, which insert only fixed fragments and bind the ID.
- The stage tests use the actor name `you` only as `Actor::You`: `Actor::station("you")` returns None, so a test that wrote it panicked.
- `docker run --publish 127.0.0.1::5432` gives a random host port, and `docker port` reads it. The first `pg_isready` over TCP succeeds only once the real server is up, because the start-up server listens on the socket alone.
- Context7 hit its monthly quota during the database job, so the `sqlx` API was read from the crate source in `~/.cargo/registry`.
- Every `PgConnectOptions` constructor (`new`, `new_without_pgpass`, `from_str`, `default`) reads the `PG*` variables, `PGHOSTADDR` included, and sqlx dials `hostaddr` ahead of the host. A URL that leaves out a part takes it from the environment, so `Store::connect_options` requires the host (an IP), port, user, password and database, and sets `hostaddr` from the host. sqlx 0.9 does not re-export `Url`, so the URL shape is read by hand.
- Postgres refuses `chr(0)` (error 54000), so a `CHECK` cannot test for NUL. A NUL cannot be stored in text at all, and the adapter removes it before the save.
- A btree index on text is limited to 2,704 bytes. Percent-encoding makes a 2,040-byte non-ASCII URL a key of about 6,000 bytes, so the key is checked, not only the URL.
- Test-only tokio needs no `time` feature for the lock test: it uses `std::thread::sleep` in a multi-thread test, so the approved dependency set stays as it is.

**Core without the standard library**
- Cargo builds a dev-dependency's features into the library when one run builds the tests with the library (`cargo clippy --all-targets`). `serde_json` with `std` on, as a dev-dependency, made `serde_json::from_reader` pass that run and fail when the library was built alone. The gate runs the core's library alone too.
- `spin` 0.10 provides `Lazy` for the fixed regular expressions. Its `lazy` feature is the only one on.
- `f64::floor` and the other rounding methods are not in `core`. The pre-score threshold rounds down with an integer cast and one step back (`floor_to_i64` in `prescore.rs`).
- Cargo's `--no-deps` metadata lists each dependency's features and default-features flag, which is how `scripts/crates.mjs` checks the core's dependencies. A symbolic link or a `macro_rules!` could bring source the check does not read, so the check refuses both in the core.
- `env!` and `option_env!` compile under `#![no_std]`, so `no_std` alone does not stop a compile-time read of the build machine's environment. The checker refuses them in the core.
- A `[features]` value such as `default = ["url/std"]` on the core turns on a dependency's feature without appearing on any dependency line. `cargo metadata` lists it under the package's `features`, which the checker reads.

**Feeds in Rust**
- `ureq`'s simple read methods stop at 10 MB. `with_config().limit(...)` sets the cap, and reading past it gives `BodyExceedsLimit`, which the feeds crate reports as too large.
- Building `ureq` with rustls compiles `aws-lc-sys`, so a build machine needs a C compiler and CMake.
- Workday's `postedOn` is in words: "Posted Today", "Posted Yesterday", "Posted N Days Ago" and "Posted N+ Days Ago" are read. Wording the reader does not know gives no date, so a new form the feed sends would show as undated until it is added. Its `locationsText` says "3 Locations" when a posting has several, which is a count and not a place.

## 2026-12-21

**Dashboard tooling**
- typescript-eslint 8.77.0 supports TypeScript below 6.1 only, so the dashboard uses TypeScript 6.0.3, not 7.1. Revisit when typescript-eslint supports 7.x.
- On macOS the temp folder is a link (`/var` to `/private/var`), and ESLint reports real paths. The dashboard check resolves its folder with `realpathSync`, or the boundaries rules match nothing and pass.

**Screening in Rust**
- Rust's `trim` keeps a byte-order mark (U+FEFF) that JavaScript's `trim` strips. A feed can put one in a location or company name, so the port trims with `js_trim` everywhere.
- `URL.pathname` keeps percent-encoding. A default path built from it failed in a checkout whose path had a space, so `try-feed.ts` uses `fileURLToPath`.

**Host**
- The ZBook Fury that runs AxoFlow has Ubuntu.
- The host has Docker and Hermes, but no Node or Cargo. The Postgres containers already on it belong to other projects.
- The second server's main Tailscale HTTPS address already serves Forgejo, GlitchTip and Umami. AxoFlow uses `/jobs/`, and the `/job-dev/` redirect, on that same address ([ADR-0030](docs/adr/0030-axoflow-path-urls.md)).

**CloakBrowser**
- There is no Rust wrapper.
- The wrapper is MIT, but the browser binary is proprietary and needs a license key. The free key allows one session.
- `cloakserve` exposes a debugging endpoint and is headless by default.
- CloakBrowser Manager's web viewer works on Linux (Docker) only.

**Hermes**
- `browser.cdp_url` attaches Hermes to a running browser from any session. `/browser connect` works from the terminal only.
- Cron jobs start a fresh session and cannot ask questions.
- It scans project rule files for prompt injection and drops the whole file on one match, even for a rule that quotes an attack phrase in order to forbid it (reported in the career-ops Hermes guide).
- A cron pre-check script can print `{"wakeAgent": false}` to skip the model run.
- `delegate_task` sub-agents inherit the orchestrator's tools, share one delegation model and cannot ask the user.
- MCP tool calls time out after 300 seconds by default. Set `mcp_servers.<name>.timeout` for slow tools.
- `mcp_servers.<name>.tools.include` limits which tools get registered; it is not a check at call time.
- It reads `AGENTS.md` from the working directory only, and finds project skills in `.agents/skills` for trusted project directories.

**Agent CLIs and providers**
- Cursor's print mode (`-p`) has every tool by default, including write and shell.
- Claude Code: `--tools ""` disables built-in tools (not MCP tools), and `--json-schema` returns a checked object.
- Claude's terms ask developers building products to use API keys, and subscription limits assume ordinary individual use (Claude Code legal and compliance page).

**Job sources**
- Greenhouse's public job API returns a job's form questions with `?questions=true`.
- Greenhouse's `first_published` can be months old (median 77 days across Stripe's engineering roles), so a short age limit drops jobs that are still open.
- Feeds put placeholders such as "N/A" in the location field.
- Google's date filter matches crawl date, not posting date.
- One job can appear under several URLs (`/apply` suffixes, Workday locale or city segments).
- A board feed can return an empty list without an error (Lever `spotify`).

**Email and Sheets**
- The mailbox is Outlook, not Gmail. Graph `Mail.ReadWrite` can create drafts and cannot send.
- The Sheets API allows 60 writes a minute per user.

**Old Job-Applier project**
- Its answer prompt tells the model to claim experience and invent examples. Do not port it, and review any saved answers before importing them.
- Its profile and visa rules are for a different applicant and are written into the code.
