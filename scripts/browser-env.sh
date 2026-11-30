#!/bin/sh
# The browser environment, installed into the container that needs it (ADR 0018): the system libraries and fonts Chromium needs
# on this base — `playwright install-deps chromium` for Playwright 1.64.1 on Debian trixie, plus libatomic1, which Chromium links
# and that list omits here (libxau6 and libxdmcp6 come in with libxcb1) — and the browser binaries the `@playwright/test` version
# in `bun.lock` names. Run it in a checkout, before `bun run test:e2e`; run twice and it changes nothing.
#
#   /app/scripts/browser-env.sh                  # inside the container, from a checkout
#   sudo /app/scripts/browser-env.sh             # the same, when it also has to install the packages
set -eu

packages="libatomic1 libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 libatspi2.0-0t64 libcairo2 libcups2t64 libdbus-1-3
  libdrm2 libgbm1 libglib2.0-0t64 libnspr4 libnss3 libpango-1.0-0 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6
  libxfixes3 libxkbcommon0 libxrandr2 xvfb libfontconfig1 libfreetype6 xfonts-scalable fonts-noto-color-emoji fonts-unifont
  fonts-liberation fonts-ipafont-gothic fonts-wqy-zenhei fonts-tlwg-loma-otf fonts-freefont-ttf"

if [ ! -x node_modules/.bin/playwright ]; then
  echo "browser-env: run this from a checkout with its dependencies installed (bun install)." >&2
  exit 1
fi

as_root=""
if [ "$(id -u)" -ne 0 ]; then as_root="sudo"; fi
if [ -n "$as_root" ] && ! command -v sudo >/dev/null 2>&1; then
  echo "browser-env: no sudo; run it as root." >&2
  exit 1
fi

# Idempotent: apt installs what is missing and says so; the second run is quick.
# shellcheck disable=SC2086
$as_root apt-get update
# shellcheck disable=SC2086
$as_root apt-get install -y --no-install-recommends $packages

target="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"
$as_root mkdir -p "$target"
# The browsers belong to the user that runs the tests, so a later Playwright upgrade installs into the same path.
if [ -n "$as_root" ]; then $as_root chown "$(id -u):$(id -g)" "$target"; fi
PLAYWRIGHT_BROWSERS_PATH="$target" bunx playwright install chromium

echo "browser-env: ready at $target"
