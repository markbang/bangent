# 0025 — The platform project is a project like any other

Date: 2026-12-01
Status: accepted
Amends: 0019 (tools act in a sandbox) — its "the platform project stays in the server" item and its consequence "in the platform project the agent edits files but cannot run commands".

## Context

0019 kept the platform's agent directory out of the sandbox because it held the model keys: compose shadowed `/workspace/platform` with an empty tmpfs, tool calls on paths inside it were routed to the server's filesystem, and commands were refused there.

The platform project then stopped holding credentials: a provider's key is the agent service's environment variable (`docs/local-auth.md`), and a key stored through Settings is the owner's own choice (`0014`). With the keys gone, the shadow became a read-only mount of the same directory, so commands could read the platform project but still not write it — and `bash` and `!` kept failing there with `Commands run in the sandbox, which cannot see …`.

That split was a platform problem in a place that has no platform problem: `platform` is a project, listed in New chat like the rest, and the agent must be able to run the commands the owner asks for in it — `git`, `bun test`, a build — as it can in any other.

## Decision

- **One filesystem for tools.** Pi's `read`, `write`, `edit`, `ls`, `grep`, `find`, `bash` and `!` all act in the sandbox, whatever the path. `packages/agent/src/pi/sandbox-tools.ts` keeps no private-path routing; its only server-side path is the file Pi's bash tool writes when it truncates a command's output, which the next `read` must reach.
- **The sandbox gets the whole workspace, read-write.** `deploy/docker-compose.yml` drops the read-only `subpath` mount of `/workspace/platform` and the `workspace-init` service that existed to create it. The same `workspace` volume is mounted at `/workspace` in the agent and the sandbox, as the same uid.
- **Credentials live in the environment, not in a project.** A key belongs in the agent service's environment (`deploy/.env`, `services.agent.environment`) or in `models.json` as `$VARIABLE`. Anything stored in `/workspace/platform` — `models.json` with a literal key, `auth.json`, a header, a backup — is readable and now writable by sandbox commands, and that is the owner's decision to make.
- **No file is special.** The viewer used to refuse `models.json` and `auth.json` in the agent directory (`packages/agent/src/files/preview.ts`); that list is gone, so the owner can open every file in a project from the pane, keys included. The viewer's other bounds stand: inside the project only, no link through a directory, a size limit, and an attachment response that is never a document on the app's origin.

## Measured

`packages/server/test/sandbox.test.ts`, with `BANGENT_SANDBOX_URL` set and the sandbox service in-process: a session in the `platform` project runs `[[bash: printf 'from the sandbox' > made.txt]]` through `/exec` and the file appears in the project, and `write` goes to `/fs` — the same calls as in any other project. `packages/server/test/file-preview.test.ts`: the platform project's `models.json` opens in the viewer like any other file. `bun test` 198 pass, `bun run typecheck` and `bun run lint` clean.

## Consequences

- A command in the platform project can now change Pi's own configuration, its session files under `sessions/`, and its extensions. A session there is as trusted as the owner's shell; that is what editing the platform from a chat means.
- Sandbox commands can read every project and write the platform project, so a prompt-injected command can persist across sessions by editing `settings.json` or an extension. The boundary 0019 drew was against the server's process, `/data` and the keys, and it still holds.
- Deploying this recreates the sandbox (`up -d` sees the changed mounts); the agent keeps its `sessions/`, because only the mount set changes, not the volumes.
- A deployment that points `PI_CODING_AGENT_DIR` outside the workspace root keeps its configuration out of every tool's reach: nothing mounts that directory, so `read` and `edit` there fail as a path the sandbox does not have.
