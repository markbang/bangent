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
- Base UI for every standard widget (dialog, menu, select, tabs, switch, tooltip, popover, slider): it is the component layer we do not rebuild.
- UI SDK only for behavior Base UI does not ship — canvas selection, split-pane drag and resize, mobile swipe sheets, focus recovery, and agent-generated surfaces. It never re-implements a widget Base UI already has.
- StyleX for styling both. Tailwind is excluded: it would duplicate the styling layer.
- `@pierre/diffs` and `@pierre/trees` for code and file rendering.
- SQLite and files; no Postgres, no Redis.

## Consequences

Five dependencies of different maturity share one stack (Start 1.x, Vite 8, StyleX 0.x, UI SDK beta, Base UI 1.x), so the v0 surface stays small and upgrades are spiked before adoption. The Base UI / UI SDK split is a rule, not a preference: a widget has exactly one owner. Sandbox capability depends on KVM; without it the project still works but requires an E2B API key.
