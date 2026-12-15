#!/usr/bin/env bash
# Disposable API 35 journey. Build and install only the pristine candidate archive.
set -euo pipefail
scripts=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
runner=${RUNNER_TEMP:-${TMPDIR:-/tmp}}
checkout=$runner/first-candidate
out=$runner/first-proof
capture=(python3 -B "$scripts/first_diagnostics.py" "$out/diagnostics")
case ${1:-} in
  host-check|host-prepare|prepare|smoke|device)
    exec "${capture[@]}" "$1" bash "$scripts/first-native.sh" --captured "$1" ;;
  --captured) shift ;;
  *) echo 'Expected prepare | host-prepare | host-check | smoke | device' >&2; exit 2 ;;
esac
cd "$(git -C "$scripts" rev-parse --show-toplevel)"
export GIT_NO_REPLACE_OBJECTS=1
qa_sha=${GITHUB_SHA:-$(git rev-parse HEAD)}
if [[ ${GITHUB_ACTIONS:-} == true ]] && ! [[ ${GITHUB_REF:-} == refs/heads/wt/r23-first-kvm \
    && ${GITHUB_WORKFLOW_SHA:-} == "$qa_sha" && ${GITHUB_EVENT_NAME:-} == workflow_dispatch \
    && ${GITHUB_RUN_ATTEMPT:-} == 1 && ${FIRST_NATIVE:-} == all && ${GITHUB_RUN_ID:-} =~ ^[0-9]+$ ]]; then
  echo 'Expected manual dispatch of the exact reviewed QA workflow.' >&2
  exit 1
fi
source_check=(python3 -B "$scripts/first_check.py" --source "$qa_sha")
case $1 in
  smoke|device) source_check+=("$out/source.tsv") ;;
esac
manifest=$("${source_check[@]}")
base=$(awk -F '\t' '$1 == "candidate" {print $2}' <<< "$manifest")

case $1 in
  host-check) exec timeout --kill-after=10s 240s python3 -B "$scripts/first_wire.py" host-check ;;
  smoke)
    exec timeout --kill-after=20s 150s python3 -B "$scripts/first_wire.py" smoke "$checkout" "$out" ;;
  device)
    [[ ${FIRST_NATIVE:-} == all ]] || { echo 'Only the full first-native batch is supported.' >&2; exit 2; }
    [[ -z $(git status --porcelain --untracked-files=all) ]]
    exec timeout --kill-after=20s 6220s python3 -B "$scripts/first_wire.py" device "$checkout" "$out" "$FIRST_NATIVE" "$qa_sha" ;;
  prepare|host-prepare) ;;
  *) exit 2 ;;
esac
if [[ -n $(git status --porcelain --untracked-files=all) || $(bun --version) != 1.4.5 ]]; then
  echo 'Pristine preparation requires a clean QA worktree and Bun 1.4.5.' >&2
  exit 1
fi
if [[ $1 == prepare ]]; then
  [[ ${FIRST_NATIVE:-} == all && $qa_sha == "$(git rev-parse HEAD)" ]]
  python3 -B -c 'import os, pathlib, sys; sys.exit(not (pathlib.Path("/dev/kvm").is_char_device() and os.access("/dev/kvm", os.R_OK | os.W_OK)))' || {
    echo 'Device preparation requires readable/writable KVM.' >&2; exit 1;
  }
  export FIRST_BATCH="${GITHUB_RUN_ID:-local}-$(python3 -c 'import uuid; print(uuid.uuid4().hex)')"
  [[ ! -e $runner/first-ready && ! -e $runner/first-controls ]]
fi
archive=$runner/first-source.tar
[[ ! -e $checkout && ! -e $archive && ! -e $out/source.tsv ]] || { echo 'Refusing to overwrite prior candidate or evidence' >&2; exit 1; }
mkdir "$checkout"
git archive "$base" > "$archive"
tar -xf "$archive" -C "$checkout"
{
  printf '%s\n' "$manifest"
  printf 'archive-sha256\t%s\n' "$(sha256sum "$archive" | cut -d' ' -f1)"
  printf 'bun\t%s\n' "$(bun --revision)"
} > "$out/source.tsv"
cd "$checkout"
"${capture[@]}" frozen-install timeout --kill-after=15s 720s bun install --frozen-lockfile
printf 'pi-sdk\t%s\n' "$(bun -e 'console.log(require("./node_modules/@earendil-works/pi-coding-agent/package.json").version)')" >> "$out/source.tsv"
if [[ $1 == prepare ]]; then
  printf 'batch\t%s\n' "$FIRST_BATCH" >> "$out/source.tsv"
  (cd apps/android && "${capture[@]}" assemble-debug timeout --kill-after=30s 1200s ./gradlew :app:assembleDebug --no-daemon)
  apk=apps/android/app/build/outputs/apk/debug/app-debug.apk
  printf 'debug-apk-sha256\t%s\n' "$(sha256sum "$apk" | cut -d' ' -f1)" >> "$out/source.tsv"
  controls=$runner/first-controls
  mkdir -m 700 "$controls"
  "${capture[@]}" assemble-controls timeout --kill-after=30s 1200s bash "$scripts/../first-controls/build.sh" "$controls" "$checkout/$apk"
  awk -F '\t' '$1=="controls-tree" || $1=="controls-apk-sha256" || $1=="debug-certificate-sha256"' "$controls/controls.tsv" >> "$out/source.tsv"
fi
python3 - "$archive" "$checkout" <<'VERIFY'
from pathlib import Path
import sys
import tarfile

with tarfile.open(sys.argv[1]) as archive:
    files = [entry for entry in archive if entry.isfile()]
    for entry in files:
        if (Path(sys.argv[2]) / entry.name).read_bytes() != archive.extractfile(entry).read():
            raise SystemExit(f"Candidate source changed: {entry.name}")
    print(f"Verified {len(files)} candidate files byte-for-byte")
VERIFY
printf 'verified-pristine\ttrue\n' >> "$out/source.tsv"
rm "$archive"
if [[ $1 == prepare ]]; then
  (set -C; sha256sum "$out/source.tsv" | cut -d' ' -f1 > "$runner/first-ready")
fi
