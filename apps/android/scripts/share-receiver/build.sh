#!/usr/bin/env bash
set -euo pipefail

apk="${1:?Pass the path for the disposable receiver APK}"
src="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:?Set ANDROID_HOME to the SDK}}"
tools="$sdk/build-tools/36.0.0"
platform="$sdk/platforms/android-36/android.jar"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/classes" "$work/dex"

javac --release 8 -encoding UTF-8 -classpath "$platform" -d "$work/classes" "$src/MarkdownReceiver.java"
"$tools/d8" --min-api 35 --lib "$platform" --output "$work/dex" "$work/classes/dev/bangent/qa/markdown/MarkdownReceiver.class"
"$tools/aapt2" link --manifest "$src/AndroidManifest.xml" -I "$platform" -o "$work/unsigned.apk"
jar uf "$work/unsigned.apk" -C "$work/dex" classes.dex
"$tools/zipalign" -f 4 "$work/unsigned.apk" "$work/aligned.apk"
keytool -genkeypair -keystore "$work/qa.jks" -storepass android -keypass android -alias emulator-qa \
  -keyalg RSA -keysize 2048 -validity 1 -dname 'CN=Disposable Bangent Emulator QA'
"$tools/apksigner" sign --ks "$work/qa.jks" --ks-pass pass:android --out "$apk" "$work/aligned.apk"
"$tools/apksigner" verify "$apk"
