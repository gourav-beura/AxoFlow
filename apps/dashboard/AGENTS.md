# Dashboard

Thin client for watching and steering the pipeline. The main page is a Kanban board.

- No job logic here: read state and send commands through the backend API.
- Never talk to employer sites from here.
- Brief approval happens only here.
- The API it calls is described in [packages/api/openapi.json](../../packages/api/openapi.json). Change that description and its samples first, then this app.
- A card is one job. Its column comes from its stage, and its activity line is written by the station holding the job.
- Opening a card shows the live form, the brief, the answer sheet for a guided job, the replies and the history.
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
```

With no `.ts` or `.tsx` file under `src/`, the check runs its tests and exits 0. The check, `scripts/check.mjs`, and its tests are in `scripts/` and `test/`. The root `npm run check` runs this check too. For a quick loop while you edit `src/`, run the command above alone.
