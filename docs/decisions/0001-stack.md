# 0001 — Stack

Date: 2026-11-26
Status: accepted; amended by 0013 (the executor, approval and AI SDK UI parts) and 0026 (the widget split)

## Context

A single-user, self-hosted personal agent. Phone-first web UI, real isolation for tool execution, one-command deployment on a machine the owner controls.

## Decision

- Pi as the harness, running inside the sandbox in RPC mode, so its tools are native and a paused sandbox freezes the agent with it.
- E2B as the sandbox API. Embed when the host has KVM; E2B Cloud otherwise. We do not implement our own VM layer.
- Bun + Hono outside, TanStack Start inside for SSR. Two entries in dev (vite, bun) is accepted.
- AI SDK UI for chat state and streams; the contract is Pi events → UIMessage parts plus a resumable cursor.
- Base UI for every standard widget (dialog, menu, select, tabs, switch, tooltip, popover, slider): it is the component layer we do not rebuild. *Superseded by 0026: UI SDK owns every widget.*
- UI SDK only for behavior Base UI does not ship — canvas selection, split-pane drag and resize, mobile swipe sheets, focus recovery, and agent-generated surfaces. It never re-implements a widget Base UI already has. *Superseded by 0026.*
- StyleX for styling both. Tailwind is excluded: it would duplicate the styling layer.
- `@pierre/diffs` and `@pierre/trees` for code and file rendering.
- SQLite and files; no Postgres, no Redis.

## Consequences

Five dependencies of different maturity share one stack (Start 1.x, Vite 8, StyleX 0.x, UI SDK beta, Base UI 1.x), so the v0 surface stays small and upgrades are spiked before adoption. The Base UI / UI SDK split is a rule, not a preference: a widget has exactly one owner. Sandbox capability depends on KVM; without it the project still works but requires an E2B API key.

## Amendment: local-first

Date: 2026-11-27

The decisions above stay as history. Where they conflict with this amendment, this amendment wins.

### Change

- Agent tools run in exactly two places: a trusted local workspace, or an isolated execution environment; never run untrusted code on an unisolated third-party machine.
- v0 has one executor, `local`. Commands run on the user's computer, as the user, with the user's shell, `PATH`, `HOME` and logged-in state. The working directory starts at the project root. Destructive commands go through inline approval first.
- Pi runs as a local process in the project instead of inside a sandbox.
- The workspace is the real project directory. Checkpoints are directory snapshots of it; rewind is an atomic directory switch. See `docs/design/runtime.md`.
- E2B (Embed or Cloud) and any `sandboxed` executor move behind the same Executor interface as a future isolated executor. Neither is part of v0. `sandboxed` is absent on macOS for now.

### Why

- This is a personal agent on the user's own computer. Its job is the user's projects, with the user's tools and logins.
- `local` works on any machine without KVM and without an E2B key. The original decision made the product depend on one of the two.
- A weak sandbox presented as isolation is worse than none: it invites running code that it cannot actually contain. v0 offers no isolation and says so.
- Images, templates, tool-installation layers and credential profiles existed only to rebuild the user's environment inside a sandbox. Running in that environment removes that machinery.

### Cost

- Code runs as the user, with the user's whole home directory and network. A mistaken or misled command can read credentials, change files anywhere the user can, and reach any service, including the product server.
- Checkpoints cover only the project directory. Global installs, `~/.config`, `~/.npm` and other caches, shell history, environment variables, running processes, network state and external databases are never rolled back.
- Approval is a guardrail, not isolation. It catches the destructive commands it recognises, and static inspection misses some.
- A paused session no longer freezes the agent; a server restart ends running commands.
- Untrusted code has no place to run in v0. It needs the future isolated executor or E2B.
- Spike 2 in `docs/spikes.md` (sandbox + Pi) tests the E2B path; it now applies to the future isolated executor, not to v0.

## Amendment: Geist as the visual system

Date: 2026-11-29

Use [Vercel Geist](https://vercel.com/geist/introduction) for typography, colours, control states and materials, through Bangent’s existing StyleX tokens. It is a visual reference, not a second widget runtime. UI SDK owns the widgets (0026). Ship the two licensed WOFF2 files with the app instead of introducing a Next.js or external font-service dependency. [Page rules and adaptations](../../DESIGN.md#page-rules).
