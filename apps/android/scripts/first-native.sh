#!/usr/bin/env bash
# Disposable API 35 journey. Build and install only the pristine candidate archive.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
scripts=$PWD/apps/android/scripts
base=cc32558eecafdd491cf5e3954798395535896af4
tree=3f0c62dd3dfbdd391847115e1345c7b8f5814c59
runner=${RUNNER_TEMP:-${TMPDIR:-/tmp}}
checkout=$runner/first-candidate
out=$runner/first-proof
qa_sha=${GITHUB_SHA:-$(git rev-parse HEAD)}

case ${1:-} in
  host-check) exec python3 -B "$scripts/first_wire.py" host-check ;;
  smoke) exec python3 -B "$scripts/first_wire.py" smoke "$checkout" "$out" ;;
  device)
    finalize_device() {
      local status=$?
      trap - EXIT
      python3 -B "$scripts/first_check.py" "$out" "${FIRST_NATIVE:-invalid}" "$qa_sha" --save || status=1
      exit "$status"
    }
    trap finalize_device EXIT
    python3 -B "$scripts/first_wire.py" install "$checkout" "$out"
    failed=0
    for lang in en zh; do
      for kind in S C CB D I H; do
        name=$lang-$kind
        [[ ${FIRST_NATIVE:-} == all || ${FIRST_NATIVE:-} == "$lang" || ${FIRST_NATIVE:-} == "$name" ]] || continue
        echo "Starting $name"
        timeout --kill-after=10s 180s python3 -B "$scripts/first_wire.py" "$name" "$checkout" "$out" || failed=1
      done
    done
    exit "$failed" ;;
  prepare|host-prepare) ;;
  *) echo 'Expected prepare | host-prepare | host-check | smoke | device' >&2; exit 2 ;;
esac
[[ $(git rev-parse "$base^{tree}") == "$tree" ]]
[[ $(git rev-list --count "$base..HEAD") == 2 && $(git rev-parse HEAD~2) == "$base" ]]
while IFS= read -r changed; do
  case $changed in
    .github/workflows/android-emulator-qa.yml|apps/android/scripts/first*|docs/qa/*) ;;
    *) echo "Unexpected non-QA overlay path: $changed" >&2; exit 1 ;;
  esac
done < <(git diff --name-only "$base" HEAD)
[[ -z $(git status --porcelain --untracked-files=all) && $(bun --version) == 1.4.5 ]]
if [[ $1 == prepare ]]; then
  [[ -c /dev/kvm && -r /dev/kvm && -w /dev/kvm && $qa_sha == "$(git rev-parse HEAD)" ]]
fi
[[ ! -e $checkout && ! -e $out ]] || { echo 'Refusing to overwrite prior candidate or evidence' >&2; exit 1; }
mkdir "$checkout" "$out"
archive=$runner/first-source.tar
git archive "$base" > "$archive"
tar -xf "$archive" -C "$checkout"
{
  printf 'qa\t%s\nqa-tree\t%s\n' "$(git rev-parse HEAD)" "$(git rev-parse 'HEAD^{tree}')"
  printf 'candidate\t%s\ncandidate-tree\t%s\n' "$base" "$tree"
  printf 'archive-sha256\t%s\n' "$(sha256sum "$archive" | cut -d' ' -f1)"
  printf 'bun\t%s\n' "$(bun --revision)"
} > "$out/source.tsv"
cd "$checkout"
bun install --frozen-lockfile
printf 'pi-sdk\t%s\n' "$(bun -e 'console.log(require("./node_modules/@earendil-works/pi-coding-agent/package.json").version)')" >> "$out/source.tsv"
if [[ $1 == prepare ]]; then
  (cd apps/android && ./gradlew :app:assembleDebug --no-daemon)
  apk=apps/android/app/build/outputs/apk/debug/app-debug.apk
  printf 'debug-apk-sha256\t%s\n' "$(sha256sum "$apk" | cut -d' ' -f1)" >> "$out/source.tsv"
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
