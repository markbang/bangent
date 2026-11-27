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

## Run it locally

1. Install:

   ```bash
   bun install
   ```

2. Choose the agent's credential. The real agent is Pi on Anthropic; pick one source (`docs/local-auth.md`):

   ```bash
   export BANGENT_PROVIDER=pi

   # Claude Pro or Max subscription, no key in any file (recommended):
   claude setup-token                    # prints a long-lived token
   read -rs ANTHROPIC_OAUTH_TOKEN && export ANTHROPIC_OAUTH_TOKEN   # paste it; nothing is echoed or saved

   # or an existing Pi login:
   pi auth login anthropic
   export BANGENT_PI_AGENT_DIR="$HOME/.pi/agent"

   # or an API key:
   read -rs ANTHROPIC_API_KEY && export ANTHROPIC_API_KEY
   ```

   `BANGENT_PI_MODEL` picks the model (default `claude-sonnet-4-5`). `bun run pi:check` sends one `Hi` with that credential and reports the model and latency.

3. Start:

   ```bash
   bun dev
   ```

   Run it in the same shell as step 2, so it sees those variables. Open http://localhost:3000. The first line names the provider: `bangent provider: pi (model …) (requested=pi, effective=pi)`. With `BANGENT_PROVIDER=pi` and no credential it says `bangent provider: pi is unavailable: …` and every chat answers with that error; it never falls back to fake. `bun dev` runs Vite with hot reload and the Bun API on :3001 (`BANGENT_API_PORT`), with `/api` proxied to it; Ctrl-C stops both. For production: `bun run build && bun start` (one server on `PORT`, default 3000). Workspaces live in `~/.local/share/bangent/workspaces` (macOS: `~/Library/Application Support/bangent/workspaces`); `BANGENT_WORKSPACE_ROOT` moves them, never into this repository.

**UI only.** Skip step 2: with no `BANGENT_PROVIDER`, startup says `bangent provider: fake (requested=fake, effective=fake)` and replies are fake. No agent or model runs and nothing is sent anywhere.

## Layout

```
apps/web        Bun server + TanStack Start app
packages/ui     Base UI widget wrappers and UI SDK behaviors, StyleX styles
docs            decisions, spikes, notes
```
