# AGENTS.md

AxoFlow is an agent-driven job application pipeline: Hermes, Postgres, an apply worker and a thin dashboard.

## Read first

- [ARCHITECTURE.md](ARCHITECTURE.md): how the parts fit, and the invariants.
- [MEMORIES.md](MEMORIES.md): facts and pitfalls already learned.
- [docs/roadmap.md](docs/roadmap.md): what to build next and what is still undecided.
- [docs/engineering-rules.md](docs/engineering-rules.md): the design rules for Rust and TypeScript code. They are mandatory for every code change.

Each package has its own `AGENTS.md` with local rules. Read it before editing there.

## Commands

```bash
npm run check    # markdown links, skill files, crate layers and the core's no_std rules, the rules tests, each package's checks, then cargo fmt, clippy (the workspace, and the core's library alone) and test on throwaway Postgres and MinIO containers (Docker must be running)
npm run advisories  # known-vulnerable crates in Cargo.lock; run it when Cargo.lock changes
```

A gate that is killed can leave its test container behind. List the test containers with `docker ps -a --filter label=axoflow-test`, check that no gate is still running, and remove the leftover by name with `docker rm -f <name>`. Do not remove the others by label: another checkout's gate may be using one.

Before saying a change is done, run `npm run check:remote` ([ADR-0043](docs/adr/0043-remote-check.md)): it runs the whole check for the committed work on cephi-server, so it needs Tailscale on. Do not run Docker on the Mac. `npm run check` itself needs Node 22.18 or later, Cargo and a running Docker, which is what GitHub's CI has. On a new checkout, run `npm ci` first, because the gate uses the packages' dependencies. `npm run advisories` also needs `cargo-deny` (`brew install cargo-deny`) and the network, so it is not part of `npm run check`. Packages with code: `packages/pipeline` (screening in Rust, covered by the Cargo workspace at the root, and the try-feed script in TypeScript), `packages/feeds` (the four company feeds in Rust, an adapter, see [packages/feeds/AGENTS.md](packages/feeds/AGENTS.md)), `packages/db` (the Postgres adapter, see [packages/db/AGENTS.md](packages/db/AGENTS.md)), `packages/storage` (the file store adapter, see [packages/storage/AGENTS.md](packages/storage/AGENTS.md)), `packages/resume` (the Claude API adapter that reads a résumé, see [packages/resume/AGENTS.md](packages/resume/AGENTS.md)), `packages/langfuse` (the adapter that sends traces to Langfuse, see [packages/langfuse/AGENTS.md](packages/langfuse/AGENTS.md)), `packages/reporting` (the adapter that sends errors to GlitchTip and page views to Umami, see [packages/reporting/AGENTS.md](packages/reporting/AGENTS.md)), `apps/backend` (the tools server, see [apps/backend/AGENTS.md](apps/backend/AGENTS.md)), `apps/worker` (fills employers' forms in Chromium and, after the gate, may click Submit once, see [apps/worker/AGENTS.md](apps/worker/AGENTS.md)), `packages/worker-client` (the backend's calls to it, see [packages/worker-client/AGENTS.md](packages/worker-client/AGENTS.md)), `packages/api` (the dashboard API description and its samples, see [packages/api/AGENTS.md](packages/api/AGENTS.md)) and `apps/dashboard` (login, shell, Home with the apply queue, Jobs board, application view and Profile page with application answers, reading the API, see [apps/dashboard/AGENTS.md](apps/dashboard/AGENTS.md)). `npm run check:deploy` runs the slow container checks of the dev backend's image and deploy scripts (Docker must be running); CI runs it too. Add a `check` script to a package when you add code to it. Run the dashboard with `npm run dev --workspace @axoflow/dashboard`. A disposable loopback stack (Postgres, MinIO, backend, Vite, seeded account) is [docs/test-env.md](docs/test-env.md); exercise a change to app behavior there.

## Software factory

Features are built through the Cephi software factory (`/factory`, [ADR-0015](docs/adr/0015-software-factory.md)). Its gate is `npm run check:remote`, set in `factory/config.json`. Each job is implemented on its own feature branch, a factory job on `factory/<id>`, started from `dev`. Push that feature branch and open a pull request into `dev`. Do not commit on `dev`, and do not push `dev` ([ADR-0035](docs/adr/0035-pull-requests-into-dev.md)). On a new checkout, run `skills/factory/install.sh <this repo>` from the private [axoflow-factory](https://github.com/gourav-beura/axoflow-factory) repo, a copy of the Cephi factory and the skills its jobs use.

## Boundaries

**Always**
- Update docs in the same change as the behavior they describe.
- Follow [docs/engineering-rules.md](docs/engineering-rules.md) for every code change. A reviewer fails a change that breaks it.
- Record decisions with the `record-decision` skill.
- Keep personal data (résumé, profile, answers) in `private/` or Postgres.

**Ask first**
- Submitting a real application, or sending any email or message.
- Changing the database schema once it holds data.
- Adding a paid service or a new dependency.

**Never**
- Commit secrets or personal data.
- Make the agent claim experience or facts the profile does not contain.
- Submit without passing the gate.
- Let a test submit to a real employer.
- Automate a LinkedIn account.

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- For codebase questions, first run `graphify query "<question>"` when graphify-out/graph.json exists. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).

The graph is local and ignored by Git. Build it with `graphify update .` (code only, no model cost). The `graphify` command comes from the `graphifyy` Python package.
