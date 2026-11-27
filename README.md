# bangent

A personal agent that runs on your own computer.

One conversation is one workspace: a project directory on your machine. The agent harness (Pi) and its tools run as you, in that directory, with your shell, `PATH` and logins. Destructive commands go through inline approval first. Checkpoints cover the project directory only; nothing outside it is rolled back. There is no isolation in v0: run it only on code you trust. Isolated execution is future work. The web app is a phone-first chat with the tools' output rendered honestly: diffs, terminals, files.

## Status

Pre-alpha. v0 is local-first (`docs/decisions/0001-stack.md`, `docs/design/runtime.md`). Setup spikes are in `docs/spikes.md`.

## Stack

| Layer | Choice |
|---|---|
| Agent | [Pi](https://pi.dev) 1.x, `pi --mode rpc`, a local process in the project directory |
| Execution | `local`: commands run as the user in the project directory; isolated execution is future work |
| Server | Bun + Hono as the outer fetch handler; TanStack Start for SSR |
| Chat UI | AI SDK UI (`ai` 7, `@ai-sdk/react` 4) |
| Widgets | Base UI (`@base-ui/react`) |
| Behaviors | UI SDK (`@ui-sdk/core`, `@ui-sdk/react`), only what Base UI does not ship |
| Styling | StyleX |
| Diffs and files | `@pierre/diffs`, `@pierre/trees` |
| Data | `bun:sqlite` + files on disk |

Deliberate exclusions: Tailwind, Postgres, Redis, multi-tenancy.

## Run

```bash
bun install
bun dev        # vite on :3000, proxies /api to bun on :3001
bun start      # production: one bun server
```

## Layout

```
apps/web        Bun server + TanStack Start app
packages/ui     Base UI widget wrappers and UI SDK behaviors, StyleX styles
docs            decisions, spikes, notes
```
