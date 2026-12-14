# R23 first-chat native QA

This temporary opt-in QA overlay targets Android candidate `cc32558eecafdd491cf5e3954798395535896af4`, tree `3f0c62dd3dfbdd391847115e1345c7b8f5814c59`. It builds and installs an archive of that candidate. The reviewed overlay contains two QA commits. `prepare` checks their ancestry and QA-only paths before creating a fresh candidate directory.

## Run

Run `bash apps/android/scripts/first-native.sh host-check` for the host regression suite. It checks twelve complete synthetic cases through the same file-verifying validator, rejects forged and missing observations, exercises real loopback Relay HTTP/SSE connections and joins fixture threads on normal and exceptional teardown. Its adb cleanup checks use a mock. `python3 -B apps/android/scripts/first_check.py --self-test` runs the synthetic evidence gate alone.

`bash apps/android/scripts/first-native.sh host-prepare` extracts and installs dependencies for the candidate without KVM. `bash apps/android/scripts/first-native.sh smoke` then exercises the local API, Pi backend and fake provider. `prepare` additionally requires KVM and assembles the APK.

The manual workflow accepts branch `wt/r23-first-kvm`, the exact reviewed overlay SHA as `ref`, and `first_native` set to `all`, `en`, `zh`, or one case such as `en-H`. The device job requires API 35, x86_64 and KVM. English and Simplified Chinese S, C, CB, D, I and H run independently. The final gate retains separate probe failures and product contradictions.

## Device transport and lifetime

The runner reuses the pinned `ReadingQa.login()` contract. It launches MainActivity, types the relay's randomly bound loopback origin in the Connect field, hides the keyboard, presses Connect and completes the two-field login. A QA override captures the address field before credentials are entered. The retained XML and screenshot identify the entered origin.

A serving thread starts when the Relay context enters. The context encloses reverse mapping, login and the entire journey. `adb reverse --no-rebind tcp:PORT tcp:PORT` is followed by `adb reverse --list`. The validator compares the resulting mapping with the Connect XML and relay-received Android requests, including login and session creation. Each observed request records the accepted socket's local port, loopback peer, Host, Origin, method and path. Cookies, credentials and raw request bodies stay out of evidence.

Journey teardown force-stops the app and removes the reverse mapping with independent cleanup callbacks. Relay teardown cancels holds, closes accepted and upstream sockets, shuts down its listener and joins serving and request threads. The model gate shares the same lifecycle. SIGTERM enters Python cleanup, while the shell timeout retains a final forced-kill deadline.

## Cases and evidence

- C samples API and SQLite state while the create response is held, opens the existing chat, writes another draft, then records the UI after the response resumes or the old client disconnects. The held-state and late-UI observations must occur in that order.
- CB sends Android system Back while the create response is pending, records foreground, keyboard and screen state, and reopens the existing chat to check its distinct draft.
- D saves the first unsent draft, returns to the list and samples API/SQLite state. A listed session requires an actual reopen and visible draft. A separate existing-chat draft supplies a recognizable restoration reference.
- I requires a relay-received prompt, a pre-forward hold, an actual client EOF/socket error, zero matching forwards and unchanged API/SQLite/session-file state. Matching provider calls must remain absent after disconnection.
- H requires the observed prompt's HTTP acceptance and SSE receipt, both held before a state sample and both disconnected before release. The same session/request IDs must appear in the API receipt and Pi session-file receipt. A provider response ID links the model gate's observed call to the fake provider's call record. Reopening samples the reply and composer nodes.
- S retains the first-send chat through HTTP/SSE delivery and a visible reply before navigating away. It checks the same request, persisted receipt, provider call and transcript relationship.

The validator derives UI checks from hash-verified `uiautomator` XML. It reads sanitized inventory artifacts derived from SQLite rows, API snapshots, session-file entries and the provider observer. The session-file artifact preserves entry types, IDs and receipt fields, with message content represented by hashes. Missing artifacts, positive observations or identity links produce `probe-failure`. A complete observation showing a behavior contrary to the case's expected result produces `product-red`. Literal success flags supply no evidence.

## Local verification and remaining device work

The review-fix worker ran Bash syntax, Python in-memory compilation, host-check, the standalone synthetic gate and `git diff --check`. Twelve positive fixtures and fifteen forged/missing/contradictory negative cases passed their expected assertions. Real loopback tests cover normal/exceptional Relay teardown, an unforwarded held request, accepted HTTP/SSE responses withheld through client EOF, and reverse cleanup even when force-stop fails.

Full local service smoke remains unverified. Dependency installation timed out at 60 seconds and an offline retry at 30 seconds. Smoke exposed and corrected a QA log-file read bug. A second smoke stopped during candidate startup, and an isolated import identified a missing `chalk` dependency in the partially installed Pi SDK. These are host/probe results. The main Chat needs a completed frozen install and a fresh smoke run.

API 35 KVM, APK build/install hashes, actual address input/reverse mapping, real Android request attribution, and all twelve device outcomes remain pending. The synthetic fixture PNGs are generated 1×1 pixels. The real loopback tests use host clients. Device acceptance requires the manual workflow's actual screenshots/XML, timelines, inventories and matching APK hashes.

See [evidence-index.md](evidence-index.md) for artifact interpretation.
