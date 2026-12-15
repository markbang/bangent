#!/usr/bin/env bash
# Build in separate, fresh exports. Never inject tests into the installed product build.
set -euo pipefail
[[ $# == 2 && -d $1 && ! -e $1/controls.tsv ]] || { echo 'Expected fresh output directory and both | absolute product APK path' >&2; exit 2; }
out=$(realpath "$1")
product=$2
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
export GIT_NO_REPLACE_OBJECTS=1
qa=$(git rev-parse HEAD)
manifest=$(python3 -B apps/android/scripts/first_check.py --source "$qa")
base=$(awk -F '\t' '$1=="candidate" {print $2}' <<< "$manifest")
[[ -n $base && -z $(git status --porcelain --untracked-files=all) ]]
tools=${ANDROID_HOME:?}/build-tools/36.0.0
[[ -x $tools/aapt && -x $tools/apksigner ]]
if [[ $product == both ]]; then
    mkdir "$out/product"
    git archive "$base" apps/android | tar -x -C "$out/product"
    (cd "$out/product/apps/android" && ./gradlew --offline --no-daemon :app:assembleDebug)
    product=$out/product/apps/android/app/build/outputs/apk/debug/app-debug.apk
fi
[[ $product == /* && -f $product ]]
mkdir "$out/driver"
git archive "$base" apps/android ':!apps/android/app/src/androidTest' | tar -x -C "$out/driver"
git archive "$qa" apps/android/first-controls | tar -x -C "$out/driver"
project=$out/driver/apps/android
src=$project/app/src/androidTest/java/dev/bangent/r23
mkdir -p "$src"
cp "$project/first-controls/"{Controls,Probe}.kt "$src/"
offline=(--offline)
if [[ $2 != both && ${GITHUB_ACTIONS:-} == true ]]; then
    # A pristine assembleDebug does not populate AndroidTest's dependency graph.
    [[ ${GITHUB_WORKFLOW_SHA:-} == "$qa" && ${GITHUB_RUN_ATTEMPT:-} == 1 && ${FIRST_NATIVE:-} == all ]]
    offline=()
fi
(cd "$project" && ./gradlew "${offline[@]}" --no-daemon -I first-controls/runner.gradle :app:assembleDebugAndroidTest)
controls=$project/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
cert() {
    "$tools/apksigner" verify --print-certs "$1" | awk -F ': ' '/^Signer #1 certificate SHA-256 digest:/ {print $2}'
}
original=$(cert "$product")
second=$(cert "$controls")
[[ $original =~ ^[a-f0-9]{64}$ && $original == "$second" ]]
"$tools/aapt" dump badging "$product" | grep -F "package: name='dev.bangent.app' "
"$tools/aapt" dump badging "$controls" | grep -F "package: name='dev.bangent.app.test' "
xml=$("$tools/aapt" dump xmltree "$controls" AndroidManifest.xml)
[[ $(grep -c 'E: instrumentation ' <<< "$xml") == 1 ]]
grep -E 'android:name.*="dev.bangent.r23.Controls"' <<< "$xml"
grep -E 'android:targetPackage.*="dev.bangent.app"' <<< "$xml"
[[ $qa == "$(git rev-parse HEAD)" ]]
cp "$controls" "$out/controls.apk"
{
    printf '%s\n' "$manifest"
    printf 'controls-tree\t%s\n' "$(git rev-parse "$qa:apps/android/first-controls")"
    printf 'debug-apk-sha256\t%s\n' "$(sha256sum "$product" | cut -d' ' -f1)"
    printf 'controls-apk-sha256\t%s\n' "$(sha256sum "$out/controls.apk" | cut -d' ' -f1)"
    printf 'debug-certificate-sha256\t%s\n' "$original"
    if [[ -n ${FIRST_BATCH:-} ]]; then
        [[ $FIRST_BATCH =~ ^(local|[0-9]+)-[a-f0-9]{32}$ ]]
        printf 'batch\t%s\n' "$FIRST_BATCH"
    fi
} > "$out/controls.tsv"
