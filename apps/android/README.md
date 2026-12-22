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

## Upgrade before enabling login-bound writes / 启用登录代际校验前的升级顺序

1. Save copies of unsynced text and files first. The app has no persistent offline outbox. Closing the app, updating or losing a sign-in can discard local edits. This is not a lossless migration.
2. While the old server is still running, install the compatible APK **over** the existing app, with a higher version code and a matching signing identity. Do not uninstall or clear app data. Reopen each saved account and check that edits have synced.
3. Only then switch to the strict server. Reopen the app to verify the saved sign-in before editing. If the switch happens mid-edit, a refused write stops that login. Sign in again, check what actually reached the server and decide what to send. Unsynced edits and uploads do not follow you into another login.

With Android v0.11.0 and earlier, reads may still work but the strict server rejects **all protected cookie writes**, including messages, drafts, uploads, search, confirmations and sign-out. Removing a sign-in locally does not prove the server revoked it.

The update accepts legacy mode only before editing, after two matching successful identity responses without a generation, on a server never seen using strict mode. Old servers have no explicit version signal: a proxy stripping both headers can look the same. Preserve the login generation and conflict headers at the proxy. A strict server still rejects missing generations. The app remembers strict support per origin, not the generation itself.

1. 先另存未同步的文字和文件。应用没有持久化离线发件箱，关闭应用、更新或登录失效都可能丢失本地编辑，不能保证无损迁移。
2. 保持旧服务端运行，先用签名匹配、版本号更高的兼容 APK **覆盖安装**。不要卸载或清除应用数据。逐个打开已保存的账号，确认编辑已同步。
3. 再切换严格服务端。重新打开应用，核验原登录后再编辑。如果编辑中途切换，写入被拒后本次登录将停用。请重新登录，核对服务器实际收到的内容，再决定是否发送。未同步的编辑和上传不会带入另一次登录。

Android v0.11.0 及更早版本可能仍能读取，但严格服务端会拒绝**所有受 Cookie 保护的写入**，包括发送、草稿、上传、搜索、确认和退出。本机移除登录不代表服务器已撤销该登录。

新版仅在编辑前、从未确认该站支持严格校验、两次成功核身结果一致且均无代际时兼容旧协议。旧服没有明确版本标识，代理连续剥头也可能表现相同；请保留登录代际和冲突响应头。严格服务端仍会拒绝缺少代际的写入。客户端按站点记住是否支持严格校验，不保存代际值。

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
