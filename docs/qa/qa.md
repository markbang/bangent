# R23 first-chat native QA

This is a temporary, opt-in QA overlay for the unchanged Android application at candidate commit `cc32558eecafdd491cf5e3954798395535896af4` and tree `3f0c62dd3dfbdd391847115e1345c7b8f5814c59`. It builds and installs an archive of that exact candidate. The overlay itself is only the runner, event validator and evidence guide.

## Run

Run the host-only positive and negative evidence-gate check with `bash apps/android/scripts/first-native.sh host-check`. `bash apps/android/scripts/first-native.sh host-prepare` creates a pristine candidate checkout and debug APK on a host without requiring KVM. After that, `bash apps/android/scripts/first-native.sh smoke` checks the local server, Pi session backend and built-in fake provider without claiming Android UI behavior.

The native workflow is manual-only. Select branch `wt/r23-first-kvm`, set `ref` to the exact workflow commit SHA, and set `first_native` to `all`, `en`, `zh`, or one case such as `en-H`. `prepare` assembles only the pinned candidate archive. The device job requires API 35, x86_64 and KVM. It runs English and Simplified Chinese S, C, CB, D, I and H independently. A failed case does not stop later cases. The final evidence gate still fails the run when a probe is incomplete or a required product behavior is red.

## Case meanings

- C holds the create response after the API creates a session, then opens a recognizable existing chat and writes a distinct unsent draft before releasing the response. The trace records which page wins and whether the existing draft survives.
- CB sends Android's actual system Back key while the create response is held on the sessions screen. It records the foreground and screenshot even when Back leaves the app. It then reopens the app and checks the existing-chat draft.
- D writes an unsent first message, waits for the server's draft acknowledgement and persisted value, returns to the list, and records whether the session is user-findable. It separately checks draft recovery in an existing recognizable chat. An unfindable first draft is reported as product red.
- I taps Send while the relay holds the request before forwarding it. A client disconnect and an untouched server session are required to prove that the service did not receive or execute the prompt.
- H allows the API to accept the prompt and Pi to publish its request-ID receipt, then withholds both the HTTP response and SSE receipt until the client disconnects. The fake model is released only after the actual provider call is observed. Reopening checks the reply, sent-text draft state and a distinct new draft.
- S keeps the first-send chat in the foreground through the HTTP response, SSE receipt, provider execution and visible reply. It records the normal completed state before navigating away.

The relay observes random session and request IDs from actual API responses and payloads. The validator checks the same IDs across service receipt, Pi's persisted prompt receipt, provider execution and session transcript. It does not infer identity from message text. The fake provider runs on loopback with an isolated temporary home, database and Pi directory. Device interactions use Android input and screenshots, not application hooks.

## Host checks and boundaries

`python3 -B apps/android/scripts/first_check.py --self-test` exercises one synthetic positive fixture and one negative fixture with missing creation evidence. These fixtures exist only in memory and are not device evidence. The API 35 KVM workflow writes the run verdict even when the device script fails. It retains synthetic timelines and hashed screenshots on failure.

No API 35 emulator was run in this worktree. The host self-check does not prove Android UI behavior, actual KVM acceleration, installed APK provenance on a device, or the outcomes of C/CB/D/I/H/S. The main Chat must run the manual workflow and inspect `verdict.json`, `timeline.jsonl`, screenshots and the device/APK hashes before making those claims.

See [evidence-index.md](evidence-index.md) for artifact fields and interpretation.
