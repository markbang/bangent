# bangent

A personal agent that lives in a box you own.

One conversation is one sandbox. The agent harness (Pi) runs inside the sandbox with its tools, so it can read, write and execute in real isolation; the host only runs the control plane — create, pause, resume, forward events, persist. The web app is a phone-first chat with the tools' output rendered honestly: diffs, terminals, files.

## Status

Pre-alpha. Three setup spikes must pass before feature work (see `docs/spikes.md`).

## Stack

| Layer | Choice |
|---|---|
| Agent | [Pi](https://pi.dev) 1.x, `pi --mode rpc`, inside the sandbox |
| Sandbox | E2B (Embed on a KVM host, or E2B Cloud) |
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

Docker:

```bash
docker compose up
```

## Layout

```
apps/web        Bun server + TanStack Start app
packages/ui     Base UI widget wrappers and UI SDK behaviors, StyleX styles
packages/agent  Pi session control, event mapping, sandbox provider
docs            decisions, spikes, notes
```
