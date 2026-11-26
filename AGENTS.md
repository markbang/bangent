# AGENTS.md

Rules for any agent working in this repository.

## Product invariants

- One conversation is one sandbox. Never execute agent tools on the host.
- Secrets enter a sandbox at creation only; never into a template, an image, or a log.
- The host can restart at any time: sessions, event logs and cursors must survive it.
- The browser talks to the Bun server; only the server talks to the sandbox.

## Style

The bar is Linear's site and Apple Notes: simple goal, simple architecture, simple design, simple implementation.

- No cards. No bordered or tinted containers with radius and shadow. Hierarchy comes from type and whitespace; one hairline weight separates things. Elevation exists only for real layers (menu, dialog), and then it is one hairline, no shadow.
- No slogans, no marketing copy, no helper text, no secondary labels. If a page needs explanation to be understood, change the layout.
- Type carries the hierarchy: 15 px body, 13 px floor, one display size per page. Mono for anything the machine wrote.
- Colour is ink, paper, iris, ember. Ember only for attention. Tokens live in `packages/ui` and in `docs/design/tokens.json`; no hex or magic px in components.

## Code

- TypeScript strict. Bun for scripts and tests.
- Hono owns `/api`, SSE and auth. TanStack Start owns HTML and server routes. Do not move one into the other without an ADR.
- Standard widgets come from Base UI (`@base-ui/react`), wrapped once in `packages/ui`. Page code never reimplements focus, keyboard navigation, popups, menus or dialogs.
- UI SDK primitives are for behavior Base UI does not ship (canvas selection, split-pane drag/resize, swipe sheets, focus recovery, agent-generated surfaces), and never for a widget Base UI already provides.
- Styles are StyleX. No Tailwind classes, no inline style objects.
- Dependency versions are pinned exactly. Beta upgrades (UI SDK, Start, StyleX) need a spike first.

## Tests

Test observable behavior, not implementation details. Pick the cheapest check that catches the regression.

1. Unit: event mapping (Pi JSON → UIMessage parts), cursor replay, SQL queries.
2. Integration: call the Hono app directly with `app.fetch(new Request(...))`; fake sandbox provider, fake model. No ports, no Docker.
3. Structural: lint/import guards — client code cannot import server-only modules; exactly one module imports the E2B SDK; routes and ownership come from one source.
4. Nightly: one compose end-to-end with a stub model inside the sandbox; asserts a written file lands in the sandbox and a paused session resumes.

Never: CSS snapshots, UI snapshot tests, assertions on React internals or on Pi's own parser.

## Git

- Code work is dispatched to Claude Code with one session per task (`--session <task-name>`); follow-ups resume that session, never a new one per message.
- Conventional commits.
- One change per PR; green CI before merge; at most two open PRs at a time.
- Every PR states the blast radius and how to roll back, and attaches evidence: commands run, key output, screenshots for visual changes.

## Docs

Decisions go in `docs/decisions/NNNN-title.md`. Measured facts cite how they were measured.
