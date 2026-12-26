# AxoFlow

An agent-driven job application pipeline.

**Status:** design stage. Job screening, the four company feeds, the pull that saves matching jobs three times a day, the Postgres adapter, the job leases and the tools server are built; the rest is not.

| Read | For |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | How it works |
| [docs/](docs/README.md) | Product, roadmap, decisions |
| [docs/deploy.md](docs/deploy.md) | Pull request checks, the dev app and the prod site |
| [AGENTS.md](AGENTS.md) | Working in this repo with a coding agent |

To check committed work, run `npm run check:remote`. It runs on cephi-server and needs only Node 22.18 or later, git, SSH and Tailscale on this machine ([ADR-0043](docs/adr/0043-remote-check.md)). `npm run check`, which CI runs, also needs Cargo and Docker.

`npm run advisories` also needs `cargo-deny` (`brew install cargo-deny`) and the network. Nothing else needs it.

```bash
npm ci
npm run check
```

`npm ci` installs the packages' dependencies, and is needed once per checkout before `npm run check`.
