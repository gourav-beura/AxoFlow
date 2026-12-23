# Dashboard

Thin client for watching and steering the pipeline. `/` is the Jobs Kanban board. The board still reads the invented samples in [packages/api/samples](../../packages/api/samples). The dev server proxies `/api` to the backend on 127.0.0.1:8788, adding the dev login, so the switch to `/api/jobs` is a change to the board alone. Local `npm run dev` still serves that board at `/` and a job at `/jobs/:id`. The Tailscale `dev` site at `/job-dev/` and the `prod` site at `/jobs/` publish the same sample-data app ([ADR-0039](../../docs/adr/0039-both-sites-react-dashboard.md)); Vite `base` and React Router `basename` follow each environment path so `useLocation().pathname` stays `/` and `/jobs/:id`.

- No job logic here: read state and send commands through the backend API.
- Never talk to employer sites from here.
- Brief approval happens only here.
- The API it calls is described in [packages/api/openapi.json](../../packages/api/openapi.json). Change that description and its samples first, then this app. Types and sample checks come from that file.
- A card is one job. Its column comes from its stage and outcome by the table in [ARCHITECTURE.md](../../ARCHITECTURE.md). The API sends no column.
- Opening a card shows the matching `GET /api/jobs/{id}` sample when one exists, or the board-list fields when it does not.
- Home, Review, Today, Sources, Activity, Outreach, and Controls are placeholders.
- This slice is display-only: no skip, save, pause, resume, approve, send-back, answer, mark submitted, restore, or record-outcome action.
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
npm run dev --workspace @axoflow/dashboard     # Vite, sample data only
```

The check, `scripts/check.mjs`, and its tests are in `scripts/` and `test/`. Board mapping and sample-loading tests run with `node --test`. The root `npm run check` runs this check too. For a quick loop while you edit `src/`, run the check command above alone.
