# ADR-0004: TypeScript and npm workspaces

Status: Superseded by [ADR-0018](0018-react-and-rust.md) (2026-12-21)

## Decision

`apps/` and `packages/` are TypeScript, managed with npm workspaces. The dashboard uses Next.js.

## Why

The apply engine being reused is JavaScript, and its dashboard is Next.js. npm workspaces needs no extra tool on either machine.
