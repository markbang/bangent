# AGENTS.md

## Invariants

- Only `packages/agent` starts Pi, through Pi's SDK with the platform's agent directory, never `~/.pi/agent`. The browser talks only to `packages/server`.
- Pi thinks in the agent service; its tools act in the sandbox, which cannot reach `/data` or model keys.
- A run belongs to Pi, not to a connection: only Stop ends it.
- The server is stateless: Pi's session file is the conversation; bangent stores no transcript.
- Secrets never go into a log.

## Code

- `packages/server` (Hono) owns `/api`, SSE and auth; `apps/web` (TanStack Start) owns HTML. `packages/protocol` and `packages/sdk` import only each other at run time.
- Widgets come from UI SDK, wrapped once in `packages/ui`. Styles are StyleX on the shared tokens.
- Use Bun's API over `node:` builtins; `bun test` enforces it.
- Pin dependency versions exactly.
- Before changing a page or shared control, follow [DESIGN.md](DESIGN.md#page-rules). If a page needs explaining, change the layout.

## Tests

- Default to integration tests through public interfaces. Use real components and fake only external boundaries. Call `app.fetch(new Request(...))` with `BANGENT_PROVIDER=fake`: no ports, no Docker.
- Run existing coverage first. Add a test only for a distinct regression risk, not for each function or layer.
- Reserve unit tests for isolated algorithms, state transitions and edge cases. No snapshot tests. See [Choosing a test](CONTRIBUTING.md#tests).
