# Run a personal Bangent Node

[简体中文](node.zh-CN.md)

Deploy your own single-owner Worker first. A Node connects **outbound** to that Worker's HTTPS/WSS origin. No public port, official Bangent account, central relay or Docker TCP listener is needed. Only pair machines you trust with your projects. The Worker can run code in the configured sandbox and access the storage you export.

## Install and pair

Use a non-root account on x64 or arm64 with Node.js 22.19+ (22.x) or 24+, npm and Docker 26+ with a local **Linux** engine. The [npm package](https://www.npmjs.com/package/bangent-node) installs its own platform-specific Bun runtime. No checkout or global Bun install is required.

- **Linux:** install Docker Engine and its CLI. Ensure `docker info` works without `sudo` and the account can write to its own bind mounts. Docker access is privileged. Use a dedicated account or VM.
- **macOS:** start Docker Desktop. Allow file sharing for the state directory and any read-only data directories in Desktop settings. Use a case-sensitive project filesystem when names differ only by case.
- **Windows:** enable WSL2, install a Linux distribution and enable its WSL integration under Docker Desktop → Resources. Run **all** commands inside that distribution, not PowerShell. Keep the node state on its Linux filesystem (e.g. under `~`), not `/mnt/c`. Keep WSL and Docker Desktop running.

```sh
npm install -g bangent-node
bangent-node setup
bangent-node pair https://your-worker.example.com
bangent-node start
```

Replace the example address with your Worker’s HTTPS origin (no path, query or credentials). Sign in as owner, generate a code in **Settings → Devices and storage** and paste it at the hidden `pair` prompt. A new code invalidates the old one; a code expires after ten minutes or one use. Never include it in a URL, shell arguments, a log or a support ticket. HTTP is accepted only on loopback for local testing.

`npm install` does not run Docker. `setup` builds `bangent-node:local` from the bundled Dockerfile with no host build context, then checks the installation. The sandbox includes Bash, Git, Node.js, npm, Bun, Python 3 and ripgrep. If you configured a different image, `setup` only checks it; build it yourself first. If npm omitted optional dependencies, reinstall with `npm install -g --include=optional bangent-node`.

To update, stop the node, run `npm install -g bangent-node@latest`, then `bangent-node setup` and `bangent-node start`. The same account and state directory keep your pairing. `npm uninstall -g bangent-node` removes the CLI, not your data, Docker image or pairing. Revoke the device before retiring it.

**From source:** with Bun 1.5.0+ and Docker, run `./deploy/node/install.sh` from the checkout and put `$HOME/.local/bin` on `PATH` (or set `BANGENT_NODE_BIN`). This installs a standalone executable instead of the npm package and runs `setup`. Use `command -v bangent-node` and `bangent-node --version` to check which installation is active.

`setup` and `check` initialize `~/.bangent-node/config.json` and validate Docker and local exports. Set `BANGENT_NODE_HOME` consistently **before** every command to use a different dedicated directory. The directory must be private (0700); the Node refuses unsafe `credentials.json` permissions (use 0600). The Worker keeps only hashes of pairing codes and bearer tokens. Do not copy the credentials to another machine or share a state directory. One foreground process per state directory; a new connection replaces the old one. Supervise `bangent-node start` under the same account with your normal service manager if desired. Start it after Docker and NAS mounts are available.

## Choose a device and run a job

Check that the paired device is online. Auto mode picks an idle compatible device. A project can override the global selection. Pin a device before selecting its storage; pinned jobs never fail over. A device runs one job at a time, and the Worker leases the project for one writer. Changing devices affects **new** jobs only.

Run this as a shell job from a private chat:

```sh
pwd
printf 'hello\n' > example.txt
mkdir -p node_modules
printf 'only here\n' > node_modules/local
for i in 1 2 3; do echo "$i"; sleep 2; done
```

Watch output while the job runs. Close and reopen the chat. On the same device, `cat example.txt node_modules/local` should show both lines. Then run `mv example.txt moved.txt`, select a second newly paired device and check `cat moved.txt; test ! -e example.txt; test ! -e node_modules/local`. Run `sleep 90` and use **Stop** to test cancellation. A stop requested offline stays pending until acknowledged or until recovery expires.

### What survives

- `/workspace` is the cloud project. On checkout the Node verifies SHA-256, fetching missing or corrupt content in chunks up to 1 MiB. On completion (including a nonzero exit) it stages changed files, executable bits and deletions; a rename is a deletion plus a new path. The Worker commits against the checked-out version. A conflict interrupts the job rather than overwriting newer files. Stop is not a commit.
- Cloud files are regular files up to 16 MiB each. Empty directories, ownership and timestamps do not sync. Links and special files outside excluded caches fail sync. Use relative paths up to 4,096 characters (255 per component), without `..`, backslashes, colons or control characters. Other Worker storage limits still apply.
- `/cache` is the persistent, device-local project home. Existing `node_modules`, `.venv`, `__pycache__` and `.cache` directories are reused on the same device under surviving project directories, including nested packages. They and `.git` are excluded from sync; `.git` is **not** restored on checkout. Reinstall dependencies when lockfiles change or after switching devices. Reusing caches also means trusting earlier jobs in that project. Clear them from a job if needed.
- Each command runs in its own named container. The script is a private temporary read-only mount, not a Docker argument. The relay forwards output incrementally and retains the last ~64K characters for the most recent 100 jobs. The command is not part of device status; **output is**, so never echo secrets. Docker logs are locally rotated.
- Closing a tab does not cancel a job. The Node reconnects with backoff and resumes acknowledged frames. After a process restart it reopens the journaled container and replays retained logs, never the command. A missing container, expired lease, lost assignment or incomplete sync can produce `interrupted`. Inspect side effects before submitting a **new** job. A repeated job ID attaches to the original receipt. A brief outage is recoverable, not an indefinite offline queue.

## Local policy and storage

Edit `config.json` while the Node is stopped, then run `bangent-node check` and restart. Omit `gpu` unless the host and image support it. Replace the example paths with existing canonical directories.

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

Only export dedicated, trusted directories. Each path must be at or below an explicitly allowed root, without symlinks, overlaps, commas or double quotes. Do not export `/`, the user home, system directories, Node state, secrets, sockets or devices. The Node checks roots again before access. The owner sees IDs and capabilities, **not host paths**. Use a separate ID for each export and do not reuse an ID for data with different permissions.

- **Contributed volume:** mount your NAS on the host first. Give one Node exclusive management of the export. It needs normal filesystem permissions and atomic rename on the same filesystem. Only `.bangent-volumes` under the export is managed. Each project gets a private tree at `/mnt/scratch` when selected. Jobs write to a local copy; the Node validates the tree and quota before publishing by rename on the NAS. A quota failure preserves the previous tree. This is a logical byte quota across projects, cold files and pending uploads, **not** a live disk limit. Allow extra local and NAS space for staging and backups. Use filesystem quotas if hard disk limits are required. Volumes and the cloud workspace are not one transaction.
- **Existing directory:** `/mnt/photos` is a read-only bind of the selected directory, shared as-is with projects that select it. No upload, quota contribution or writeback. Nested mounts are excluded. Only select data the job may read; read-only does not prevent copying or disclosure.
- **Cold files:** the Worker's internal volume RPC can store private `bangent-blobs/<sha256>` content on a contributed volume. It counts toward the quota and is never mounted to jobs. Reads can serve checkout while busy. Writes and deletes require an idle Node. Keep your own backups and recall cold data **before** unmounting, revoking or replacing its device. Selecting another execution device does not move a NAS or make an offline cold file available.
- **GPU:** configure a single index (`"0"`), an NVIDIA GPU UUID or `"all"`, then explicitly select GPU execution in the Worker. Use the NVIDIA Container Toolkit or compatible WSL2 engine and a local image containing your workload's libraries. Desktop on macOS does not expose NVIDIA GPUs. `check` does not run a GPU benchmark. Verify with a GPU-enabled `nvidia-smi` job on a compatible host.

By default Docker runs as the local non-root UID/GID, with no network, a read-only image, dropped capabilities, no new privileges, CPU/memory/PID limits, a temporary `/tmp`, and no Docker socket or host home. For dependency downloads, explicitly allow `"network": "bridge"` or preinstall dependencies in a trusted local image. Bridge can reach external and private networks. Docker is not a VM; use a separate machine or VM for untrusted work. There is no inbound shell API on the Node.

## Revoke, recover and verify

Recall cold files, stop active work, then revoke the device in owner settings. Revocation disconnects it and invalidates its credential. A disconnected or revoked device can still have local data or a detached container; inspect `docker ps -a --filter name=bangent-` locally. Never delete `active.json` to force a retry. Fix Docker and restart the same Node first. To pair again, stop the old client, remove its `credentials.json` **after** revocation and issue a new code. Keep different owners on separate state directories and exports.

If offline, check the Worker origin, time, TLS, proxy support for WebSocket upgrades and the `Authorization` header. If a device stays busy, inspect the job before resubmitting. If Docker fails, check `docker info`, `docker image inspect bangent-node:local`, bind-sharing permissions and available resources. For quota or sync errors, check available space, unsupported paths and the selected volume. Local files are not a replacement for a backup.

From a development checkout with dependencies installed, `bun test packages/node/test` exercises a loopback workerd/Miniflare Worker with real WebSockets and files, replacing Docker and the external workspace service. After installing the image, run the opt-in engine check below as the non-root Docker user. It starts containers, tests isolation and cache/volume reuse, and kills and restarts the test client mid-job. It does not use your production Worker or credentials.

```sh
BANGENT_TEST_DOCKER=1 bun test packages/node/test -t 'CLI and real Docker'
```

For Worker integrators: bind SQLite-backed `RelayDO` as `RELAY.getByName('owner')` and project workspaces as `WORKSPACES.getByName(projectId)`. The gateway must authenticate the owner for `/api/nodes` and `/api/nodes/*`, enforce CSRF for writes, and forward only `/api/node/pair` and `/api/node/connect` for machine access. Preserve upgrades and headers. Execution and volume RPCs are internal; never expose them as public HTTP routes.
