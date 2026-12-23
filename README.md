# AxoFlow

An agent-driven job application pipeline.

**Status:** design stage. Job screening, the four company feeds, the Postgres adapter, the job leases and the tools server are built; the rest is not.

| Read | For |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | How it works |
| [docs/](docs/README.md) | Product, roadmap, decisions |
| [docs/deploy.md](docs/deploy.md) | Pull request checks, and the dev and prod sites |
| [AGENTS.md](AGENTS.md) | Working in this repo with a coding agent |

Needs Node 22.18 or later, Cargo (Rust) and Docker, because the gate runs the Rust checks and the database tests. On macOS, start Docker Desktop first: the tests start a throwaway Postgres container, and the gate fails with a message if Docker is not running. The first run downloads the Postgres image.

`npm run advisories` also needs `cargo-deny` (`brew install cargo-deny`) and the network. Nothing else needs it.

```bash
npm ci
npm run check
```

`npm ci` installs the packages' dependencies, and is needed once per checkout before `npm run check`.
