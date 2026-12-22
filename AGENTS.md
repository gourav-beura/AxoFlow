# AGENTS.md

AxoFlow is an agent-driven job application pipeline: Hermes, Postgres, an apply worker and a thin dashboard.

## Read first

- [ARCHITECTURE.md](ARCHITECTURE.md): how the parts fit, and the invariants.
- [MEMORIES.md](MEMORIES.md): facts and pitfalls already learned.
- [docs/roadmap.md](docs/roadmap.md): what to build next and what is still undecided.

Each package has its own `AGENTS.md` with local rules. Read it before editing there.

## Commands

```bash
npm run check    # markdown links, skill files, then each package's checks
```

Run it before saying a change is done. Only `packages/pipeline` has code so far. Add a `check` script to a package when you add code to it.

## Software factory

Features are built through the Cephi software factory (`/factory`, [ADR-0015](docs/adr/0015-software-factory.md)). Its gate is `npm run check`, set in `factory/config.json`, and jobs merge into `fresh-start`. On a new checkout, run `skills/factory/install.sh <this repo>` from the `cephi-software-factory` repo.

## Boundaries

**Always**
- Update docs in the same change as the behavior they describe.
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
