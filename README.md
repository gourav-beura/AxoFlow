# AxoFlow

An agent-driven job application pipeline.

**Status:** design stage. Job screening and the four company feeds are built; the rest is not.

| Read | For |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | How it works |
| [docs/](docs/README.md) | Product, roadmap, decisions |
| [AGENTS.md](AGENTS.md) | Working in this repo with a coding agent |

Needs Node 22.18 or later and Cargo (Rust), because the gate runs the Rust checks.

`npm run advisories` also needs `cargo-deny` (`brew install cargo-deny`) and the network. Nothing else needs it.

```bash
npm ci
npm run check
```

`npm ci` installs the packages' dependencies, and is needed once per checkout before `npm run check`.
