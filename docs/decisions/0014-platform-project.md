# 0014 — The platform project

Date: 2026-11-30
Status: accepted; amended by 0025 (keys belong in the environment; the sandbox mounts the platform project)

## Context

ADR 0008 made Pi's `models.json` and `settings.json` the single platform configuration; ADR 0013 called the agent directory the platform's configuration. It lived beside the database (`.data/agent`, `/data/agent` in the container), outside every project, so the owner could only edit it through Settings or a shell. The owner wants that configuration to be an ordinary project in bangent, present by default and openable in New chat, so the agent can adjust it like any other project.

## Decision

- **The default agent directory is a project.** With neither `PI_CODING_AGENT_DIR` nor an explicit agent directory, the server uses `<workspace root>/platform`: `~/.local/share/bangent/workspaces/platform` on Linux, `/workspace/platform` in the container. It creates the directory 0700 and writes `AGENTS.md` and `README.md` once; it never overwrites files the owner edits. `PI_CODING_AGENT_DIR` still overrides it, including deployments that keep the old `/data/agent`.
- **It is a normal project.** It appears in New chat and the session rail like every directory directly in the workspace root, and a session opened there runs Pi with that directory as its cwd. The project name `platform` is reserved: a project with that name is the platform configuration.
- **Settings and the agent edit the same files.** `/settings` still writes `models.json` and `settings.json`; the agent in the `platform` project edits those files with its normal tools. A running prompt is not cut; the next prompt starts on the new files. The model picker reads Pi's view of the same directory.
- **Keys may be readable by the agent.** `models.json` and `auth.json` now live inside a project, so the agent can read a literal key with `read` or `bash`. This is the owner's trusted, single-owner project; a deployment that does not want keys in a project uses `$NAME`/`!command` in `models.json`, or sets `PI_CODING_AGENT_DIR` to a directory outside the workspace.
- **Storage.** The platform project lives on the workspace volume (`/workspace`), not the data volume (`/data`); it holds `models.json`, `settings.json`, `auth.json`, extensions, skills, prompts, `trust.json` and `sessions/`. The database and attachments stay in `/data`. Backups need both volumes.
- **Migration.** An existing `agent` beside the database is not read by default. Move its files to `<workspace>/platform`, or set `PI_CODING_AGENT_DIR=<old path>`. The pre-alpha project does not move it automatically; the old directory is the operator's to keep or remove.

## Consequences

- The owner can open `platform`, ask the agent to change the default model, add an extension, or edit a prompt, and see the next prompt use it.
- The platform configuration is visible in the project list, which is the point; it also means it can be edited by any session in that project. One owner, no sandbox: the trust boundary is the environment, as before.
- `BANGENT_PI_AGENT_DIR` remains removed (ADR 0008); `PI_CODING_AGENT_DIR` is the override, and the server names it in its startup line and Settings path.
- The Docker image no longer sets `PI_CODING_AGENT_DIR`; the default platform project is created under `/workspace`. A deployment that keeps `/data/agent` sets the variable explicitly.

## Tests

- `packages/server/test/platform-project.test.ts`: with no agent directory, the server creates `<workspace>/platform`, writes its instructions, lists it in `Projects`, creates a session in it, and the fake model's write lands in that project.
- `docs/local-auth.md`, `README.md` and the design/runtime notes name the same default.
