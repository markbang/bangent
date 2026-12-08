# CLAUDE.md

@AGENTS.md

## Working here

- Read `AGENTS.md` before changing anything; its invariants and test rules are not optional.
- `docs/architecture.md` is the system as it is now: read it before work that crosses a service or package, and update it, with `architecture.zh-CN.md`, when that work moves a boundary. Why each boundary sits where it does is in `docs/decisions/` (index: its `README.md`).
- `docs/spikes.md` defines the three setup spikes that gate feature work.
- Do not add dependencies that duplicate a layer already chosen in `docs/decisions/0001-stack.md`.
