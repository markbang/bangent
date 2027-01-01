#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
command -v bun >/dev/null || { echo 'Install Bun 1.5 or newer.' >&2; exit 1; }
command -v docker >/dev/null || { echo 'Install Docker with Linux containers.' >&2; exit 1; }
case $(uname -s) in Linux|Darwin) ;; *) echo 'Run this from Linux, macOS or WSL2.' >&2; exit 1 ;; esac
bin=${BANGENT_NODE_BIN:-"$HOME/.local/bin"}
mkdir -p "$bin"
bun build --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig packages/node/src/cli.ts --outfile "$bin/bangent-node"
"$bin/bangent-node" setup
printf '\n%s\n' "Installed $bin/bangent-node"
