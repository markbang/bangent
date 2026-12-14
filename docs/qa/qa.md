# R23 first-chat native QA

This temporary opt-in QA overlay targets Android candidate `cc32558eecafdd491cf5e3954798395535896af4`, tree `3f0c62dd3dfbdd391847115e1345c7b8f5814c59`. It builds and installs an archive of that candidate. `host-prepare` and `prepare` require one pilot-fix commit after the reviewed three-commit QA overlay, verify the parent overlay tree and QA-only paths, and compare every archived candidate file byte-for-byte after installation.

## Run

Run `bash apps/android/scripts/first-native.sh host-check` for the host regression suite. It checks twelve complete synthetic cases through the same file-verifying validator, rejects forged and missing observations, exercises real loopback Relay HTTP/SSE connections and joins fixture threads on normal and exceptional teardown. Its adb cleanup checks use a mock. The click regression uses synthetic UI XML and a mocked tap to check the Connect node in the frame returned by the wait, including Chinese fallback and primary-label priority. `python3 -B apps/android/scripts/first_check.py --self-test` runs the synthetic evidence gate alone.

Give local runs a fresh `RUNNER_TEMP` directory (`mktemp -d`). Run `host-check`, `host-prepare`, then `smoke` through `bash apps/android/scripts/first-native.sh` with the same `RUNNER_TEMP`. `host-prepare` extracts a clean archive and must complete `bun install --frozen-lockfile` before smoke. Smoke signs in through the real API, prompts Pi, checks a persisted receipt and the exact fake model reply, and confirms one matching provider call. `prepare` additionally requires KVM and assembles the APK on the device runner.

The manual workflow accepts branch `wt/r23-first-kvm`, the exact reviewed overlay SHA as `ref`, and `first_native` set to `all`, `en`, `zh`, or one case such as `en-H`. The API 35 KVM job only starts if the separate host job passes host-check, pristine frozen install and smoke on that same QA SHA. The device runner extracts and installs its own pristine candidate from the pinned commit. English and Simplified Chinese S, C, CB, D, I and H run independently.

The first-native device runner pins `gradle/actions/setup-gradle` to `748248ddd2a24f49513d8f472f81c3a07d4d50e1` ([official v4.4.4 release](https://github.com/gradle/actions/releases/tag/v4.4.4), [annotated tag object](https://api.github.com/repos/gradle/actions/git/tags/da187c8e6ffbd3802e00f2477aa5a822b25f2dda), [commit](https://github.com/gradle/actions/commit/748248ddd2a24f49513d8f472f81c3a07d4d50e1)).

## Time budgets

- Each case gets 480 seconds plus up to 20 seconds for SIGTERM cleanup before SIGKILL. The longest cases add two draft/IME/reopen sequences to cold login, language setup and HTTP/SSE/provider checks. Budget 30–40 UI dumps at an estimated 2–5 seconds each, plus actions, up to 20 seconds for backend readiness and margin for multiple bounded UI waits. This is a planning estimate, not a measured API 35 runtime; the behavior-defining 45-second relay holds are unchanged.
- The API 35 step gets 125 minutes for `all`, 75 for one language, or 32 for one case. All 12 case caps total 100 minutes including cleanup, six total 50 minutes, and one totals 8 minutes 20 seconds. This leaves about 24–25 minutes in the step for the image/setup, 10-minute boot cap, APK installation (3 minutes plus 15 seconds cleanup), validator and emulator teardown.
- The device job caps are 210/165/120 minutes respectively. Pre-journey steps are capped at 72 minutes in total: 37 for initialization/toolchain setup and 35 for prepare (12-minute frozen install plus 15 seconds cleanup; 20-minute Gradle build plus 30 seconds cleanup; archive and verification). After these caps and the journey budget, 13/18/16 minutes remain for verdict, upload and action post-steps. The host job is capped at 50 minutes; its steps before verdict/upload total at most 40 minutes.

Both jobs finalize and upload on step failure. If device execution or the validator never starts, the workflow writes a fallback probe-failure verdict naming the earliest failed stage. It records the run ID for setup and emulator action logs. Job cancellation or runner loss can still prevent GitHub from executing final steps.

## Device transport and lifetime

The runner reuses the pinned `ReadingQa.login()` contract. It launches MainActivity, types the relay's randomly bound loopback origin in the Connect field, hides the keyboard, presses Connect and completes the two-field login. A QA override captures the address field before credentials are entered. The retained XML and screenshot identify the entered origin.

A serving thread starts when the Relay context enters. The context encloses reverse mapping, login and the entire journey. `adb reverse --no-rebind tcp:PORT tcp:PORT` is followed by `adb reverse --list`. The validator compares the resulting mapping with the Connect XML and relay-received Android requests, including login and session creation. Each observed request records the accepted socket's local port, loopback peer, Host, Origin, method and path. Cookies, credentials and raw request bodies stay out of evidence.

Journey teardown force-stops the app and removes the reverse mapping with independent cleanup callbacks. Relay and ModelGate cancel holds, close accepted and upstream sockets, shut down their listeners and explicitly join daemon handlers; Python 3.13 `server_close()` does not wait for daemon handlers. Host-check holds a live handler after socket cleanup until normal or exceptional teardown actually joins it. SIGTERM enters Python cleanup, while the shell timeout retains a final forced-kill deadline.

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

Earlier install timeouts left a partial Pi SDK without `chalk`; those were probe failures, not product failures. Fresh baseline and final-overlay candidates each completed the frozen install (268 packages), verified all 599 archived files and passed real API + Pi + fake provider smoke. See [evidence-index.md](evidence-index.md) for retained proof. Host-check also runs a failing subprocess with generated credential values and checks that separate stdout/stderr and a usable traceback survive, without the original or URL-encoded values.

API 35 KVM, APK build/install hashes, actual address input/reverse mapping, real Android request attribution, and all twelve device outcomes remain pending. The synthetic fixture PNGs are generated 1×1 pixels. The real loopback tests use host clients. Device acceptance requires the manual workflow's actual screenshots/XML, timelines, inventories and matching APK hashes.

See [evidence-index.md](evidence-index.md) for artifact interpretation.
