# 0019 — Pi thinks in the server; its tools act in a sandbox

Date: 2026-11-30
Status: accepted
Amends: 0013 (its "isolation is the environment" item, and the consequence that an extension or command can take the server down), 0017 (root now lives in the sandbox, not the server).
Amended by: 0025 (the platform project is a project like any other) — its "the platform project stays in the server" item and the consequence "in the platform project the agent edits files but cannot run commands" are superseded; every other item stands.

## Context

0013 put Pi and everything it runs in one process, in one container, and called the container the boundary. 0017 then gave the agent root in that container. The boundary held against the host, but not against the agent hitting the server itself.

On 2026-11-30 at 09:45:09 UTC a session on `rn-vv` cleaned up its own e2e server with `pkill -f "apps/web/server.ts"`. The production server is the same command line in the same PID namespace, so the session killed bangent, its own run with it. Docker recorded `die 143` with no outside `kill` or `stop`, and restarted the container a second later. The session file was intact; the run was gone. A prompt-injected `kill -9 -1`, a fork bomb, or an `apt-get` that breaks `libc` has the same reach.

The split we removed in 0013 was the wrong one: 6,100 lines of our own tools, a socket bridge, namespaces and approvals. Pi already has the seam we need. Each built-in tool takes `*Operations` (`BashOperations`, `ReadOperations`, `WriteOperations`, `EditOperations`, `LsOperations`), and `examples/extensions/ssh.ts` moves all of them to another machine without changing a tool.

## Decision

- **Two processes, two containers.** The server keeps the page, the API, auth, Pi's agent loop, its configuration, keys and session files. The sandbox (`packages/sandbox`, `bun packages/sandbox/src/serve.ts`) is where every tool acts. Nothing the agent runs shares the server's PID namespace, filesystem or environment.
- **Pi's tools, Pi's semantics.** `read`, `write`, `edit`, `bash`, `ls`, `grep` and `find` are Pi's own definitions, given to the session as `customTools` (`packages/server/src/pi/sandbox-tools.ts`). Names, schemas, prompts, truncation and results stay Pi's. Only the operations cross:
  - `bash` and `!` run through the sandbox's `/exec`, which runs Pi's own local shell backend (`createLocalBashOperations`): process group, timeout, abort, the same `aborted` and `timeout:<s>` errors. Settings' `shellCommandPrefix` is applied in the server before the command leaves.
  - `read`, `write`, `edit` and `ls` call filesystem primitives (`/fs/read`, `/fs`). The filesystem error `code` crosses, so Pi words a missing file as it would locally.
  - `grep` and `find` run whole in the sandbox (`/tool`), because Pi's versions spawn ripgrep and fd.
- **The wire.** HTTP on the compose network, `POST` with JSON, `Authorization: Bearer $BANGENT_SANDBOX_TOKEN` (at least 16 characters, compared in constant time). Command output streams as newline-delimited frames, and closing the request kills the command. The sandbox has no published port and is not routed by Traefik. It removes the token from the environment commands inherit; a command can still read it from `/proc/1/environ`, which gives it nothing it lacks: the token only opens the sandbox it is already in.
- **Only `PI_*` crosses.** Pi's bash tool hands its backend the server's whole environment. The sandbox receives only `PI_SESSION_ID`, `PI_MODEL` and the other `PI_*` variables, added to its own. No key in the server's environment reaches a command.
- **The platform project stays in the server.** *Superseded by 0025: its tools act in the sandbox like any other project's.* The platform's agent directory (`/workspace/platform`, or `PI_CODING_AGENT_DIR`) holds `models.json`, so the sandbox does not see it: compose shadows `/workspace/platform` with an empty, read-only tmpfs. Tool calls on paths inside it are routed to the server's filesystem, so the agent still edits its configuration in the platform project with `read`, `edit`, `write`, `ls`, `grep` and `find`. Commands do not run there, and the error says so.
- **Same paths in both.** The `workspace` volume is mounted at `/workspace` in both containers, as the same uid (`bun`, 1000). A path means the same file on both sides, and the server still reads the context files, `.pi/` and `@` completions it needs from the project.
- **Root moves to the sandbox.** The sandbox image has `sudo` (0017's `deploy/sudoers`) and `scripts/browser-env.sh`. The server image has neither. The sandbox's `HOME` is its own volume (`home`, at `/home/agent`), so the agent's git, ssh and tool logins survive upgrades without touching `/data`.
- **Without a sandbox, nothing changes.** With `BANGENT_SANDBOX_URL` unset (a laptop, `bun dev`, the tests by default), tools act in the server process, as the CLI's do. A URL without a usable token stops the start and says what to set.

## Measured

2026-11-30, Bun 1.4.5, Pi 1.6.1, stub model:

- `packages/sandbox/test/service.test.ts`: output streams and the exit code and `cwd` match; a missing directory, `timeout:1` and abort fail as Pi's local shell fails, and an aborted `sleep 5; touch late` never touches; `ENOENT` crosses; PNG is recognised; grep and find find files.
- `packages/server/test/sandbox.test.ts`, against the service in-process: a prompt's `bash` and `write` and a `!` command go to the sandbox; in the platform project `write` makes no sandbox request and `bash` fails with the reason; an unreachable sandbox fails the tool call and the API keeps answering.

## Consequences

- The agent cannot stop, slow or corrupt the server by anything it runs. A spoiled sandbox comes back with `up -d --force-recreate sandbox`; the server and its open sessions are untouched.
- A run still ends when the server restarts (0013). What changed is that the agent can no longer cause that restart.
- MCP servers and the processes an extension starts still run in the server: they are code the owner installs, not commands the model writes. Moving them is a later decision.
- Each tool call is a local HTTP round trip. That is noise beside a model turn, but `read` sends whole files.
- One sandbox serves every session and project, as one machine would. Separate sandboxes per project are a later layer on the same wire.
- In the platform project the agent edits files but cannot run commands. *Superseded by 0025.*
- Pi's local timeout message can add "the shell exited after N seconds but background processes kept writing"; across the wire that addition is lost, and the timeout itself is still reported.
- Rolling back is reverting this change and restoring the single service in compose. Upgrading copies `/data/home` into the sandbox's `home` volume once (README).
