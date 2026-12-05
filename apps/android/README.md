# Bangent for Android

A native client for a self-hosted Bangent server: Kotlin and Jetpack Compose, drawn with the same design tokens, Geist type and Radix palette as the web app (see [DESIGN.md](../../DESIGN.md)).

## What it does

- Connects to any Bangent instance by URL, then signs in or creates the server's first account. Add or switch saved sign-ins in Settings → Account; each instance still has one owner.
- Keeps the chat list live over server-sent events; start, rename, archive, move (before first message) and delete chats, and create, filter by, or delete projects.
- Opens chats on the latest messages. Load earlier messages one page at a time, or search saved history and open an individual match without changing the live thread. Each turn's thinking, intermediate replies and tool calls fold into one line above the final reply. With a current server, the app fetches tool and thinking details only when you expand that line, and tool output only when you open the individual call. Extension dialogs, trust prompts and fork-point pickers sit inline above the composer, one at a time.
- Copy complete saved conversations as Markdown, or share a read-only Markdown file through Android. Export never sends a partial transcript.
- Full composer and session actions: resumable chunked file attachments (pictures shown inline), `!` / `!!` shell commands, `/` slash-command and `@` file-mention autocomplete, steer or follow-up queuing while running, fork, clone, share links, drafts, model and thinking-level switching, context usage, compact, stop and trust.
- Project file browser and read-only preview (text, raster images and inert HTML), with clickable file paths inside replies.
- Full Settings (appearance, default model and Pi extension install/remove) and Usage (12-month heatmap, totals, per-model and per-project tables) screens.
- Light/dark/system theming and localized English and Simplified Chinese strings. Geist 1.9.2 ships in `res/font` under the SIL Open Font License (`assets/licenses/geist-OFL.txt`).

The client speaks the same `/api` as the web app. Saved sign-ins (server address, email and session cookies) are encrypted with Android Keystore. Passwords are not stored. The app keeps no transcript database; Markdown files prepared for sharing live temporarily in its private cache.

## Build

Requirements: JDK 21, Android SDK with platform 36 and build-tools 36.0.0.

```sh
cd apps/android
export JAVA_HOME=/path/to/jdk-21
export ANDROID_HOME=/path/to/android-sdk
./gradlew :app:assembleDebug
```

The debug APK lands in `app/build/outputs/apk/debug/app-debug.apk`. Install it with `adb install -r app/build/outputs/apk/debug/app-debug.apk`.

Run the unit tests (account switching and restoration, SSE parsing, URL normalization, chat history and event folding, composer triggers, resumable uploads, usage calendar, API wire format):

```sh
./gradlew :app:testDebugUnitTest
```

## Release

A release build is signed with a keystore that never enters the repository. Create one and keep it somewhere safe: losing it means installed devices cannot receive updates.

```sh
keytool -genkeypair -v -keystore release.jks -alias bangent \
  -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Bangent"
```

Point the build at it with a gitignored `apps/android/keystore.properties`:

```properties
storeFile=/absolute/path/to/release.jks
storePassword=change-me
keyAlias=bangent
keyPassword=change-me
```

Relative `storeFile` paths resolve against `apps/android`.

Or with environment variables, which is what CI uses: `BANGENT_KEYSTORE_PATH`, `BANGENT_KEYSTORE_PASSWORD`, `BANGENT_KEY_ALIAS`, `BANGENT_KEY_PASSWORD`. Set all four or none: a partial set fails the build with an explicit message, and no set leaves the release build unsigned (`app-release-unsigned.apk`).

```sh
./gradlew :app:assembleRelease :app:bundleRelease \
  -PversionName=0.1.0 -PversionCode=100
```

The signed APK is `app/build/outputs/apk/release/app-release.apk`; the bundle for Play is `app/build/outputs/bundle/release/app-release.aab`.

`.github/workflows/android.yml` runs the unit tests plus debug and release builds on every change under `apps/android`. `.github/workflows/android-release.yml` publishes a GitHub release when an `android-v<major>.<minor>.<patch>` tag is pushed. Add these repository secrets first:

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | `base64 -w0 release.jks` |
| `ANDROID_KEYSTORE_PASSWORD` | `storePassword` |
| `ANDROID_KEY_ALIAS` | `keyAlias` |
| `ANDROID_KEY_PASSWORD` | `keyPassword` |

```sh
git tag android-v0.1.0
git push origin android-v0.1.0
```

The workflow derives `versionName` from the tag and `versionCode` as `major * 10000 + minor * 100 + patch`, then attaches the signed APK and AAB to the release.

## Connecting

Enter the origin of your server, for example `http://192.168.1.20:3000` or `https://bangent.example.com`. No path, query or credentials. The app checks `/api/health` and `/api/auth/state` before showing the login form.

Cleartext HTTP is enabled so a LAN instance works without TLS. Use HTTPS when the server is reachable beyond your network.

## Layout

```
app/src/main/java/dev/bangent/app/
  data/        HTTP client, cookie jar, SSE parser, DTOs, uploads, composer model, usage calendar and event reducer
  ui/          App root, connect/login, chat list, chat, files, settings, usage and shared components
  BangentApp.kt  Application, container, auth and theme state
```

Material 3 Expressive APIs are still internal in the pinned `material3` 1.4.0, so the app owns its expressive motion (`ui/theme/Motion.kt`: springs for spatial change and pressed controls) and dot-lattice loader instead of calling framework-internal composables. Shapes keep the shared 6, 8 and 12 dp corner scale.
