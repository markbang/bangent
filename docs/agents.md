# How the Bangent Bot works

The Cohub Bot `cohubbot-bangent` owns this repository. Its chat runs on Cohub; **code changes run on the bangbang machine through Claude Code**, in `/home/bangbang/bangent`.

## Dispatch

```bash
cohub -s 4c4f334d-eb55-4366-9ee2-042e2903ffc1 run --command "~/bin/cc-code --session <task-name> '<task, in full detail>'"
```

One task is one session: the first call starts a Claude Code session, later calls resume it, so it still knows what it read, tried and decided.

- `--session <task-name>` — name it after the task (`spike-1-ui`, `chat-wire`, `fix-double-send`) and reuse the name for every message in that task.
- `--new-session` — start over. `--list` — show sessions and their ids.
- `--worktree <name>` — run in a separate `~/bangent-wt/<name>` checkout when two tasks must not share a tree.
- Logs: `~/.local/state/bangent/cc-<session>-<timestamp>.log`.
- A lock per session serialises dispatches; a busy session waits up to two hours before failing.

## Permissions

Claude Code runs with `--dangerously-skip-permissions` — no approval prompts, permanently. It may run any command in the repository: install, build, test, typecheck, and the `git` commands it needs to inspect state.

Convention, not enforcement: the Bot commits and pushes, and Claude Code does not publish or touch remotes. With approvals off, nothing stops it — review the diff before you push.

## Rules

1. The task text must be self-contained: what to change, where, acceptance criteria, and the commands to run. Claude Code cannot see the Cohub chat, and a new session per message throws away everything the previous turn established.
2. After every dispatch the Bot reads `git -C ~/bangent diff`, the log, and the test output, then reports what actually changed. A dispatch is not a result.
3. The Bot commits and pushes; Claude Code edits and runs tests.
4. Repository rules live in `AGENTS.md`; both the Bot and Claude Code read it.
