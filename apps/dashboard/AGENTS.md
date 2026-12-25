# Dashboard

Thin client for watching and steering the pipeline. `/` is Home, the found jobs with search and filters, `/jobs` is the Jobs Kanban board and `/jobs/:id` is one job's page ([ADR-0054](../../docs/adr/0054-home-opens-first.md)). `/home` goes to `/`. `/profile` is the "Profile and criteria" page: your profile. They read the backend API: `GET /api/jobs` for Home and the board, from one cached list, and `GET /api/jobs/{id}` for a job page. All three reload every 30 seconds while the tab is visible, show "Loading jobs" until the first answer, show a failure with Retry when there is no data yet, and show "Couldn't refresh, last updated at ..." when a later refresh fails and the last data stays on screen ([ADR-0042](../../docs/adr/0042-dashboard-reads-the-api.md)).

The Tailscale prod site at `/jobs/` has no API. `scripts/pack-site.mjs` builds it with `VITE_AXOFLOW_DATA=samples`, which shows the invented samples in [packages/api/samples](../../packages/api/samples) with a "Sample data" label on every page ([ADR-0039](../../docs/adr/0039-both-sites-react-dashboard.md)). Any other build, including `npm run dev` and `npm run build`, reads the API and has no samples in it. `/job-dev/` redirects to the dev app on port 8446 ([ADR-0050](../../docs/adr/0050-job-dev-redirects-to-the-dev-app.md)). Vite `base` and React Router `basename` follow the site's path so `useLocation().pathname` stays `/`, `/jobs` and `/jobs/:id`.

- No job logic here: read state and send commands through the backend API.
- Never talk to employer sites from here.
- Brief approval happens only here.
- The API it calls is described in [packages/api/openapi.json](../../packages/api/openapi.json). Change that description and its samples first, then this app. Types and sample checks come from that file.
- A card is one job. Its column comes from its stage and outcome by the table in [ARCHITECTURE.md](../../ARCHITECTURE.md). The API sends no column.
- Opening a card shows the job page for `GET /api/jobs/{id}`. In a sample build it shows the matching sample when one exists, or the board-list fields when it does not.
- Requests are sent only from `src/api/client.ts`, to the origin's root, with no login or token added: Tailscale Serve sets the login, and the browser sends the session cookie, which the code cannot read. Each answer is checked against the contract before anything from it is shown, and an answer that fails the check is a failed load.
- `app/SessionGate.tsx` shows the pages to a logged-in browser and `features/account/` (login, sign-up and reset code) at every address otherwise ([ADR-0047](../../docs/adr/0047-accounts.md)). A session that ends by itself keeps the unsaved drafts for the same account; logging out, or another account, removes the drafts and the loaded pages. The account button is `features/shell/AccountMenu.tsx`. A sample build has neither. `client.ts` names the account on each request that needs a session, so a new one goes through its `send`.
- `/profile` uploads a PDF résumé, shows the form and the saved profile ([ADR-0044](../../docs/adr/0044-resume-reading-and-profile.md)). Besides the account forms, it is the only page that writes. Unsaved values stay in memory in `features/profile/draft.ts`, never in browser storage. Every value is shown as plain text. In the saved view, `Edit links` opens the form at the LinkedIn field, and the application answers sit under Skills where two columns fit. While there is no profile, `app/FirstOpen.tsx` opens `/` on it, once per page load. A sample build shows one invented profile and sends nothing.
- The saved profile and the check-your-details step show the résumé's name with `ResumePreview.tsx` (a native `<dialog>` that draws every page with PDF.js) and `DownloadResume.tsx` ([ADR-0049](../../docs/adr/0049-resume-files-in-minio.md)). The saved profile reads `GET /api/profile/resume`; the check step shows the chosen file with no request. A sample build has neither button. The PDF is untrusted: keep scripting off, add no annotation layer, so links stay dead, and destroy the document when the dialog closes. `pdfjs-dist` (the `legacy` build) and its worker load on the first press only, from the dashboard's own origin; the `pdfjsData` plugin in `vite.config.ts` serves and builds its cMaps, standard fonts and wasm under `assets/pdfjs/`.
- Below the saved profile, `/profile` shows the application answers and their form ([ADR-0046](../../docs/adr/0046-application-answers.md)). The IDs, options and countries come from the contract; `features/profile/answerQuestions.ts` holds only labels and groups. Unsaved answers stay in memory in `answersDraft.ts`. Nothing is chosen or suggested for you. A removed country can be put back until the save. Every way out of the form (Save answers, Cancel, Load the saved answers), and Retry, comes back to the section: it is brought into view while the answers load, and then the focus is on Edit answers, or on Retry if the load failed. A control you have moved to keeps the focus. After a save with no clear answer, Cancel asks the server for the answers again.
- Below the board's counts, and below Home's count, `components/PullStatus.tsx` says where the search of the company boards stands, from `pull` in `GET /api/jobs` ([ADR-0051](../../docs/adr/0051-job-ingest.md)): one quiet line, or one note with "Add job titles" when no titles are saved. It is not a live region. While `pull.searched` is false it says that the search began before the answers were last saved, and does not say that nothing matches. The line with "Edit answers" stays while that link has the focus. "Add job titles" and "Edit answers" open `/profile` with `{ answers: true }` in the address's state, and the profile page then brings the answers section into view and focuses its button. A card in Found adds its location, a gray "Remote" chip when the job is remote and the location does not start with that word, and the day it was found, and with more matches than the list holds the column says how many more; the counts include them. A sample build shows no search line.
- Home (`features/home/`) filters the loaded jobs in the browser. Its search, filters, view and number shown are in its address (`components/homeFilter.ts`), and a job opened from it carries them with `from=home`, which makes the toolbar's back link read "Home". The scroll position is kept in memory as Home is left, however it is left, and put back on the way back. A press anywhere in a list row presses the row's one link (`JobTable.tsx`); no overlay is stretched from it. A focus that a render removes goes back to the same job's link when it is still listed, and else to the page heading (`useKeptFocus` in `HomeView.tsx`). Saved, skipped and failed jobs are never on it. A platform is written with a capital there, since the API sends it in lower case.
- Review, Today, Sources, Activity, Outreach, and Controls are placeholders.
- [design/prototype](design/prototype/) is the reference for how the app looks and moves ([ADR-0045](../../docs/adr/0045-dashboard-follows-the-prototype.md)). Show only what the API or the app really knows: nothing from the prototype that would need an invented value or a button that does nothing.
- The Jobs page's search filters the loaded jobs by company or title, and keeps its text in the address as `q`.
- The theme follows the system until the toolbar button chooses the other one. That choice (`axoflow-theme`) is the only thing the app keeps in browser storage. `index.html` applies it before the first paint.
- The mascot (`components/Axolotl.tsx`) draws the same shapes as `design/prototype/mascot.js`, and a test compares them. Pages report what is happening with `useMood`; the shell shows the first of listen, work, recall, talk, else idle.
- `src/components/react-bits/` holds the four effects adapted from React Bits, with their license: the spotlight on the account, upload, placeholder and Home's empty cards, the sheen on the "Reading your résumé" status line, the rolling digits of the board's and Home's counts, and the light around the border of a card being submitted. None adds a package, all use the app's colour tokens, and all hold still under reduced motion (the live border's light also goes under more contrast). The answers form's three counts use the digits too. No other screen uses them.
- Errors and page views go to the backend with `sendReport` ([ADR-0057](../../docs/adr/0057-reporting-through-the-backend.md)): `app/PageViews.tsx` counts a view when the page or the job changes, and `app/errorReports.ts` sends an uncaught error's kind and place, never its message or the address. A report is never awaited, signs nobody out, and is not sent without an account or in a sample build.
- A save that gets no answer in 30 seconds ends as a failed save, and the typed values stay.
- The job pages are display-only: no skip, save, pause, resume, approve, send-back, answer, mark submitted, restore, or record-outcome action.
- Taking over the live form needs the browser lease, so the worker pauses its own steps meanwhile.
- It shows personal data and can trigger applications, so never expose it publicly.

Design material (prototype and brand assets) is in [design/](design/README.md).

## Code rules

[Engineering rules](../../docs/engineering-rules.md) apply to `src/`. The folders and their import directions are:

- `src/app`: may import `app`, any feature, `components` and `api`.
- `src/features/<name>`: may import itself, `components` and `api`, never another feature.
- `src/components`: may import `components`.
- `src/api`: may import `api`. It is the only place that calls `fetch`, `EventSource`, `XMLHttpRequest` or `WebSocket`.

No `.js` or `.jsx` file in `src/`, and no file directly in `src/` outside those folders. Types for requests and responses come from [packages/api/openapi.json](../../packages/api/openapi.json).

## Commands

```bash
npm run check --workspace @axoflow/dashboard   # tests, then type check and lint of src/
npm run dev --workspace @axoflow/dashboard     # Vite, reads the API; /api goes to the local backend on 127.0.0.1:8788
VITE_AXOFLOW_DATA=samples npm run dev --workspace @axoflow/dashboard   # the labelled sample data, with no backend
```

The check, `scripts/check.mjs`, and its tests are in `scripts/` and `test/`. Board mapping, sample loading, requests, refresh and screen states run with `node --test`. The screen tests render through `test/render.mjs`, which takes the sample setting as an option. The root `npm run check` runs this check too. For a quick loop while you edit `src/`, run the check command above alone.
- Text is set in Figtree from `src/app/fonts/`, never from another host ([ADR-0048](../../docs/adr/0048-figtree-font.md)).
