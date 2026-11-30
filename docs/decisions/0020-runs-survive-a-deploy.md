# 0020 — Runs survive a deploy; the sandbox is a machine that keeps its state

Date: 2026-11-30
Status: accepted
Amends: 0013 ("a server restart ends every open session … bangent does not resume a cut run"), 0019 (the sandbox's `home` volume, and "commands end with their request"), 0017 and 0018 (what the agent installs no longer goes away on a rebuild).

## Context

After 0019 the server holds no work of its own: Pi's session file is the conversation, and every command runs in the sandbox. A deploy still ended every run. The server stopped, Pi's tool call never got a result, and the owner had to say "continue". On 2026-11-30 a session's 30-minute e2e run was cut this way, and the page then showed the dead call as running forever.

The sandbox had the opposite problem. Packages the agent installed, browsers from `scripts/browser-env.sh`, logins outside `HOME`: all of it lived in the container's writable layer and was gone on the next `up --build`. The agent works there like a person on their own machine, and should be able to keep what it set up.

## Decision

### A run in flight is picked up by the next server

- **The database records runs in flight.** `sessions.run_started_at` is set when Pi starts a run and cleared when it settles (migration 0010, `SessionHosts.onRun`). A row still set at start is a run the previous process stopped in the middle of. A crash, an OOM kill and a deploy all leave it set.
- **A deploy does not stop a run.** On SIGTERM the server closes idle sessions and leaves running ones alone (`SessionHosts.suspend`). Stopping them would write an aborted answer, which reads as the owner pressing Stop. `stop_grace_period` is 30 s.
- **Commands outlive the server.** A sandbox command is a job named by its caller: `<Pi session id>/<tool call id>` for the bash tool. Closing the request stops only the reading. The job ends by itself or by `POST /exec/kill`, which Pi's abort sends. A finished job's output (the last 16 MiB) is kept for an hour.
- **The next start picks the run up** (`resumeInterruptedRuns`, in the background, oldest first; a run older than a day is let go):
  1. If the conversation ended on an answer (done, stopped, failed), there is nothing to do and the mark is cleared.
  2. Each tool call of the last assistant message without a result gets one. A sandbox bash call reattaches to its job with `attach` and reads it from the first byte, running or finished, through Pi's own bash tool, so the result looks as it would have. If the sandbox no longer has the job, or the tool is anything else, the call is marked interrupted: "it may or may not have taken effect; check before running it again". The results are appended to Pi's session file (`appendMessage`, `refreshContext`). The page shows them as tool executions.
  3. Pi continues with a visible custom message (`bangent-resume`) that says the server restarted. A run cut while the model was answering continues the same way, since Pi writes an answer only when it ends.
- **While it is picked up, the session is busy.** A prompt or `!` is refused with the reason. Stop kills the jobs being read and ends the run without continuing.
- **The page shows a cut-off call as failed** once the conversation has moved past it, never as running.

### The sandbox keeps its state

- **The sandbox's system is on volumes.** `/usr`, `/etc`, `/var`, `/opt`, `/home` and `/root` are named volumes. Docker fills an empty named volume from the image, so the first start is the image and every later start is the machine as the agent left it. Debian trixie has merged `/usr`, so this covers every binary and library and dpkg's database, which stay consistent with each other. Browsers go to `/opt/ms-playwright`.
- **Only `/app` comes from the image.** The execution service, its own copy of Bun (`/app/bin/bun`, for the entrypoint and the health check) and `tini` are updated by every new image; the agent upgrading or removing Bun under `/usr` does not change what runs the service, which still links the system's libc. Docker's `init: true` cannot be used: it is mounted at `/sbin/docker-init`, which is inside the `/usr` volume and hidden by it, so the container would not start; `tini` from `/app` reaps instead.
- **A reset is explicit.** Removing the machine volumes gives a fresh sandbox from the current image. A new base image reaches only a reset sandbox, so a dependency every sandbox must have still goes in `deploy/Dockerfile`.

## Measured

2026-11-30, Bun 1.4.5, Pi 1.6.1, stub model, in-process:

- `packages/sandbox/test/service.test.ts`: a finished job is read whole by a later request, and starting the same id does not run it twice. After its reader goes away, a job keeps running and a new reader gets `one\ntwo` from the start. An unknown job answers `ENOJOB`. `kill` stops a running job, and a second `kill` answers false.
- `packages/server/test/sandbox.test.ts`: a prompt's bash call blocks in the sandbox, and the first server's connection goes dead, as a killed process's does. The server stops for a restart, the command finishes with no server running, and the next server reads `started\nfinished-after-restart` as the call's result, adds the note, and Pi answers. With a fresh sandbox the call is marked interrupted and Pi still answers. No run is left marked.
- `packages/server/test/resume.test.ts`: which conversations are picked up, and which calls are pending.
- Not measured: Docker filling the six volumes and keeping setuid `sudo`, on a real deploy.

## Consequences

- A deploy is invisible to a long command: it goes on in the sandbox and Pi gets its result.
- A model answer cut mid-stream is asked for again; the tokens already streamed are paid twice.
- A cut-off `write`, `edit`, `read`, `grep`, `find`, `ls` or extension tool is reported interrupted, not redone. They take milliseconds, so this is rare, and redoing an `edit` blind could apply it twice. A `!` command running at the restart is lost, as before.
- Recreating the sandbox, on a new image or a reset, loses the commands running in it then. A deploy that changes only the server does not recreate it.
- The sandbox drifts from the image as the agent changes it. That is the point; a reset is the way back.
- Rolling back is reverting this change. The `run_started_at` column is ignored by older servers, and the sandbox volumes can be removed.
