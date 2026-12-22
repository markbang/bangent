#!/usr/bin/env bash
set -euo pipefail

fail() { echo "Release verification failed: $*" >&2; exit 1; }
[[ $# == 3 ]] || fail 'expected VERSION APK AAB'
version=$1
apk=$2
bundle=$3
[[ $version =~ ^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]?)\.(0|[1-9][0-9]?)$ ]] || fail 'invalid version'
code=$((BASH_REMATCH[1] * 10000 + BASH_REMATCH[2] * 100 + BASH_REMATCH[3]))
(( code > 0 && code <= 2100000000 )) || fail 'versionCode out of range'
for file in "$apk" "$bundle"; do
  [[ -f $file && -s $file && ! -L $file ]] || fail "missing or invalid file: $file"
done

# Public signing certificate of android-v0.11.0, not a trust-store CA.
cert=01fe8ce2d194784775fe5b3a73b46df8e8ea2b165b66cc94ba8a9f2156d422e0
package=dev.bangent.app
tools="${ANDROID_HOME:?}/build-tools/36.0.0"
signature=$("$tools/apksigner" verify --verbose --print-certs "$apk") || fail 'APK signature invalid'
grep -qxF 'Number of signers: 1' <<< "$signature" || fail 'expected one APK signer'
signer=$(grep -E '^Signer #[0-9]+ certificate SHA-256 digest:' <<< "$signature") || fail 'missing APK certificate'
[[ $signer == "Signer #1 certificate SHA-256 digest: $cert" ]] || fail 'unexpected APK certificate'
grep -qxE 'Verified using v(2|3|3\.1) scheme .*: true' <<< "$signature" || fail 'expected whole-APK signature'
badging=$("$tools/aapt" dump badging "$apk") || fail 'cannot read APK manifest'
packageLine=${badging%%$'\n'*}
expected="package: name='$package' versionCode='$code' versionName='$version'"
[[ "$packageLine " == "$expected "* && $packageLine != *versionCodeMajor=* ]] || fail "expected APK $package $version ($code)"
echo "Verified APK $package $version ($code) SHA-256 signer $cert"

bundle=$(realpath -- "$bundle")
./gradlew --offline --no-daemon -q -I scripts/verify-release.gradle :verifyReleaseBundle \
  -PverifyBundle="$bundle" -PverifyCertificate="$cert" -PverifyPackage="$package" \
  -PverifyName="$version" -PverifyCode="$code"
