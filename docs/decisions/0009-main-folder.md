# 0009 — One main folder; Pi reads its standard files

Date: 2026-11-28
Status: largely superseded by 0013: the single main folder, the tools kept off and the bridge `read` rules are gone. What stands: Pi reads `AGENTS.md`, `.pi/` and `.agents/` as the CLI does

## Context

Pi read none of the standard project files: `--no-skills`, `--no-prompt-templates` and `--no-approve` left only `AGENTS.md`. The aim is the `pi` CLI's behavior: instructions, skills and settings come from the standard places, `AGENTS.md`, `.pi/` and `.agents/`.

## Decision

- **The main folder.** `BANGENT_WORKSPACE_ROOT` is the project every chat works on, each chat through a layer of its own (0010). It is `/workspace` in the container and the user's data directory by default (`docs/design/runtime.md` §9.8). It holds:

  ```
  AGENTS.md          instructions for every chat
  .pi/               the project's Pi settings, skills and prompt templates
  .agents/skills/    skills for every chat
  …                  the user's files
  ```

  Pi's agent directory, with the keys, is `<data dir>/agent` (0008). It is not the main folder's `.pi/`, which Pi reads as the project's.
- **Pi reads the standard files.** Chats run Pi in the main folder with `--approve`, and with `--no-builtin-tools --no-extensions --no-mcp --no-themes`. Trusted project settings, skills, prompt templates and context files load as in the CLI. Nothing that would run a tool outside the bridge loads.

  Measured with Pi 1.6.1 in the main folder (`apps/web/test/local/standard-files.test.ts`):
  - `AGENTS.md` of the main folder and of the agent directory reached the system prompt.
  - The skills of the agent directory, of the main folder's `.pi/skills` and of `.agents/skills` were listed.
  - An extension in the main folder's `.pi/extensions` did not load.
- **Skills are readable.** Pi lists each skill by absolute path and asks the model to read it (measured). The tool bridge's `read` takes an absolute path in two places:
  - inside the main folder, seen through the chat's layer;
  - read-only, inside the agent directory's `skills/`.

  It takes nothing else outside, and never goes through a link. `models.json` is not readable through `read`.
- **Instructions apply from the next prompt.** As with `models.json` and `settings.json` (0008), an idle chat's Pi restarts before its next prompt and resumes its session when one of these changes:
  - a context file (`AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`), `SYSTEM.md` or `APPEND_SYSTEM.md` of the main folder or of the agent directory;
  - the main folder's `.pi/settings.json`;
  - the set of skills or prompt templates in either place, when one is added or removed.

  A skill's own text is read when the model uses it.

## Consequences

- Trusting project files lets the main folder's `.pi/settings.json` set Pi's settings, packages included (`pi docs/security.md`). Extensions they bring stay off. v0 runs only what the user trusts (0001, local-first amendment).
- In the container the main folder is the volume `/workspace`. Chats made before keep their folders on `/data`, because the root the runtime recorded for a chat wins.
