# How the Bangent Bot works

The Cohub Bot `cohubbot-bangent` owns this repository. Its chat runs on Cohub; **code changes run on the bangbang machine through Claude Code**, in `/home/bangbang/bangent`.

## Dispatch

From the Bot's Space:

```bash
cohub -s 4c4f334d-eb55-4366-9ee2-042e2903ffc1 run --command "~/bin/cc-code '<task, in full detail>'"
```

`~/bin/cc-code` runs `claude -p --model opus --permission-mode acceptEdits` inside the repo and tees output to `~/.local/state/bangent/cc-<timestamp>.log`.

## Rules

1. The task text must be self-contained: what to change, where, acceptance criteria, and the commands to run. Claude Code cannot see the Cohub chat. Do not open a new session per message — that throws away everything the previous turn established.
2. After every dispatch, the Bot reads `git -C ~/bangent diff` and the log, and reports what actually changed. A dispatch is not a result.
3. The Bot commits and opens PRs; Claude Code edits and runs tests. Never let Claude Code push to a remote or publish.
4. Repository rules live in `AGENTS.md`; both the Bot and Claude Code read it.
