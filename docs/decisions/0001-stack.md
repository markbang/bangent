# 0001 — Stack

Date: 2026-11-26
Status: accepted

## Context

A single-user, self-hosted personal agent. Phone-first web UI, real isolation for tool execution, one-command deployment on a machine the owner controls.

## Decision

- Pi as the harness, running inside the sandbox in RPC mode, so its tools are native and a paused sandbox freezes the agent with it.
- E2B as the sandbox API. Embed when the host has KVM; E2B Cloud otherwise. We do not implement our own VM layer.
- Bun + Hono outside, TanStack Start inside for SSR. Two entries in dev (vite, bun) is accepted.
- AI SDK UI for chat state and streams; the contract is Pi events → UIMessage parts plus a resumable cursor.
- UI SDK for behavior, StyleX for styling. Base UI and Tailwind are excluded: each would duplicate a layer.
- `@pierre/diffs` and `@pierre/trees` for code and file rendering.
- SQLite and files; no Postgres, no Redis.

## Consequences

Four young dependencies (Start, Vite 8, StyleX, UI SDK beta) share one stack, so the v0 surface stays small and upgrades are spiked before adoption. Sandbox capability depends on KVM; without it the project still works but requires an E2B API key.
