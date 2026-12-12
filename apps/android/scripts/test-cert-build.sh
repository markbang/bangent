#!/usr/bin/env bash
set -euo pipefail
umask 077

[[ $# == 2 || ( $# == 3 && $3 == --offline ) ]]
repo=$(realpath "$1")
private=$(realpath "$2")
[[ -d "$private" && ! -L "$2" && ! -e "$private/build" && ! -e "$private/old.apk" && ! -e "$private/new.apk" && ! -e "$private/packages.tsv" ]]
old=aab4ba8b1dd5cd0ae522639b302bff62a42e8566
old_tree=88e0821e3c99861138d406b473554884a93cead2
new=068dafc17784fdbaf819a7237cdd64dbcd466c7a
new_tree=6d986c320372f3b63c554c0d785665fb7b2bf26e
official_sha=0df066eb58c9c94081e4db1db997bb4fdd5f7eba20dc4ec9eadcbd1c76683bc5
official_cert=01fe8ce2d194784775fe5b3a73b46df8e8ea2b165b66cc94ba8a9f2156d422e0
sdk=${ANDROID_HOME:?Android SDK required}
jdk=${JAVA_HOME:?JDK required}
build_tools=$sdk/build-tools/36.0.0
java_env=(env -i PATH="$jdk/bin:/usr/bin:/bin" JAVA_HOME="$jdk")
build=$private/build
mkdir "$build" "$build/home"
trap 'rm -rf -- "$build"' EXIT
[[ $(git -C "$repo" rev-parse "$old^{tree}") == "$old_tree" ]]
[[ $(git -C "$repo" rev-parse "$new^{tree}") == "$new_tree" ]]
opts=()
if [[ ${3-} == --offline ]]; then opts+=(--offline); fi

apk_hash() { sha256sum "$1" | cut -d ' ' -f 1; }
cert() {
    "${java_env[@]}" "$build_tools/apksigner" verify --print-certs "$1" |
        awk -F ': ' '/^Signer #[[:digit:]]+ certificate SHA-256 digest: / { print $2 }'
}
metadata() {
    local label=$1 apk=$2 version=$3 code=$4 badging
    badging=$("$build_tools/aapt" dump badging "$apk")
    [[ ${badging%%$'\n'*} == "package: name='dev.bangent.app' versionCode='$code' versionName='$version'"* ]]
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$label" dev.bangent.app "$version" "$code" "$(wc -c < "$apk")" "$(apk_hash "$apk")" "$(cert "$apk")"
}

official=$build/official.apk
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
    --connect-timeout 10 --max-time 90 \
    https://github.com/markbang/bangent/releases/download/android-v0.6.0/bangent-0.6.0.apk -o "$official"
[[ $(apk_hash "$official") == "$official_sha" && $(wc -c < "$official") == 2524254 ]]
[[ $(cert "$official") == "$official_cert" ]]

key=$build/rehearsal.p12
"${java_env[@]}" "$jdk/bin/keytool" -genkeypair -keystore "$key" -storetype PKCS12 -storepass qa-disposable \
    -keypass qa-disposable -alias rehearsal -dname 'CN=Bangent disposable upgrade test only' \
    -keyalg RSA -keysize 2048 -validity 2 > "$build/keygen.log" 2>&1

# Host-only prerequisite may seed cached dependencies and the wrapper distribution, never user Gradle config.
mkdir "$build/gradle"
if [[ ${3-} == --offline ]]; then
    mkdir "$build/gradle/wrapper"
    cp -a --reflink=auto "$HOME/.gradle/caches" "$build/gradle/"
    cp -a --reflink=auto "$HOME/.gradle/wrapper/dists" "$build/gradle/wrapper/"
fi
assemble() {
    local label=$1 commit=$2 version=$3 code=$4 src unsigned
    src=$build/$label
    mkdir "$src"
    git -C "$repo" archive "$commit" | tar -x -C "$src"
    if ! (cd "$src/apps/android" && env -i PATH=/usr/bin:/bin HOME="$build/home" JAVA_HOME="$jdk" \
        ANDROID_HOME="$sdk" ANDROID_USER_HOME="$build/home/.android" GRADLE_USER_HOME="$build/gradle" \
        ./gradlew --no-daemon --console=plain "${opts[@]}" :app:assembleRelease \
        -PversionName="$version" -PversionCode="$code") > "$build/$label.log" 2>&1; then
        printf 'build-failed: %s\n' "$label" >&2
        # Keep raw logs private; host reports a fixed failure class, not log text.
        if grep -qF 'No cached version' "$build/$label.log"; then echo offline-dependency-missing >&2; fi
        if grep -qF 'SDK location not found' "$build/$label.log"; then echo android-sdk-not-found >&2; fi
        return 1
    fi
    unsigned=$src/apps/android/app/build/outputs/apk/release/app-release-unsigned.apk
    [[ -s "$unsigned" && ! -e "$src/apps/android/app/build/outputs/apk/release/app-release.apk" ]]
    "$build_tools/zipalign" -P 16 -f 4 "$unsigned" "$build/$label.aligned.apk"
    "${java_env[@]}" "$build_tools/apksigner" sign \
        --ks "$key" --ks-key-alias rehearsal --ks-pass pass:qa-disposable --key-pass pass:qa-disposable \
        --out "$private/$label.apk" "$build/$label.aligned.apk"
    "$build_tools/zipalign" -c -P 16 4 "$private/$label.apk"
}
assemble old "$old" 0.6.0 600
assemble new "$new" 0.7.0 700
a=$(cert "$private/old.apk")
b=$(cert "$private/new.apk")
[[ $a =~ ^[0-9a-f]{64}$ && $a == "$b" && $a != "$official_cert" ]]
{
    printf 'source\told\t%s\t%s\nsource\tnew\t%s\t%s\n' "$old" "$old_tree" "$new" "$new_tree"
    metadata official-reference "$official" 0.6.0 600
    metadata old-test-cert "$private/old.apk" 0.6.0 600
    metadata new-test-cert "$private/new.apk" 0.7.0 700
} > "$private/packages.tsv"
