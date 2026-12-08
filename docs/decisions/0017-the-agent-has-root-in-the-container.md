# 0017 — The agent has root in the container

Date: 2026-11-30
Status: accepted; amended by 0018, 0019 (root lives in the sandbox) and 0020 (installs survive a new image)
Amends: 0016 (a system dependency is an image change) — its "no root in a container" clause is superseded; "the image is what survives" stays.

## Context

0016 settled where a system dependency belongs (the image) but also said the agent never gets root, so it could not install anything at all. That was an over-correction, and it showed up the moment bangent had to work on itself: the agent could not install `jq`, could not add a library, and could only write a Dockerfile change it had no way to run — the untested claim in a pull request that 0016 set out to prevent.

0013's stance is that isolation is the environment and the container is the boundary. Root inside a container does not cross that boundary: it is still one uid namespace, one mount namespace, no Docker socket, no host paths beyond `/data` and `/workspace`. Saying "never root" therefore protected nothing that the boundary protects — it only made the agent a stranger in its own working environment.

The alternative was a rootless installer: `apt-get download` plus `dpkg-deb -x` into a prefix. Measured in the deployed container as `bun`: the download works, the extraction works, and `jq` still fails — `libjq.so.1` lives in `libjq1`, a dependency `dpkg-deb` does not resolve. Doing that properly means `apt-get --print-uris` for the closure, own archive cache, own status file, maintainer scripts skipped, alternatives and `ldconfig` reimplemented. That is half a package manager to avoid one `sudo`.

## Decision

- **The `bun` user has passwordless root in the container**: `deploy/sudoers` (`bun ALL=(root) NOPASSWD: ALL`), installed as `/etc/sudoers.d/bun`. `sudo apt-get install -y jq` is one command and works in the session it is needed in.
- **The server keeps running as `bun`.** Root appears only where the agent puts it: `/workspace` and `/data` stay `bun`'s, so the files Pi writes and the projects it edits do not become root-owned, and nothing about the deployment's own ownership changes.
- **The image is what survives; the container is the scratch layer.** An install from a session lives in the writable layer and is gone on the next `up --build`. So the rule for an agent that needed something is: use it now, and put it in `deploy/Dockerfile` in the same pull request if the deployment should have it. That is the self-hosting loop 0016 was reaching for, with the running container no longer a dead end.
- **Recovery is a recreate.** A container the agent spoiled comes back with `docker compose -f deploy/docker-compose.yml up -d --force-recreate`: `/app`, `/usr`, `/etc` are the image's again. `/data` and `/workspace` are the owner's state and are not restored by that — they are the backup's business (README step 4).
- **No pretence of confinement.** `NOPASSWD: ALL` is root; a narrow sudoers rule (`apt-get` only) would be theatre, since `sudo dpkg -i` a crafted package is the same privilege. The file says what it grants, and `visudo -c` checks it.

## Measured

2026-11-30, in the deployed container (`oven/bun:1.4.5-slim` base, Debian 13, uid 1000):

- Before this change: `which sudo` found nothing, `test -w /app` false, and `apt-get install jq` failed for want of root — the gap was real, not theoretical.
- The rootless path measured: `apt-get -o Dir::State::lists=… download jq` (uid 1000, no root) succeeded, `dpkg-deb -x jq_1.7.1-6+deb13u4_amd64.deb` succeeded, and `/usr/bin/jq --version` failed with `libjq.so.1: cannot open shared object file`. So the simple rootless path is not usable without dependency resolution.
- `apt-get --print-uris --yes install sudo` against an empty status file resolves 49 packages for the closure — the size of the machinery the rootless path would need.
- `visudo -c -f deploy/sudoers` with the Debian trixie `sudo` 1.9.16p2 package: `deploy/sudoers: parsed OK`.
- `sudo` and the thirty-two browser packages all resolve on `packages.debian.org/trixie`. `hadolint` parses the Dockerfile (except its own `HEALTHCHECK --start-interval`).
- Not measured: the image build and the first `sudo` inside it — this environment has no Docker CLI, and the running container predates `sudo`. The first deploy is the confirmation.

## Consequences

- The agent configures its own environment: a compiler, a library, a CLI, a language runtime — installed and used in one session, without a host, a rebuild or a flag.
- The environment is no longer immutable while running. A prompt-injected command can now write `/usr`, `/app` and `/etc`, and that reaches the next restart; a rebuild is the repair. Per 0013 the agent already had the owner's data and keys, so this is persistence, not new reach.
- The image stays the only reproducible thing: an install that mattered but never reached `deploy/Dockerfile` is lost on the next deploy, by design, and the agent's job is to notice and record it.
- Two layers of "what the environment has" now exist — the image and the container — and only one of them is reviewable. That is the cost of a mutable container, paid knowingly.
