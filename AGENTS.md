# AGENTS.md

Rules for any agent working in this repository.

## Product invariants

- Agent tools run in exactly two places: a trusted local workspace, or an isolated execution environment; never run untrusted code on an unisolated third-party machine.
- The server starts commands in the local workspace, as the user, with the user's environment. v0 creates no sandbox, image, template or credential profile, and adds no credentials to a command.
- Destructive commands start only after the user approves them inline. Approval is a guardrail, not isolation.
- Secrets never go into a log.
- The host can restart at any time: sessions, event logs and cursors must survive it.
- The browser talks to the Bun server; only the server starts commands.

## Style

Before adding or changing a page or shared control, use the [Geist foundations and acceptance checks in DESIGN.md](DESIGN.md#page-rules).

The bar is Linear's site and Apple Notes: simple goal, simple architecture, simple design, simple implementation.

- Accept a change only when it makes the task clearer to the user (UX), the implementation easier to maintain (DX), and the action and state easier for an agent to discover (AX). Verify the existing workflow still works.
- Group by task, not by cards or ruled rows. A composer and its toolbar are one input with one boundary. Use type and whitespace between messages. Elevation is only for real layers (menu, dialog): one hairline, no shadow.
- No slogans, no marketing copy, no helper text, no secondary labels. If a page needs explanation to be understood, change the layout.
- Use Geist Sans for the interface and Geist Mono for machine output. Keep the 15 px nominal body, 13 px floor and one display size per page.
- Use the shared Geist light/dark roles in `packages/ui` and `docs/design/tokens.json`. Primary actions invert foreground and surface; reserve colour for focus, links and meaning. No hex or magic px in components.

## Code

- TypeScript strict. Bun for scripts and tests.
- Hono owns `/api`, SSE and auth, in `packages/server`. TanStack Start owns HTML and server routes, in `apps/web`. Do not move one into the other without an ADR.
- The API contract lives in `packages/protocol`; clients call the API through `packages/sdk`. Neither imports anything else at run time.
- Standard widgets come from Base UI (`@base-ui/react`), wrapped once in `packages/ui`. Page code never reimplements focus, keyboard navigation, popups, menus or dialogs.
- UI SDK primitives are for behavior Base UI does not ship (canvas selection, split-pane drag/resize, swipe sheets, focus recovery, agent-generated surfaces), and never for a widget Base UI already provides.
- Styles are StyleX. No Tailwind classes, no inline style objects.
- Dependency versions are pinned exactly. Beta upgrades (UI SDK, Start, StyleX) need a spike first.

## Tests

Test observable behavior, not implementation details. Pick the cheapest check that catches the regression.

1. Unit: event mapping (Pi JSON → UIMessage parts), cursor replay, SQL queries.
2. Integration: call the Hono app directly with `app.fetch(new Request(...))`; a local workspace in a temporary directory, a fake executor, a fake model. No ports, no Docker.
3. Structural: lint/import guards — client code cannot import server-only modules; the protocol and SDK import only each other at run time; no v0 module imports the E2B SDK, and only a future isolated executor may; routes and ownership come from one source.
4. Nightly: one end-to-end run with a stub model and the local executor in a temporary project directory; asserts a written file lands in the project, a checkpoint rewinds it, and a session survives a server restart.

Never: CSS snapshots, UI snapshot tests, assertions on React internals or on Pi's own parser.

## Git

- Conventional commits.
- One change per PR; keep unrelated changes out.
- CI must be green before merge.
- Every PR states its blast radius and how to roll back.
- Attach evidence: commands run, key output, and screenshots for visual changes.

## Docs

Decisions go in `docs/decisions/NNNN-title.md`. Measured facts cite how they were measured.
