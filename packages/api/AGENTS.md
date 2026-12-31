# AGENTS.md

The backend serves `GET /api/jobs`, `GET /api/jobs/{id}`, the four `/api/profile` routes, the two `/api/answers` routes, `POST /api/reports`, `POST /api/scores/refresh` ([ADR-0058](../../docs/adr/0058-match-scores.md)), `POST /api/pull/start` for Run now ([ADR-0063](../../docs/adr/0063-run-now.md)), the apply queue's `POST /api/jobs/{id}/queue` and `/take-back` ([ADR-0060](../../docs/adr/0060-apply-queue.md)), the letter's `POST /api/approvals` and `/api/jobs/{id}/send-back` ([ADR-0061](../../docs/adr/0061-writer-and-reviewer.md)) the fill routes ([ADR-0062](../../docs/adr/0062-live-filling.md)), including `POST /api/jobs/{id}/fill/answers`, `/matches`, `/share` and `/hand-back` and the account and session routes ([ADR-0047](../../docs/adr/0047-accounts.md)) (on tailnet port 8446 in dev, see [ADR-0041](../../docs/adr/0041-dashboard-address-and-login.md)). The board and the job page read this API in every build except the prod sample site ([ADR-0042](../../docs/adr/0042-dashboard-reads-the-api.md)). The frontend guide for those routes is [README.md](README.md). Keep it in step with the contract: a route, an error or an empty field that changes goes in both.

`@axoflow/api` is the contract between the dashboard and the backend ([ADR-0026](../../docs/adr/0026-dashboard-api.md)). It holds one OpenAPI 3.1 description, [openapi.json](openapi.json), and sample files in [samples/](samples/) that the description names.

## Rules

- A contract change updates `openapi.json` and its samples in the same change. Both sides build and test against this file, so do not change one without the other.
- Every request and response object rejects fields the description does not define. Add a field here before any side sends it.
- The API sends the stage and never a board column. No request body may have a stage, a column or an outcome. The check fails on one.
- Every sample is named by an `examples` entry with a relative `externalValue`. A sample nothing names fails the check.
- Samples are made up. Invent people, companies and answers. Use `example.com` or `.example` for links and addresses, and 555-01xx numbers for phones. Never copy from `private/` or a real posting.

## Commands

```bash
npm ci                              # once per checkout, from the repo root
npm run check --workspace @axoflow/api
```

The check validates `openapi.json` as OpenAPI 3.1, validates every sample against the schema it is named under, and checks the samples against the rules above. Its tests break a copy of the package in each way the check must catch. It needs no network access once `npm ci` has run.

## Dependencies

`ajv`, `ajv-formats` and `@seriousme/openapi-schema-validator`, all MIT. They are pinned exactly in `package.json` under `devDependencies`.
