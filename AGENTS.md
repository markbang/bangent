# AGENTS.md

Rules for any agent working in this repository.

## Product invariants

- `packages/agent` runs Pi in its own process through Pi's SDK, composed as the `pi` CLI composes it: in the session's project directory, with the platform's agent directory (the `platform` project under the workspace root, or `PI_CODING_AGENT_DIR`; never the server user's `~/.pi/agent`) and the agent service's environment, every tool, extension, skill and prompt template on. A Pi extension works unchanged. Pi owns its built-in tools ([ADR 0013](docs/decisions/0013-pi-in-the-server.md)); the default `bangent` extension is an ordinary client of the platform API ([ADR 0021](docs/decisions/0021-platform-client.md)).
- Pi thinks in the agent service; its tools act in the sandbox. With `BANGENT_SANDBOX_URL` set, Pi's built-in tools and `!` commands keep Pi's definitions and only their operations cross to `packages/sandbox`. Sandbox commands cannot reach `/data` or model keys. The platform project stays in the agent service: files only, no commands ([ADR 0019](docs/decisions/0019-tools-act-in-a-sandbox.md)).
- Approval is an extension's job; bangent renders its dialog. The agent has passwordless root in the sandbox, so a session installs what it needs; what the deployment must keep goes into `deploy/Dockerfile` ([ADR 0017](docs/decisions/0017-the-agent-has-root-in-the-container.md)).
- A run belongs to Pi, not to a connection: only Stop ends it.
- The server process is stateless. Pi's session file is the conversation; bangent stores no transcript. API restarts leave runs and cursors intact. After an agent restart sessions survive in Pi's files, a run in flight is picked up by the next start, and a client whose cursor is gone starts again from a snapshot. The sandbox keeps what the agent installs ([ADR 0020](docs/decisions/0020-runs-survive-a-deploy.md)).
- Secrets never go into a log.
- The browser talks only to `server`. It authenticates the owner and streams requests to `agent`; only `agent` starts Pi ([ADR 0022](docs/decisions/0022-agent-service.md)).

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
- Hono owns the public `/api`, SSE transport and auth in `packages/server`; authenticated agent routes and event production live in `packages/agent`. TanStack Start owns HTML and server routes, in `apps/web`. Do not move one into the other without an ADR.
- The API contract lives in `packages/protocol`; clients call the API through `packages/sdk`. Neither imports anything else at run time.
- Standard widgets come from Base UI (`@base-ui/react`), wrapped once in `packages/ui`. Page code never reimplements focus, keyboard navigation, popups, menus or dialogs.
- UI SDK primitives are for behavior Base UI does not ship (canvas selection, split-pane drag/resize, swipe sheets, focus recovery, agent-generated surfaces), and never for a widget Base UI already provides.
- Styles are StyleX. No Tailwind classes, no inline style objects.
- Runtime code uses Bun's API wherever Bun has one (`Bun.CryptoHasher`, `Bun.env`, `Bun.inspect`, `Bun.sleep`, `Bun.spawn`, `CompressionStream`). `node:path`, `node:fs` and `node:os` stay, because Bun implements them and ships no API for the work they do; `scripts/check-server-boundary.ts` names the Bun API for every other `node:` specifier ([ADR 0024](docs/decisions/0024-bun-over-node-builtins.md)).
- Dependency versions are pinned exactly. Beta upgrades (UI SDK, Start, StyleX) need a spike first.

## Tests

Test observable behavior, not implementation details. Pick the cheapest check that catches the regression.

1. Unit: the session reducer (Pi records → `SessionView`) on captured Pi runs, transcript blocks, SQL queries.
2. Integration: call the Hono app directly with `app.fetch(new Request(...))`; real Pi on the stub model (`BANGENT_PROVIDER=fake`), projects in a temporary directory. No ports, no Docker.
3. Structural: lint/import guards — client code cannot import server-only modules; the protocol and SDK import only each other at run time; routes and ownership come from one source.
4. Nightly: one end-to-end run with a stub model in a temporary project directory; asserts a written file lands in the project and a session survives a server restart.

Never: CSS snapshots, UI snapshot tests, assertions on React internals or on Pi's own parser.

## Git

- Conventional commits.
- One change per PR; keep unrelated changes out.
- CI must be green before merge.
- Every PR states its blast radius and how to roll back.
- Attach evidence: commands run, key output, and screenshots for visual changes.

## Docs

Decisions go in `docs/decisions/NNNN-title.md`. Measured facts cite how they were measured.
