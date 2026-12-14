# R23 evidence index

Each manual workflow run uploads `first-native-<run-id>-<attempt>` for seven days. The evidence contains synthetic test content only.

| Artifact | What it proves | Interpretation |
|---|---|---|
| `source.tsv` | QA commit/tree, pristine candidate commit/tree, source archive SHA-256, Bun/Pi versions, APK SHA-256 and byte-for-byte archive comparison | Candidate code is the specified parent. This does not prove the APK was installed until compared with `installed.json`. |
| `installed.json` | Emulator serial, API level, ABI, KVM requirement, package and APK/device SHA-256 | Require SDK 35, x86_64, `kvm: true`, and matching APK hashes. |
| `<lang>-<case>/timeline.jsonl` | Monotonic event sequence with observed source, session/request IDs, HTTP/SSE boundaries, model-call hashes, draft hashes, UI state labels and frame hashes | Distinguish probe failure from a product red in `verdict.json`. The trace never includes cookies, credentials or raw request bodies. |
| `<lang>-<case>/frame-*.png` | Actual emulator screenshots for the named checkpoints | Confirm the screenshot hash against its timeline `frame` event. CB also retains the post-system-Back frame when Android leaves the app. |
| `verdict.json` | Requested case set, provenance/device gate, per-case result, probe failures and product red conditions | `pass` requires all requested cases and evidence gates to pass. Missing evidence and product red both fail the workflow and remain distinct in the report. |

Case-specific event anchors include `late-create-page` for C, `system-back` for CB, `draft-not-user-locatable` for D, `client-request-withheld` plus `closed` for I, `service-received-ui-unconfirmed` plus disconnected HTTP/SSE and `run-settled` for H, and `S-in-place-reply` for S. For H/S, verify the original request ID links the relay prompt, `ack`, `bangent_prompt_taken`, provider call, session-file receipt and one user/assistant turn. Provider text is represented by SHA-256. Screenshots and transcript hashes use only `FirstLetter23`, `NextDraft23` and random fixture titles.

The host `--self-test` uses an in-memory synthetic trace to verify that valid evidence is accepted and missing creation evidence is rejected. It creates no run artifact and cannot be cited as emulator evidence.
