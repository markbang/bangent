# 0018 — The image is the runtime, not an inventory

Date: 2026-11-30
Status: accepted; amended by 0020 (the sandbox system lives on volumes; browsers go to `/opt/ms-playwright`)
Amends: 0016 (the image carries the browser) and 0017 (the agent installs what it needs) — together they mean the image may be what the product needs and nothing more.

## Context

0016 put everything a session might need into the image, and paid for it: the browser environment alone is **793 MB** — 681 MB of Chromium (403 MB full, 273 MB headless shell, 5 MB ffmpeg) plus 112 MB of system libraries and fonts — in an image whose actual runtime is Bun, Node, git and the four tools Pi's own tools shell out to. 0017 then gave the agent root precisely so a session could install what it needs. Both cannot be right: if a session installs what it needs, the image does not have to guess.

The essentials are small and knowable. Measured installed sizes: git 49 MB, ripgrep 5 MB, openssh-client 5 MB, fd 3.5 MB, procps 2.4 MB, bash 7 MB, curl, less, ca-certificates, sudo — about 80 MB, against 793 MB of browser.

## Decision

- **The image holds what the product cannot run without**, with a stated reason for each package: Bun and Node with npm (Pi and what Pi starts), git (its undo), bash (every command), curl and ca-certificates (the network), ripgrep and fd (`grep` and `find` are Pi tools over those binaries — its tools-manager would download them, and a pinned image is better), openssh-client (remotes), procps and less (the commands a session runs), and sudo (ADR 0017).
- **Everything else a session wants, the session installs.** A compiler, a database client, a library, an image toolchain — `sudo apt-get install -y …` in the session that needs it, with no image, no rebuild and no flag (ADR 0017).
- **The browser environment is one recipe, not an image layer**: `scripts/browser-env.sh`, in the repository and at `/app/scripts/browser-env.sh` in the image. It installs the system libraries and fonts Chromium needs on this base (`playwright install-deps chromium` for Playwright 1.64.1 on Debian trixie, plus `libatomic1`, which that list omits and Chromium links), then the browser binaries the `@playwright/test` version in `bun.lock` names, into `PLAYWRIGHT_BROWSERS_PATH` — `/ms-playwright`, created by the image and owned by `bun`, so only the packages need sudo. It is idempotent and refuses to run outside a checkout with its dependencies installed.
- **The recipe is the only list.** Move a package in or out of the browser environment, and the change is one file with one measured reason — not a layer that has to be rebuilt to be understood.
- **What a rebuild does is unchanged** (0016): an install a session made lives in the container's writable layer and is gone on the next `up --build`. What must survive the deployment is still `deploy/Dockerfile`, and an agent that needed something writes it there in the same pull request.

## Measured

2026-11-30, in the deployed container (`oven/bun:1.4.5-slim` base, Debian 13):

- `du -sh /ms-playwright` → 681 MB: `chromium-1248` 403 MB, `chromium_headless_shell-1248` 273 MB, `ffmpeg-1013` 5.1 MB.
- `dpkg-query -W -f='${Installed-Size}'` over the 33 browser packages → 112 MB installed; over the essentials → about 80 MB. The image drops about 793 MB.
- The package list in `scripts/browser-env.sh` is the list the deployed image ran: `bunx playwright test` → **27 passed** in that container (PR #3), so the recipe is not a new guess, it is the verified list moved to where a session can run it.
- `sh -n scripts/browser-env.sh` parses; `hadolint` parses the Dockerfile (except its own `HEALTHCHECK --start-interval`).
- Not measured: the slimmer image itself — no Docker CLI here. Its first build is the confirmation, and so is one `scripts/browser-env.sh` run in it.

## Consequences

- The image is about 793 MB smaller, and what is left is the product rather than an assortment of guessed tools. A deploy pulls and stores less; a rebuild is faster because there is no Chromium layer.
- A fresh container cannot run `bun run test:e2e` until `scripts/browser-env.sh` has run once — one command, about a minute on a warm network, and again after a rebuild. CI must run it too.
- Sessions that need a browser, a language toolchain or a library install it per task, and pay for it per container lifetime. That is the price of not carrying every tool for every session, paid where the need is.
- The two-layer environment of 0017 is unchanged and now load-bearing: image for the runtime, container for what a session adds, `deploy/Dockerfile` for what must survive.
