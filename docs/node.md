# Run a personal Bangent Node

[简体中文](node.zh-CN.md)

Deploy your own single-owner Worker first. A Node connects **outbound** to that Worker's HTTPS/WSS origin. No public port, official Bangent account, central relay or Docker TCP listener is needed. Only pair a Worker and device you trust. **Host mode has no sandbox:** a command has the current account's access to files, credentials (including the pairing itself), network and hardware. The checkout and selected storage are not permission boundaries. Use a dedicated non-root account or choose Docker below.

## Install and pair

Use Linux, macOS or WSL2 (x64 or arm64), `/bin/bash`, Node.js 22.19+ (22.x) or 24+ and npm. The [npm package](https://www.npmjs.com/package/bangent-node) includes a platform-specific Bun runtime. No Docker, setup command, checkout or global Bun installation is needed. On Windows run all commands inside WSL2 and keep state on its Linux filesystem, not `/mnt/c`. On macOS use a case-sensitive filesystem for projects with names differing only by case.

```sh
npm install -g bangent-node
bangent-node pair https://your-worker.example.com
bangent-node start
```

Replace the example address with your Worker’s HTTPS origin (no path, query or credentials). Verify the displayed origin and type `host` locally to allow native execution. Unattended pairing requires an explicit `--allow-host` flag. Sign in as owner, generate a code in **Settings → Devices and storage** and paste it at the hidden `pair` prompt. A new code invalidates the old one; a code expires after ten minutes or one use. Never include it in a URL, shell arguments, a log or a support ticket. HTTP is accepted only on loopback for local testing.

**Optional Docker isolation:** install Docker 26+ with a local Linux engine. Verify `docker info` without `sudo`. On Desktop allow file sharing for state and selected directories, or enable the WSL2 integration. Run `bangent-node setup --docker`, then `bangent-node pair https://your-worker.example.com --docker` and `bangent-node start`. Only the explicit Docker setup builds `bangent-node:local` from the bundled Dockerfile with no host build context. It includes Bash, Git, Node.js, npm, Bun, Python 3 and ripgrep. A custom image must exist locally. Docker access is privileged.

**Upgrade:** finish any active job, stop the node and run `npm install -g bangent-node@latest`. Keep the same account and state directory. **0.1 pairings stay in Docker mode**, even when Docker is missing. To switch, run `bangent-node mode host` and confirm locally. To switch back, prepare the image and run `bangent-node mode docker`. Then run `bangent-node start`. The Worker cannot change this choice. Upgrade the Worker too for mode labels and host paths. `npm uninstall -g bangent-node` removes only the CLI; revoke the device before retiring it.

**From source:** with Bun 1.5.0+, run `./deploy/node/install.sh` from the checkout and put `$HOME/.local/bin` on `PATH` (or set `BANGENT_NODE_BIN`). This installs a standalone executable instead of the npm package. If npm omitted optional dependencies, reinstall with `npm install -g --include=optional bangent-node`. Use `command -v bangent-node` and `bangent-node --version` to check which installation is active.

`start` and `check` initialize `~/.bangent-node/config.json` and validate the selected environment and local exports. Set `BANGENT_NODE_HOME` consistently **before** every command to use a different dedicated directory. The directory must be private (0700); the Node refuses unsafe `credentials.json` permissions (use 0600). The Worker keeps only hashes of pairing codes and bearer tokens. Do not copy the credentials to another machine or share a state directory. One foreground process per state directory; a new connection replaces the old one. Supervise `bangent-node start` under the same account with your normal service manager if desired. Start it after any required Docker engine or NAS mounts are available.

## Runtime 1.0

The npm package includes a launcher, Bun 1.5.0 and an offline runtime. Linux x64 glibc uses a precompiled Bun AOT program. Set `BANGENT_NODE_NO_AOT=1` to use the portable JS bundle. Other platforms and independent updates use JS. The source installer produces a standalone executable; update it by rebuilding. No new host consent is implied by an upgrade.

```sh
bangent-node status          # local process, pairing, receipts, version, channel
bangent-node capabilities    # locally advertised operations and interface revisions
bangent-node doctor          # while stopped; checks configuration and dependencies
bangent-node update          # while idle and stopped; install a newer stable runtime
bangent-node channel stable  # opt into background checks every six hours
bangent-node rollback        # while stopped; restore the previous version and pin it
```

`--version` is the launcher version; Settings → Devices shows the connected runtime, negotiated capabilities, node usage and update policy. The private session monitor also works between jobs. The Worker negotiates protocol 1 and capability revisions, not release numbers. Legacy clients keep the existing wire format. Missing optional capabilities do not prevent execution. Unknown metrics are ignored. Idle sampling is about once a minute and active sampling about every two seconds.

Updates are **manual by default**. `stable` and `preview` opt in to separate release tracks, `manual` disables background checks, `pinned` blocks upgrades. Stop the node to change channels. Update commands require a recent authenticated GitHub CLI (`gh attestation verify`). Only the local owner can set `BANGENT_NODE_RELEASE_REPO=owner/repo` to trust a different GitHub publisher. Never set this from a project. The launcher verifies GitHub provenance for that repository’s `node-runtime.yml` on `main` on GitHub-hosted runners, checks the runtime protocol, version, channel and digest, then checks the candidate in a separate process. It switches the local pointer atomically only after admission has stopped and all jobs have finished. A failed check retains the last runtime. Missing network or verifier never allows unsigned updates. If the Worker cannot acknowledge draining, restart when idle. Keep `runtime/` private alongside the pairing. Host commands run as the same OS account and can change local files; use Docker for untrusted projects.

For a runtime-only release, bump `packages/node/src/runtime.json` in a reviewed PR. After green main CI run **Publish Node Runtime** on that commit with the exact version, channel and publish flag. It extracts the tested portable JS from the same CI tarball, attests the manifest and publishes `node-runtime-{stable|preview}-vX.Y.Z` without changing the Web latest release. Bootstrap or Bun updates still use the npm release process.

## Choose a device and run a job

Check that the paired device is online. Auto mode prefers eligible idle nodes, then the fewest active jobs. Ties favor lower recent CPU and memory pressure, then the least recently used node. A project can override the global selection. Pin a device before selecting its storage. Automatic jobs are routed again when leaving the queue. Pinned jobs stay on their device. Running jobs never migrate.

**Concurrency and waiting:** with the updated Worker and `bangent-node` 0.7.0+, there is no default task limit across projects. An explicit positive integer `maxConcurrentTasks` in `config.json` still caps a device. Remove the field to disable an existing cap, check and restart. Older clients have one slot. Docker limits apply per container; host jobs share machine resources. Each project reuses its checkout and cache, with one writer even across devices. Two GPU jobs or two jobs using the same storage export also serialize on that device.

When compatible devices are busy, Relay holds the command until dispatch (up to 64 waiting per owner). The oldest eligible jobs start first; a blocked project does not block unrelated work. Queued jobs hold no workspace lease and can be stopped from Devices and storage. At dispatch Relay removes the queued command and loads current command variables and Home resources. Never embed secrets in a command. Offline or incompatible devices cannot accept new work.

**Session monitor:** above the private chat composer, open the queue position or usage summary to see active jobs, CPU and memory trends and peaks over the last minute. Sampling runs about every two seconds. Job trend history lives only in the current page. Job CPU counts one core as 100%; node CPU counts the available capacity as 100%. On Linux the node reports logical CPUs constrained by process affinity and visible cgroup quotas, including fractional cores. For a memory-limited cgroup it reports the limit and usage minus inactive file cache. Otherwise memory is total minus free, including cache. Host jobs estimate CPU and summed RSS by process group using `ps` (shared pages may count twice). Containers use `docker stats`. If job accounting is unavailable the monitor labels node totals separately. Nodes without metrics show only status.

**Online but unable to run commands?** Refresh **Settings → Devices and storage**. Including Home resources requires `bangent-node` 0.5.0+; saved command variables require 0.3.0+. Upgrade and restart the client when idle, or select a trusted device with the required capabilities. Turning off the [optional Home mount](pi-resources.md) does not stop Pi from loading global resources. If dispatch is unconfirmed, check the original job and its effects before retrying.

Run this as a shell job from a private chat:

```sh
pwd
printf 'hello\n' > example.txt
mkdir -p node_modules
printf 'only here\n' > node_modules/local
for i in 1 2 3; do echo "$i"; sleep 2; done
```

Watch output while the job runs. Close and reopen the chat. On the same device, `cat example.txt node_modules/local` should show both lines. Then run `mv example.txt moved.txt`, select a second newly paired device and check `cat moved.txt; test ! -e example.txt; test ! -e node_modules/local`. Run `sleep 90` and use **Stop** to test cancellation. A stop requested offline stays pending until acknowledged or until recovery expires.

### Command environment across projects

Only save variables in owner settings if **every project and every eligible device** can be trusted with them. Both host and Docker jobs receive the same saved values on the selected paired device, including after a switch. Auto can choose any compatible device. Changes and deletions affect new jobs only, not a running job or its recovery. Upgrade the Worker and restart each Node with **0.3.0 or later**. With variables saved, an older pinned Node cannot run new jobs; upgrade it, select another trusted Node or clear the variables. With none saved, older Nodes still work. If the Worker cannot read the settings it refuses to launch.

Use up to 32 names matching `[A-Za-z_][A-Za-z0-9_]{0,127}`. Values are literal, 1–4,096 UTF-8 bytes each, without NUL, CR or LF. Execution controls such as `PATH`, `HOME`, `BASH_ENV`, `LD_*`, `DOCKER_*` and `BANGENT_*` are reserved. Do not put values in chat, command arguments, `config.json` or project files. To check a saved `EXAMPLE_TOKEN` without printing it, run `test -n "${EXAMPLE_TOKEN:-}" && echo configured` on both devices.

The Node does not forward arbitrary host environment variables. It passes saved values to the job, not through the command text or journal. In Docker it uses attached stdin, not container configuration, and disables engine logs for that job. The supervisor masks exact values across stdout/stderr chunks before saving or forwarding output, including during disconnection. **This only protects against accidental echoes.** Commands, dependencies, child processes and device administrators can read the values. Encoded, partial or transformed output and files written by a job are not filtered. Use narrowly scoped credentials and rotate them if exposed.

### What survives

- Commands start in the cloud checkout (`$BANGENT_WORKSPACE`; `/workspace` in Docker). Use relative paths. Host commands use the account's `HOME` and `PATH` via non-interactive Bash, not an interactive shell profile. On checkout the Node verifies SHA-256, fetching missing or corrupt content in chunks up to 1 MiB. On completion (including a nonzero exit) it stages changed files, executable bits and deletions; a rename is a deletion plus a new path. The Worker commits against the checked-out version. A conflict interrupts the job rather than overwriting newer files. Stop is not a commit.
- Cloud files are regular files up to 16 MiB each. Empty directories, ownership and timestamps do not sync. Links and special files outside excluded caches fail sync. Use relative paths up to 4,096 characters (255 per component), without `..`, backslashes, colons or control characters. Other Worker storage limits still apply.
- In Docker, `/cache` is the persistent, device-local project home. Existing `node_modules`, `.venv`, `__pycache__` and `.cache` directories are reused on the same device under surviving project directories, including nested packages. They and `.git` are excluded from sync; `.git` is **not** restored on checkout. Reinstall dependencies when lockfiles change or after switching devices. Reusing caches also means trusting earlier jobs in that project. Clear them from a job if needed.
- Each command has an independent supervisor and process group on the host, or a named container in Docker. Stop terminates the job group; it cannot undo host edits or reliably stop processes that created a separate session. Use foreground jobs. The relay forwards output incrementally and retains the last ~64K characters for the most recent 100 jobs. The command is not part of device status; **output is**, so never echo secrets. Docker logs rotate locally only for jobs without saved variables.
- Closing a tab does not cancel a job. The Node reconnects with backoff and resumes acknowledged frames. After a client restart it attaches to the journaled job and replays retained output, never the command. If the client no longer renews the local lease, the supervisor stops host jobs and Docker jobs with saved variables after about two minutes. A missing job, expired lease, lost assignment or incomplete sync can produce `interrupted`. Inspect side effects before submitting a **new** job. A repeated job ID attaches to the original receipt. A brief outage is recoverable, not an indefinite offline queue.

## Local policy and storage

Edit `config.json` while the Node is stopped, then run `bangent-node check` and restart. `image`, `network`, `cpus` and `memoryMiB` apply only to Docker. Host jobs use the OS limits and native networking. The storage list describes aliases, not an access policy. Omit `gpu` unless the device supports it. Replace the example paths with existing canonical directories.

```json
{
  "name": "Studio",
  "image": "bangent-node:local",
  "network": "none",
  "cpus": 2,
  "memoryMiB": 2048,
  "gpu": "0",
  "roots": ["/srv/bangent-data"],
  "storage": [
    { "id": "scratch", "kind": "volume", "path": "/srv/bangent-data/nas", "quotaBytes": 10737418240 },
    { "id": "photos", "kind": "directory", "path": "/srv/bangent-data/photos" }
  ]
}
```

Only export dedicated, trusted directories. Each path must be at or below an explicitly allowed root, without symlinks, overlaps, commas or double quotes. Do not export `/`, the user home, system directories, Node state, secrets, sockets or devices. The Node checks roots again before access. The device list reports storage IDs and capabilities, not host paths. Job output may reveal paths. Use a separate ID for each export and do not reuse an ID for data with different permissions.

- **Contributed volume:** mount your NAS on the host first. Give one Node exclusive management of the export. It needs normal filesystem permissions and atomic rename on the same filesystem. Only `.bangent-volumes` under the export is managed. Each project gets a private tree at `"$BANGENT_MOUNTS/scratch"` when selected. Jobs write to a local copy; the Node validates the tree and quota before publishing by rename on the NAS. A quota failure preserves the previous tree. This is a logical byte quota across projects, cold files and pending uploads, **not** a live disk limit. Allow extra local and NAS space for staging and backups. Use filesystem quotas if hard disk limits are required. Volumes and the cloud workspace are not one transaction.
- **Existing directory:** select the device and directory for the project. In host mode `cd "$BANGENT_MOUNTS/photos"` opens the **original** directory with local permissions, including writes. An existing Git repository works in place, without upload, checkout or automatic sync. Changes apply immediately, including on failure or Stop. Removing the alias never deletes the original. In Docker the same variable resolves under `/mnt`, with a read-only bind and nested mounts excluded. Neither mode prevents data from being copied to the checkout or sent in output.
- **Cold files:** the Worker's internal volume RPC can store private `bangent-blobs/<sha256>` content on a contributed volume. It counts toward the quota and is not mounted to jobs; host access still follows local permissions. Reads can serve checkout while busy. Writes and deletes require an idle Node. Keep your own backups and recall cold data **before** unmounting, revoking or replacing its device. Selecting another execution device does not move a NAS or make an offline cold file available.
- **GPU:** configure a single index (`"0"`), an NVIDIA GPU UUID or `"all"`, then explicitly select GPU execution in the Worker. Host mode advertises GPU availability for scheduling; it does not restrict GPU access. For Docker, use the NVIDIA Container Toolkit or compatible WSL2 engine and a local image containing your workload's libraries. Desktop on macOS does not expose NVIDIA GPUs. `check` does not run a GPU benchmark. Verify with a GPU-enabled `nvidia-smi` job on a compatible host.

By default Docker runs as the local non-root UID/GID, with no network, a read-only image, dropped capabilities, no new privileges, CPU/memory/PID limits, a temporary `/tmp`, and no Docker socket or host home. For dependency downloads, explicitly allow `"network": "bridge"` or preinstall dependencies in a trusted local image. Bridge can reach external and private networks. Docker is not a VM; use a separate machine or VM for untrusted work. There is no inbound shell API on the Node.

## Revoke, recover and verify

Recall cold files, stop active work, then revoke the device in owner settings. Revocation disconnects it and invalidates its credential. A disconnected or revoked device can still have local data or a running job. Inspect your processes or `docker ps -a --filter name=bangent-`. Never delete `active.json` or `active-*.json` to force a retry. Restart the same Node first. To pair again, stop the old client, remove its `credentials.json` **after** revocation and issue a new code. Keep different owners on separate state directories and exports.

If offline, check the Worker origin, time, TLS, proxy support for WebSocket upgrades and the `Authorization` header. If a device stays busy, inspect the job before resubmitting. If Docker fails, check `docker info`, `docker image inspect bangent-node:local`, bind-sharing permissions and available resources. For quota or sync errors, check available space, unsupported paths and the selected volume. Local files are not a replacement for a backup.

From a development checkout with dependencies installed, `bun test packages/node/test` exercises a loopback workerd/Miniflare Worker with real WebSockets, files and Bash, replacing the external workspace service. After installing the image, run the opt-in engine check below as the non-root Docker user. It starts containers, tests isolation and cache/volume reuse, and kills and restarts the test client mid-job. It does not use your production Worker or credentials.

```sh
BANGENT_TEST_DOCKER=1 bun test packages/node/test -t 'CLI and real Docker'
```

For Worker integrators: bind SQLite-backed `RelayDO` as `RELAY.getByName('owner')` and project workspaces as `WORKSPACES.getByName(projectId)`. The gateway must authenticate the owner for `/api/nodes` and `/api/nodes/*`, enforce CSRF for writes, and forward only `/api/node/pair` and `/api/node/connect` for machine access. Preserve upgrades and headers. Bind `COMPUTER.getByName('owner')` in production. Its private `commandEnvironment()` RPC returns the saved map or `{}`. The node list's `environment` flag reports support, not whether any values are saved. Keep execution, command environment and volume RPCs internal; never expose them as public HTTP routes.
