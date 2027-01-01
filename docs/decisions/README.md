# Decisions

Each record says why bangent is built the way it is, as of its date. How the system works today is [the architecture](../architecture.md); start there.

## In force

| ADR | Decision | Amended by |
| --- | --- | --- |
| [0001](0001-stack.md) | Stack | 0013, 0026 |
| [0004](0004-local-provider.md) | Local provider: fake by default, Pi on request | 0008, 0013 |
| [0007](0007-owner-account.md) | One owner account | 0008, 0011, 0013 |
| [0008](0008-pi-agent-config.md) | Pi's own files configure the model | 0013, 0014, 0025 |
| [0009](0009-main-folder.md) | One main folder; Pi reads its standard files | 0013 |
| [0011](0011-first-visit-signup.md) | The first visit makes the admin account | |
| [0012](0012-packages.md) | Server, protocol and SDK packages | 0021, 0022 |
| [0013](0013-pi-in-the-server.md) | Pi in the server, composed as the CLI composes it | 0015, 0019, 0020, 0021, 0022 |
| [0014](0014-platform-project.md) | The platform project | 0025 |
| [0015](0015-resumable-attachments.md) | An attachment is sent in chunks, and resumes where it stopped | |
| [0016](0016-system-dependency-is-an-image-change.md) | A system dependency is an image change | 0017, 0018, 0020 |
| [0017](0017-the-agent-has-root-in-the-container.md) | The agent has root in the container | 0018, 0019, 0020 |
| [0018](0018-the-image-is-the-runtime.md) | The image is the runtime, not an inventory | 0020 |
| [0019](0019-tools-act-in-a-sandbox.md) | Pi thinks in the server; its tools act in a sandbox | 0020, 0022, 0025 |
| [0020](0020-runs-survive-a-deploy.md) | Runs survive a deploy; the sandbox is a machine that keeps its state | |
| [0021](0021-platform-client.md) | A default Pi extension is a client of the platform | 0022 |
| [0022](0022-agent-service.md) | Run Pi in a private agent service | |
| [0023](0023-read-revalidation.md) | Revalidate read-only answers; memo what changes slowly | |
| [0024](0024-bun-over-node-builtins.md) | Bun APIs, not Node builtins | |
| [0025](0025-the-platform-project-runs-commands.md) | The platform project is a project like any other | |
| [0026](0026-ui-sdk-owns-every-widget.md) | UI SDK owns every widget | |
| [0027](0027-ci-parallel-jobs.md) | CI checks run in parallel and test shards follow recorded time | |
| [0028](0028-usage-is-recorded.md) | Model usage is recorded in the database and outlives its session | |
| [0029](0029-session-list-pages.md) | The rail reads one page of sessions at a time | |
| [0030](0030-a-prompt-is-idempotent.md) | A prompt is idempotent by its request id | 0031 |
| [0031](0031-a-receipt-is-kept-in-the-session-file.md) | A submission's receipt is kept in the session file | |
| [0032](0032-the-transcript-is-one-window.md) | The transcript is one window that pages both ways | 0033, 0034 |
| [0033](0033-the-first-screen-is-one-small-page.md) | The first screen is one small page, read while the page signs in | |
| [0034](0034-android-pages-the-same-window.md) | Android pages the same one window | |
| [0035](0035-deleting-a-session-can-be-undone.md) | Deleting a session can be undone | |
| [0036](0036-personal-computer.md) | One owner's Cloudflare computer with replaceable compute nodes | 0037 |
| [0037](0037-node-execution-mode.md) | A node's execution mode is authorized on the device | |

An amended record keeps its text; its `Status` line names what changed and where.

## Superseded

Later records replaced these decisions. A detail may live on where a later record or the architecture restates it. They keep their numbers, because code and other records cite them.

| ADR | Decision | Replaced by |
| --- | --- | --- |
| [0002](superseded/0002-chat-wire.md) | Chat wire | 0013 |
| [0003](superseded/0003-snapshot-packs.md) | Snapshot packs | 0013 |
| [0005](superseded/0005-vps-deploy.md) | One image and one compose file for a Linux VPS | 0013, 0022 |
| [0006](superseded/0006-settings.md) | Settings: provider, model and credential without a restart | 0008 |
| [0010](superseded/0010-chat-layers.md) | A layer per chat over the main folder | 0013 |

[`docs/design/runtime.md`](../design/runtime.md) describes the runtime 0013 removed.

## Not yet recorded

These choices exist in the code with no record behind them:

- **Native client auth.** 0012 left it open. The Android app signs in with the browser's cookie session and sends `Origin` and `x-csrf-token` itself (`apps/android/app/src/main/java/dev/bangent/app/data/ApiClient.kt`), not the bearer keys of 0021.
- **API compatibility.** 0012 left it open. Android ships separately from the server, and `/api` has no version.
- **Shared sessions.** `GET /api/shared/sessions/:id` is answered before the owner check (`packages/server/src/app.ts`), so a shared session is readable without signing in.

## Adding one

Write a record only when the decision is hard to reverse, would surprise a reader of the code, and came from a real trade-off. Take the next number and the format of the newest record: `Date`, `Status`, then context, decision and consequences. A measured fact says how it was measured.

When a new record changes an older one, give the new one an `Amends:` line, and add it to the older record's `Status` line and the table above. When nothing of the old record is left, move it to `superseded/`. Then update [the architecture](../architecture.md).
