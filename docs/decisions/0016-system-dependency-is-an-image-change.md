# 0016 — A system dependency is an image change

Date: 2026-11-30
Status: accepted; amended by 0017 (root), 0018 (the browser leaves the image) and 0020 (the sandbox system lives on volumes)
The "no root in a container" clause is superseded: the agent has passwordless root inside the container (0017). What stays is the
point of this record — the image is what survives, and a system dependency the deployment needs belongs in `deploy/Dockerfile`.
Extends: 0005 (vps deploy), 0013 (isolation is the environment)

## Context

bangent runs as `bun` in the container (`deploy/Dockerfile`: `chown -R bun:bun /data /workspace`, then `USER bun`), and that is not negotiable: Pi's tools and the server are one user, so root inside the container would make the boundary ADR 0013 draws — the container — mean nothing, and an `apt-get` from a tool call would land in the writable layer, which the next `up --build` throws away.

The cost showed up on 2026-11-30: `bun run test:e2e` could not run in the container the agent works in, because Playwright's Chromium needs system libraries the image does not have (`libglib-2.0.so.0` first). The browser binary itself downloads fine into `HOME` (a `bun`-owned volume); the libraries cannot be installed without root. So the agent could write the fix into `deploy/Dockerfile` but never see it work, and the last resort would be an untested claim in a pull request.

That is the real gap: not missing root, but no stated rule for what a system dependency is and how it gets in. A build argument or a second image would answer a different question — "who wants this?" — for something the environment either has or lacks. Here the environment has it.

## Decision

- **A system dependency that must survive is an image change.** An agent may install one in a running container to use it now (0017 grants it root), but that layer disappears on the next `up --build`, so the record of a dependency the deployment needs is `deploy/Dockerfile`, rebuilt and restarted.
- **~~The image is the environment, so it carries the browser.~~ Superseded by 0018.** The browser moved out of the image into `scripts/browser-env.sh`, because the agent can install it (0017) and 793 MB of Chromium in every image is not a runtime dependency. One image, no variants, is kept.
- **The browsers live at `/ms-playwright`** (0018 keeps the path and moves the installation into `scripts/browser-env.sh`). `PLAYWRIGHT_BROWSERS_PATH` is Playwright's own variable, not a bangent option, and it points at the image's directory rather than `/data` because browser binaries are content, not state: `/data` is the volume a `down -v` erases. They come from the `@playwright/test` version in `bun.lock`, so a browser upgrade is a lockfile change, and `bun` owns the directory so the newer revision lands beside the old one.
- **The tests run from a checkout**, not from `/app`: `bun install` in `/workspace/<project>`, then `bun run test:e2e`. The image supplies the runtime; the checkout supplies its dependencies and, through `scripts/browser-env.sh`, its browsers.

## Measured

2026-11-30, Debian 13, Bun 1.4.5, Playwright 1.64.1, in a container of this image's base (`oven/bun:1.4.5-slim`, no root):

- `bunx playwright install-deps --dry-run chromium` lists 32 packages for Debian trixie; each resolves on `packages.debian.org/trixie` (32 × HTTP 200). `libglib2.0-0t64` — the library whose absence stopped the tests — is among them.
- Downloading exactly those packages into a directory and running Playwright's Chromium against them (`dpkg-deb -x`, `LD_LIBRARY_PATH`) still failed at `libatomic.so.1`, which the list does not name and the base image does not carry. `libatomic1` fixes it; `libxau6` and `libxdmcp6` needed no entry, since `libxcb1` depends on them. With `libatomic1`, `chrome-headless-shell --version` answers `Google Chrome for Testing 156.0.8078.4`.
- With that library path, `bunx playwright test` ran in this container: **9 passed, 3 failed**, and the 3 fail on `main` too — two font tests, because `libfontconfig1` unpacked into a directory without `/etc/fonts` is not a font configuration, and one that lists Pi's commands. So nothing here is caused by the image change; the image installs fontconfig and the fonts properly. `attachments: an image goes with the prompt and shows in it` passes (5.0 s) through the chunked upload of the other PR.
- `PLAYWRIGHT_BROWSERS_PATH=/ms-playwright bunx playwright install --dry-run chromium` resolves to `chromium-1248`, `chromium_headless_shell-1248` and `ffmpeg-1013` — the revisions of the `@playwright/test` version in `bun.lock`, and the shell the headless tests launch.
- `bunx playwright --version` is `1.64.1`, so the `browsers` stage installs the lockfile's revision, not `latest`.
- The Dockerfile parses under `hadolint` 2.12.0 except its own `HEALTHCHECK --start-interval` (a Docker 25 flag the linter predates).
- Not measured: `docker build` itself — this environment has no Docker CLI. The first build on a box with Docker is the confirmation.

## Consequences

- An agent that needs a system library now has one honest route: a change to `deploy/Dockerfile` in a pull request, which the deploy applies. The alternative — root — would have been quick, unrepeatable and invisible in review.
- Every deploy image is about 250 MB larger and its first build downloads Chromium. That is the price of the environment and the tests being the same thing; a separate test image would mean the environment the agent works in is not the one that ships, which is the failure this record exists to prevent.
- A cold `docker build` builds the `browsers` stage every time its cache is gone, about a minute and 130 MB of download; it is cached from the second build on.
- The base image and the browser stack move together: a Playwright upgrade that changes the browser revision is a lockfile change, and a library it newly needs is another line in this file. Both are reviewable.
- Rolling back is reverting this change; an image already built keeps working, since `/ms-playwright` and the libraries travel with it.
