# ADR-0035: Land each job through a pull request into dev

Status: Accepted (2026-12-22)

## Decision

Each job is implemented on its own feature branch. That branch is pushed, and a pull request merges it into `dev`. `dev` is not committed to directly, and it is not pushed directly.

A factory job uses its `factory/<id>` branch as that feature branch. `factory/config.json` names `dev` as the branch a job starts from.

## Why

Two checkouts change this repo. A direct push to `dev` would land one job without a pull request against the branch the other checkout also uses.

## Consequences

- `fresh-start` is no longer the branch jobs merge into.
- The factory may still merge an approved job locally. That local merge is not a push of `dev`. The change reaches `origin/dev` only through the pull request from the job's feature branch.
- `main` stays the production branch. This decision does not say when `dev` is merged into `main`.
