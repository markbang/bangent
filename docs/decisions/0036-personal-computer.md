# 0036 — One owner's Cloudflare computer with replaceable compute nodes

Date: 2026-12-31
Status: accepted for the Cloudflare installation. [0037](0037-node-execution-mode.md) makes the node container optional. The Compose decisions remain in force for single-host deployments.

## Context

The [agent service](0022-agent-service.md) and its [sandbox](0019-tools-act-in-a-sandbox.md) agree on a host path. Changing only the sandbox URL would leave previews, Pi's settings, trust and project history looking at a different tree. Phone access should not require keeping a particular laptop awake. A relay alone cannot answer while every device is off. We still want one owner and no service run by the maintainers.

## Decision

- One deployment in the owner's Cloudflare account. The Worker serves the existing Web and Android protocol. `ComputerDO` handles owner login, project IDs, chat index, usage and private cross-chat memory. No public signup or tenant routing.
- `packages/agent` opens one Pi Durable harness per chat in `RuntimeDO`. Pi owns the transcript and resumable work. The index stores summaries, not a second transcript. Tools are bundled extensions; no host cwd, CLI plugin loading or provider keys on devices.
- `WorkspaceDO` owns a versioned manifest per project. Immutable content lives in Computer FS or R2 by default. Moving identical bytes to S3 or a contributed volume changes their shared location only after a verified read. Directory mounts remain outside the manifest.
- `RelayDO` pairs nodes and tracks jobs over outbound hibernating WebSockets. A node runs a command on a native checkout in a fresh container. One renewable lease and a version check fence publication. The relay can reconnect to a job by ID; loss of certainty is a visible interruption, not permission to run the command twice.

## Consequences

We can chat and edit cloud files with no nodes, and change machines between commands. We pay for cloud persistence, model calls and active connections. An offline volume can block checkout. Files appear after commit, not as live remote POSIX writes. External effects and mounted volumes are not part of that commit. No arbitrary multi-writer merge or automatic failover of a live process.

Compose keeps its persistent Linux environment and standard Pi files. Moving is a deliberate [project export, verification and restore](../cloudflare.md#move-from-compose) rather than a database upgrade or a background two-way sync. Test the two-device workflow in `deploy/cloudflare/check.mjs` before releasing either side.
